""" "For you": the user's artists, from what's already in the app, and sets of
theirs they haven't seen yet.

Artists come from the library's filenames, the wishlist (weighted double: it's
what the user is after) and saved sets' tracklists; the user can pin or hide
artists. Suggestions are YouTube searches for an artist's full sets, keeping
titles that read like a set. YouTube search is expensive (100 of the shared
10,000 units a day), so each artist's answer is kept for a week and only a few
new artists are searched a day. 1001Tracklists is never searched here: its
terms forbid automated searching (the app links to it instead).
"""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.match import normalize

DEFAULT_PATH = Path(DEFAULT_CONFIG_PATH).parent / "for_you.json"
DAILY_SEARCHES = 3  # new artists looked up a day, per app
KEEP_FOR = 7 * 86_400  # an artist's suggestions are good for a week
WEIGHTS = {"library": 1, "wishlist": 2, "sets": 1}

# Acts whose name has an "&" in it (not two artists).
_ACTS = {
    normalize(n)
    for n in (
        "Above & Beyond",
        "Chase & Status",
        "Camo & Krooked",
        "Gabriel & Dresden",
        "Axwell & Ingrosso",
        "Dimitri Vegas & Like Mike",
        "Sunnery James & Ryan Marciano",
        "Simon & Garfunkel",
    )
}
_SPLIT = re.compile(r"\s*(?:,|&|\bx\b|\bvs\.?|\b(?:feat|ft)\.?)\s*", re.IGNORECASE)
_SET_WORDS = re.compile(
    r"(@|\b(set|mix|mixtape|live|boiler room|radio|b2b|full|festival|essential|"
    r"podcast|showcase|takeover)\b)",
    re.IGNORECASE,
)
_NOT_A_SET = re.compile(r"\b(official (music )?video|official audio|lyrics?|visualizer)\b", re.I)


def split_artists(credit: str) -> list[str]:
    """The artists in a credit ("A & B ft. C" → A, B, C); none for an ID."""
    credit = (credit or "").strip()
    if not credit or normalize(credit) in {"id", "unknown", "various artists"}:
        return []
    if normalize(credit) in _ACTS:
        return [credit]
    return [p for p in (s.strip() for s in _SPLIT.split(credit)) if p and normalize(p) != "id"]


def rank_artists(*, library: list[str], wishlist: list[str], sets: list[str]) -> list[dict]:
    """Artists by how much they show up: name (first spelling seen), score, and
    how many times each source had them."""
    found: dict[str, dict] = {}
    for source, credits in (("library", library), ("wishlist", wishlist), ("sets", sets)):
        for credit in credits:
            for name in split_artists(credit):
                key = normalize(name)
                a = found.setdefault(
                    key,
                    {"name": name, "score": 0, "from": {"library": 0, "wishlist": 0, "sets": 0}},
                )
                a["from"][source] += 1
                a["score"] += WEIGHTS[source]
    return sorted(found.values(), key=lambda a: (-a["score"], a["name"].lower()))


def looks_like_a_set(title: str) -> bool:
    return bool(_SET_WORDS.search(title or "")) and not _NOT_A_SET.search(title or "")


class ForYouStore:
    """Pinned/hidden artists, dismissed suggestions, and each artist's cached
    suggestions, in the app's own for_you.json."""

    def __init__(self, path: str | Path = DEFAULT_PATH, *, clock: Callable[[], float] = time.time):
        self._path = Path(path)
        self._clock = clock
        self._lock = threading.Lock()
        self._data = self._load()

    def _load(self) -> dict:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except (OSError, ValueError):
            pass
        return {}

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data), encoding="utf-8")
        tmp.replace(self._path)

    def _list(self, name: str) -> list:
        return self._data.setdefault(name, [])

    def preferences(self) -> dict:
        with self._lock:
            return {"pinned": list(self._list("pinned")), "hidden": list(self._list("hidden"))}

    def set_artist(self, name: str, action: str) -> None:
        """pin / unpin / hide / unhide an artist."""
        with self._lock:
            pinned, hidden = self._list("pinned"), self._list("hidden")
            key = normalize(name)
            pinned[:] = [p for p in pinned if normalize(p) != key]
            hidden[:] = [h for h in hidden if normalize(h) != key]
            if action == "pin":
                pinned.append(name)
            elif action == "hide":
                hidden.append(name)
            self._save()

    def dismiss(self, video_id: str) -> None:
        with self._lock:
            dismissed = self._list("dismissed")
            if video_id not in dismissed:
                dismissed.append(video_id)
                del dismissed[:-2000]
                self._save()

    def pick(self, ranked: list[dict], *, limit: int) -> list[dict]:
        """The artists to suggest for: pinned first, then the top ones, never
        hidden ones."""
        with self._lock:
            pinned = list(self._list("pinned"))
            hidden = {normalize(h) for h in self._list("hidden")}
        out = [{"name": p, "pinned": True} for p in pinned]
        seen = {normalize(p) for p in pinned} | hidden
        for a in ranked:
            if len(out) >= limit:
                break
            if normalize(a["name"]) not in seen:
                out.append({**a, "pinned": False})
                seen.add(normalize(a["name"]))
        return out[: max(limit, len(pinned))]

    def suggestions(
        self, artists: list[str], *, search: Callable[[str], list[dict]], exclude: set[str]
    ) -> dict:
        """Sets for each artist: cached for a week; new artists are searched
        only a few a day (`waiting`: artists still to look up)."""
        now = self._clock()
        day = int(now // 86_400)
        rows, waiting = [], 0
        with self._lock:
            cache = self._data.setdefault("cache", {})
            budget = self._data.setdefault("searches", {"day": day, "count": 0})
            if budget.get("day") != day:
                budget.update(day=day, count=0)
            dismissed = set(self._list("dismissed"))
            changed = False
            for name in artists:
                key = normalize(name)
                entry = cache.get(key)
                fresh = entry and now - entry.get("at", 0) < KEEP_FOR
                if not fresh and budget["count"] < DAILY_SEARCHES:
                    try:
                        found = search(f"{name} full set")
                    except Exception:
                        found = None  # busy or offline: keep what we had
                    budget["count"] += 1
                    changed = True
                    if found is not None:
                        entry = {
                            "at": now,
                            "items": [v for v in found if looks_like_a_set(v.get("title", ""))],
                        }
                        cache[key] = entry
                if not entry:
                    waiting += 1
                    continue
                sets = [
                    v
                    for v in entry["items"]
                    if v.get("id") not in exclude and v.get("id") not in dismissed
                ]
                rows.append({"artist": name, "sets": sets})
            if changed:
                self._save()
        return {"rows": rows, "waiting": waiting}
