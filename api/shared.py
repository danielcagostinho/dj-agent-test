"""What several groups of routes share: the wishlist and saved-sets stores,
the catalogue cache, and the library index. Kept here (not in server.py) so
the route modules can use them without importing the server."""

from __future__ import annotations

from pathlib import Path

from dj_agent.config import load_config
from dj_agent.library import FilesystemLibrary
from dj_agent.match import LibraryIndex
from dj_agent.sets import SetsStore
from dj_agent.spotify_cache import SpotifyCache
from dj_agent.wishlist import WishlistStore

# Tracks the user wants and doesn't have yet; the app's own wishlist.json.
wishlist = WishlistStore()
# Saved sets; the app's own sets.json.
sets = SetsStore()
# Catalogue answers on disk (Deezer, Spotify, YouTube search): repeats cost no quota.
catalogue_cache = SpotifyCache()


def library_index() -> LibraryIndex | None:
    """The library's tracks by name, for "do I have it?" (None: no library)."""
    cfg = load_config()
    if not cfg.library_path or not Path(cfg.library_path).is_dir():
        return None
    rows = [
        {"artist": t.track.artist, "title": t.track.title, "version": t.track.version or ""}
        for t in FilesystemLibrary(cfg.library_path).owned()
    ]
    return LibraryIndex(rows)
