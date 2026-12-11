"""Musical keys as Camelot codes (dj_agent.keys)."""

from __future__ import annotations

import pytest

from dj_agent.keys import camelot, parse_bpm, to_camelot


@pytest.mark.parametrize(
    ("written", "code"),
    [
        ("8A", "8A"),
        ("01A", "1A"),  # Mixed In Key pads with a zero
        ("12b", "12B"),
        ("Am", "8A"),
        ("A minor", "8A"),
        ("C", "8B"),
        ("Cmaj", "8B"),
        ("F#m", "11A"),
        ("Gbm", "11A"),
        ("Abm", "1A"),
        ("Bbm", "3A"),
        ("Bm", "10A"),
        ("B", "1B"),
        ("Eb", "5B"),
        ("D", "10B"),
        ("1m", "8A"),  # Open Key (Traktor): 1m = A minor
        ("1d", "8B"),
        ("6m", "1A"),
    ],
)
def test_written_keys_become_camelot(written, code):
    assert to_camelot(written) == code


@pytest.mark.parametrize("junk", ["", "o", "13A", "H", "Am7", None])
def test_anything_else_is_no_key(junk):
    assert to_camelot(junk) is None


def test_camelot_from_a_tonic():
    assert camelot(0, minor=False) == "8B"  # C major
    assert camelot(9, minor=True) == "8A"  # A minor
    assert camelot(7, minor=False) == "9B"  # G major: a fifth up, one step round


@pytest.mark.parametrize(
    ("written", "bpm"), [("128", 128.0), ("127.95", 127.95), ("0", None), ("x", None), (None, None)]
)
def test_bpm_tags(written, bpm):
    assert parse_bpm(written) == bpm
