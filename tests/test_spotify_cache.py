"""Tests for the on-disk cache of Spotify catalogue answers (dj_agent.spotify_cache)
and its use by SpotifyClient: repeats cost no Spotify quota, even after a restart."""

from __future__ import annotations

import contextlib

from dj_agent.spotify import SpotifyClient
from dj_agent.spotify_cache import SpotifyCache, ttl_for

T0 = 1_700_000_000.0


class Http:
    def __init__(self, status=200, body=None):
        self.calls = []
        self.status = status
        self.body = body if body is not None else {"tracks": {"items": []}}

    def __call__(self, method, url, headers, body):
        self.calls.append(url)
        return self.status, {}, self.body


def _client(tmp_path, http, now=lambda: T0):
    cache = SpotifyCache(tmp_path / "spotify_cache.sqlite", clock=now)
    return SpotifyClient(None, http=http, api_base="https://proxy.example/v1", cache=cache)


def test_catalogue_lookups_have_cache_lifetimes_and_personal_ones_none():
    assert ttl_for("/search?q=x") == 3600
    assert ttl_for("/artists/abc/albums?limit=10") == 6 * 3600
    assert ttl_for("/artists/abc") == 86_400
    assert ttl_for("/albums/abc") == 86_400
    assert ttl_for("/me") is None
    assert ttl_for("/me/playlists") is None
    assert ttl_for("/playlists/p1/items") is None


def test_a_repeated_search_is_answered_from_disk(tmp_path):
    http = Http()
    client = _client(tmp_path, http)

    client.search_tracks("bicep")
    client.search_tracks("bicep")

    assert len(http.calls) == 1


def test_the_cache_survives_a_restart(tmp_path):
    http = Http()
    _client(tmp_path, http).search_tracks("bicep")

    _client(tmp_path, http).search_tracks("bicep")

    assert len(http.calls) == 1


def test_entries_expire(tmp_path):
    http = Http()
    clock = {"t": T0}
    client = _client(tmp_path, http, now=lambda: clock["t"])
    client.search_tracks("bicep")

    clock["t"] = T0 + 3601
    client.search_tracks("bicep")

    assert len(http.calls) == 2


def test_errors_are_not_cached(tmp_path):
    http = Http(status=404, body={"error": {"message": "nope"}})
    client = _client(tmp_path, http)
    for _ in range(2):
        with contextlib.suppress(Exception):
            client.album_page("x")

    assert len(http.calls) == 2


def test_a_corrupt_cache_file_is_replaced_not_fatal(tmp_path):
    (tmp_path / "spotify_cache.sqlite").write_bytes(b"not a database")
    http = Http()

    _client(tmp_path, http).search_tracks("bicep")

    assert len(http.calls) == 1
