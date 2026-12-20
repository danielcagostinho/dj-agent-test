"""Tests for the sidecar's Spotify routes (api.server). The Spotify client is
faked; these pin the routing, error mapping, the sign-in callback, and the
"in library" flag."""

from __future__ import annotations

import os

from fastapi.testclient import TestClient

from api import server, shared
from dj_agent.config import Config
from dj_agent.spotify import NotConnected, RateLimited, SpotifyError


def _client() -> TestClient:
    return TestClient(server.api, base_url="http://127.0.0.1:4567")


class FakeAuth:
    def __init__(self, connected=True):
        self._connected = connected
        self.begun_with = None
        self.completed = None
        self.disconnected = False

    def connected(self):
        return self._connected

    def begin(self, redirect_uri):
        self.begun_with = redirect_uri
        return "https://accounts.spotify.com/authorize?x=1"

    def complete(self, code, state):
        if state != "good":
            raise SpotifyError("bad state", 400)
        self.completed = (code, state)
        self._connected = True

    def disconnect(self):
        self.disconnected = True
        self._connected = False


TRACK = {
    "uri": "spotify:track:1",
    "artists": ["Demo Unit"],
    "artist": "Demo Unit",
    "title": "Pulse",
    "version": "",
}


class FakeSpotify:
    def __init__(self):
        self.calls = []
        self.fail = None

    def _maybe_fail(self):
        if self.fail:
            raise self.fail

    def me(self):
        self._maybe_fail()
        return {"id": "me", "display_name": "Daniel", "image": None}

    def playlists(self):
        self._maybe_fail()
        return [{"id": "p1", "name": "Mine", "owned": True}]

    def playlist_items(self, pid):
        self._maybe_fail()
        return [TRACK, {**TRACK, "uri": "spotify:track:2", "title": "Unknown"}]

    def create_playlist(self, name, public=False, description=None):
        self.calls.append(("create", name, public, description))
        return {"id": "new", "name": name, "owned": True}

    def remove_playlist(self, pid):
        self.calls.append(("remove_playlist", pid))

    def add_items(self, pid, uris):
        self.calls.append(("add", pid, uris))

    def remove_items(self, pid, uris):
        self.calls.append(("remove", pid, uris))

    def artist_page(self, aid, groups="album,single,appears_on"):
        self.calls.append(("artist", aid, groups))
        return {"artist": {"id": aid, "name": "Demo Unit"}, "releases": []}

    def artist_tracks(self, aid, name, count=20):
        self.calls.append(("tracks", aid, name, count))
        return [TRACK]

    def artist_releases(self, aid, groups):
        self.calls.append(("releases", aid, groups))
        return []

    def album_page(self, rid):
        return {"album": {"id": rid, "name": "A"}, "tracks": [TRACK]}

    def search_preview(self, q):
        self.calls.append(("preview", q))
        return {"artists": [{"id": "a1", "name": "Demo Unit"}], "tracks": [TRACK]}

    def search_tracks(self, q, offset=0):
        self.calls.append(("search", q, offset))
        return [TRACK]


def _wire(monkeypatch, *, connected=True, tmp_path=None):
    auth, sp = FakeAuth(connected), FakeSpotify()
    monkeypatch.setattr(shared, "spotify_auth", auth)
    monkeypatch.setattr(shared, "spotify_client", lambda: sp)
    monkeypatch.setattr(shared, "catalogue", sp)  # track lookups (Deezer)
    monkeypatch.setattr(server, "_signin_problem", None)
    if tmp_path is not None:
        monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(tmp_path)))
    return auth, sp


def test_status_when_not_connected(monkeypatch):
    _wire(monkeypatch, connected=False)

    body = _client().get("/api/spotify/status").json()
    assert (body["connected"], body["user"], body.get("problem")) == (False, None, None)


def test_status_when_connected_includes_the_user(monkeypatch):
    _wire(monkeypatch)

    body = _client().get("/api/spotify/status").json()

    assert body["connected"] is True
    assert body["user"]["display_name"] == "Daniel"


def test_connect_starts_sign_in_with_a_loopback_redirect_on_this_port(monkeypatch):
    auth, _ = _wire(monkeypatch, connected=False)

    body = _client().post("/api/spotify/connect").json()

    assert body["auth_url"].startswith("https://accounts.spotify.com/authorize")
    assert auth.begun_with == "http://127.0.0.1:4567/callback"


def test_the_callback_finishes_sign_in_without_the_launch_token(monkeypatch):
    auth, _ = _wire(monkeypatch, connected=False)
    monkeypatch.setenv("DJ_AGENT_API_TOKEN", "secret")

    res = _client().get("/callback", params={"code": "c", "state": "good"})

    assert res.status_code == 200
    assert "text/html" in res.headers["content-type"]
    assert auth.completed == ("c", "good")


def test_the_callback_refuses_a_forged_state(monkeypatch):
    auth, _ = _wire(monkeypatch, connected=False)

    res = _client().get("/callback", params={"code": "c", "state": "forged"})

    assert res.status_code == 400
    assert auth.completed is None


def test_the_callback_reports_a_denied_sign_in(monkeypatch):
    _wire(monkeypatch, connected=False)

    res = _client().get("/callback", params={"error": "access_denied", "state": "good"})

    assert res.status_code == 400


def test_only_the_callback_skips_the_launch_token(monkeypatch):
    _wire(monkeypatch)
    monkeypatch.setenv("DJ_AGENT_API_TOKEN", "secret")

    assert _client().get("/api/spotify/status").status_code == 401
    assert _client().get("/callback/../api/spotify/status").status_code in (401, 404)


def test_disconnect_forgets_the_sign_in(monkeypatch):
    auth, _ = _wire(monkeypatch)

    _client().post("/api/spotify/disconnect")

    assert auth.disconnected


def test_playlist_tracks_are_marked_when_the_library_has_them(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _wire(monkeypatch, tmp_path=tmp_path)

    tracks = _client().get("/api/spotify/playlists/p1/items").json()["tracks"]

    assert [(t["title"], t["owned"]) for t in tracks] == [("Pulse", True), ("Unknown", False)]


def test_playlist_tracks_without_a_library_are_not_owned(monkeypatch):
    _wire(monkeypatch)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    tracks = _client().get("/api/spotify/playlists/p1/items").json()["tracks"]

    assert all(t["owned"] is False for t in tracks)


def test_playlists_can_be_created_and_removed(monkeypatch):
    _, sp = _wire(monkeypatch)

    created = _client().post("/api/spotify/playlists", json={"name": "Digging"}).json()
    _client().delete("/api/spotify/playlists/p1")

    assert created["id"] == "new"
    assert sp.calls == [("create", "Digging", False, None), ("remove_playlist", "p1")]


def test_tracks_can_be_added_and_removed(monkeypatch):
    _, sp = _wire(monkeypatch)
    uris = ["spotify:track:1"]

    _client().post("/api/spotify/playlists/p1/items", json={"uris": uris})
    _client().request("DELETE", "/api/spotify/playlists/p1/items", json={"uris": uris})

    assert sp.calls == [("add", "p1", uris), ("remove", "p1", uris)]


def test_search_marks_owned_tracks(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _wire(monkeypatch, tmp_path=tmp_path)

    hits = _client().get("/api/catalogue/search", params={"q": "pulse"}).json()["tracks"]

    assert hits[0]["owned"] is True


def test_not_connected_maps_to_401_with_a_code(monkeypatch):
    _, sp = _wire(monkeypatch)
    sp.fail = NotConnected("nope")

    res = _client().get("/api/spotify/playlists")

    assert res.status_code == 401
    assert res.json()["code"] == "not_connected"


def test_rate_limits_map_to_429_with_retry_after(monkeypatch):
    _, sp = _wire(monkeypatch)
    sp.fail = RateLimited(9)

    res = _client().get("/api/spotify/playlists")

    assert res.status_code == 429
    assert res.headers["retry-after"] == "9"


def test_other_spotify_errors_keep_forbidden_and_not_found(monkeypatch):
    _, sp = _wire(monkeypatch)
    sp.fail = SpotifyError("not yours", 403)

    assert _client().get("/api/spotify/playlists/p9/items").status_code == 403


def test_the_launch_token_is_unset_for_other_tests():
    assert "DJ_AGENT_API_TOKEN" not in os.environ


def test_an_account_spotify_refuses_is_reported_as_not_allowed_and_signed_out(monkeypatch):
    # Personal-tier apps: accounts not on the allowlist can sign in, then get 403s.
    auth, sp = _wire(monkeypatch)
    sp.fail = SpotifyError("user not registered", 403)

    body = _client().get("/api/spotify/status").json()

    assert (body["connected"], body["user"], body["problem"]) == (False, None, "not_allowed")
    assert auth.disconnected


def test_a_refused_sign_in_is_reported_to_the_app(monkeypatch):
    _wire(monkeypatch, connected=False)
    _client().post("/api/spotify/connect")

    _client().get("/callback", params={"error": "access_denied", "state": "good"})
    body = _client().get("/api/spotify/status").json()

    assert body["problem"] == "sign_in_failed"
    assert body["detail"] == "access_denied"


def test_starting_a_new_sign_in_clears_the_last_problem(monkeypatch):
    _wire(monkeypatch, connected=False)
    _client().get("/callback", params={"error": "access_denied", "state": "x"})

    _client().post("/api/spotify/connect")

    assert _client().get("/api/spotify/status").json().get("problem") is None


def test_the_failed_callback_page_sends_the_user_back_to_the_app(monkeypatch):
    _wire(monkeypatch, connected=False)

    page = _client().get("/callback", params={"error": "access_denied", "state": "x"}).text

    assert "go back to the app" in page
    assert "mailto:" not in page


def test_search_passes_the_page_offset(monkeypatch):
    _, sp = _wire(monkeypatch)

    _client().get("/api/catalogue/search", params={"q": "pulse", "offset": 10})

    assert sp.calls == [("search", "pulse", 10)]


def test_search_preview_marks_owned_tracks(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _wire(monkeypatch, tmp_path=tmp_path)

    body = _client().get("/api/catalogue/search/preview", params={"q": "pul"}).json()

    assert body["artists"][0]["name"] == "Demo Unit"
    assert body["tracks"][0]["owned"] is True


def test_artist_and_album_pages(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _wire(monkeypatch, tmp_path=tmp_path)

    artist = _client().get("/api/catalogue/artists/a1").json()
    album = _client().get("/api/catalogue/albums/r1").json()

    assert artist["artist"]["name"] == "Demo Unit"
    assert album["tracks"][0]["owned"] is True


def test_artist_releases_can_be_loaded_by_group(monkeypatch):
    _, sp = _wire(monkeypatch)

    _client().get("/api/catalogue/artists/a1", params={"groups": "album,single"})
    _client().get("/api/catalogue/artists/a1/releases", params={"groups": "appears_on"})

    assert sp.calls == [("artist", "a1", "album,single"), ("releases", "a1", "appears_on")]


def test_artist_tracks_are_marked_owned(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _, sp = _wire(monkeypatch, tmp_path=tmp_path)

    body = _client().get("/api/catalogue/artists/a1/tracks", params={"name": "Demo Unit"}).json()

    assert body["tracks"][0]["owned"] is True
    assert sp.calls == [("tracks", "a1", "Demo Unit", 20)]


def test_an_exhausted_quota_has_its_own_code(monkeypatch):
    _, sp = _wire(monkeypatch)
    sp.fail = RateLimited(3600, quota=True)

    res = _client().get("/api/spotify/playlists")

    assert res.status_code == 429
    assert res.json()["code"] == "quota_exceeded"


def test_search_works_without_a_spotify_connection(monkeypatch):
    # Track lookups are Deezer's, from the user's own computer: no Spotify needed.
    _, sp = _wire(monkeypatch, connected=False)

    res = _client().get("/api/catalogue/search", params={"q": "pulse"})

    assert res.status_code == 200
    assert sp.calls == [("search", "pulse", 0)]


def test_playlists_still_need_a_connection(monkeypatch):
    _wire(monkeypatch, connected=False)
    monkeypatch.setattr(shared, "proxy_client", lambda: FakeSpotify())
    monkeypatch.setattr(
        shared,
        "spotify_client",
        lambda: (_ for _ in ()).throw(
            __import__("dj_agent.spotify", fromlist=["NotConnected"]).NotConnected("no")
        ),
    )

    assert _client().get("/api/spotify/playlists").status_code == 401


def test_status_says_whether_search_works_without_connecting(monkeypatch):
    _wire(monkeypatch, connected=False)
    monkeypatch.setattr(shared, "proxy_client", lambda: FakeSpotify())

    assert _client().get("/api/spotify/status").json()["public_search"] is True


def test_playlists_say_which_are_hidden(monkeypatch):
    _wire(monkeypatch)
    monkeypatch.setattr(server, "load_config", lambda: Config(hidden_playlists=["p1"]))

    lists = _client().get("/api/spotify/playlists").json()["playlists"]

    assert [(p["id"], p["hidden"]) for p in lists] == [("p1", True)]


def test_hiding_a_playlist_saves_the_apps_setting_only(monkeypatch):
    _, sp = _wire(monkeypatch)
    saved = []
    monkeypatch.setattr(
        server,
        "set_playlist_hidden",
        lambda pid, hidden: saved.append((pid, hidden)) or Config(hidden_playlists=[pid]),
    )

    res = _client().put("/api/settings/hidden-playlists", json={"id": "p1", "hidden": True})

    assert res.json() == {"hidden_playlists": ["p1"]}
    assert saved == [("p1", True)]
    assert sp.calls == []  # nothing is changed on Spotify


def test_a_playlist_can_be_made_with_tracks_and_a_description(monkeypatch):
    _, sp = _wire(monkeypatch)
    sp.added = []
    sp.add_items = lambda pid, uris: sp.added.append((pid, list(uris)))

    res = _client().post(
        "/api/spotify/playlists",
        json={
            "name": "SUBJOHNICS",
            "description": "From a set",
            "uris": ["spotify:track:1", "spotify:track:2"],
        },
    )

    assert res.status_code == 200
    assert ("create", "SUBJOHNICS", False, "From a set") in sp.calls
    assert sp.added == [("new", ["spotify:track:1", "spotify:track:2"])]


def test_a_search_for_a_spotify_playlist_uses_spotify(monkeypatch):
    # Tracks added to a Spotify playlist need Spotify ids.
    _, sp = _wire(monkeypatch, connected=True)
    deezer = FakeSpotify()
    monkeypatch.setattr(shared, "catalogue", deezer)

    _client().get("/api/catalogue/search", params={"q": "pulse", "service": "spotify"})

    assert sp.calls == [("search", "pulse", 0)]
    assert deezer.calls == []


def test_remixes_of_a_library_track_come_from_the_catalogue(monkeypatch):
    class Catalogue:
        def __init__(self):
            self.queries = []

        def search_tracks(self, q, offset=0):
            self.queries.append((q, offset))
            return [
                {"uri": "deezer:track:1", "title": "Pulse", "version": "", "artist": "Kölsch"},
                {"uri": "deezer:track:2", "title": "Pulse", "version": "Dub", "artist": "Kölsch"},
            ]

    deezer = Catalogue()
    monkeypatch.setattr(shared, "catalogue", deezer)
    monkeypatch.setattr(shared, "library_index", lambda *a: None)

    res = _client().get("/api/catalogue/remixes", params={"artist": "Kölsch", "title": "Pulse"})

    assert res.status_code == 200
    assert [t["uri"] for t in res.json()["tracks"]] == ["deezer:track:2"]
    assert res.json()["tracks"][0]["owned"] is False
    assert deezer.queries == [("Kölsch Pulse remix", 0), ("Pulse remix", 0)]
