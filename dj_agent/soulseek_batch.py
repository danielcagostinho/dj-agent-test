"""Finding the best file for every track of a set at once (feature flag
"soulseek").

The window's "Download set" asks for a set's missing tracks; this searches
Soulseek for each, two at a time in the background, and keeps the best match
by the user's ranking (`rank_results`: the track, the preferred format, a free
slot, the faster peer). Each search is stopped after a few seconds, as the
one-track search's quick results are, and removed from slskd. A track searched
in the last hour uses those results (`SearchCache`), and every search's results
go into that cache, so choosing another file for a track (the one-track
search) shows them without searching again. Nothing is downloaded here: the
window downloads the files the user keeps ticked.

Soulseek's server cuts off an account that searches too fast (about 140
searches in 9 minutes did, Dec 2026: "Remote connection closed", then logins
that time out for a while). So searches start at most one every GAP seconds
across every Download set search (`PACER`), and while slskd isn't logged in a
job waits (`paused`), up to OFFLINE_LIMIT, rather than failing every track.
"""

from __future__ import annotations

import contextlib
import threading
import time
import urllib.error
import uuid
from collections import OrderedDict
from collections.abc import Callable

from dj_agent.soulseek import drop_blocked, search_text, without_acapella
from dj_agent.soulseek_watch import FoundStore, SearchCache, rank_results, ranked_results

WORKERS = 2  # searches at once
QUICK = 8.0  # seconds a search runs before it's stopped
PLENTY = 40  # answers after which it's stopped sooner (after EARLIEST)
EARLIEST = 3.0
POLL = 0.5
KEEP_RESULTS = 200
# slskd refuses searches that come too fast ("429 Too Many Requests"): wait
# and ask again, longer each time, for up to about a minute.
BUSY_WAITS = (2.0, 3.0, 5.0, 8.0, 12.0, 15.0, 15.0)
GAP = 6.0  # seconds between search starts: 10 a minute at most
RECHECK = 10.0  # seconds between looks while Soulseek is logged out
OFFLINE_LIMIT = 15 * 60.0  # then the rest fail: "Soulseek is disconnected"
OFFLINE = "Soulseek is disconnected: try again once it's back"


class Pacer:
    """Spaces out search starts, for every job sharing it."""

    def __init__(self, gap: float = GAP):
        self.gap = gap
        self._next = None
        self._lock = threading.Lock()

    def wait(self, clock: Callable[[], float], sleep: Callable[[float], None]) -> None:
        with self._lock:
            now = clock()
            at = now if self._next is None else max(now, self._next)
            self._next = at + self.gap
        if at > now:
            sleep(at - now)


PACER = Pacer()


class SetSearch:
    """One "Download set" search: per track, waiting → searching → done
    (`best`: the file to get, or None; `count`: files that are the track) or
    failed / cancelled."""

    def __init__(
        self,
        tracks: list[dict],
        *,
        client: Callable[[], object | None],
        ranking: Callable[[], dict],
        cache: SearchCache,
        found: FoundStore,
        blocked: Callable[[], set[str]] = set,
        workers: int = WORKERS,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], float] = time.time,
        pacer: Pacer | None = None,
        have: Callable[[dict], bool] = lambda track: False,
    ):
        self.tracks = [
            {k: (t.get(k) or "") for k in ("artist", "title", "version", "uri")} for t in tracks
        ]
        self._client = client
        self._ranking = ranking
        self._cache = cache
        self._found = found
        self._blocked = blocked
        self._workers = max(1, workers)
        self._sleep = sleep
        self._clock = clock
        self._now = now
        self._have = have  # in the library or Staging already
        self._pacer = pacer or PACER  # shared by every job
        self._paused = False
        self._offline = False  # gave up waiting: the rest fail at once
        self._lock = threading.Lock()
        self._cancelled = threading.Event()
        self._states: list[dict] = [{"state": "waiting"} for _ in self.tracks]
        self._done = False
        # Tracks with the same search words are searched once (slskd refuses
        # a second search for the same words while one runs).
        groups: OrderedDict[str, list[int]] = OrderedDict()
        for i, t in enumerate(self.tracks):
            groups.setdefault(search_text(t).lower(), []).append(i)
        self._queue = list(groups.values())

    def start(self) -> None:
        threading.Thread(target=self.run, daemon=True).start()

    def cancel(self) -> None:
        self._cancelled.set()

    def state(self) -> dict:
        with self._lock:
            return {
                "done": self._done,
                # Waiting for Soulseek to log in again.
                "paused": self._paused,
                "tracks": [dict(s) for s in self._states],
            }

    def run(self) -> None:
        threads = [threading.Thread(target=self._work) for _ in range(self._workers)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        with self._lock:
            self._done = True

    def _take(self) -> list[int] | None:
        with self._lock:
            return self._queue.pop(0) if self._queue else None

    def _set(self, group: list[int], **state) -> None:
        with self._lock:
            for i in group:
                self._states[i] = dict(state)

    def _work(self) -> None:
        while (group := self._take()) is not None:
            if self._cancelled.is_set():
                self._set(group, state="cancelled")
                continue
            self._set(group, state="searching")
            try:
                results = self._results(self.tracks[group[0]])
            except Exception as exc:
                self._set(group, state="failed", error=str(exc)[:200] or type(exc).__name__)
                continue
            want = self.tracks[group[0]]
            instead = {}
            # Nobody has the acapella: its original instead, said so.
            original = without_acapella(want)
            if original and not any(r.get("match") for r in results) and self._owned(original):
                # Nobody has it, and you have the original: nothing to get.
                for i in group:
                    self._set([i], state="done", best=None, count=0, have_original=True)
                continue
            if original and not any(r.get("match") for r in results):
                with contextlib.suppress(Exception):
                    found = self._results(original)
                    if any(r.get("match") for r in found):
                        results, instead = found, {"instead": "original"}
            for i in group:
                self._set([i], state="done", **self._best(self.tracks[i], results), **instead)

    def _owned(self, track: dict) -> bool:
        try:
            return bool(self._have(track))
        except Exception:
            return False

    def _results(self, want: dict) -> list[dict]:
        """This track's ranked results: the last hour's, else a quick search."""
        ranking = self._ranking() or {}
        kept, _ = self._cache.get(want, self._now())
        if kept is not None:
            return rank_results(drop_blocked(kept, self._blocked()), **ranking)
        client = self._client()
        if client is None:
            raise RuntimeError("Soulseek isn't running")
        words = {k: want[k] for k in ("artist", "title", "version")}
        self._wait_online(client)
        self._pacer.wait(self._clock, self._sleep)
        search_id = self._start(client, words)
        try:
            started = self._clock()
            while not self._cancelled.is_set():
                s = client.search_state(search_id)
                waited = self._clock() - started
                if (
                    s.get("isComplete")
                    or waited >= QUICK
                    or (waited >= EARLIEST and (s.get("responseCount") or 0) >= PLENTY)
                ):
                    break
                self._sleep(POLL)
            client.stop_search(search_id)
            responses = client.results(search_id, timeout=6.0)
        finally:
            with contextlib.suppress(Exception):  # else slskd keeps it: harmless
                client.delete_search(search_id)
        responses = drop_blocked(responses, self._blocked())
        aliases = self._found.aliases(want["uri"]) if want["uri"] else []
        results = ranked_results(words, responses, aliases, **ranking)[:KEEP_RESULTS]
        self._cache.put(words, results, self._now())
        if want["uri"]:
            self._found.remember_results(want["uri"], results, self._now())
        return results

    def _wait_online(self, client) -> None:
        """Wait while slskd is connected but not logged in to Soulseek (it
        reconnects by itself), up to OFFLINE_LIMIT; then give up."""
        if self._offline:
            raise RuntimeError(OFFLINE)
        check = getattr(client, "server", None)
        if check is None:
            return
        started = self._clock()
        while not self._cancelled.is_set():
            try:
                online = bool(check().get("isLoggedIn"))
            except Exception:  # slskd itself not answering: let the search say
                online = True
            if online:
                with self._lock:
                    self._paused = False
                return
            if self._clock() - started >= OFFLINE_LIMIT:
                with self._lock:
                    self._paused = False
                    self._offline = True
                raise RuntimeError(OFFLINE)
            with self._lock:
                self._paused = True
            self._sleep(RECHECK)

    def _start(self, client, words: dict) -> str:
        """Start a search, waiting while slskd says there are too many."""
        for wait in BUSY_WAITS:
            try:
                return client.start_search(words)
            except urllib.error.HTTPError as exc:
                if exc.code != 429 or self._cancelled.is_set():
                    raise
            self._sleep(wait)
        return client.start_search(words)

    @staticmethod
    def _best(want: dict, results: list[dict]) -> dict:
        matches = [r for r in results if r.get("match")]
        return {"best": matches[0] if matches else None, "count": len(matches)}


class SetSearches:
    """The running and recent "Download set" searches, by id (the oldest are
    dropped, and stopped, past `keep`)."""

    def __init__(self, keep: int = 4):
        self._keep = keep
        self._lock = threading.Lock()
        self._jobs: OrderedDict[str, object] = OrderedDict()

    def add(self, job) -> str:
        job_id = uuid.uuid4().hex
        with self._lock:
            self._jobs[job_id] = job
            while len(self._jobs) > self._keep:
                _, old = self._jobs.popitem(last=False)
                old.cancel()
        job.start()
        return job_id

    def get(self, job_id: str):
        with self._lock:
            return self._jobs.get(job_id)

    def cancel(self, job_id: str) -> bool:
        job = self.get(job_id)
        if job is None:
            return False
        job.cancel()
        return True
