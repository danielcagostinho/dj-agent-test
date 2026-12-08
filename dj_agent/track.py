"""The Track value object — a musical work, identified by (artist, title, version).

This is the abstract work, not a file: a remix or an Extended Mix is a
*different* Track. Parsing raw text into Tracks lives in `library`.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Track:
    artist: str
    title: str
    version: str | None = None

    def format(self) -> str:
        """Canonical string: 'Artist - Title (Version)' or 'Artist - Title'."""
        if self.version:
            return f"{self.artist} - {self.title} ({self.version})"
        return f"{self.artist} - {self.title}"
