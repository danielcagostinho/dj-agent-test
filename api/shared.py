"""What several groups of routes share: the wishlist and saved-sets stores,
the catalogue client (Deezer) and its cache, and the library index. Kept here (not in server.py) so
the route modules can use them without importing the server."""

from __future__ import annotations

from pathlib import Path

from dj_agent.catalogue_cache import CatalogueCache
from dj_agent.config import load_config
from dj_agent.deezer import DeezerClient
from dj_agent.library import FilesystemLibrary
from dj_agent.match import LibraryIndex
from dj_agent.sets import SetsStore
from dj_agent.wishlist import WishlistStore

# Tracks the user wants and doesn't have yet; the app's own wishlist.json.
wishlist = WishlistStore()
# Saved sets; the app's own sets.json.
sets = SetsStore()
# Catalogue answers on disk (Deezer, YouTube search): repeats cost nothing.
catalogue_cache = CatalogueCache()


def library_rows(folder: str = "library") -> list[dict] | None:
    """The library's files as artist, title, version and (absolute) path; None
    without a library. `folder="staging"`: the files waiting in Staging."""
    cfg = load_config()
    base = cfg.staging_path if folder == "staging" else cfg.library_path
    if not base or not Path(base).is_dir():
        return None
    return [
        {
            "artist": t.track.artist,
            "title": t.track.title,
            "version": t.track.version or "",
            "path": t.path,
        }
        for t in FilesystemLibrary(base).owned()
    ]


def library_index(folder: str = "library") -> LibraryIndex | None:
    """The library's tracks by name, for "do I have it?" (None: no library).
    `folder="staging"`: the files waiting in Staging instead."""
    rows = library_rows(folder)
    return None if rows is None else LibraryIndex(rows)


# ---- Catalogue clients ------------------------------------------------------------

# Track lookups (search, artists, releases, matching, the metadata scan): Deezer,
# asked from each user's own computer, so nothing shares one quota.
catalogue = DeezerClient(cache=catalogue_cache)
