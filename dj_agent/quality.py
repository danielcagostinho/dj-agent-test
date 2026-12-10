"""Quality check: spot lossy transcodes by their spectral cutoff.

A "320 kbps" MP3 re-encoded from a 128 source, or a FLAC built from a lossy file
("fake FLAC"), betrays itself with a hard frequency cliff: real lossless audio
has energy up to ~22 kHz, a 128 transcode stops dead around 16 kHz. We measure
that cutoff and judge the true quality: the container and the bitrate tag can
lie, the spectrum can't. Advisory only: a genuinely dark master can look like a
transcode, so the cutoff is shown for the user to judge, and nothing is changed.

Ported from the full dj-agent app (same method and thresholds) with numpy only,
so the tester build doesn't ship scipy/matplotlib: the window draws the
spectrogram from the grid `spectrogram()` returns. Results are kept per file
(until it changes) in the app's own quality.json.
"""

from __future__ import annotations

import base64
import itertools
import json
import threading
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum
from functools import lru_cache
from pathlib import Path

import numpy as np

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_CACHE_PATH = Path(DEFAULT_CONFIG_PATH).parent / "quality.json"

# Lossy encoders lowpass at fixed frequencies whatever the sample rate:
# ~320 → 20.5 kHz, ~256 → 19 kHz, ~192 → 17 kHz, ~128 → 16 kHz.
_FULL_HZ = 20000
_HIGH_HZ = 18500
_MED_HZ = 16500
# A lossless container whose audio stops below this was made from a lossy file.
_LOSSLESS_SUSPECT_HZ = 19500
_LOSSLESS_FORMATS = {"FLAC", "WAV", "WAVE", "AIFF", "AIFFC", "ALAC"}

# Read a window from the middle: enough for a stable spectrum, skipping quiet
# intros, without decoding a whole 10-minute file.
_ANALYZE_SECONDS = 90
_SKIP_SECONDS = 20


class Verdict(Enum):
    FULL = "full"  # energy to ~22 kHz: lossless, or a clean 320
    HIGH = "high"  # ~256
    MEDIUM = "medium"  # ~192
    LOW = "low"  # ~128 or worse
    UNREADABLE = "unreadable"


@dataclass
class QualityReport:
    path: str
    format: str
    sample_rate: int
    cutoff_hz: float
    verdict: Verdict
    estimated: str
    lossless_container: bool
    suspect: bool
    note: str = ""

    def to_dict(self) -> dict:
        return {
            "cutoff_khz": round(self.cutoff_hz / 1000, 1),
            "verdict": self.verdict.value,
            "estimated": self.estimated,
            "suspect": self.suspect,
            "format": self.format,
            "lossless_container": self.lossless_container,
            "note": self.note,
        }


def _welch(samples: np.ndarray, sr: int, nperseg: int) -> tuple[np.ndarray, np.ndarray]:
    """Averaged power spectrum (Hann window, 50% overlap): scipy's Welch, in numpy."""
    nperseg = min(nperseg, len(samples))
    step = max(1, nperseg // 2)
    window = np.hanning(nperseg)
    starts = range(0, len(samples) - nperseg + 1, step)
    power = np.zeros(nperseg // 2 + 1)
    count = 0
    for s in starts:
        power += np.abs(np.fft.rfft(samples[s : s + nperseg] * window)) ** 2
        count += 1
    return np.fft.rfftfreq(nperseg, 1 / sr), power / max(count, 1)


def _spectral_cutoff(
    samples: np.ndarray, sr: int, *, ref_lo: int = 1000, ref_hi: int = 10000, floor_db: float = -55
) -> float:
    """Highest frequency carrying real energy, in Hz: the top of the spectrum
    still within `floor_db` of the mid band's level (1-10 kHz, robust to a
    booming kick). A transcode's cliff drops far below it."""
    if samples.size == 0:
        return 0.0
    freqs, psd = _welch(samples, sr, 16384)
    ref_band = psd[(freqs >= ref_lo) & (freqs <= ref_hi)]
    if ref_band.size == 0 or ref_band.max() == 0:
        return 0.0
    db = 10 * np.log10(psd / np.median(ref_band) + 1e-20)
    above = np.where(db > floor_db)[0]
    return float(freqs[above[-1]]) if above.size else 0.0


def _classify(cutoff_hz: float, sr: int, *, lossless: bool) -> tuple[Verdict, str, bool]:
    """(verdict, estimated quality, suspect) for a cutoff and container.
    Suspect: it delivers less than it promises (a lossless file with a lowpass,
    or a lossy one at ~192 or worse)."""
    if cutoff_hz >= 0.95 * sr / 2:
        cutoff_hz = max(cutoff_hz, _FULL_HZ)  # full-band for its sample rate
    if cutoff_hz >= _FULL_HZ:
        verdict = Verdict.FULL
    elif cutoff_hz >= _HIGH_HZ:
        verdict = Verdict.HIGH
    elif cutoff_hz >= _MED_HZ:
        verdict = Verdict.MEDIUM
    else:
        verdict = Verdict.LOW
    if lossless:
        return (
            verdict,
            "lossless" if verdict is Verdict.FULL else "lossy source",
            (cutoff_hz < _LOSSLESS_SUSPECT_HZ),
        )
    estimated = {
        Verdict.FULL: "~320",
        Verdict.HIGH: "~256",
        Verdict.MEDIUM: "~192",
        Verdict.LOW: "~128 or lower",
    }[verdict]
    return verdict, estimated, verdict in (Verdict.MEDIUM, Verdict.LOW)


def _load_audio(path: str) -> tuple[np.ndarray, int, str]:
    """A mono window from the middle of the file → (samples, sample rate, format)."""
    import soundfile as sf

    with sf.SoundFile(path) as f:
        sr = f.samplerate
        start = min(_SKIP_SECONDS * sr, max(0, f.frames - _ANALYZE_SECONDS * sr))
        f.seek(start)
        data = f.read(frames=_ANALYZE_SECONDS * sr, dtype="float32", always_2d=True)
        fmt = f.format
    return (data.mean(axis=1) if data.shape[1] > 1 else data[:, 0]), sr, fmt


def _decoder() -> Callable:
    return _load_audio  # looked up when used, so it can be swapped (tests)


def _report(path: str, samples: np.ndarray, sr: int, fmt: str) -> QualityReport:
    lossless = fmt.upper() in _LOSSLESS_FORMATS
    cutoff = _spectral_cutoff(samples, sr)
    verdict, estimated, suspect = _classify(cutoff, sr, lossless=lossless)
    note = f"low sample rate ({sr} Hz): high frequencies can't be judged" if sr < 44100 else ""
    return QualityReport(path, fmt, sr, cutoff, verdict, estimated, lossless, suspect, note)


def analyze(path: str, *, load: Callable | None = None) -> QualityReport:
    """One file's spectral cutoff and what it says about its true quality."""
    load = load or _decoder()
    try:
        samples, sr, fmt = load(path)
    except Exception as exc:  # unreadable: say so, don't crash
        return QualityReport(path, "", 0, 0.0, Verdict.UNREADABLE, "", False, False, str(exc))
    return _report(path, samples, sr, fmt)


def spectrogram(
    path: str, *, load: Callable | None = None, width: int = 360, height: int = 220
) -> dict:
    """A spectrogram for the window to draw: `width` time columns by `height`
    frequency rows (row 0 = the highest frequency), each 0-255 for -120..-20 dB,
    base64; plus the quality report (with the cutoff to mark)."""
    samples, sr, fmt = (load or _decoder())(path)
    n = 2048
    hop = max(n // 2, (len(samples) - n) // max(width - 1, 1))
    window = np.hanning(n)
    cols = []
    for start in range(0, max(len(samples) - n, 0) + 1, hop):
        cols.append(np.abs(np.fft.rfft(samples[start : start + n] * window)) ** 2)
        if len(cols) == width:
            break
    spec = np.array(cols).T  # frequency by time
    # Fold the FFT bins into `height` rows (keeping each row's peak), top = high.
    edges = np.linspace(0, spec.shape[0], height + 1).astype(int)
    rows = np.array([spec[a : max(b, a + 1)].max(axis=0) for a, b in itertools.pairwise(edges)])
    db = 10 * np.log10(rows / (n * n / 4) + 1e-12)
    grid = np.clip((db + 120) / 100 * 255, 0, 255).astype(np.uint8)[::-1]
    return {
        "width": grid.shape[1],
        "height": grid.shape[0],
        "data": base64.b64encode(grid.tobytes()).decode(),
        "max_hz": sr / 2,
        "seconds": len(samples) / sr,
        "report": _report(path, samples, sr, fmt).to_dict(),
    }


class QualityCache:
    """Each file's report, kept until the file changes (by size and mtime)."""

    def __init__(self, path: str | Path = DEFAULT_CACHE_PATH):
        self._path = Path(path)
        self._lock = threading.Lock()
        try:
            self._data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}

    @staticmethod
    def _stamp(path: str) -> str:
        st = Path(path).stat()
        return f"{st.st_size}:{st.st_mtime_ns}"

    def known(self, paths: list[str]) -> dict[str, dict]:
        """Saved reports for these files that are still current."""
        out = {}
        with self._lock:
            for p in paths:
                entry = self._data.get(p)
                try:
                    if entry and entry["stamp"] == self._stamp(p):
                        out[p] = entry["report"]
                except OSError:
                    pass
        return out

    def report(self, path: str, *, load: Callable | None = None) -> dict:
        if hit := self.known([path]).get(path):
            return hit
        report = analyze(path, load=load).to_dict()
        self.remember(path, report)
        return report

    def remember(self, path: str, report: dict) -> None:
        with self._lock:
            try:
                self._data[path] = {"stamp": self._stamp(path), "report": report}
            except OSError:
                return
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._data), encoding="utf-8")
            tmp.replace(self._path)


@lru_cache(maxsize=16)
def cached_spectrogram(path: str, stamp: str) -> dict:
    """spectrogram(path), remembered per file version (`stamp`) while the app runs."""
    return spectrogram(path)


class QualityScanner:
    """Checks many files in the background (one at a time), saving each
    report as it goes; `progress` says how far it's got."""

    def __init__(self):
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.progress = {"done": 0, "total": 0}

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def start(self, paths: list[str], cache: QualityCache) -> bool:
        if self.running:
            return False
        todo = [p for p in paths if p not in cache.known(paths)]
        self.progress = {"done": len(paths) - len(todo), "total": len(paths)}
        self._stop.clear()

        def run():
            for p in todo:
                if self._stop.is_set():
                    return
                cache.report(p)
                self.progress["done"] += 1

        self._thread = threading.Thread(target=run, daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop.set()

    def join(self, timeout: float | None = 30) -> None:
        if self._thread:
            self._thread.join(timeout)
