"""BPM and key read from tags (dj_agent.tags.read_bpm_key)."""

from __future__ import annotations

import numpy as np
import soundfile as sf
from mutagen.flac import FLAC
from mutagen.id3 import TBPM, TKEY
from mutagen.wave import WAVE

from dj_agent.tags import read_bpm_key


def _audio(path):
    sf.write(path, np.zeros(4410, dtype=np.float32), 44100)


def test_flac_bpm_and_key(tmp_path):
    song = tmp_path / "a.flac"
    _audio(song)
    f = FLAC(song)
    f["bpm"] = "126"
    f["initialkey"] = "F#m"
    f.save()

    assert read_bpm_key(str(song)) == ("126", "F#m")


def test_id3_in_a_wav(tmp_path):
    song = tmp_path / "a.wav"
    _audio(song)
    w = WAVE(song)
    w.add_tags()
    w.tags.add(TBPM(encoding=3, text=["124.5"]))
    w.tags.add(TKEY(encoding=3, text=["8A"]))
    w.save()

    assert read_bpm_key(str(song)) == ("124.5", "8A")


def test_untagged_and_unreadable_files(tmp_path):
    song = tmp_path / "a.flac"
    _audio(song)
    bad = tmp_path / "b.mp3"
    bad.write_bytes(b"nope")

    assert read_bpm_key(str(song)) == (None, None)
    assert read_bpm_key(str(bad)) == (None, None)
