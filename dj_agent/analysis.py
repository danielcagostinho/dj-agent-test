"""BPM and key estimated from the audio, for tracks whose tags don't say.

Tags first (dj_agent.tags.read_bpm_key): DJ software (Rekordbox, Mixed In Key,
Traktor…) writes both, and they're better than this. Here, two minutes from
the middle of the file are analysed with numpy alone (no extra libraries, so
Windows and macOS builds stay small):

- BPM: spectral-flux onsets, their autocorrelation scored at each candidate
  tempo and its multiples, read in the DJ range 85-175 (half-time 70 → 140).
  Checked against 152 tagged library tracks: 97% within 1 BPM.
- Key: a chroma (energy per pitch class) from whitened spectral peaks,
  correlated with the EDMA key profiles (Faraldo et al., made for electronic
  music), leaning slightly to minor as dance music mostly is. Against 155
  tagged tracks: 65% the same key, ~75% the same or a mixable neighbour.
  The window shows these as estimates.

Results are the app's own data (`analysis.json`), kept by path and mtime; the
user's files are only read.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from pathlib import Path

import numpy as np

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.keys import camelot

DEFAULT_ANALYSIS_PATH = Path(DEFAULT_CONFIG_PATH).parent / "analysis.json"

_SKIP_SECONDS = 30
_ANALYSE_SECONDS = 120
_BPM_RANGE = (85.0, 175.0)
_MINOR_LEAN = 0.1

# EDMA profiles (Faraldo, Gómez, Jordà, Herrera 2016), tonic first.
_MAJOR = np.array(
    [0.1652, 0.0475, 0.0829, 0.0669, 0.0999, 0.0927, 0.0529, 0.1316, 0.0522, 0.0744, 0.0694, 0.0643]
)
_MINOR = np.array(
    [0.1724, 0.0400, 0.0761, 0.1200, 0.0562, 0.0853, 0.0498, 0.1345, 0.0746, 0.0500, 0.0919, 0.0547]
)


def load_middle(path: str) -> tuple[np.ndarray, int]:
    """Up to two minutes of mono audio from the middle of the file."""
    import soundfile as sf

    with sf.SoundFile(path) as f:
        sr = f.samplerate
        start = min(_SKIP_SECONDS * sr, max(0, f.frames - _ANALYSE_SECONDS * sr))
        f.seek(start)
        data = f.read(frames=_ANALYSE_SECONDS * sr, dtype="float32", always_2d=True)
    return data.mean(axis=1), sr


def _frames(x: np.ndarray, n: int, hop: int) -> np.ndarray:
    return np.lib.stride_tricks.sliding_window_view(x, n)[::hop] * np.hanning(n)


def _bpm(x: np.ndarray, sr: int) -> float | None:
    n, hop = 1024, 256
    if len(x) < sr * 8:
        return None
    mag = np.log1p(100 * np.abs(np.fft.rfft(_frames(x, n, hop), axis=1)))
    flux = np.maximum(np.diff(mag, axis=0), 0).sum(axis=1)
    flux = np.maximum(flux - np.convolve(flux, np.ones(16) / 16, mode="same"), 0)
    if not flux.any():
        return None
    m = len(flux)
    ac = np.fft.irfft(np.abs(np.fft.rfft(flux, 2 * m)) ** 2)[:m]
    rate = sr / hop
    candidates = np.arange(*_BPM_RANGE, 0.05)
    period = 60 * rate / candidates  # in frames
    lags = np.arange(m)
    score = sum(np.interp(k * period, lags, ac) for k in (1, 2, 3, 4))
    bpm = float(candidates[int(np.argmax(score))])
    return float(round(bpm)) if abs(bpm - round(bpm)) < 0.15 else round(bpm, 1)


def _moving_average(m: np.ndarray, width: int) -> np.ndarray:
    c = np.cumsum(np.pad(m, ((0, 0), (width // 2 + 1, width // 2))), axis=1)
    return (c[:, width:] - c[:, :-width]) / width


def _key(x: np.ndarray, sr: int) -> str | None:
    n, hop = 16384, 8192
    if len(x) < n * 2:
        return None
    freqs = np.fft.rfftfreq(n, 1 / sr)
    band = (freqs > 80) & (freqs < 5000)
    power = np.abs(np.fft.rfft(_frames(x, n, hop), axis=1))[:, band] ** 2
    # Whiten (drums and noise are broadband), then keep spectral peaks only.
    power = np.maximum(power - _moving_average(power, 15), 0)
    peaks = np.zeros_like(power, dtype=bool)
    peaks[:, 1:-1] = (power[:, 1:-1] > power[:, :-2]) & (power[:, 1:-1] >= power[:, 2:])
    power *= peaks
    pitch_class = (np.round(12 * np.log2(freqs[band] / 440)) + 9).astype(int) % 12
    per_frame = np.stack([np.bincount(pitch_class, weights=row, minlength=12) for row in power])
    totals = per_frame.sum(axis=1, keepdims=True)
    chroma = (per_frame / np.maximum(totals, 1e-12)).sum(axis=0)
    if not chroma.any():
        return None
    best = max(
        (
            np.corrcoef(chroma, np.roll(profile, tonic))[0, 1] + (_MINOR_LEAN if minor else 0),
            tonic,
            minor,
        )
        for tonic in range(12)
        for minor, profile in ((False, _MAJOR), (True, _MINOR))
    )
    return camelot(best[1], minor=best[2])


def estimate(x: np.ndarray, sr: int) -> tuple[float | None, str | None]:
    """(BPM, Camelot key) of mono samples; (None, None) for silence."""
    if not len(x) or float(np.abs(x).max()) < 1e-4:
        return None, None
    return _bpm(x, sr), _key(x, sr)


def estimate_file(path: str) -> tuple[float | None, str | None]:
    return estimate(*load_middle(path))


class AnalysisCache:
    """Estimates by file (path + mtime), saved as they're made."""

    def __init__(self, path: str | Path = DEFAULT_ANALYSIS_PATH):
        self.path = Path(path)
        self._lock = threading.Lock()
        try:
            self._data: dict = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}

    @staticmethod
    def _mtime(path: str) -> float | None:
        try:
            return Path(path).stat().st_mtime
        except OSError:
            return None

    def get(self, path: str) -> dict | None:
        """{"bpm", "key"} for this file as it is now, or None if not analysed."""
        entry = self._data.get(path)
        if not entry or entry.get("m") != self._mtime(path):
            return None
        return {"bpm": entry.get("bpm"), "key": entry.get("key")}

    def analyse(self, path: str, *, estimator: Callable | None = None) -> dict:
        try:
            bpm, key = (estimator or estimate_file)(path)
        except Exception:  # unreadable here (e.g. AAC): remembered, not retried
            bpm, key = None, None
        with self._lock:
            self._data[path] = {"m": self._mtime(path), "bpm": bpm, "key": key}
            tmp = self.path.with_suffix(".tmp")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(self._data), encoding="utf-8")
            tmp.replace(self.path)
        return {"bpm": bpm, "key": key}


class AnalysisScanner:
    """Analyses files one at a time in the background (a short pause between,
    so playback and the window stay smooth)."""

    def __init__(self, *, pause: float = 0.2):
        self.pause = pause
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.progress = {"done": 0, "total": 0}

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def start(self, paths: list[str], cache, *, done: Callable[[], None] | None = None) -> bool:
        """Analyse `paths` into `cache` (anything with `analyse(path)`), then
        call `done` if every one was."""
        if self.running or not paths:
            return False
        self.progress = {"done": 0, "total": len(paths)}
        self._stop.clear()

        def run() -> None:
            for p in paths:
                if self._stop.wait(self.pause):
                    return
                cache.analyse(p)
                self.progress["done"] += 1
            if done:
                done()

        self._thread = threading.Thread(target=run, daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop.set()

    def join(self, timeout: float | None = 30) -> None:
        if self._thread:
            self._thread.join(timeout)
