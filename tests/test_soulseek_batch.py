"""Finding the best file for every track of a set at once."""

from __future__ import annotations

import threading

import pytest

from dj_agent import soulseek_batch
from dj_agent.soulseek_batch import Pacer, SetSearch, SetSearches
from dj_agent.soulseek_watch import FoundStore, SearchCache


@pytest.fixture(autouse=True)
def _no_spacing(monkeypatch):
    """Tests don't wait between searches unless they ask to."""
    monkeypatch.setattr(soulseek_batch, "PACER", Pacer(gap=0.0))


GLUE = {"artist": "Bicep", "title": "Glue", "version": ""}
APRICOTS = {"artist": "Bicep", "title": "Apricots", "version": ""}
NOWHERE = {"artist": "Nobody", "title": "Nothing Here", "version": ""}


def _peer(name, files, *, free=True, speed=1_000_000):
    return {
        "username": name,
        "hasFreeUploadSlot": free,
        "uploadSpeed": speed,
        "files": [{"filename": f, "size": 30_000_000, "bitRate": b} for f, b in files],
    }


class Client:
    """slskd with a few peers: every search finishes straight away."""

    def __init__(self, by_words: dict[str, list[dict]]):
        self.by_words = by_words
        self.searched: list[str] = []
        self.deleted: list[str] = []
        self._lock = threading.Lock()

    def start_search(self, want):
        from dj_agent.soulseek import search_text

        words = search_text(want)
        with self._lock:
            self.searched.append(words)
        return words

    def search_state(self, sid):
        return {"isComplete": True, "responseCount": len(self.by_words.get(sid, []))}

    def stop_search(self, sid):
        pass

    def results(self, sid, timeout=30.0):
        return self.by_words.get(sid, [])

    def delete_search(self, sid):
        self.deleted.append(sid)


PEERS = {
    "Bicep Glue": [
        _peer("slow", [("Bicep - Glue.mp3", 320)], free=False, speed=100),
        _peer("fast", [("Music\\Bicep - Glue.flac", None), ("Music\\Bicep - Lido.flac", None)]),
    ],
    "Bicep Apricots": [_peer("someone", [("Bicep - Apricots.mp3", 320)])],
    "Nobody Nothing Here": [_peer("other", [("Nobody - Something Else.flac", None)])],
}


def _run(tracks, client, tmp_path, **kw):
    job = SetSearch(
        tracks,
        client=lambda: client,
        ranking=lambda: {"prefer": "lossless", "extended": False},
        cache=kw.pop("cache", SearchCache()),
        found=FoundStore(tmp_path / "found.json"),
        sleep=lambda s: None,
        **kw,
    )
    job.run()
    return job.state()


def test_each_track_gets_its_best_file(tmp_path):
    client = Client(PEERS)
    state = _run([GLUE, APRICOTS, NOWHERE], client, tmp_path)

    assert state["done"] is True
    glue, apricots, nowhere = state["tracks"]
    assert glue["state"] == "done"
    assert (glue["best"]["username"], glue["best"]["name"]) == ("fast", "Bicep - Glue.flac")
    assert glue["count"] == 2  # the FLAC and the MP3 are the track; Lido isn't
    assert apricots["best"]["name"] == "Bicep - Apricots.mp3"
    # Something answered, but not this track: no pick.
    assert nowhere["state"] == "done" and nowhere["best"] is None and nowhere["count"] == 0
    # Every search is removed from slskd afterwards.
    assert sorted(client.deleted) == sorted(client.searched)


def test_the_same_track_twice_is_searched_once(tmp_path):
    client = Client(PEERS)
    state = _run([GLUE, dict(GLUE)], client, tmp_path)
    assert client.searched == ["Bicep Glue"]  # slskd refuses the same words twice at once
    assert [t["best"]["name"] for t in state["tracks"]] == ["Bicep - Glue.flac"] * 2


def test_a_search_from_the_last_hour_is_used_again(tmp_path):
    cache = SearchCache()
    client = Client(PEERS)
    _run([GLUE], client, tmp_path, cache=cache)
    again = Client(PEERS)
    state = _run([GLUE], again, tmp_path, cache=cache)
    assert again.searched == []
    assert state["tracks"][0]["best"]["name"] == "Bicep - Glue.flac"


def test_results_are_kept_for_choosing_another(tmp_path):
    """The window's "Change" opens the one-track search, which shows the kept
    results without searching again."""
    cache = SearchCache()
    _run([GLUE], Client(PEERS), tmp_path, cache=cache)
    import time

    results, _ = cache.get(GLUE, time.time())
    assert {r["name"] for r in results} == {
        "Bicep - Glue.mp3",
        "Bicep - Glue.flac",
        "Bicep - Lido.flac",
    }


def test_a_search_that_fails_marks_only_that_track(tmp_path):
    class Broken(Client):
        def start_search(self, want):
            if want["title"] == "Apricots":
                raise RuntimeError("slskd said no")
            return super().start_search(want)

    state = _run([GLUE, APRICOTS], Broken(PEERS), tmp_path)
    assert state["tracks"][0]["state"] == "done"
    assert state["tracks"][1]["state"] == "failed"
    assert state["done"] is True


def test_soulseek_not_running_fails_the_rest(tmp_path):
    job = SetSearch(
        [GLUE, APRICOTS],
        client=lambda: None,
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=lambda s: None,
    )
    job.run()
    assert [t["state"] for t in job.state()["tracks"]] == ["failed", "failed"]


def test_a_cancelled_search_stops_before_the_next_track(tmp_path):
    client = Client(PEERS)
    job = SetSearch(
        [GLUE, APRICOTS, NOWHERE],
        client=lambda: client,
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=lambda s: None,
        workers=1,
    )
    job.cancel()
    job.run()
    assert client.searched == []
    assert job.state()["done"] is True
    assert {t["state"] for t in job.state()["tracks"]} == {"cancelled"}


def test_a_slow_search_is_stopped_after_a_few_seconds(tmp_path):
    clock = {"t": 0.0}

    stopped: list[str] = []

    class Slow(Client):
        def search_state(self, sid):
            return {"isComplete": False, "responseCount": 3}

        def stop_search(self, sid):
            stopped.append(sid)

    client = Slow(PEERS)

    def sleep(s):
        clock["t"] += s

    job = SetSearch(
        [GLUE],
        client=lambda: client,
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=sleep,
        clock=lambda: clock["t"],
    )
    job.run()
    assert stopped == ["Bicep Glue"]
    assert 8.0 <= clock["t"] <= 9.0
    assert job.state()["tracks"][0]["best"]["name"] == "Bicep - Glue.flac"


def test_a_wishs_other_names_count(tmp_path):
    found = FoundStore(tmp_path / "found.json")
    found.downloading(
        "wish:1", "x", "Bicep - Glue (Live).flac", 0.0, picked_other=True
    )  # learnt: "Glue (Live)" is this wish
    client = Client({"Bicep Glue": [_peer("x", [("Bicep - Glue (Live).flac", None)])]})
    job = SetSearch(
        [{**GLUE, "uri": "wish:1"}],
        client=lambda: client,
        ranking=lambda: {},
        cache=SearchCache(),
        found=found,
        sleep=lambda s: None,
    )
    job.run()
    assert job.state()["tracks"][0]["best"]["name"] == "Bicep - Glue (Live).flac"


def test_searches_are_kept_by_id_a_few_at_a_time():
    made = []

    class Job:
        def __init__(self, n):
            self.n = n
            made.append(self)

        def start(self):
            pass

        def cancel(self):
            self.cancelled = True

    jobs = SetSearches(keep=2)
    a = jobs.add(Job(1))
    b = jobs.add(Job(2))
    c = jobs.add(Job(3))
    assert jobs.get(a) is None and getattr(made[0], "cancelled", False)
    assert jobs.get(b).n == 2 and jobs.get(c).n == 3
    assert jobs.cancel(c) is True and made[2].cancelled
    assert jobs.cancel("nope") is False


def test_the_window_starts_and_reads_a_set_search(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server
    from api import soulseek_routes as sk
    from dj_agent import soulseek_batch
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(sk, "_watch_client", lambda: Client(PEERS))
    monkeypatch.setattr(sk, "search_cache", SearchCache())
    monkeypatch.setattr(soulseek_batch.SetSearch, "start", soulseek_batch.SetSearch.run)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    job = client.post("/api/soulseek/set-search", json={"tracks": [GLUE, NOWHERE]}).json()["id"]
    state = client.get(f"/api/soulseek/set-search/{job}").json()
    assert state["done"] is True
    assert state["tracks"][0]["best"]["name"] == "Bicep - Glue.flac"
    assert state["tracks"][1]["best"] is None
    assert client.delete(f"/api/soulseek/set-search/{job}").status_code == 204
    assert client.get("/api/soulseek/set-search/nope").status_code == 404


def test_set_search_needs_soulseek_on(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config())
    client = TestClient(server.api, base_url="http://127.0.0.1")
    assert client.post("/api/soulseek/set-search", json={"tracks": [GLUE]}).status_code == 404


def test_soulseek_saying_too_many_searches_waits_and_tries_again(tmp_path):
    import urllib.error

    waits: list[float] = []

    class Busy(Client):
        refusals = 0

        def start_search(self, want):
            if Busy.refusals < 3:
                Busy.refusals += 1
                raise urllib.error.HTTPError("u", 429, "Too Many Requests", {}, None)
            return super().start_search(want)

    job = SetSearch(
        [GLUE],
        client=lambda: Busy(PEERS),
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=waits.append,
    )
    job.run()
    assert job.state()["tracks"][0]["best"]["name"] == "Bicep - Glue.flac"
    assert len(waits) >= 3 and all(w > 0 for w in waits)


def test_an_acapella_nobody_has_falls_back_to_the_original(tmp_path):
    acapella = {"artist": "Bicep", "title": "Glue", "version": "Acapella", "uri": None}
    client = Client(PEERS)  # only the original is out there
    (glue,) = _run([acapella], client, tmp_path)["tracks"]
    assert client.searched == ["Bicep Glue Acapella", "Bicep Glue"]
    assert glue["best"]["name"] == "Bicep - Glue.flac"
    assert glue["instead"] == "original"


def test_an_acapella_that_is_found_is_kept(tmp_path):
    acapella = {"artist": "Bicep", "title": "Glue", "version": "Acapella", "uri": None}
    peers = {
        **PEERS,
        "Bicep Glue Acapella": [_peer("vox", [("Bicep - Glue (Acapella).wav", None)])],
    }
    client = Client(peers)
    (glue,) = _run([acapella], client, tmp_path)["tracks"]
    assert client.searched == ["Bicep Glue Acapella"]
    assert glue["best"]["name"] == "Bicep - Glue (Acapella).wav"
    assert "instead" not in glue


class FakeTime:
    """A clock that moves only when something sleeps."""

    def __init__(self):
        self.t = 0.0
        self.slept: list[float] = []
        self._lock = threading.Lock()

    def clock(self):
        return self.t

    def sleep(self, s):
        with self._lock:
            self.slept.append(s)
            self.t += s


def test_searches_are_spaced_out_so_soulseek_doesnt_cut_the_account_off(tmp_path):
    """Soulseek's server disconnects an account that searches too fast (about
    140 searches in 9 minutes did, Dec 2026): at most one every GAP seconds,
    across every Download set search."""
    fake = FakeTime()
    pacer = Pacer(gap=6.0)
    tracks = [{"artist": "Bicep", "title": f"Track {i}", "version": ""} for i in range(5)]
    job = SetSearch(
        tracks,
        client=lambda: Client({}),
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=fake.sleep,
        clock=fake.clock,
        pacer=pacer,
    )
    job.run()
    assert job.state()["done"] is True
    # Five searches over at least 4 gaps.
    assert fake.t >= 4 * 6.0


class Offline(Client):
    """slskd that's lost the Soulseek server for its first `checks` asks."""

    def __init__(self, by_words, checks):
        super().__init__(by_words)
        self.checks = checks

    def server(self):
        self.checks -= 1
        return {"isConnected": True, "isLoggedIn": self.checks < 0}


def test_a_search_waits_while_soulseek_is_logged_out(tmp_path):
    fake = FakeTime()
    client = Offline(PEERS, checks=3)
    seen = []
    job = SetSearch(
        [GLUE],
        client=lambda: client,
        ranking=lambda: {"prefer": "lossless", "extended": False},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=lambda s: (seen.append(job.state()["paused"]), fake.sleep(s)),
        clock=fake.clock,
        pacer=Pacer(gap=0.0),
    )
    job.run()
    state = job.state()
    assert True in seen  # said so while it waited
    assert state["paused"] is False
    assert state["tracks"][0]["best"]["name"] == "Bicep - Glue.flac"


def test_a_search_gives_up_if_soulseek_stays_logged_out(tmp_path):
    from dj_agent.soulseek_batch import OFFLINE_LIMIT

    fake = FakeTime()
    client = Offline(PEERS, checks=10_000)
    job = SetSearch(
        [GLUE, APRICOTS],
        client=lambda: client,
        ranking=lambda: {},
        cache=SearchCache(),
        found=FoundStore(tmp_path / "found.json"),
        sleep=fake.sleep,
        clock=fake.clock,
        pacer=Pacer(gap=0.0),
        workers=1,
    )
    job.run()
    tracks = job.state()["tracks"]
    assert [t["state"] for t in tracks] == ["failed", "failed"]
    assert "disconnected" in tracks[0]["error"]
    assert client.searched == []
    assert fake.t < 2 * OFFLINE_LIMIT + 120  # the rest fail at once, not one wait each


def test_an_acapella_falls_back_only_to_an_original_you_dont_have(tmp_path):
    """Download set fetched originals the library already had (Dec 2026)."""
    acapella = {"artist": "Bicep", "title": "Glue", "version": "Acapella", "uri": None}
    client = Client(PEERS)
    asked = []

    def have(track):
        asked.append(track)
        return True

    (glue,) = _run([acapella], client, tmp_path, have=have)["tracks"]
    assert client.searched == ["Bicep Glue Acapella"]  # the original isn't searched
    assert glue["best"] is None
    assert glue["have_original"] is True
    assert asked[0]["title"] == "Glue" and not asked[0]["version"]
