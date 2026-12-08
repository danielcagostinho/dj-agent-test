"""Tests for the app read models — settings, the library list, the staging list."""

import mutagen
import numpy as np
import pytest
import soundfile as sf

from dj_agent.app import library_view, settings_status, staging_view
from dj_agent.config import configure, configure_staging


def _touch(path, size=1024):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\0" * size)


def test_settings_status_reports_both_folders(tmp_path):
    lib, stage = tmp_path / "lib", tmp_path / "stage"
    lib.mkdir()
    stage.mkdir()
    cfg = tmp_path / "config.json"
    configure(str(lib), config_path=cfg)
    configure_staging(str(stage), config_path=cfg)

    assert settings_status(config_path=cfg) == {
        "library_path": str(lib),
        "staging_path": str(stage),
    }


def test_library_view_requires_a_library_folder(tmp_path):
    with pytest.raises(RuntimeError, match="no library configured"):
        library_view(config_path=tmp_path / "config.json")


def test_library_view_lists_parsed_identity_format_and_folder(tmp_path):
    lib = tmp_path / "lib"
    _touch(lib / "House" / "Bicep - Glue (Extended Mix).mp3")
    configure(str(lib), config_path=tmp_path / "config.json")

    [row] = library_view(config_path=tmp_path / "config.json")

    assert (row["artist"], row["title"], row["version"]) == ("Bicep", "Glue", "Extended Mix")
    assert row["format"] == "mp3"
    assert row["folder"] == "House"
    assert row["file"] == "Bicep - Glue (Extended Mix).mp3"


def test_library_view_reads_album_and_year_from_file_tags(tmp_path):
    lib = tmp_path / "lib"
    lib.mkdir()
    p = lib / "Deadmau5 - Strobe.flac"
    sf.write(str(p), np.zeros(44100, dtype="float32"), 44100)
    f = mutagen.File(str(p), easy=True)
    f["album"] = "For Lack of a Better Name"
    f["date"] = "2009-09-22"
    f.save()
    configure(str(lib), config_path=tmp_path / "config.json")

    [row] = library_view(config_path=tmp_path / "config.json")

    assert row["album"] == "For Lack of a Better Name"
    assert row["year"] == "2009"


def test_staging_view_lists_audio_with_parsed_identity(tmp_path):
    staging = tmp_path / "staging"
    _touch(staging / "Bicep - Glue (Tim Reaper Remix).flac")
    _touch(staging / "cover.jpg")  # non-audio ignored
    configure_staging(str(staging), config_path=tmp_path / "config.json")

    out = staging_view(config_path=tmp_path / "config.json")

    assert out["count"] == 1
    row = out["rows"][0]
    assert (row["artist"], row["title"], row["version"]) == ("Bicep", "Glue", "Tim Reaper Remix")
    assert row["format"] == "flac"


def test_staging_view_recurses_into_subfolders(tmp_path):
    staging = tmp_path / "staging"
    _touch(staging / "Some Album" / "01 - Track One.mp3")
    configure_staging(str(staging), config_path=tmp_path / "config.json")

    out = staging_view(config_path=tmp_path / "config.json")

    assert [r["name"] for r in out["rows"]] == ["01 - Track One.mp3"]


def test_staging_view_requires_a_staging_folder(tmp_path):
    with pytest.raises(RuntimeError, match="no staging folder configured"):
        staging_view(config_path=tmp_path / "config.json")
