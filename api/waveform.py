"""Compute a Rekordbox-style frequency-coloured waveform for a track.

For each of N time buckets across the whole file we take the amplitude peak and
the low/mid/high band energy, then blend three colours (low→blue, mid→orange,
high→white) by their share. The frontend draws the returned peaks + colours on a
canvas. Cached per path so replaying a track is instant.

This is a desktop/API-layer concern (visualisation), not core domain logic — the
DSP primitives live in dj_agent.quality; this just shapes them for drawing.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
import soundfile as sf

_LOW_HZ = 250  # < 250 Hz  → lows (bass)
_MID_HZ = 4000  # 250-4000  → mids;  > 4000 → highs


@lru_cache(maxsize=64)
def compute(path: str, buckets: int = 1400) -> dict:
    """Per-bucket heights for three overlaid waveform layers (Rekordbox-style):
    {low, mid, high}, each 0..1. A bucket's height is its loudness envelope; the
    dominant band gets the full height (so it forms the silhouette / colour) and
    weaker bands are proportionally shorter. The frontend draws them overlaid."""
    with sf.SoundFile(path) as f:
        sr = f.samplerate
        data = f.read(dtype="float32", always_2d=True)
    mono = data.mean(axis=1) if data.shape[1] > 1 else data[:, 0]
    n = len(mono)
    if n == 0:
        return {"low": [], "mid": [], "high": []}

    edges = np.linspace(0, n, buckets + 1).astype(int)
    env = np.zeros(buckets)  # overall loudness per bucket
    lf = np.zeros(buckets)  # each band's strength relative to the loudest band here
    mf = np.zeros(buckets)
    hf = np.zeros(buckets)
    for i in range(buckets):
        seg = mono[edges[i] : edges[i + 1]]
        if seg.size == 0:
            continue
        env[i] = float(np.max(np.abs(seg)))
        power = np.abs(np.fft.rfft(seg * np.hanning(seg.size))) ** 2
        fr = np.fft.rfftfreq(seg.size, 1 / sr)
        lo = np.sqrt(power[fr < _LOW_HZ].sum())
        mi = np.sqrt(power[(fr >= _LOW_HZ) & (fr < _MID_HZ)].sum())
        hi = np.sqrt(power[fr >= _MID_HZ].sum())
        mb = max(lo, mi, hi) + 1e-9
        lf[i], mf[i], hf[i] = lo / mb, mi / mb, hi / mb

    env = env / (env.max() or 1.0)
    return {"low": (env * lf).tolist(), "mid": (env * mf).tolist(), "high": (env * hf).tolist()}
