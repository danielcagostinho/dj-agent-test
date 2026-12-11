"""Musical keys as Camelot codes ("8A" = A minor, "8B" = C major), the wheel
DJs mix by: neighbours (±1, or A↔B on the same number) mix in key.

Tags write keys many ways: Camelot ("8A", Mixed In Key's "08A"), Open Key
(Traktor's "1m"/"1d"), or names ("Am", "F#m", "Bbmaj", "A minor").
"""

from __future__ import annotations

import re

_TONICS = {
    "C": 0, "C#": 1, "DB": 1, "D": 2, "D#": 3, "EB": 3, "E": 4, "F": 5, "F#": 6,
    "GB": 6, "G": 7, "G#": 8, "AB": 8, "A": 9, "A#": 10, "BB": 10, "B": 11,
}  # fmt: skip


def camelot(tonic: int, *, minor: bool) -> str:
    """The Camelot code of a key, by its tonic's pitch class (C = 0)."""
    major_tonic = (tonic + 3) % 12 if minor else tonic  # a minor key's relative major
    return f"{(7 * major_tonic + 7) % 12 + 1}{'A' if minor else 'B'}"


def to_camelot(written: str | None) -> str | None:
    """A key tag as a Camelot code, or None if it isn't one."""
    s = (written or "").strip().replace("♯", "#").replace("♭", "b")
    if m := re.fullmatch(r"0?(\d{1,2})\s*([ABab])", s):
        n = int(m[1])
        return f"{n}{m[2].upper()}" if 1 <= n <= 12 else None
    if m := re.fullmatch(r"0?(\d{1,2})\s*([mdMD])", s):  # Open Key: 1m = A minor
        n = int(m[1])
        return f"{(n + 6) % 12 + 1}{'A' if m[2] in 'mM' else 'B'}" if 1 <= n <= 12 else None
    m = re.fullmatch(r"([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major|M)?", s, flags=re.I)
    if not m:
        return None
    tonic = _TONICS.get((m[1] + m[2]).upper())
    quality = (m[3] or "").lower()
    if tonic is None:
        return None
    # "m"/"min"/"minor" is minor; "M"/"maj"/"major"/nothing is major.
    minor = quality in ("min", "minor") or (m[3] == "m")
    return camelot(tonic, minor=minor)


def parse_bpm(written: str | None) -> float | None:
    """A BPM tag as a number (None for empty, zero or not a number)."""
    try:
        bpm = float((written or "").strip())
    except ValueError:
        return None
    return round(bpm, 2) if 0 < bpm < 400 else None
