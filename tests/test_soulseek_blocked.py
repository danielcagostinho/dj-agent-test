"""Soulseek users the user has blocked: their files are never offered."""

from __future__ import annotations

from dj_agent.soulseek import blocked_users, drop_blocked, set_blocked
from dj_agent.soulseek_batch import SetSearch
from dj_agent.soulseek_watch import FoundStore, SearchCache, SoulseekWatcher

GLUE = {"artist": "Bicep", "title": "Glue", "version": ""}


def _peer(name, filename="Bicep - Glue.flac"):
    return {"username": name, "files": [{"filename": filename, "size": 1, "bitRate": None}]}


def test_blocking_and_unblocking_is_kept(tmp_path):
    path = tmp_path / "slskd.json"
    assert blocked_users(path) == set()
    set_blocked("musicmasterdjpool", True, path=path)
    set_blocked("MusicMasterDJPool", True, path=path)  # the same user
    set_blocked("other", True, path=path)
    assert blocked_users(path) == {"musicmasterdjpool", "other"}
    set_blocked("MUSICMASTERDJPOOL", False, path=path)
    assert blocked_users(path) == {"other"}
    assert oct(path.stat().st_mode & 0o777) == "0o600"  # the file holds the password


def test_blocking_keeps_the_other_settings(tmp_path):
    from dj_agent.soulseek import load_settings, save_settings

    path = tmp_path / "slskd.json"
    save_settings("me", "pw", path=path)
    set_blocked("bad", True, path=path)
    assert load_settings(path)["username"] == "me"
    save_settings("me", "pw2", path=path)
    assert blocked_users(path) == {"bad"}


def test_blocked_users_are_left_out_of_responses():
    responses = [_peer("good"), _peer("MusicMasterDJPool")]
    assert [r["username"] for r in drop_blocked(responses, {"musicmasterdjpool"})] == ["good"]
    assert drop_blocked(responses, set()) == responses


def test_the_daily_check_ignores_blocked_users(tmp_path):
    class Client:
        def start_search(self, want):
            return "s1"

        def results(self, sid):
            return [_peer("musicmasterdjpool")]

        def delete_search(self, sid):
            pass

    store = FoundStore(tmp_path / "found.json")
    store.watch("wish:1", True)
    w = SoulseekWatcher(
        store,
        wishes=lambda: [{**GLUE, "uri": "wish:1"}],
        client=lambda: Client(),
        blocked=lambda: {"musicmasterdjpool"},
    )
    w.tick()
    assert store.get("wish:1")["count"] == 0
    assert "found_at" not in store.get("wish:1")


def test_download_set_never_picks_a_blocked_user(tmp_path):
    class Client:
        def start_search(self, want):
            return "s1"

        def search_state(self, sid):
            return {"isComplete": True}

        def stop_search(self, sid):
            pass

        def results(self, sid, timeout=30.0):
            return [
                {**_peer("musicmasterdjpool"), "uploadSpeed": 9_000_000},
                {**_peer("slower", "Bicep - Glue.wav"), "uploadSpeed": 10},
            ]

        def delete_search(self, sid):
            pass

    cache = SearchCache()
    job = SetSearch(
        [GLUE],
        client=lambda: Client(),
        ranking=lambda: {},
        cache=cache,
        found=FoundStore(tmp_path / "found.json"),
        blocked=lambda: {"musicmasterdjpool"},
        sleep=lambda s: None,
    )
    job.run()
    assert job.state()["tracks"][0]["best"]["username"] == "slower"

    # Blocked after a search was kept: its results from them aren't used either.
    import time

    cache.put(GLUE, [{**cache.get(GLUE, time.time())[0][0], "username": "later"}], time.time())
    job = SetSearch(
        [GLUE],
        client=lambda: None,
        ranking=lambda: {},
        cache=cache,
        found=FoundStore(tmp_path / "found.json"),
        blocked=lambda: {"later"},
        sleep=lambda s: None,
    )
    job.run()
    assert job.state()["tracks"][0]["best"]["username"] == "slower"


def test_the_api_blocks_users_and_hides_their_files(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from api import soulseek_routes as sk
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    monkeypatch.setattr(sk, "search_cache", SearchCache())

    class Client:
        def stop_search(self, sid):
            pass

        def results(self, sid, timeout=30.0):
            return [_peer("good"), _peer("musicmasterdjpool")]

        def delete_search(self, sid):
            pass

    monkeypatch.setattr(sk, "_client", lambda: Client())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.post("/api/soulseek/search/s1/finish", json=GLUE).json()["results"]
    assert {r["username"] for r in res} == {"good", "musicmasterdjpool"}

    got = client.put(
        "/api/soulseek/blocked", json={"username": "musicmasterdjpool", "blocked": True}
    )
    assert got.status_code == 200 and got.json() == {"blocked": ["musicmasterdjpool"]}

    # The kept search, and a new one, leave them out.
    cached = client.get("/api/soulseek/cached", params=GLUE).json()["results"]
    assert [r["username"] for r in cached] == ["good"]
    res = client.post("/api/soulseek/search/s2/finish", json=GLUE).json()["results"]
    assert [r["username"] for r in res] == ["good"]

    got = client.put(
        "/api/soulseek/blocked", json={"username": "musicmasterdjpool", "blocked": False}
    )
    assert got.json() == {"blocked": []}
    assert (
        client.put("/api/soulseek/blocked", json={"username": " ", "blocked": True}).status_code
        == 400
    )
