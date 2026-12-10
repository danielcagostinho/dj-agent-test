"""Tests for the quality check (dj_agent.quality): spot lossy transcodes by
their spectral cutoff, ported from the full dj-agent app (numpy only here, no
scipy), plus the spectrogram the window draws."""

from __future__ import annotations

import base64

import numpy as np

from dj_agent import quality
from dj_agent.quality import QualityCache, Verdict


def _noise(seconds: float, sr: int = 44100) -> np.ndarray:
    return np.random.default_rng(1234).standard_normal(int(seconds * sr))


def _brickwall(samples: np.ndarray, sr: int, cut_hz: float) -> np.ndarray:
    """Hard-lowpass by zeroing FFT bins above cut_hz: a transcode's cliff."""
    spec = np.fft.rfft(samples)
    freqs = np.fft.rfftfreq(len(samples), 1 / sr)
    spec[freqs > cut_hz] = 0
    return np.fft.irfft(spec, n=len(samples))


def _fake_load(samples, sr, fmt):
    return lambda _path: (samples, sr, fmt)


def test_full_band_signal_has_cutoff_near_nyquist():
    assert quality._spectral_cutoff(_noise(2.0), 44100) > 21000


def test_lowpassed_at_16k_reads_as_16k():
    sig = _brickwall(_noise(2.0), 44100, 16000)
    assert 15500 < quality._spectral_cutoff(sig, 44100) < 16500


def test_lowpassed_at_20k_reads_as_20k():
    sig = _brickwall(_noise(2.0), 44100, 20000)
    assert 19500 < quality._spectral_cutoff(sig, 44100) < 20500


def test_full_spectrum_flac_is_lossless_not_suspect():
    assert quality._classify(21500, 44100, lossless=True) == (Verdict.FULL, "lossless", False)


def test_lowpassed_flac_is_a_suspect_transcode():
    _v, estimated, suspect = quality._classify(16000, 44100, lossless=True)
    assert (estimated, suspect) == ("lossy source", True)


def test_clean_320_mp3_is_not_suspect():
    assert quality._classify(20500, 44100, lossless=False) == (Verdict.FULL, "~320", False)


def test_128kbps_mp3_is_low_and_suspect():
    verdict, _e, suspect = quality._classify(15500, 44100, lossless=False)
    assert (verdict, suspect) == (Verdict.LOW, True)


def test_analyze_flags_a_transcoded_flac(tmp_path):
    sig = _brickwall(_noise(2.0), 44100, 16000)
    report = quality.analyze(str(tmp_path / "fake.flac"), load=_fake_load(sig, 44100, "FLAC"))
    assert report.suspect is True
    assert report.lossless_container is True
    assert 15500 < report.cutoff_hz < 16500


def test_analyze_unreadable_file_is_reported_not_raised(tmp_path):
    def boom(_path):
        raise RuntimeError("corrupt")

    report = quality.analyze(str(tmp_path / "bad.flac"), load=boom)
    assert (report.verdict, report.suspect) == (Verdict.UNREADABLE, False)


def test_the_spectrogram_shows_where_a_transcode_stops(tmp_path):
    sr = 44100
    sig = _brickwall(_noise(4.0, sr), sr, 16000)
    spec = quality.spectrogram(str(tmp_path / "x.mp3"), load=_fake_load(sig, sr, "MP3"))

    assert spec["max_hz"] == sr / 2
    rows, cols = spec["height"], spec["width"]
    grid = np.frombuffer(base64.b64decode(spec["data"]), dtype=np.uint8).reshape(rows, cols)
    # Row 0 is the top (highest frequency). Above 16 kHz it's dark, below it isn't.
    top = grid[: int(rows * (1 - 17000 / (sr / 2)))].mean()
    bottom = grid[int(rows * (1 - 15000 / (sr / 2))) :].mean()
    assert bottom > top + 50
    assert 15.5 < spec["report"]["cutoff_khz"] < 16.5


def test_results_are_kept_until_the_file_changes(tmp_path):
    song = tmp_path / "a.mp3"
    song.write_bytes(b"x")
    calls = []

    def load(path):
        calls.append(path)
        return _noise(2.0), 44100, "MP3"

    cache = QualityCache(tmp_path / "quality.json")
    first = cache.report(str(song), load=load)
    cache.report(str(song), load=load)
    assert len(calls) == 1
    assert QualityCache(tmp_path / "quality.json").known([str(song)])[str(song)] == first

    song.write_bytes(b"changed")
    import os

    os.utime(song, (1, 1))
    cache.report(str(song), load=load)
    assert len(calls) == 2


def test_the_api_checks_one_file_and_scans_the_library(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    lib = tmp_path / "lib"
    lib.mkdir()
    for name in ("A - One.mp3", "B - Two.flac"):
        (lib / name).write_bytes(b"x")
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    monkeypatch.setattr(server, "quality_cache", QualityCache(tmp_path / "q.json"))
    sig = _brickwall(_noise(3.0), 44100, 16000)
    monkeypatch.setattr(
        quality, "_load_audio", lambda p: (sig, 44100, "FLAC" if p.endswith("flac") else "MP3")
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    one = client.get("/api/quality", params={"path": str(lib / "B - Two.flac")}).json()
    assert one["report"]["suspect"] is True
    assert one["report"]["estimated"] == "lossy source"
    assert one["spectrogram"]["width"] > 0
    assert client.get("/api/quality", params={"path": "/etc/passwd"}).status_code == 403

    client.post("/api/quality/scan")
    server.quality_scanner.join()
    state = client.get("/api/quality/results").json()
    assert state["running"] is False
    assert (state["done"], state["total"]) == (2, 2)
    assert set(state["reports"]) == {str(lib / "A - One.mp3"), str(lib / "B - Two.flac")}
