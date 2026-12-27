"""What the catalogue clients (Deezer, dj_agent/deezer.py) share: their errors,
reading a track name into title and version, and the app's own proxy
(worker/: YouTube lookups, tester sign-in and reports).
"""

from __future__ import annotations

import os
import re

from dj_agent.library import _BARE_FEAT_RE, _FEAT_RE, _PAREN_RE, _VERSION_KEYWORDS

# The app's proxy, a Cloudflare Worker. (Its name predates the move off Spotify;
# renaming it would change the address older app versions use.)
PROXY_BASE = (
    os.environ.get("DJ_AGENT_PROXY")
    or os.environ.get("DJ_AGENT_SPOTIFY_PROXY", "").removesuffix("/v1")
    or "https://dj-agent-test-spotify.dj-agent-test-spotify-proxy.workers.dev"
).rstrip("/")


class CatalogueError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class RateLimited(CatalogueError):
    """Too many requests; `quota`: the allowance is used up, not a brief burst."""

    def __init__(self, retry_after: int, *, quota: bool = False):
        what = "Quota used up" if quota else "Rate limit"
        super().__init__(f"{what}: retry in {retry_after}s", 429)
        self.retry_after = retry_after
        self.quota = quota


# Catalogues write versions as "Title - Extended Mix"; the library as "(Extended Mix)".
_DASH_SUFFIX = re.compile(r"^(?P<title>.+?)\s+-\s+(?P<suffix>[^-]+)$")


def parse_title(name: str) -> tuple[str, str]:
    """Split a catalogue track name into (title, version), library-style: a version
    only if it reads like one; featured credits dropped."""
    title, version = name, ""
    m = _DASH_SUFFIX.match(name)
    if m and _VERSION_KEYWORDS.search(m.group("suffix")):
        title, version = m.group("title"), m.group("suffix").strip()
    spans = []
    for g in _PAREN_RE.finditer(title):
        content = g.group(1).strip()
        if _FEAT_RE.match(content):
            spans.append(g.span())
        elif not version and _VERSION_KEYWORDS.search(content):
            version = content
            spans.append(g.span())
    for start, end in sorted(spans, reverse=True):
        title = title[:start] + title[end:]
    title = _BARE_FEAT_RE.sub("", re.sub(r"\s+", " ", title).strip())
    return title.strip(), version
