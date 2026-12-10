"""Tests for the local event history (dj_agent.history): the record a future
year-in-review is built from. Local only; nothing here touches the network."""

from __future__ import annotations

import json

from dj_agent.history import History

T0 = 1_700_000_000.0  # a fixed "now"


def _track(path, artist="A", title="T", version="", fmt="mp3", mtime=T0 - 86_400):
    return {
        "path": path,
        "artist": artist,
        "title": title,
        "version": version,
        "format": fmt,
        "mtime": mtime,
    }


def _hist(tmp_path):
    return History(tmp_path / "history.jsonl", tmp_path / "library_snapshot.json")


def test_first_sync_backfills_the_library_dated_by_file_mtime(tmp_path):
    h = _hist(tmp_path)

    h.sync_library("/lib", [_track("/lib/a.mp3", mtime=T0 - 500)], now=T0)

    (event,) = h.events()
    assert event["type"] == "track_added"
    assert event["ts"] == T0 - 500
    assert event["backfill"] is True
    assert (event["artist"], event["title"], event["format"]) == ("A", "T", "mp3")


def test_a_new_file_is_recorded_as_added_now(tmp_path):
    h = _hist(tmp_path)
    h.sync_library("/lib", [_track("/lib/a.mp3")], now=T0)

    h.sync_library("/lib", [_track("/lib/a.mp3"), _track("/lib/b.mp3", title="New")], now=T0 + 60)

    added = [e for e in h.events() if not e.get("backfill")]
    assert [(e["type"], e["title"], e["ts"]) for e in added] == [("track_added", "New", T0 + 60)]


def test_a_vanished_file_is_recorded_as_removed(tmp_path):
    h = _hist(tmp_path)
    h.sync_library("/lib", [_track("/lib/a.mp3"), _track("/lib/b.mp3", title="Gone")], now=T0)

    h.sync_library("/lib", [_track("/lib/a.mp3")], now=T0 + 60)

    assert [(e["type"], e["title"]) for e in h.events()[-1:]] == [("track_removed", "Gone")]


def test_an_unchanged_library_records_nothing_new(tmp_path):
    h = _hist(tmp_path)
    h.sync_library("/lib", [_track("/lib/a.mp3")], now=T0)
    before = len(h.events())

    h.sync_library("/lib", [_track("/lib/a.mp3")], now=T0 + 60)

    assert len(h.events()) == before


def test_switching_library_folders_backfills_the_new_one_without_removals(tmp_path):
    h = _hist(tmp_path)
    h.sync_library("/old", [_track("/old/a.mp3")], now=T0)

    h.sync_library("/new", [_track("/new/b.mp3", title="B")], now=T0 + 60)

    latest = h.events()[1:]
    assert [(e["type"], e["title"], e.get("backfill")) for e in latest] == [
        ("track_added", "B", True)
    ]


def test_a_play_is_recorded_with_the_tracks_identity(tmp_path):
    h = _hist(tmp_path)

    h.record_play(_track("/lib/a.mp3", artist="X", title="Y", version="Dub Mix"), now=T0)

    (event,) = h.events()
    assert (event["type"], event["ts"], event["artist"], event["title"], event["version"]) == (
        "track_played",
        T0,
        "X",
        "Y",
        "Dub Mix",
    )


def test_events_are_stored_one_json_object_per_line(tmp_path):
    h = _hist(tmp_path)
    h.record_play(_track("/lib/a.mp3"), now=T0)
    h.record_play(_track("/lib/b.mp3"), now=T0 + 1)

    lines = (tmp_path / "history.jsonl").read_text().splitlines()

    assert len(lines) == 2
    assert all(json.loads(line)["type"] == "track_played" for line in lines)


def test_a_corrupt_line_is_skipped_not_fatal(tmp_path):
    h = _hist(tmp_path)
    h.record_play(_track("/lib/a.mp3"), now=T0)
    with (tmp_path / "history.jsonl").open("a") as f:
        f.write("{not json\n")
    h.record_play(_track("/lib/b.mp3"), now=T0 + 1)

    assert len(h.events()) == 2


def test_events_do_not_store_full_file_paths(tmp_path):
    # The history is about tracks, not where they live on disk.
    h = _hist(tmp_path)
    h.sync_library("/Users/someone/Music", [_track("/Users/someone/Music/a.mp3")], now=T0)
    h.record_play(_track("/Users/someone/Music/a.mp3"), now=T0)

    assert "/Users/someone" not in (tmp_path / "history.jsonl").read_text()
