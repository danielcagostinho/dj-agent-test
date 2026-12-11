"""BPM and key estimated from the audio (dj_agent.analysis)."""

from __future__ import annotations

import numpy as np
import soundfile as sf

from dj_agent.analysis import AnalysisCache, estimate

SR = 22050


def _kicks(bpm: float, seconds: float = 40.0) -> np.ndarray:
    """A four-to-the-floor kick at `bpm`, with a quieter offbeat hat."""
    x = np.zeros(int(seconds * SR), dtype=np.float32)
    beat = 60.0 / bpm
    kick = np.sin(2 * np.pi * 60 * np.arange(int(0.08 * SR)) / SR) * np.linspace(
        1, 0, int(0.08 * SR)
    )
    hat = np.random.default_rng(0).normal(0, 0.2, int(0.02 * SR)) * np.linspace(
        1, 0, int(0.02 * SR)
    )
    t = 0.0
    while t + 0.1 < seconds:
        i = int(t * SR)
        x[i : i + len(kick)] += kick
        j = int((t + beat / 2) * SR)
        if j + len(hat) <= len(x):
            x[j : j + len(hat)] += hat
        t += beat
    return x


def _chord(freqs: list[float], seconds: float = 30.0) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return sum(np.sin(2 * np.pi * f * t) for f in freqs).astype(np.float32) / len(freqs)


def test_the_tempo_of_a_beat():
    bpm, _ = estimate(_kicks(128.0), SR)
    assert abs(bpm - 128.0) < 0.5


def test_a_slow_beat_is_read_in_the_dj_range():
    bpm, _ = estimate(_kicks(70.0), SR)  # half-time: read as 140, as DJ software does
    assert abs(bpm - 140.0) < 0.7


def test_the_key_of_a_minor_chord_progression():
    # A minor: A C E, then D F A, then E G# B (i, iv, V)
    a = 440.0
    semis = lambda n: a * 2 ** (n / 12)  # noqa: E731
    x = np.concatenate(
        [
            _chord([semis(-12), semis(-9), semis(-5), semis(0)], 8),
            _chord([semis(-7), semis(-4), semis(0)], 4),
            _chord([semis(-5), semis(-1), semis(2)], 4),
            _chord([semis(-12), semis(-9), semis(-5), semis(0)], 8),
        ]
    )
    _, key = estimate(x, SR)
    assert key == "8A"


def test_silence_has_no_estimate():
    assert estimate(np.zeros(SR * 10, dtype=np.float32), SR) == (None, None)


def test_estimates_are_kept_by_file_and_redone_when_it_changes(tmp_path):
    song = tmp_path / "a.wav"
    sf.write(song, _kicks(124.0, 20), SR)
    cache = AnalysisCache(tmp_path / "analysis.json")
    calls = []

    def fake(path):
        calls.append(path)
        return 124.0, "8A"

    assert cache.get(str(song)) is None
    cache.analyse(str(song), estimator=fake)
    assert cache.get(str(song)) == {"bpm": 124.0, "key": "8A"}
    assert AnalysisCache(tmp_path / "analysis.json").get(str(song)) == {"bpm": 124.0, "key": "8A"}

    song.write_bytes(song.read_bytes() + b"\0" * 10)  # the file changed
    assert cache.get(str(song)) is None


def test_a_file_that_cant_be_read_is_not_retried(tmp_path):
    bad = tmp_path / "bad.mp3"
    bad.write_bytes(b"not audio")
    cache = AnalysisCache(tmp_path / "analysis.json")

    cache.analyse(str(bad))

    assert cache.get(str(bad)) == {"bpm": None, "key": None}
