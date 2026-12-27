"""Tests for the sidecar's catalogue routes (Deezer, faked): routing, error
mapping and the "in library" flag; and forgetting a Spotify sign-in left from
before the app dropped Spotify."""

from __future__ import annotations

import os

from fastapi.testclient import TestClient

from api import server, shared
from dj_agent.catalogue import CatalogueError, RateLimited
from dj_agent.config import Config


def _client() -> TestClient:
    return TestClient(server.api, base_url="http://127.0.0.1:4567")


TRACK = {
    "uri": "deezer:track:1",
    "artists": ["Demo Unit"],
    "artist": "Demo Unit",
    "title": "Pulse",
    "version": "",
}


class FakeCatalogue:
    def __init__(self):
        self.calls = []
        self.fail = None

    def _maybe_fail(self):
        if self.fail:
            raise self.fail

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
        self._maybe_fail()
        self.calls.append(("search", q, offset))
        return [TRACK]


def _wire(monkeypatch, *, tmp_path=None):
    cat = FakeCatalogue()
    monkeypatch.setattr(shared, "catalogue", cat)
    if tmp_path is not None:
        monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(tmp_path)))
    return cat


def test_search_marks_owned_tracks(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    _wire(monkeypatch, tmp_path=tmp_path)
    hits = _client().get("/api/catalogue/search", params={"q": "pulse"}).json()["tracks"]
    assert hits[0]["owned"] is True


def test_search_passes_the_page_offset(monkeypatch):
    cat = _wire(monkeypatch)
    _client().get("/api/catalogue/search", params={"q": "pulse", "offset": 10})
    assert cat.calls == [("search", "pulse", 10)]


def test_rate_limits_map_to_429_with_retry_after(monkeypatch):
    cat = _wire(monkeypatch)
    cat.fail = RateLimited(9)
    res = _client().get("/api/catalogue/search", params={"q": "x"})
    assert res.status_code == 429
    assert res.headers["retry-after"] == "9"
    assert res.json()["code"] == "rate_limited"


def test_an_exhausted_quota_has_its_own_code(monkeypatch):
    cat = _wire(monkeypatch)
    cat.fail = RateLimited(3600, quota=True)
    res = _client().get("/api/catalogue/search", params={"q": "x"})
    assert res.status_code == 429
    assert res.json()["code"] == "quota_exceeded"


def test_other_catalogue_errors_keep_not_found_and_hide_the_rest(monkeypatch):
    cat = _wire(monkeypatch)
    cat.fail = CatalogueError("not found on Deezer", 404)
    assert _client().get("/api/catalogue/search", params={"q": "x"}).status_code == 404
    cat.fail = CatalogueError("Deezer answered 500", 500)
    assert _client().get("/api/catalogue/search", params={"q": "x"}).status_code == 502


def test_the_launch_token_is_unset_for_other_tests():
    assert "DJ_AGENT_API_TOKEN" not in os.environ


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
    cat = _wire(monkeypatch)
    _client().get("/api/catalogue/artists/a1", params={"groups": "album,single"})
    _client().get("/api/catalogue/artists/a1/releases", params={"groups": "appears_on"})
    assert cat.calls == [("artist", "a1", "album,single"), ("releases", "a1", "appears_on")]


def test_artist_tracks_are_marked_owned(monkeypatch, tmp_path):
    (tmp_path / "Demo Unit - Pulse.mp3").write_bytes(b"")
    cat = _wire(monkeypatch, tmp_path=tmp_path)
    body = _client().get("/api/catalogue/artists/a1/tracks", params={"name": "Demo Unit"}).json()
    assert body["tracks"][0]["owned"] is True
    assert cat.calls == [("tracks", "a1", "Demo Unit", 20)]


def test_spotify_routes_are_gone():
    for method, path in [
        ("GET", "/api/spotify/status"),
        ("GET", "/api/spotify/playlists"),
        ("POST", "/api/spotify/connect"),
        ("GET", "/callback"),
    ]:
        assert _client().request(method, path).status_code in (404, 405), path


def test_a_spotify_sign_in_from_before_can_be_forgotten(monkeypatch, tmp_path):
    tokens = tmp_path / "spotify.json"
    tokens.write_text('{"refresh_token": "x"}')
    monkeypatch.setattr(server, "SPOTIFY_TOKENS", tokens)
    assert _client().get("/api/spotify/leftover").json() == {"connected": True}
    assert _client().post("/api/spotify/forget").json() == {"connected": False}
    assert not tokens.exists()
    assert _client().get("/api/spotify/leftover").json() == {"connected": False}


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
