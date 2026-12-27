"""The wishlist: tracks the user wants and doesn't have yet.

Added from the catalogue (Deezer). Kept in the app's own
wishlist.json, newest first. A wish is a specific cut: the same artist, title
and version is one wish even if the catalogue has it under several IDs (single,
album, compilation); a different version is a different wish.

Arrivals: `check` looks for each wish in the staging and library folders (by
filename, strict versions, as `dj_agent.match`). A match becomes the wish's
`arrival`, for the user to review: `confirm` marks the wish got (`got_at`),
`reject` stops that file matching it again.

IDs: unidentified tracks from a pasted tracklist (`kind: "id"`) are kept with
the tracklist's link and their place in the set, so the user can go back and
see if they've been identified. They have no catalogue track and never match.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.match import LibraryIndex, _version, normalize, same_artists

DEFAULT_WISHLIST_PATH = Path(DEFAULT_CONFIG_PATH).parent / "wishlist.json"

# What a wish keeps from a catalogue track ("owned" is a library fact, not stored).
_FIELDS = ("uri", "id", "artist", "artists", "title", "version", "album", "image", "url")


def _identity(item: dict) -> tuple[str, str, str]:
    artists = item.get("artists") or [item.get("artist") or ""]
    return (normalize(artists[0]), normalize(item.get("title")), _version(item.get("version")))


def _artist_credit(item: dict) -> str:
    return ", ".join(item.get("artists") or []) or item.get("artist") or ""


def _same_song(a: dict, b: dict) -> bool:
    """The same cut (title and version) with a credited artist in common: a
    wish added as written ("Max Styler & Kuuda & Joseph Capriati") is the same
    as a catalogue track credited to "Max Styler"."""
    return (
        normalize(a.get("title")) == normalize(b.get("title"))
        and _version(a.get("version")) == _version(b.get("version"))
        and same_artists(_artist_credit(a), _artist_credit(b))
    )


def _is_id(item: dict) -> bool:
    return item.get("kind") == "id"


def _id_uri(source: dict, line: dict) -> str:
    """A stable key for an ID: its tracklist and place in the set."""
    key = f"{source.get('tracklist_url')}|{line.get('n')}|{line.get('line')}"
    return "id:" + hashlib.sha1(key.encode(), usedforsecurity=False).hexdigest()[:16]


def _merge_duplicates(items: list[dict]) -> bool:
    """Collapse wishes for the same song (title and version, a shared credited
    artist): e.g. one added as written and one from the catalogue, saved before
    duplicates were caught across credits. Keeps the catalogue one (its cover and
    link) with the earliest date and any review already given. In place;
    returns whether anything merged."""
    from dj_agent.match import same_artists

    rank = {None: 0, "remix": 1, "manual": 2}
    merged = False
    i = 0
    while i < len(items):
        a = items[i]
        if _is_id(a):
            i += 1
            continue
        same = [
            b
            for b in items[i + 1 :]
            if not _is_id(b)
            and normalize(b.get("title")) == normalize(a.get("title"))
            and _version(b.get("version")) == _version(a.get("version"))
            and same_artists(a.get("artist") or "", b.get("artist") or "")
        ]
        if not same:
            i += 1
            continue
        group = [a, *same]
        keep = dict(min(group, key=lambda x: (rank.get(x.get("kind"), 3), x.get("added_at", 0))))
        keep["added_at"] = min(x.get("added_at", 0) for x in group)
        got = [x["got_at"] for x in group if x.get("got_at")]
        if got:
            keep["got_at"] = min(got)
        keep["rejected"] = sorted({p for x in group for p in x.get("rejected") or []})
        if not keep["rejected"]:
            keep.pop("rejected")
        if not keep.get("arrival"):
            keep.pop("arrival", None)
            arrival = next((x["arrival"] for x in group if x.get("arrival")), None)
            if arrival:
                keep["arrival"] = arrival
        items[i] = keep
        for b in same:
            items.remove(b)
        merged = True
    return merged


class WishlistStore:
    def __init__(self, path: str | Path = DEFAULT_WISHLIST_PATH):
        self._path = Path(path)
        self._lock = threading.Lock()
        self._items = self._load()
        if _merge_duplicates(self._items):
            self._save()

    def _load(self) -> list[dict]:
        try:
            items = json.loads(self._path.read_text(encoding="utf-8"))["items"]
            return [i for i in items if isinstance(i, dict) and i.get("uri")]
        except (OSError, ValueError, KeyError, TypeError):
            return []

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"items": self._items}), encoding="utf-8")
        tmp.replace(self._path)

    def all(self) -> list[dict]:
        with self._lock:
            return sorted(self._items, key=lambda i: i.get("added_at", 0), reverse=True)

    def add(self, track: dict, *, source: dict | None = None, now: float | None = None):
        """Add a catalogue track. Returns (the wish, whether it was new)."""
        with self._lock:
            ident = _identity(track)
            for item in self._items:
                if item["uri"] == track.get("uri") or (
                    not _is_id(item) and _identity(item) == ident
                ):
                    return item, False
            item = {k: track.get(k) for k in _FIELDS}
            item["added_at"] = time.time() if now is None else now
            item["source"] = source or {}
            self._items.append(item)
            self._save()
            return item, True

    def find(self, track: dict) -> dict | None:
        """The wish for this track (same ID, or the same cut), if any."""
        with self._lock:
            return next(
                (
                    dict(i)
                    for i in self._items
                    if i["uri"] == track.get("uri") or (not _is_id(i) and _same_song(i, track))
                ),
                None,
            )

    def add_manual(self, line: dict, *, source: dict | None = None) -> dict:
        """Wish for one track as written (`add_unmatched`), returning its wish
        (the existing one if that cut is already wished for)."""
        self.add_unmatched([line], source=source)
        found = self.find(line)
        if found is None:  # e.g. no artist or title to go on
            raise ValueError("a wish needs an artist and a title")
        return found

    def wished(self, track: dict) -> bool:
        """Is this track (same ID or same cut) already on the wishlist?"""
        with self._lock:
            return any(
                i["uri"] == track.get("uri") or (not _is_id(i) and _same_song(i, track))
                for i in self._items
            )

    def add_many(
        self, tracks: list[dict], *, source: dict | None = None, now: float | None = None
    ) -> int:
        """Add several catalogue tracks (e.g. picks from a pasted tracklist) in one
        save. Returns how many were new."""
        stamp = time.time() if now is None else now
        with self._lock:
            known = {i["uri"] for i in self._items} | {
                _identity(i) for i in self._items if not _is_id(i)
            }
            added = 0
            for n, track in enumerate(tracks):
                if (
                    track.get("uri") in known
                    or _identity(track) in known
                    or any(not _is_id(i) and _same_song(i, track) for i in self._items)
                ):
                    continue
                item = {k: track.get(k) for k in _FIELDS}
                # Newest first, but the tracklist's own order within the batch.
                item["added_at"] = stamp - n * 1e-3
                item["source"] = source or {}
                self._items.append(item)
                known |= {item["uri"], _identity(item)}
                added += 1
            if added:
                self._save()
            return added

    def add_remixes(
        self, remixes: list[dict], *, source: dict | None = None, now: float | None = None
    ) -> int:
        """Wish for remixes the catalogue only has the original of: each is the
        original's catalogue details (artists, artwork, album, link) with the
        remix's version, `kind: "remix"`. The original itself isn't wished for;
        the remix is what's matched when its file turns up."""
        stamp = time.time() if now is None else now
        with self._lock:
            known = {_identity(i) for i in self._items if not _is_id(i)}
            added = 0
            for n, r in enumerate(remixes):
                original = r.get("track") or {}
                item = {k: original.get(k) for k in _FIELDS}
                item.update(
                    kind="remix",
                    version=(r.get("version") or "").strip(),
                    original_uri=original.get("uri"),
                    added_at=stamp - n * 1e-3,
                    source=source or {},
                )
                ident = _identity(item)
                if ident in known:
                    continue
                item["uri"] = (
                    "remix:"
                    + hashlib.sha1("|".join(ident).encode(), usedforsecurity=False).hexdigest()[:16]
                )
                self._items.append(item)
                known.add(ident)
                added += 1
            if added:
                self._save()
            return added

    def add_unmatched(
        self, lines: list[dict], *, source: dict | None = None, now: float | None = None
    ) -> int:
        """Wish for tracks the catalogue doesn't have, as written (artist, title,
        version): `kind: "manual"`. They match files like any other wish."""
        from dj_agent.suggestions import split_artists

        stamp = time.time() if now is None else now
        with self._lock:
            known = {_identity(i) for i in self._items if not _is_id(i)}
            index = LibraryIndex(
                [
                    {
                        "artist": i.get("artist") or "",
                        "title": i.get("title"),
                        "version": i.get("version"),
                    }
                    for i in self._items
                    if not _is_id(i)
                ]
            )
            added = 0
            for n, line in enumerate(lines):
                artist = (line.get("artist") or "").strip()
                item = {
                    "kind": "manual",
                    "artist": artist,
                    "artists": [artist],
                    "title": (line.get("title") or "").strip(),
                    "version": (line.get("version") or "").strip(),
                    "line": line.get("line"),
                    "added_at": stamp - n * 1e-3,
                    "source": source or {},
                }
                ident = _identity(item)
                # Same cut already wished for (by any credited artist, as the
                # library's "In library" matches): not again.
                credits = split_artists(artist) or [artist]
                if ident in known or index.find(
                    {"artists": credits, "title": item["title"], "version": item["version"]}
                ):
                    continue
                item["uri"] = (
                    "manual:"
                    + hashlib.sha1("|".join(ident).encode(), usedforsecurity=False).hexdigest()[:16]
                )
                self._items.append(item)
                known.add(ident)
                added += 1
            if added:
                self._save()
            return added

    def add_ids(self, lines: list[dict], *, source: dict, now: float | None = None) -> int:
        """Keep unidentified tracks from a tracklist (`source` has its name and
        link). `lines` are parsed tracklist lines. Returns how many were new."""
        stamp = time.time() if now is None else now
        with self._lock:
            known = {i["uri"] for i in self._items}
            added = 0
            for n, line in enumerate(lines):
                uri = _id_uri(source, line)
                if uri in known:
                    continue
                self._items.append(
                    {
                        "kind": "id",
                        "uri": uri,
                        "artist": line.get("artist") or "ID",
                        "artists": [line.get("artist") or "ID"],
                        "title": line.get("title") or "ID",
                        "version": line.get("version") or "",
                        "line": line.get("line"),
                        "position": line.get("n"),
                        "added_at": stamp - n * 1e-3,
                        "source": source,
                    }
                )
                known.add(uri)
                added += 1
            if added:
                self._save()
            return added

    def remove(self, uri: str) -> bool:
        with self._lock:
            kept = [i for i in self._items if i["uri"] != uri]
            if len(kept) == len(self._items):
                return False
            self._items = kept
            self._save()
            return True

    # --- arrivals -----------------------------------------------------------

    def check(self, files: list[dict], *, now: float | None = None) -> list[dict]:
        """Match wishes against the files now in staging and the library.
        `files` have folder ("staging"/"library"), artist, title, version, path
        and name. Returns the wishes that have just arrived (each announced once;
        a file moving from staging to the library is followed, not re-announced)."""
        index = LibraryIndex(files)
        stamp = time.time() if now is None else now
        arrived, changed = [], False
        with self._lock:
            for item in self._items:
                if item.get("got_at") or _is_id(item):
                    continue  # settled, or an ID: nothing to match yet
                rejected = set(item.get("rejected") or [])
                found = [f for f in index.find(item) if f["path"] not in rejected]
                # Prefer the library copy: that's where the track ends up.
                found.sort(key=lambda f: (f["folder"] != "library", f["path"]))
                old = item.get("arrival")
                if not found:
                    if old:
                        del item["arrival"]
                        changed = True
                    continue
                best = found[0]
                new = {
                    "folder": best["folder"],
                    "path": best["path"],
                    "name": best["name"],
                    "found_at": old["found_at"] if old else stamp,
                }
                if new != old:
                    item["arrival"] = new
                    changed = True
                    if not old:
                        arrived.append(item)
            if changed:
                self._save()
            return [dict(i) for i in arrived]

    def confirm(self, uri: str, *, now: float | None = None) -> dict | None:
        """The arrived file is the right track: the wish is got."""
        with self._lock:
            item = self._find(uri)
            if not item or not item.get("arrival"):
                return None
            item["got_at"] = time.time() if now is None else now
            self._save()
            return dict(item)

    def reject(self, uri: str) -> dict | None:
        """The arrived file isn't the right track: never match it to this wish."""
        with self._lock:
            item = self._find(uri)
            if not item or not item.get("arrival") or item.get("got_at"):
                return None
            item.setdefault("rejected", []).append(item.pop("arrival")["path"])
            self._save()
            return dict(item)

    # --- written wishes found in the catalogue ------------------------------

    def written_without_cover(self) -> list[dict]:
        """Wishes added as written (tracklist lines the catalogue didn't find
        then), still wanted and without a cover: worth looking up again."""
        with self._lock:
            return [
                dict(i)
                for i in self._items
                if i.get("kind") == "manual" and not i.get("image") and not i.get("got_at")
            ]

    def identify(self, uri: str, track: dict) -> str | None:
        """A written wish is this catalogue track (the same cut): it becomes
        that track, keeping where it came from, its date and any review.
        Returns the wish's uri now (the track's, or the one already wished for
        that song), or None if the wish is gone."""
        with self._lock:
            item = self._find(uri)
            if item is None:
                return None
            item.pop("kind", None)
            item.update({k: track.get(k) for k in _FIELDS})
            _merge_duplicates(self._items)
            self._save()
            return next((i["uri"] for i in self._items if _same_song(i, item)), item["uri"])

    def set_cover(self, uri: str, image: str) -> None:
        with self._lock:
            item = self._find(uri)
            if item is not None and not item.get("image"):
                item["image"] = image
                self._save()

    def _find(self, uri: str) -> dict | None:
        return next((i for i in self._items if i["uri"] == uri), None)


def find_in_catalogue(store: WishlistStore, search, *, renamed=None, sleep=time.sleep) -> dict:
    """Look written wishes up in the catalogue (`search`: words → tracks).
    The same cut found: the wish becomes it (cover, link, uri; `renamed(old,
    new)` lets other stores follow). Only the original found: just its cover."""
    from dj_agent.metadata import lookup

    result = {"looked_up": 0, "identified": 0, "covers": 0}
    for wish in store.written_without_cover():
        result["looked_up"] += 1
        entry = lookup(wish, search, sleep=sleep)
        track = entry.get("spotify")
        if not track:
            continue
        if entry.get("match") == "exact" and track.get("uri"):
            now = store.identify(wish["uri"], track)
            if now:
                result["identified"] += 1
                if renamed and now != wish["uri"]:
                    renamed(wish["uri"], now)
        elif track.get("image"):
            store.set_cover(wish["uri"], track["image"])
            result["covers"] += 1
    return result
