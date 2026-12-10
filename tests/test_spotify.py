"""Tests for the Spotify client (dj_agent.spotify): PKCE sign-in, token refresh,
and the playlist endpoints. All HTTP is faked; nothing reaches Spotify."""

from __future__ import annotations

import json
import urllib.parse

import pytest

from dj_agent import spotify
from dj_agent.spotify import (
    FileStore,
    NotConnected,
    RateLimited,
    SpotifyAuth,
    SpotifyClient,
    SpotifyError,
    code_challenge,
    parse_title,
)

T0 = 1_700_000_000.0


class FakeHttp:
    """Records requests; answers from a queue of (status, json) per (method, path)."""

    def __init__(self):
        self.calls: list[dict] = []
        self.routes: dict[tuple[str, str], list[tuple[int, dict | None, dict]]] = {}

    def on(self, method, path, status=200, body=None, headers=None):
        self.routes.setdefault((method, path), []).append((status, body, headers or {}))

    def __call__(self, method, url, headers, body):
        parsed = urllib.parse.urlparse(url)
        self.calls.append(
            {
                "method": method,
                "path": parsed.path,
                "query": urllib.parse.parse_qs(parsed.query),
                "headers": headers,
                "body": body,
            }
        )
        queue = self.routes.get((method, parsed.path))
        if not queue:
            raise AssertionError(f"unexpected {method} {parsed.path}")
        status, payload, resp_headers = queue.pop(0) if len(queue) > 1 else queue[0]
        return status, resp_headers, payload

    def form(self, i):
        return urllib.parse.parse_qs(self.calls[i]["body"].decode())

    def json(self, i):
        return json.loads(self.calls[i]["body"])


class Clock:
    def __init__(self, t=T0):
        self.t = t

    def __call__(self):
        return self.t


def _connected(tmp_path, http, clock=None):
    store = FileStore(tmp_path / "spotify.json")
    store.set({"refresh_token": "r1", "access_token": "a1", "expires_at": T0 + 3600})
    return SpotifyAuth(store, http=http, client_id="cid", clock=clock or Clock())


# ---- PKCE --------------------------------------------------------------------


def test_code_challenge_matches_the_rfc_7636_example():
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert code_challenge(verifier) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_begin_builds_a_pkce_authorize_url(tmp_path):
    auth = SpotifyAuth(FileStore(tmp_path / "s.json"), http=FakeHttp(), client_id="cid")

    url = auth.begin("http://127.0.0.1:5555/callback")

    parsed = urllib.parse.urlparse(url)
    q = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
    assert parsed.netloc == "accounts.spotify.com"
    assert q["client_id"] == "cid"
    assert q["response_type"] == "code"
    assert q["redirect_uri"] == "http://127.0.0.1:5555/callback"
    assert q["code_challenge_method"] == "S256"
    assert q["state"] and q["code_challenge"]
    assert "playlist-modify-private" in q["scope"]


def test_complete_exchanges_the_code_and_stores_the_tokens(tmp_path):
    http = FakeHttp()
    http.on(
        "POST",
        "/api/token",
        body={"access_token": "a1", "refresh_token": "r1", "expires_in": 3600},
    )
    store = FileStore(tmp_path / "s.json")
    auth = SpotifyAuth(store, http=http, client_id="cid", clock=Clock())
    url = auth.begin("http://127.0.0.1:5555/callback")
    state = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["state"][0]

    auth.complete("the-code", state)

    form = http.form(0)
    assert form["grant_type"] == ["authorization_code"]
    assert form["code"] == ["the-code"]
    assert form["client_id"] == ["cid"]
    assert form["code_verifier"][0]
    assert "client_secret" not in form
    assert auth.connected()
    assert store.get()["refresh_token"] == "r1"


def test_complete_rejects_an_unknown_state(tmp_path):
    auth = SpotifyAuth(FileStore(tmp_path / "s.json"), http=FakeHttp(), client_id="cid")
    auth.begin("http://127.0.0.1:5555/callback")

    with pytest.raises(SpotifyError):
        auth.complete("code", "forged-state")
    assert not auth.connected()


def test_the_token_file_is_private_to_the_user(tmp_path):
    store = FileStore(tmp_path / "s.json")
    store.set({"refresh_token": "r"})

    assert (tmp_path / "s.json").stat().st_mode & 0o077 == 0


# ---- refresh -----------------------------------------------------------------


def test_a_fresh_access_token_is_reused(tmp_path):
    http = FakeHttp()
    auth = _connected(tmp_path, http)

    assert auth.access_token() == "a1"
    assert http.calls == []


def test_an_expired_access_token_is_refreshed_and_a_rotated_refresh_token_kept(tmp_path):
    http = FakeHttp()
    http.on(
        "POST",
        "/api/token",
        body={"access_token": "a2", "refresh_token": "r2", "expires_in": 3600},
    )
    clock = Clock()
    auth = _connected(tmp_path, http, clock)
    clock.t = T0 + 4000

    assert auth.access_token() == "a2"
    form = http.form(0)
    assert form["grant_type"] == ["refresh_token"]
    assert form["refresh_token"] == ["r1"]
    assert FileStore(tmp_path / "spotify.json").get()["refresh_token"] == "r2"


def test_a_revoked_refresh_token_disconnects(tmp_path):
    http = FakeHttp()
    http.on("POST", "/api/token", status=400, body={"error": "invalid_grant"})
    clock = Clock()
    auth = _connected(tmp_path, http, clock)
    clock.t = T0 + 4000

    with pytest.raises(NotConnected):
        auth.access_token()
    assert not auth.connected()


def test_disconnect_forgets_the_tokens(tmp_path):
    auth = _connected(tmp_path, FakeHttp())

    auth.disconnect()

    assert not auth.connected()
    assert not (tmp_path / "spotify.json").exists()


# ---- API ---------------------------------------------------------------------


def _track(i, name="Glue - Extended Mix", artists=("Bicep",)):
    return {
        "id": f"t{i}",
        "uri": f"spotify:track:t{i}",
        "name": name,
        "artists": [{"name": a, "id": f"id-{a}"} for a in artists],
        "album": {
            "id": "alb1",
            "name": "Album",
            "images": [{"url": "https://i.scdn.co/image/x"}],
            "release_date": "2014-07-01",
        },
        "external_ids": {"isrc": "GBCPZ1400051"},
        "duration_ms": 300000,
        "external_urls": {"spotify": f"https://open.spotify.com/track/t{i}"},
    }


def test_playlists_follow_pagination_and_mark_which_the_user_owns(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", body={"id": "me", "display_name": "Daniel"})
    http.on(
        "GET",
        "/v1/me/playlists",
        body={
            "items": [
                {
                    "id": "p1",
                    "name": "Mine",
                    "owner": {"id": "me"},
                    "images": [],
                    "items": {"total": 3},
                    "public": False,
                    "collaborative": False,
                }
            ],
            "next": "https://api.spotify.com/v1/me/playlists?offset=50&limit=50",
        },
    )
    http.on(
        "GET",
        "/v1/me/playlists",
        body={
            "items": [
                {
                    "id": "p2",
                    "name": "Theirs",
                    "owner": {"id": "someone"},
                    "images": [{"url": "https://i.scdn.co/image/p"}],
                    "items": {"total": 9},
                    "public": True,
                    "collaborative": False,
                }
            ],
            "next": None,
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    lists = client.playlists()

    assert [(p["id"], p["owned"], p["total"]) for p in lists] == [
        ("p1", True, 3),
        ("p2", False, 9),
    ]
    assert lists[1]["image"] == "https://i.scdn.co/image/p"
    assert all(c["headers"]["Authorization"] == "Bearer a1" for c in http.calls)


def test_playlist_items_read_the_renamed_item_field_and_skip_unavailable(tmp_path):
    http = FakeHttp()
    http.on(
        "GET",
        "/v1/playlists/p1/items",
        body={
            "items": [
                {"added_at": "2026-01-01T00:00:00Z", "is_local": False, "item": _track(1)},
                {"added_at": None, "is_local": False, "item": None},
                {"is_local": True, "item": _track(2)},
            ],
            "next": None,
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    (track,) = client.playlist_items("p1")

    assert track["uri"] == "spotify:track:t1"
    assert (track["artist"], track["title"], track["version"]) == ("Bicep", "Glue", "Extended Mix")
    assert track["artists"] == ["Bicep"]
    assert track["added_at"] == "2026-01-01T00:00:00Z"
    assert (track["release_date"], track["isrc"]) == ("2014-07-01", "GBCPZ1400051")
    assert track["album_id"] == "alb1"


def test_create_playlist_posts_to_me_playlists(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", body={"id": "me"})
    http.on(
        "POST",
        "/v1/me/playlists",
        status=201,
        body={
            "id": "new",
            "name": "Digging",
            "owner": {"id": "me"},
            "images": [],
            "items": {"total": 0},
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    created = client.create_playlist("Digging")

    post = next(c for c in http.calls if c["method"] == "POST")
    assert json.loads(post["body"]) == {"name": "Digging", "public": False}
    assert (created["id"], created["owned"]) == ("new", True)


def test_a_new_playlist_can_have_a_description(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", body={"id": "me"})
    http.on(
        "POST",
        "/v1/me/playlists",
        status=201,
        body={
            "id": "new",
            "name": "Set",
            "owner": {"id": "me"},
            "images": [],
            "items": {"total": 0},
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.create_playlist("Set", description="From the set\non YouTube " + "x" * 400)

    body = json.loads(next(c for c in http.calls if c["method"] == "POST")["body"])
    # One line (Spotify refuses line breaks), at most 300 characters.
    assert "\n" not in body["description"]
    assert body["description"].startswith("From the set on YouTube")
    assert len(body["description"]) <= 300


def test_add_items_sends_uris_in_batches_of_100(tmp_path):
    http = FakeHttp()
    http.on("POST", "/v1/playlists/p1/items", status=201, body={"snapshot_id": "s"})
    client = SpotifyClient(_connected(tmp_path, http), http=http)
    uris = [f"spotify:track:{i}" for i in range(150)]

    client.add_items("p1", uris)

    bodies = [json.loads(c["body"]) for c in http.calls]
    assert [len(b["uris"]) for b in bodies] == [100, 50]


def test_remove_items_sends_uri_objects(tmp_path):
    http = FakeHttp()
    http.on("DELETE", "/v1/playlists/p1/items", body={"snapshot_id": "s"})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.remove_items("p1", ["spotify:track:a"])

    assert json.loads(http.calls[0]["body"]) == {"items": [{"uri": "spotify:track:a"}]}


def test_remove_playlist_removes_it_from_the_library(tmp_path):
    http = FakeHttp()
    http.on("DELETE", "/v1/me/library", body=None)
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.remove_playlist("p1")

    assert http.calls[0]["query"]["uris"] == ["spotify:playlist:p1"]


def test_search_asks_for_tracks_within_the_limit(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": [_track(1)]}})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    (hit,) = client.search_tracks("bicep glue")

    q = http.calls[0]["query"]
    assert (q["type"], q["q"], q["limit"]) == (["track"], ["bicep glue"], ["10"])
    assert hit["uri"] == "spotify:track:t1"


def test_a_401_refreshes_once_and_retries(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", status=401, body={"error": {"status": 401}})
    http.on("GET", "/v1/me", status=200, body={"id": "me", "display_name": "D"})
    http.on(
        "POST",
        "/api/token",
        body={"access_token": "a2", "expires_in": 3600},
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    assert client.me()["id"] == "me"
    assert http.calls[-1]["headers"]["Authorization"] == "Bearer a2"


def test_rate_limits_surface_the_retry_delay(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", status=429, body=None, headers={"Retry-After": "7"})
    # 7s is longer than the client will wait on its own
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    with pytest.raises(RateLimited) as err:
        client.me()
    assert err.value.retry_after == 7


def test_calls_without_a_login_raise_not_connected(tmp_path):
    auth = SpotifyAuth(FileStore(tmp_path / "s.json"), http=FakeHttp(), client_id="cid")

    with pytest.raises(NotConnected):
        SpotifyClient(auth, http=FakeHttp()).me()


# ---- titles ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "title", "version"),
    [
        ("Glue - Extended Mix", "Glue", "Extended Mix"),
        ("Glue (Extended Mix)", "Glue", "Extended Mix"),
        ("Glue", "Glue", ""),
        ("Opus - Four Tet Remix", "Opus", "Four Tet Remix"),
        ("Hold On (feat. Someone) - Original Mix", "Hold On", "Original Mix"),
        ("Lost (In The Moment)", "Lost (In The Moment)", ""),
        ("Track - Live at Printworks", "Track - Live at Printworks", ""),
        ("Song - 2019 Remaster", "Song - 2019 Remaster", ""),
    ],
)
def test_parse_title_splits_spotify_style_versions(name, title, version):
    assert parse_title(name) == (title, version)


def test_the_default_client_id_is_the_dj_agent_test_app():
    assert spotify.CLIENT_ID == "e49ca530693a4165b60bd51261b46ebc"


def test_album_label_reads_the_album(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/albums/alb1", body={"id": "alb1", "label": "Ninja Tune"})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    assert client.album_label("alb1") == "Ninja Tune"


def test_search_can_page_with_an_offset(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": [_track(11)]}})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.search_tracks("bicep", offset=10)

    assert http.calls[0]["query"]["offset"] == ["10"]


def test_search_preview_gets_artists_and_tracks_in_one_call(tmp_path):
    http = FakeHttp()
    http.on(
        "GET",
        "/v1/search",
        body={
            "artists": {
                "items": [
                    {
                        "id": "a1",
                        "uri": "spotify:artist:a1",
                        "name": "Bicep",
                        "images": [{"url": "https://i.scdn.co/image/a"}],
                        "external_urls": {"spotify": "https://open.spotify.com/artist/a1"},
                    }
                ]
            },
            "tracks": {"items": [_track(1)]},
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    preview = client.search_preview("bicep")

    q = http.calls[0]["query"]
    assert (q["type"], q["limit"]) == (["artist,track"], ["5"])
    assert preview["artists"] == [
        {
            "id": "a1",
            "uri": "spotify:artist:a1",
            "name": "Bicep",
            "image": "https://i.scdn.co/image/a",
            "url": "https://open.spotify.com/artist/a1",
        }
    ]
    assert preview["tracks"][0]["uri"] == "spotify:track:t1"


def test_tracks_link_each_credited_artist(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": [_track(1, artists=("A", "B"))]}})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    (t,) = client.search_tracks("x")

    assert t["artist_refs"] == [{"id": "id-A", "name": "A"}, {"id": "id-B", "name": "B"}]


def _release(rid, name, group="album", date="2017-09-01", kind=None):
    return {
        "id": rid,
        "uri": f"spotify:album:{rid}",
        "name": name,
        "album_group": group,
        "album_type": kind or group,
        "release_date": date,
        "total_tracks": 10,
        "images": [{"url": f"https://i.scdn.co/image/{rid}"}],
        "artists": [{"name": "Bicep", "id": "a1"}],
        "external_urls": {"spotify": f"https://open.spotify.com/album/{rid}"},
    }


def test_artist_page_has_the_artist_and_releases_newest_first(tmp_path):
    http = FakeHttp()
    http.on(
        "GET",
        "/v1/artists/a1",
        body={
            "id": "a1",
            "uri": "spotify:artist:a1",
            "name": "Bicep",
            "images": [{"url": "https://i.scdn.co/image/big"}],
            "external_urls": {"spotify": "https://open.spotify.com/artist/a1"},
        },
    )
    http.on(
        "GET",
        "/v1/artists/a1/albums",
        body={
            "items": [
                _release("r1", "Bicep", date="2017-09-01"),
                _release("r2", "Isles", date="2021-01-22"),
                _release("r3", "Glue", group="single", date="2017-07-01"),
                _release("r4", "Isles", date="2021-01-22"),  # same release, other market
                _release("r5", "Compilation", group="appears_on", date="2019"),
            ],
            "next": None,
        },
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    page = client.artist_page("a1")

    assert page["artist"]["name"] == "Bicep"
    assert page["artist"]["image"] == "https://i.scdn.co/image/big"
    assert [(r["name"], r["group"], r["year"]) for r in page["releases"]] == [
        ("Isles", "album", "2021"),
        ("Compilation", "appears_on", "2019"),
        ("Bicep", "album", "2017"),
        ("Glue", "single", "2017"),
    ]
    q = http.calls[1]["query"]
    assert q["include_groups"] == ["album,single,appears_on"]


def test_album_page_has_tracks_with_the_albums_art_and_label(tmp_path):
    http = FakeHttp()
    album = _release("r1", "Bicep")
    album["label"] = "Ninja Tune"
    album["tracks"] = {
        "items": [
            {
                "id": "t1",
                "uri": "spotify:track:t1",
                "name": "Glue",
                "track_number": 1,
                "duration_ms": 269000,
                "artists": [{"name": "Bicep", "id": "a1"}],
                "external_urls": {"spotify": "https://open.spotify.com/track/t1"},
            }
        ],
        "next": None,
    }
    http.on("GET", "/v1/albums/r1", body=album)
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    page = client.album_page("r1")

    assert (page["album"]["name"], page["album"]["label"]) == ("Bicep", "Ninja Tune")
    (t,) = page["tracks"]
    assert (t["title"], t["track_number"], t["album"]) == ("Glue", 1, "Bicep")
    assert t["image"] == "https://i.scdn.co/image/r1"


def test_release_pages_are_requested_by_offset_from_the_total(tmp_path):
    # All pages after the first are asked for at once (in parallel), from the
    # total, instead of one `next` link at a time.
    http = FakeHttp()
    http.on("GET", "/v1/artists/a1", body={"id": "a1", "name": "Bicep", "images": []})
    http.on(
        "GET",
        "/v1/artists/a1/albums",
        body={"items": [_release(f"r{i}", f"R{i}") for i in range(10)], "total": 35, "next": "x"},
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.artist_releases("a1", groups="album,single")

    offsets = sorted(
        int(c["query"].get("offset", ["0"])[0]) for c in http.calls if c["path"].endswith("/albums")
    )
    assert offsets == [0, 10, 20, 30]


def test_artist_page_can_ask_for_specific_release_groups(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/artists/a1", body={"id": "a1", "name": "Bicep", "images": []})
    http.on("GET", "/v1/artists/a1/albums", body={"items": [], "total": 0})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.artist_page("a1", groups="album,single")
    client.artist_releases("a1", groups="appears_on")

    groups = [c["query"]["include_groups"][0] for c in http.calls if c["path"].endswith("/albums")]
    assert groups == ["album,single", "appears_on"]


def test_artist_tracks_come_from_search_credited_to_that_artist_only(tmp_path):
    http = FakeHttp()

    def t(i, name, *artists):
        tr = _track(i, name=name, artists=artists)
        tr["artists"] = [{"name": a, "id": a.lower()} for a in artists]
        return tr

    page1 = [
        t(1, "Glue", "Bicep"),
        t(2, "Apricots", "Bicep"),
        t(3, "Glue - Cover", "Somebody"),  # search matched loosely: not Bicep's
        t(4, "Glue", "Bicep"),  # the same cut from another release
        t(5, "Opal - Four Tet Remix", "Bicep", "Four Tet"),
    ]
    http.on("GET", "/v1/search", body={"tracks": {"items": page1}})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    tracks = client.artist_tracks("bicep", "Bicep", count=10)

    assert [(x["title"], x["version"]) for x in tracks] == [
        ("Glue", ""),
        ("Apricots", ""),
        ("Opal", "Four Tet Remix"),
    ]
    q = http.calls[0]["query"]
    assert q["q"] == ['artist:"Bicep"'] and q["type"] == ["track"]


def test_artist_tracks_look_a_page_further_than_asked(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": []}})
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    client.artist_tracks("bicep", "Bicep", count=20)

    offsets = sorted(int(c["query"].get("offset", ["0"])[0]) for c in http.calls)
    assert offsets == [0, 10, 20]  # search repeats cuts across releases


def test_a_brief_rate_limit_is_waited_out_and_retried(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", status=429, body=None, headers={"Retry-After": "2"})
    http.on("GET", "/v1/me", status=200, body={"id": "me", "display_name": "D"})
    waits = []
    client = SpotifyClient(_connected(tmp_path, http), http=http, sleep=waits.append)

    assert client.me()["id"] == "me"
    assert waits == [2]


def test_a_long_rate_limit_is_not_waited_out(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/me", status=429, body=None, headers={"Retry-After": "60"})
    waits = []
    client = SpotifyClient(_connected(tmp_path, http), http=http, sleep=waits.append)

    with pytest.raises(RateLimited) as err:
        client.me()
    assert err.value.retry_after == 60
    assert waits == []


def test_an_exhausted_quota_is_reported_as_such_and_not_retried(tmp_path):
    http = FakeHttp()
    http.on(
        "GET",
        "/v1/me",
        status=429,
        body={"error": {"status": 429, "reason": "QUOTA_EXCEEDED"}},
        headers={"Retry-After": "3"},
    )
    waits = []
    client = SpotifyClient(_connected(tmp_path, http), http=http, sleep=waits.append)

    with pytest.raises(RateLimited) as err:
        client.me()
    assert err.value.quota is True
    assert waits == []


def test_an_app_only_client_talks_to_the_proxy_without_a_user_token(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": [_track(1)]}})
    client = SpotifyClient(None, http=http, api_base="https://proxy.example/v1")

    client.search_tracks("bicep")

    call = http.calls[0]
    assert call["path"] == "/v1/search"
    assert "Authorization" not in call["headers"]
    assert call["headers"]["X-DJ-Agent-Client"].startswith("dj-agent-test/")
    # Cloudflare refuses Python's default user agent (error 1010): name the app.
    assert call["headers"]["User-Agent"].startswith("dj-agent-test/")


def test_spotifys_own_paging_links_are_sent_through_the_proxy(tmp_path):
    seen = []

    def http(method, url, headers, body):
        seen.append(url)
        if len(seen) == 1:
            return (
                200,
                {},
                {
                    **{"id": "r1", "name": "A", "artists": [], "images": []},
                    "tracks": {
                        "items": [],
                        "next": "https://api.spotify.com/v1/albums/r1/tracks?offset=50",
                    },
                },
            )
        return 200, {}, {"items": [], "next": None}

    client = SpotifyClient(None, http=http, api_base="https://proxy.example/v1")
    client.album_page("r1")

    assert seen[1] == "https://proxy.example/v1/albums/r1/tracks?offset=50"


def test_an_artist_page_loads_only_the_first_page_of_releases(tmp_path):
    http = FakeHttp()
    http.on("GET", "/v1/artists/a1", body={"id": "a1", "name": "Bicep", "images": []})
    http.on(
        "GET",
        "/v1/artists/a1/albums",
        body={"items": [_release(f"r{i}", f"R{i}") for i in range(10)], "total": 93},
    )
    client = SpotifyClient(_connected(tmp_path, http), http=http)

    page = client.artist_page("a1", groups="album,single")

    album_calls = [c for c in http.calls if c["path"].endswith("/albums")]
    assert len(album_calls) == 1
    assert (len(page["releases"]), page["total_releases"], page["more"]) == (10, 93, True)


def test_through_the_proxy_an_artist_page_is_one_bundled_request(tmp_path):
    seen = []
    bicep = [{"name": "BICEP", "id": "a1"}]

    def track(i, name):
        t = _track(i, name=name)
        t["artists"] = bicep
        return t

    bundle = {
        "artist": {"id": "a1", "name": "BICEP", "images": []},
        "releases": {"items": [_release("r1", "Isles")], "total": 1},
        "searches": [
            {"tracks": {"items": [track(1, "Glue"), track(2, "Apricots")]}},
            {"tracks": {"items": [track(3, "Glue")]}},  # the same cut again
            {"tracks": {"items": []}},
        ],
    }

    def http(method, url, headers, body):
        seen.append(url)
        return 200, {}, bundle

    client = SpotifyClient(None, http=http, api_base="https://proxy.example/v1")

    page = client.artist_page("a1", groups="album,single")
    popular = client.artist_tracks("a1", "BICEP", 20)

    assert seen == ["https://proxy.example/dj/artist/a1"]
    assert page["artist"]["name"] == "BICEP"
    assert [r["name"] for r in page["releases"]] == ["Isles"]
    assert [t["title"] for t in popular] == ["Glue", "Apricots"]
