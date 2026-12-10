"""Tests for finding duplicates in the library (dj_agent.app.duplicates_view),
ported from the full dj-agent app: the same cut twice (same artist, title and
version), with the best copy suggested to keep. Read-only: nothing is removed."""

from __future__ import annotations

from dj_agent.app import duplicates_view
from dj_agent.config import configure


def _lib(tmp_path, files: dict[str, int]):
    lib = tmp_path / "lib"
    lib.mkdir()
    for name, size in files.items():
        (lib / name).write_bytes(b"\0" * size)
    configure(str(lib), config_path=tmp_path / "config.json")
    return lib


def test_the_same_cut_twice_is_a_group_and_lossless_is_kept(tmp_path):
    _lib(
        tmp_path,
        {
            "FISHER - Losing It (Original Mix).mp3": 5_000,
            "FISHER - Losing It.flac": 30_000,  # "Original Mix" = no version
            "FISHER - Losing It (VIP Mix).mp3": 5_000,  # another cut: not a duplicate
            "Deadmau5 - Strobe.mp3": 5_000,
        },
    )
    out = duplicates_view(config_path=tmp_path / "config.json")

    assert out["count"] == 1
    group = out["groups"][0]
    assert (group["title"], group["count"]) == ("Losing It", 2)
    keep = next(f for f in group["files"] if f["recommended_keep"])
    assert keep["format"] == "flac"


def test_artist_separators_and_case_dont_hide_a_duplicate(tmp_path):
    _lib(
        tmp_path,
        {
            "Tiga; Chris Lake; Aatig - Party Time.mp3": 10,
            "tiga, chris lake, aatig - party time.mp3": 20,
        },
    )
    assert duplicates_view(config_path=tmp_path / "config.json")["count"] == 1


def test_a_fake_lossless_copy_is_never_the_one_to_keep(tmp_path):
    lib = _lib(tmp_path, {"A - B.flac": 30_000, "A - B.mp3": 5_000})
    fake = {str(lib / "A - B.flac"): {"suspect": True, "lossless_container": True}}

    out = duplicates_view(config_path=tmp_path / "config.json", quality=fake)

    keep = next(f for f in out["groups"][0]["files"] if f["recommended_keep"])
    assert keep["format"] == "mp3"


def test_no_duplicates_no_groups(tmp_path):
    _lib(tmp_path, {"A - B.mp3": 1, "C - D.flac": 1})
    assert duplicates_view(config_path=tmp_path / "config.json")["count"] == 0


def test_the_same_track_credited_differently_is_still_a_duplicate(tmp_path):
    _lib(
        tmp_path,
        {
            "13 ILLENIUM, Bastille & Dabin - Feel Alive.flac": 40,
            "Illenium, Dabin - Feel Alive.flac": 30,
            "Somebody Else - Feel Alive.mp3": 10,  # another song with that title
        },
    )
    out = duplicates_view(config_path=tmp_path / "config.json")

    assert out["count"] == 1
    assert {f["file"] for f in out["groups"][0]["files"]} == {
        "13 ILLENIUM, Bastille & Dabin - Feel Alive.flac",
        "Illenium, Dabin - Feel Alive.flac",
    }
