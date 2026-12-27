"""The on-disk cache of catalogue answers (dj_agent.catalogue_cache): kept for
their lifetime, across restarts, and a broken file is replaced, not fatal."""

from __future__ import annotations

from dj_agent.catalogue_cache import MAX_ROWS, CatalogueCache

T0 = 1_700_000_000.0


def test_an_answer_is_kept_for_its_lifetime(tmp_path):
    now = [T0]
    cache = CatalogueCache(tmp_path / "c.sqlite", clock=lambda: now[0])
    cache.put("search?q=bicep", {"items": [1]}, 60)
    assert cache.get("search?q=bicep") == {"items": [1]}
    now[0] += 61
    assert cache.get("search?q=bicep") is None


def test_answers_survive_a_restart(tmp_path):
    CatalogueCache(tmp_path / "c.sqlite", clock=lambda: T0).put("k", {"a": 1}, 60)
    assert CatalogueCache(tmp_path / "c.sqlite", clock=lambda: T0).get("k") == {"a": 1}


def test_a_corrupt_cache_file_is_replaced_not_fatal(tmp_path):
    (tmp_path / "c.sqlite").write_bytes(b"not a database")
    cache = CatalogueCache(tmp_path / "c.sqlite", clock=lambda: T0)
    cache.put("k", {"a": 1}, 60)
    assert cache.get("k") == {"a": 1}


def test_the_file_stays_small(tmp_path):
    cache = CatalogueCache(tmp_path / "c.sqlite", clock=lambda: T0)
    for i in range(MAX_ROWS + 5):
        cache.put(f"k{i}", {"i": i}, 60 + i)
    assert cache.get("k0") is None  # the soonest to expire went first
    assert cache.get(f"k{MAX_ROWS + 4}") == {"i": MAX_ROWS + 4}
