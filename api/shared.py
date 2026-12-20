"""What several groups of routes share: the wishlist and saved-sets stores,
the catalogue clients (Deezer; Spotify's sign-in, user and search-proxy
clients) and their cache, and the library index. Kept here (not in server.py) so
the route modules can use them without importing the server."""

from __future__ import annotations

from pathlib import Path

from dj_agent.config import load_config
from dj_agent.deezer import DeezerClient
from dj_agent.library import FilesystemLibrary
from dj_agent.match import LibraryIndex
from dj_agent.sets import SetsStore
from dj_agent.spotify import PROXY_URL, FileStore, NotConnected, SpotifyAuth, SpotifyClient
from dj_agent.spotify_cache import SpotifyCache
from dj_agent.wishlist import WishlistStore

# Tracks the user wants and doesn't have yet; the app's own wishlist.json.
wishlist = WishlistStore()
# Saved sets; the app's own sets.json.
sets = SetsStore()
# Catalogue answers on disk (Deezer, Spotify, YouTube search): repeats cost no quota.
catalogue_cache = SpotifyCache()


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

spotify_auth = SpotifyAuth(FileStore())
_spotify: SpotifyClient | None = None


def spotify_client() -> SpotifyClient:
    global _spotify
    if _spotify is None:
        _spotify = SpotifyClient(spotify_auth, cache=catalogue_cache)
    return _spotify


_proxy: SpotifyClient | None = None


def proxy_client() -> SpotifyClient | None:
    """The search proxy (app-only token), if this build has one."""
    global _proxy
    if _proxy is None and PROXY_URL:
        _proxy = SpotifyClient(None, api_base=PROXY_URL, cache=catalogue_cache)
    return _proxy


# Track lookups (search, artists, releases, matching, the metadata scan): Deezer,
# asked from each user's own computer, so nothing shares the developer's Spotify
# quota. Spotify is only for the user's playlists (and Spotify-playlist matches).
catalogue = DeezerClient(cache=catalogue_cache)


def public_client() -> SpotifyClient:
    """For catalogue calls (search, artists, releases): the user's own sign-in if
    they've connected Spotify, else the search proxy."""
    if spotify_auth.connected():
        return spotify_client()
    proxy = proxy_client()
    if proxy is None:
        raise NotConnected("connect Spotify to search")
    return proxy


def reset_spotify_client() -> None:
    global _spotify
    _spotify = None  # forget the cached user after connecting / disconnecting
