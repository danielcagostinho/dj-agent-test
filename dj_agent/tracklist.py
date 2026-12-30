"""Reading pasted tracklists: a DJ set's track list, in the forms people copy
them in (1001Tracklists, YouTube descriptions, notes), as (artist, title,
version) to look up in the catalogue.

One track per line, "Artist - Title (Version)" (any dash). Numbering ("01.",
"2)", "#3", or a bare "01 " when the whole list is numbered), timestamps,
"w/" and trailing [LABEL] tags are dropped; lines that aren't tracks (headers,
labels on their own line) are skipped. Unidentified tracks ("ID - ID") are kept
and marked, so the list still reads in order. Titles and versions follow the
library's filename rules (`dj_agent.library._parse_filename`).
"""

from __future__ import annotations

import re

from dj_agent.library import _parse_filename
from dj_agent.match import _version, normalize

_DASH = re.compile("\\s+[-\u2013\u2014]\\s+")  # hyphen, en dash, em dash
_NUMBERED = re.compile(r"^(?:#\s*\d{1,3}|\d{1,3}[.)])\s*")
_BARE_NUMBER = re.compile(r"^\d{1,3}\s+")
_TIMESTAMP = re.compile(r"^\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*")
_PLAYED_WITH = re.compile(r"^w/\s*", re.IGNORECASE)
# A list bullet in front of the line: hyphen, bullet, asterisk, en or em dash.
_BULLET = re.compile("^[-*\u2022\u2013\u2014]\\s+")
# A featured artist written without brackets ("Title ft. X"): not part of the
# title (bracketed ones are dropped by the filename parser).
_LOOSE_FEAT = re.compile(r"\s+(?:ft|feat|featuring)\.?\s+[^()\[\]]*", re.IGNORECASE)
_MID_WITH = re.compile(r"\s+w/\s+", re.IGNORECASE)
_LABEL = re.compile(r"\s*\[[^\]]*\]\s*$")
_URL = re.compile(r"https?://[^\s<>\"']+")


def find_url(text: str) -> str | None:
    """The first web link in the pasted text (e.g. the tracklist's own page)."""
    m = _URL.search(text)
    return m.group(0).rstrip(".,)") if m else None


_TRAILING_TIME = re.compile(r"\s+[(\[]?(\d{1,2}):(\d{2})(?::(\d{2}))?[)\]]?$")
_NUMBER_IN = re.compile(r"^#?\s*(\d{1,3})")
_ID_VERSION = re.compile(r"\bID\b")  # "(ID Remix)", "(ID Edit)": an unknown cut


# Two tracks on one line joined by " x ", or else by a comma ("A - X, B - Y"):
# only where another "Artist - Title" follows. The comma is tried only without
# an " x ", since the second track's artists may be "A, B".
_X_MASHUP = re.compile(r"\s+x\s+(?=.+?\s[-\u2013\u2014]\s)", re.IGNORECASE)
_COMMA_MASHUP = re.compile("(?<=\\S),\\s+(?=[^,]+?\\s[-\u2013\u2014]\\s)")


def _pieces(line: str) -> list[str]:
    """The tracks on one line: "A - X w/ B - Y", "A - X x B - Y" and
    "A - X, B - Y" are two played together. An "x" only splits after the first track's title has
    started (so "Dabin x Trella - Song" stays one artist)."""
    out = []
    for part in _MID_WITH.split(line):
        m = _DASH.search(part)
        if not m:
            out.append(part)
            continue
        head, tail = part[: m.end()], part[m.end() :]
        bits = _X_MASHUP.split(tail)
        if len(bits) == 1:
            bits = _COMMA_MASHUP.split(tail, maxsplit=1)
        out.append(head + bits[0])
        out.extend(bits[1:])
    return out


def _heading(text: str) -> str | None:
    """A numbered (or timestamped) list's first line when it isn't itself: its name,
    even with a dash ("Odd Mob - Apple Music Mixes Club Mix 012 2026-10-07",
    as some 1001Tracklists copies start), never a track."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    first = lines[0] if lines else ""
    if len(lines) < 2 or _NUMBERED.match(first) or _TIMESTAMP.match(first) or _URL.search(first):
        return None
    rest = [ln for ln in lines[1:] if _DASH.search(ln)]
    numbered = sum(bool(_NUMBERED.match(ln) or _TIMESTAMP.match(ln)) for ln in rest)
    return lines[0] if rest and numbered >= 0.6 * len(rest) else None


def tracklist_title(text: str) -> str | None:
    """The set's name, when the paste starts with one (1001Tracklists copies
    start "Artist @ Event, Place date"): the first line, if it isn't a track
    or a link, or a numbered list's un-numbered first line."""
    if heading := _heading(text):
        return heading[:200]
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if _DASH.search(line) or _URL.search(line) or _NUMBERED.match(line):
            return None
        return line[:200]
    return None


def _seconds(m: re.Match) -> int:
    a, b, c = m.group(1), m.group(2), m.group(3)
    return int(a) * 3600 + int(b) * 60 + int(c) if c else int(a) * 60 + int(b)


def _clean(line: str, bare_numbers: bool) -> tuple[str, int | None, bool, int | None]:
    """The line without decoration, the set's own number for it (if any),
    whether it was played with the previous track ("w/"), and when it starts
    (seconds into the set) if the line has a timestamp."""
    line = _BULLET.sub("", line.strip())
    at = None
    if m := _TIMESTAMP.match(line):
        at = _seconds(m)
        line = line[m.end() :]
    number = None
    if m := _NUMBERED.match(line):
        number = int(_NUMBER_IN.match(m.group(0)).group(1))
        line = line[m.end() :]
    elif bare_numbers and (m := _BARE_NUMBER.match(line)):
        number = int(m.group(0))
        line = line[m.end() :]
    if m := _TIMESTAMP.match(line):  # "01. [12:34] …"
        at = _seconds(m)
        line = line[m.end() :]
    line = _BULLET.sub("", line)  # "0:00 - Artist - Title"
    with_previous = bool(_PLAYED_WITH.match(line))
    line = _PLAYED_WITH.sub("", line)
    if at is None and (m := _TRAILING_TIME.search(line)):  # "Artist - Title 12:34"
        at = _seconds(m)
        line = line[: m.start()]
    return _LABEL.sub("", line).strip(), number, with_previous, at


def parse_tracklist(text: str) -> list[dict]:
    """The tracks in a pasted list, in order: n (its number in the set: the
    list's own numbering if it has one, and a "w/" track shares the number of
    the one it was played with), line (as pasted), artist, title, version, and
    id (an unidentified track, or an unidentified remix/edit of a known one),
    and at (seconds into the set, when the line has a timestamp).
    Repeats are listed once; IDs never count as repeats."""
    # Lines with a link are never tracks (e.g. "Follow us: https://… - socials").
    heading = _heading(text)
    lines = [
        ln.strip()
        for ln in text.splitlines()
        if _DASH.search(ln) and not _URL.search(ln) and ln.strip() != heading
    ]
    # "01 Artist - Title": only a numbered list's leading numbers are numbering;
    # otherwise "2 Unlimited" keeps its 2.
    bare = sum(bool(_BARE_NUMBER.match(_TIMESTAMP.sub("", ln))) for ln in lines)
    bare_numbers = bool(lines) and bare >= 0.6 * len(lines)

    out, seen, n = [], set(), 0
    for line in lines:
        cleaned, number, with_previous, at = _clean(line, bare_numbers)
        # "A - X w/ B - Y" on one line: a mashup, each part its own track.
        for k, piece in enumerate(_pieces(cleaned)):
            parts = _DASH.split(_LABEL.sub("", piece).strip(), maxsplit=1)
            if len(parts) != 2 or not parts[0] or not parts[1]:
                continue
            together = with_previous or k > 0
            n = number if number is not None and k == 0 else (n if together and n else n + 1)
            left, right = parts[0].strip(), _LOOSE_FEAT.sub("", parts[1]).strip()
            # Normalise the dash so the filename parser splits it.
            parsed = _parse_filename(f"{left} - {right}")
            artist, title = parsed.artist.strip(), parsed.title.strip()
            version = parsed.version or ""
            unidentified = (
                normalize(title) == "id"
                or normalize(artist) == "id"
                or bool(_ID_VERSION.search(version))
            )
            if not unidentified:
                key = (normalize(artist), normalize(title), _version(version))
                if key in seen:
                    continue
                seen.add(key)
            out.append(
                {
                    "n": n,
                    "line": line,
                    "artist": artist,
                    "title": title,
                    "version": version,
                    "id": unidentified,
                    "at": at,
                }
            )
    _distrust_out_of_order(out)
    return out


def _distrust_out_of_order(tracks: list[dict]) -> None:
    """A set plays in order, so its times only go up. Keep the most times that
    do (the longest non-decreasing run through them); any other is a typo in the
    tracklist: its `at` becomes None (no seeking to it, no "now playing" from
    it) and `listed_at` keeps what the tracklist says, to show."""
    timed = [i for i, t in enumerate(tracks) if t["at"] is not None]
    # Patience sorting: ends[k] is the index (into `timed`) ending the best run
    # of length k + 1; prev links each to the one before it in its run.
    ends: list[int] = []
    prev: list[int | None] = [None] * len(timed)
    for j, i in enumerate(timed):
        at = tracks[i]["at"]
        lo, hi = 0, len(ends)
        while lo < hi:  # the first run whose end is later than this time
            mid = (lo + hi) // 2
            if tracks[timed[ends[mid]]]["at"] <= at:
                lo = mid + 1
            else:
                hi = mid
        prev[j] = ends[lo - 1] if lo else None
        if lo == len(ends):
            ends.append(j)
        else:
            ends[lo] = j
    keep = set()
    j = ends[-1] if ends else None
    while j is not None:
        keep.add(timed[j])
        j = prev[j]
    for i in timed:
        if i not in keep:
            tracks[i]["listed_at"] = tracks[i]["at"]
            tracks[i]["at"] = None
