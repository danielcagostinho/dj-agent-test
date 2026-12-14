"""Tests for the wishlist's Soulseek check (dj_agent.soulseek_watch): one wish
at a time, each at most once a day, a find recorded only for the same cut in
a good format, and the find kept for the notification."""

from __future__ import annotations

from dj_agent.soulseek_watch import FoundStore, SoulseekWatcher, matching_files

WANT = {"uri": "spotify:track:glue", "artist": "Bicep", "title": "Glue", "version": ""}


def _resp(*files, user="peer"):
    return [
        {"username": user, "files": [{"filename": f, "size": 1, "bitRate": b} for f, b in files]}
    ]


def test_only_the_same_cut_in_a_good_format_counts():
    found = matching_files(
        WANT,
        _resp(
            ("Music\\Bicep - Glue.flac", None),
            ("Music\\Bicep - Glue.mp3", 320),
            ("Music\\Bicep - Glue.mp3", 192),  # below 320
            ("Music\\Bicep - Glue (Four Tet Remix).flac", None),  # another cut
            ("Music\\Bicep - Apricots.flac", None),  # another song
            ("Music\\Bicep\\Bicep (2017)\\03 Glue.wav", None),  # artist in the folders
            ("Music\\Someone Else - Glue.flac", None),  # another artist's Glue
            ("Music\\Bicep - Glue (Extended Mix).flac", None),  # an extended cut: fine
        ),
    )
    assert sorted(f["name"] for f in found) == [
        "03 Glue.wav",
        "Bicep - Glue (Extended Mix).flac",
        "Bicep - Glue.flac",
        "Bicep - Glue.mp3",
    ]


class FakeClient:
    def __init__(self, responses):
        self.responses = responses
        self.searched = []
        self.deleted = []

    def start_search(self, want):
        self.searched.append(want["title"])
        return f"s{len(self.searched)}"

    def results(self, search_id):
        return self.responses

    def delete_search(self, search_id):
        self.deleted.append(search_id)


def _watcher(tmp_path, wishes, client, now, watch=True):
    store = FoundStore(tmp_path / "found.json")
    for w in wishes if watch else []:
        store.watch(w["uri"], True)
    return SoulseekWatcher(
        store,
        wishes=lambda: wishes,
        client=lambda: client,
        now=lambda: now[0],
    )


def test_a_find_is_recorded_and_the_search_cleared_from_slskd(tmp_path):
    client = FakeClient(_resp(("Bicep - Glue.flac", None)))
    w = _watcher(tmp_path, [WANT], client, [1000.0])

    assert w.tick() == "spotify:track:glue"

    found = w.store.get("spotify:track:glue")
    assert found["found_at"] == 1000.0
    assert found["count"] == 1
    assert found["best"] == "FLAC"
    assert client.deleted == ["s1"]


def test_each_wish_is_checked_at_most_once_a_day_oldest_first(tmp_path):
    other = {**WANT, "uri": "spotify:track:apricots", "title": "Apricots"}
    client = FakeClient([])
    now = [1000.0]
    w = _watcher(tmp_path, [WANT, other], client, now)

    w.tick()
    w.tick()
    assert w.tick() is None  # both checked today
    assert client.searched == ["Glue", "Apricots"]

    now[0] += 86_400
    w.tick()
    assert client.searched[-1] == "Glue"


def test_got_wishes_and_ids_are_not_searched(tmp_path):
    client = FakeClient([])
    wishes = [{**WANT, "got_at": 5}, {**WANT, "uri": "id:1", "kind": "id"}]
    w = _watcher(tmp_path, wishes, client, [1000.0])

    assert w.tick() is None
    assert client.searched == []


def test_a_find_keeps_its_first_date_and_survives_a_quiet_day(tmp_path):
    now = [1000.0]
    client = FakeClient(_resp(("Bicep - Glue.flac", None)))
    w = _watcher(tmp_path, [WANT], client, now)
    w.tick()
    now[0] += 86_400
    client.responses = []  # the peer is offline today

    w.tick()

    found = w.store.get("spotify:track:glue")
    assert found["found_at"] == 1000.0
    assert found["count"] == 0
    assert found["checked_at"] == 1000.0 + 86_400


def test_only_wishes_the_user_marked_are_searched(tmp_path):
    client = FakeClient([])
    w = _watcher(tmp_path, [WANT], client, [1000.0], watch=False)

    assert w.tick() is None
    w.store.watch(WANT["uri"], True)
    assert w.tick() == WANT["uri"]
    w.store.watch(WANT["uri"], False)
    assert w.store.get(WANT["uri"])["watched"] is False


def test_no_client_no_search(tmp_path):
    w = SoulseekWatcher(FoundStore(tmp_path / "f.json"), wishes=lambda: [WANT], client=lambda: None)
    assert w.tick() is None


def test_a_file_the_user_picked_for_a_wish_counts_as_it_from_then_on():
    from dj_agent.soulseek_watch import ranked_results

    want = {"artist": "Dixon, Trikk, Trixon", "title": "MAD NESS", "version": ""}
    responses = _resp(("Music\\Odd Name - Totally Different.flac", None))
    alias = {"artist": "Odd Name", "title": "Totally Different", "version": ""}

    assert ranked_results(want, responses)[0]["match"] is False
    assert ranked_results(want, responses, aliases=[alias])[0]["match"] is True
    assert len(matching_files(want, responses, aliases=[alias])) == 1


def test_picking_another_result_for_a_wish_is_remembered(tmp_path):
    store = FoundStore(tmp_path / "found.json")
    store.downloading(
        "spotify:track:x",
        "peer",
        "Music\\Odd Name - Totally Different.flac",
        1.0,
        picked_other=True,
    )
    assert store.aliases("spotify:track:x") == [
        {"artist": "Odd Name", "title": "Totally Different", "version": ""}
    ]
    store.downloading(
        "spotify:track:x",
        "peer",
        "Music\\Odd Name - Totally Different.flac",
        2.0,
        picked_other=True,
    )
    assert len(store.aliases("spotify:track:x")) == 1  # not twice


def test_other_results_are_audio_files_only():
    from dj_agent.soulseek_watch import ranked_results

    want = {"artist": "Bicep", "title": "Glue", "version": ""}
    responses = _resp(("x\\cover.jpg", None), ("x\\list.m3u", None), ("x\\Other - Song.flac", None))
    assert [r["name"] for r in ranked_results(want, responses)] == ["Other - Song.flac"]


def test_matches_seen_earlier_come_back_marked(tmp_path):
    store = FoundStore(tmp_path / "found.json")
    earlier = [
        {
            "username": "rubena",
            "filename": "x\\01. Bicep - Glue.flac",
            "name": "01. Bicep - Glue.flac",
            "match": True,
            "format": "flac",
            "size": 1,
        },
        {
            "username": "busy",
            "filename": "x\\Other.flac",
            "name": "Other.flac",
            "match": False,
            "format": "flac",
            "size": 1,
        },
    ]
    store.remember_results("spotify:track:glue", earlier, now=100.0)
    now = [
        {
            "username": "peer",
            "filename": "y\\Bicep - Glue.mp3",
            "name": "Bicep - Glue.mp3",
            "match": True,
            "format": "mp3",
            "size": 1,
        }
    ]

    merged = store.with_earlier("spotify:track:glue", now)

    assert [(r["username"], r.get("earlier")) for r in merged] == [
        ("peer", None),
        ("rubena", 100.0),
    ]


def test_a_wish_that_changes_uri_keeps_its_soulseek_state(tmp_path):
    store = FoundStore(tmp_path / "found.json")
    store.watch("manual:abc", True)

    store.rename("manual:abc", "deezer:track:1")

    assert store.watched("deezer:track:1")
    assert store.get("manual:abc") is None
    assert FoundStore(tmp_path / "found.json").watched("deezer:track:1")  # saved


def _peer(name, files, speed, free=True):
    return {
        "username": name,
        "hasFreeUploadSlot": free,
        "uploadSpeed": speed,
        "files": [{"filename": f, "size": 1, "bitRate": b} for f, b in files],
    }


GLUE = {"artist": "Bicep", "title": "Glue", "version": ""}
PEERS = [
    _peer("mp3", [("Music\\Bicep - Glue.mp3", 320)], 9_000_000),
    _peer("wav", [("Music\\Bicep - Glue.wav", None)], 5_000_000),
    _peer("flac", [("Music\\Bicep - Glue.flac", None)], 1_000_000),
]


def test_lossless_first_by_default_then_the_fastest():
    from dj_agent.soulseek_watch import ranked_results

    assert [r["username"] for r in ranked_results(GLUE, PEERS)] == ["wav", "flac", "mp3"]


def test_the_preferred_format_comes_first():
    from dj_agent.soulseek_watch import ranked_results

    names = lambda prefer: [r["username"] for r in ranked_results(GLUE, PEERS, prefer=prefer)]  # noqa: E731
    assert names("flac") == ["flac", "wav", "mp3"]
    assert names("mp3") == ["mp3", "wav", "flac"]
    assert names("aiff") == ["wav", "flac", "mp3"]  # none: lossless, fastest first


def test_searches_are_kept_an_hour_and_merged():
    from dj_agent.soulseek_watch import SearchCache, ranked_results

    cache = SearchCache()
    cache.put(GLUE, ranked_results(GLUE, PEERS[:1]), now=1000)
    cache.put(GLUE, ranked_results(GLUE, PEERS[1:]), now=1010)  # the longer search

    results, at = cache.get(GLUE, now=2000)
    assert at == 1010
    assert sorted(r["username"] for r in results) == ["flac", "mp3", "wav"]
    assert cache.get({**GLUE, "title": "Glue "}, now=2000)[1] == 1010  # same words
    assert cache.get(GLUE, now=1010 + 3601) == (None, None)


def test_extended_mixes_first_when_preferred():
    from dj_agent.soulseek_watch import ranked_results

    peers = [
        _peer("radio", [("Music\\Bicep - Glue.flac", None)], 9_000_000),
        _peer("ext", [("Music\\Bicep - Glue (Extended Mix).mp3", 320)], 1_000_000),
    ]
    assert [r["username"] for r in ranked_results(GLUE, peers)] == ["radio", "ext"]
    ranked = ranked_results(GLUE, peers, extended=True)
    assert [r["username"] for r in ranked] == ["ext", "radio"]


def test_the_api_returns_a_recent_search(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from api import soulseek_routes as sk
    from dj_agent.config import Config
    from dj_agent.soulseek_watch import SearchCache

    cfg = Config(features={"soulseek": True})
    monkeypatch.setattr(server, "load_config", lambda: cfg)
    monkeypatch.setattr(sk, "search_cache", SearchCache())

    class Client:
        def stop_search(self, sid):
            pass

        def results(self, sid, timeout=30.0):
            return PEERS

        def delete_search(self, sid):
            pass

    monkeypatch.setattr(sk, "_client", lambda: Client())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    assert client.get("/api/soulseek/cached", params=GLUE).json()["results"] is None
    client.post("/api/soulseek/search/s1/finish", json=GLUE)
    got = client.get("/api/soulseek/cached", params=GLUE).json()
    assert [r["username"] for r in got["results"]] == ["wav", "flac", "mp3"]

    # Changing the preferred format (Settings) re-ranks what's kept.
    cfg.preferred_format = "mp3"
    got = client.get("/api/soulseek/cached", params=GLUE).json()
    assert got["results"][0]["username"] == "mp3"
