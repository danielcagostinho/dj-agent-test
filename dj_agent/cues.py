"""Cue points worked out from the audio, for tracks going to Rekordbox.

A beat grid first (the BPM, and where the bars start), then the track's
shape read bar by bar from its low end:

- the kick: low-band onsets set the grid's phase;
- the bass: the low band's *median* over each beat. A kick alone is short and
  leaves it low; a bassline fills the beat and lifts it. Bar by bar that
  tells the groove and the drops from the intro, the breakdowns and the outro.

From that map (`find`):

- start: the first bar with music;
- groove: where the bass first comes in (none if it's there from the start);
- drop: the bass back for 8+ bars after a breakdown of 4+ bars;
- build-up: a set number of bars before each drop (from its breakdown's
  start at the earliest);
- outro: where the last section thins out to its groove (melody and vocals
  gone, kick and bass still in), the time to mix out; else 16 bars before
  the bass leaves.

All on bars of the grid. numpy alone, like dj_agent.analysis; the user's
files are only read. Tuned by ear-less checks against Rekordbox's own beat
grids (BPM and beat) and bar maps of house, tech house and bass tracks.
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_CUES_PATH = Path(DEFAULT_CONFIG_PATH).parent / "cues.json"
# Bumped when the rules change, so tracks are analysed again by the new ones
# (2: sections in 4-bar blocks; 3: 4-bar breakdowns, the outro where the
# groove is left alone).
RULES = 3

_SR = 11025  # analysis rate: the low end and the kick are well below it
_N, _HOP = 1024, 128
_LOW = (30.0, 150.0)  # kick and bass
_MID = (300.0, 5000.0)  # melody, vocals, stabs
_HIGH_DB = -6.0  # a bar this close to the track's loud bass has its bass in
_MIN_RUN = 8  # bars: a section (a drop, an outro) is at least this
_MIN_BREAK = 4  # bars: a breakdown before a drop is at least this
_GAP = 2  # bars: a dip this short inside a section is a fill, not a break
_BLOCK = 4  # bars: sections are read in blocks this long (half a phrase)
KINDS = ("start", "groove", "buildup", "drop", "outro")


# Where Rekordbox puts a file's beats relative to this decode (seconds),
# measured against its own grids on 140 tracks: 0.010 earlier for any file
# (the kick's attack against our frames), and an MP3 with an encoder's
# gapless header, which the decoder here honours and Rekordbox doesn't,
# later by that much: LAME's 0.043 (39 tracks), others' 0.026 (25).
_LATE = -0.010
_GAPLESS_LATE = {"lame": 0.043, "other": 0.026}


def _gapless(path: str) -> str | None:
    """An MP3's gapless header: "lame", "other" (Xing/Info without LAME's
    part), or None."""
    if not path.lower().endswith(".mp3"):
        return None
    try:
        with open(path, "rb") as f:
            head = f.read(10)
            skip = 0
            if head[:3] == b"ID3":
                skip = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9])
            f.seek(skip)
            buf = f.read(4096)
    except OSError:
        return None
    sync = next(
        (i for i in range(len(buf) - 1) if buf[i] == 0xFF and buf[i + 1] & 0xE0 == 0xE0), -1
    )
    if sync < 0:
        return None
    for tag in (b"Xing", b"Info"):
        at = buf.find(tag, sync, sync + 200)
        if at >= 0:
            return "lame" if buf.find(b"LAME", at, at + 200) >= 0 else "other"
    return None


def offset(path: str) -> float:
    """Seconds to add to a time found here to get Rekordbox's for the file."""
    return _LATE + _GAPLESS_LATE.get(_gapless(path) or "", 0.0)


def _decode(path: str) -> tuple[np.ndarray, float]:
    """A file libsndfile can't read (AAC, some MP3s), through the system's
    decoder: macOS's afconvert, else ffmpeg if installed. Into a temporary
    WAV; the file itself is only read."""
    import shutil
    import subprocess
    import tempfile

    import soundfile as sf

    with tempfile.TemporaryDirectory() as tmp:
        out = str(Path(tmp) / "x.wav")
        if shutil.which("afconvert"):
            cmd = ["afconvert", "-f", "WAVE", "-d", "LEI16", path, out]
        elif shutil.which("ffmpeg"):
            cmd = ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", out]
        else:
            raise RuntimeError("no decoder for this file")
        subprocess.run(cmd, check=True, capture_output=True, timeout=120)
        data, sr = sf.read(out, dtype="float32", always_2d=True)
    return data, sr


def load(path: str) -> tuple[np.ndarray, float]:
    """The whole file, mono, at about _SR."""
    import soundfile as sf

    try:
        data, sr = sf.read(path, dtype="float32", always_2d=True)
    except (sf.LibsndfileError, RuntimeError):
        data, sr = _decode(path)
    x = data.mean(axis=1)
    step = max(1, round(sr / _SR))
    if step > 1:
        n = len(x) // step * step
        x = x[:n].reshape(-1, step).mean(axis=1)
    return x, sr / step


@dataclass
class Grid:
    bpm: float
    first: float  # seconds: a bar's 1 (any bar's; bars are counted from it)
    beat: float  # seconds per beat

    @property
    def bar(self) -> float:
        return 4 * self.beat

    def time_of_bar(self, bar: int) -> float:
        return self.first + bar * self.bar


@dataclass
class Cue:
    kind: str  # one of KINDS
    time: float  # seconds
    bar: int  # counted from the track's first bar (0)


@dataclass
class Shape:
    grid: Grid
    # Bass per bar (dB from the loud bass), from the bar the music starts in.
    bars: list[float] = field(default_factory=list)
    # The rest above it (melody, vocals, hats) per bar, the same way.
    mids: list[float] = field(default_factory=list)


def _low_envelope(
    x: np.ndarray, sr: float, n: int = _N, hop: int = _HOP, band_hz: tuple = _LOW
) -> tuple[np.ndarray, float, float]:
    """Low-band (or `band_hz`) energy per frame, frames per second, and the
    time of frame 0 (a frame's middle)."""
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::hop] * np.hanning(n)
    freqs = np.fft.rfftfreq(n, 1 / sr)
    band = (freqs >= band_hz[0]) & (freqs <= band_hz[1])
    power = (np.abs(np.fft.rfft(frames, axis=1))[:, band] ** 2).sum(axis=1)
    return power, sr / hop, n / 2 / sr


def _onsets(power: np.ndarray) -> np.ndarray:
    level = np.log1p(power / (np.percentile(power, 95) + 1e-12) * 1000)
    return np.maximum(np.diff(level, prepend=level[0]), 0)


def _comb(onset: np.ndarray, rate: float, bpm: float, phase: np.ndarray) -> np.ndarray:
    """Mean onset strength on the beats of `bpm` from each phase (frames)."""
    period = 60 * rate / bpm
    k = np.arange(int((len(onset) - 1 - period) / period))
    idx = phase[:, None] + k[None, :] * period
    return np.interp(idx, np.arange(len(onset)), onset).mean(axis=1)


def _per_beat(power: np.ndarray, rate: float, t0: float, first: float, beat: float) -> np.ndarray:
    """The low band's median over each beat from `first` (dB from the loud
    beats): high where a bassline fills the beat, low for a kick alone."""
    n = int((len(power) / rate + t0 - first) / beat)
    out = np.empty(max(n, 0))
    for i in range(len(out)):
        a = int((first + i * beat - t0) * rate)
        seg = power[max(a, 0) : max(int(a + beat * rate), 1)]
        out[i] = np.median(seg) if len(seg) else 0.0
    ref = np.percentile(out, 90) if len(out) else 1.0
    return 10 * np.log10(out / (ref + 1e-12) + 1e-9)


def _begins(x: np.ndarray, sr: float) -> float:
    """When the music starts (seconds): the first moment above -40 dB of its
    loudest."""
    frame = max(1, int(sr * 0.05))
    rms = np.sqrt(np.convolve(x**2, np.ones(frame) / frame, mode="same"))
    audible = np.flatnonzero(rms > rms.max() * 0.01)
    return float(audible[0] / sr) if len(audible) else 0.0


def grid(x: np.ndarray, sr: float, bpm_hint: float) -> Grid:
    """The beat grid near `bpm_hint` (a whole BPM where the track is one, as
    most dance music is), its bars counted from the music's first beat."""
    power, rate, t0 = _low_envelope(x, sr)
    onset = _onsets(power)

    best = (-1.0, bpm_hint, 0.0)
    for bpm in np.arange(bpm_hint - 0.5, bpm_hint + 0.501, 0.01):
        period = 60 * rate / bpm
        phases = np.arange(0, period, 0.25)
        score = _comb(onset, rate, bpm, phases)
        i = int(np.argmax(score))
        if score[i] > best[0]:
            best = (float(score[i]), float(bpm), float(phases[i]))
    _, bpm, phase = best
    if abs(bpm - round(bpm)) < 0.06:
        # Whole BPMs: the grid's phase again at exactly that tempo.
        bpm = float(round(bpm))
        period = 60 * rate / bpm
        phases = np.arange(0, period, 0.25)
        phase = float(phases[int(np.argmax(_comb(onset, rate, bpm, phases)))])
    beat = 60 / bpm
    # Finer: the kick's attack, in short frames, near the phase found.
    fine, frate, ft0 = _low_envelope(x, sr, n=256, hop=16)
    at = t0 + phase / rate
    tries = np.arange(at - 0.06, at + 0.06, 0.001)
    score = _comb(_onsets(fine), frate, bpm, (tries - ft0) * frate)
    first_beat = float(tries[int(np.argmax(score))]) % beat
    # Which beat is the 1: the one the music starts on. Rekordbox mostly
    # counts so too (49 of 54 the same; going by where the bass changes, 45).
    which = int(np.floor((_begins(x, sr) + 0.1 - first_beat) / beat)) % 4
    return Grid(bpm=bpm, first=first_beat + which * beat, beat=beat)


def shape(x: np.ndarray, sr: float, g: Grid) -> Shape:
    """The bass bar by bar, from the track's first bar with music."""
    power, rate, t0 = _low_envelope(x, sr)
    begins = _begins(x, sr)
    # The grid's 1 at or just after the music begins (a pickup before it is
    # less than a bar).
    first = g.first + np.floor((begins + 0.1 - g.first) / g.bar) * g.bar
    beats = _per_beat(power, rate, t0, first, g.beat)
    bars = beats[: len(beats) // 4 * 4].reshape(-1, 4).mean(axis=1)
    # Above the bass, the mean (not the median: hats and stabs count).
    mid, mrate, mt0 = _low_envelope(x, sr, band_hz=_MID)
    per_bar = []
    for i in range(len(bars)):
        a = int((first + i * g.bar - mt0) * mrate)
        seg = mid[max(a, 0) : max(int(a + g.bar * mrate), 1)]
        per_bar.append(float(np.mean(seg)) if len(seg) else 0.0)
    m = np.array(per_bar)
    ref = np.percentile(m, 90) if len(m) else 1.0
    mids = 10 * np.log10(m / (ref + 1e-12) + 1e-9)
    return Shape(
        grid=Grid(g.bpm, float(first), g.beat),
        bars=[float(b) for b in bars],
        mids=[float(v) for v in mids],
    )


def _runs(high: list[bool]) -> list[tuple[int, int, bool]]:
    """(from, to, high) runs: a hit of _GAP bars or fewer inside a breakdown
    taken out, then a dip of _GAP bars or fewer inside a section filled in
    (a fill)."""
    h = list(high)
    for i in range(len(h)):
        if h[i] and i > 0 and not h[i - 1]:
            j = i
            while j < len(h) and h[j]:
                j += 1
            if j < len(h) and j - i <= _GAP:
                for k in range(i, j):
                    h[k] = False
    for i in range(len(h)):
        if not h[i]:
            j = i
            while j < len(h) and not h[j]:
                j += 1
            if i > 0 and j < len(h) and j - i <= _GAP and h[i - 1]:
                for k in range(i, j):
                    h[k] = True
    out: list[tuple[int, int, bool]] = []
    for i, v in enumerate(h):
        if out and out[-1][2] == v:
            out[-1] = (out[-1][0], i + 1, v)
        else:
            out.append((i, i + 1, v))
    return out


@dataclass
class Sections:
    """Where a track's parts start (seconds, at Rekordbox's times for the
    file), what `place` turns into cues by the user's choices."""

    bar: float  # seconds per bar
    bpm: float
    start: float
    seconds: float = 0.0  # the track's length
    groove: float | None = None
    drops: list[tuple[float, int]] = field(default_factory=list)  # (time, breakdown bars)
    outro: float | None = None

    def to_dict(self) -> dict:
        return {
            "bar": self.bar,
            "bpm": self.bpm,
            "start": self.start,
            "seconds": self.seconds,
            "groove": self.groove,
            "drops": [list(d) for d in self.drops],
            "outro": self.outro,
        }

    @classmethod
    def from_dict(cls, d: dict) -> Sections:
        return cls(
            bar=float(d["bar"]),
            bpm=float(d["bpm"]),
            start=float(d["start"]),
            seconds=float(d.get("seconds") or 0.0),
            groove=d.get("groove"),
            drops=[(float(t), int(n)) for t, n in d.get("drops") or []],
            outro=d.get("outro"),
        )


def find(s: Shape, *, late: float = 0.0) -> Sections:
    """A track's sections from its shape (see the module's notes); `late` is
    added to every time (`offset`)."""
    g = s.grid
    bars = s.bars

    def at(bar: int) -> float:
        return round(max(0.0, g.time_of_bar(bar) + late), 3)

    out = Sections(bar=g.bar, bpm=g.bpm, start=at(0))
    # Bar by bar (a hit in a breakdown and a fill in a section smoothed
    # out), then in 4-bar blocks from the start, as phrases go: a block has
    # its bass in when 3 of its 4 bars do. A bar or two of bass at a
    # breakdown's edge, or bass flickering through it, doesn't split it.
    high = [False] * len(bars)
    for f, t, v in _runs([b >= _HIGH_DB for b in bars]):
        high[f:t] = [v] * (t - f)
    runs = [(f * _BLOCK, min(t * _BLOCK, len(bars)), v) for f, t, v in _block_runs(_blocks(high))]
    long_high = [r for r in runs if r[2] and r[1] - r[0] >= _MIN_RUN]
    if not long_high:
        return out
    groove = long_high[0][0]
    if groove >= _BLOCK:
        out.groove = at(groove)
    for r in long_high[1:]:
        before = next((x for x in runs if x[1] == r[0] and not x[2]), None)
        if before and before[1] - before[0] >= _MIN_BREAK:
            out.drops.append((at(r[0]), before[1] - before[0]))
    # The outro: where the last section thins out to its groove (the
    # melody and vocals gone, the kick and bass still in), the time to mix
    # out. Else 16 bars before the bass leaves (or the track ends).
    a, b = long_high[-1][0], long_high[-1][1]
    mids = s.mids[: len(bars)]
    outro = None
    if mids:
        mid_blocks = _blocks([v >= _HIGH_DB for v in mids])
        k_from = a // _BLOCK + _MIN_RUN // _BLOCK
        for k in range(k_from, (b + _BLOCK - 1) // _BLOCK):
            if mid_blocks[k - 1] and not any(mid_blocks[k : b // _BLOCK]):
                outro = k * _BLOCK
                break
    if outro is None or b - outro < _MIN_RUN:
        outro = b - 2 * _MIN_RUN if b - 2 * _MIN_RUN >= a + _MIN_RUN else None
    if outro is not None and (not out.drops or at(outro) > out.drops[-1][0]):
        out.outro = at(outro)
    return out


def _blocks(flags: list[bool]) -> list[bool]:
    """Bars in 4-bar blocks from the start, as phrases go: in when 3 of its
    bars are, out when 3 aren't, and a 2-2 block goes with the one before.
    A bar or two at a section's edge, or flickering through it, doesn't
    split it."""
    out: list[bool] = []
    for i in range(0, len(flags), _BLOCK):
        n = sum(flags[i : i + _BLOCK])
        size = len(flags[i : i + _BLOCK])
        if n >= size - 1 and n > size / 2:
            out.append(True)
        elif n <= 1:
            out.append(False)
        else:
            out.append(out[-1] if out else n * 2 >= size)
    return out


def _block_runs(blocks: list[bool]) -> list[tuple[int, int, bool]]:
    out: list[tuple[int, int, bool]] = []
    for i, v in enumerate(blocks):
        if out and out[-1][2] == v:
            out[-1] = (out[-1][0], i + 1, v)
        else:
            out.append((i, i + 1, v))
    return out


def analyse(path: str, bpm_hint: float) -> Sections:
    """A file's sections, at Rekordbox's times for it."""
    x, sr = load(path)
    out = find(shape(x, sr, grid(x, sr, bpm_hint)), late=offset(path))
    out.seconds = round(len(x) / sr, 3)
    return out


# Rekordbox's hot cue colours (as it writes them in its XML).
COLOURS: dict[str, tuple[int, int, int]] = {
    "pink": (255, 55, 111),
    "red": (230, 40, 40),
    "orange": (224, 100, 27),
    "yellow": (195, 175, 4),
    "green": (40, 226, 20),
    "aqua": (48, 210, 110),
    "blue": (48, 90, 255),
    "purple": (170, 114, 255),
}
LABELS = {
    "start": "Start",
    "groove": "Groove",
    "buildup": "Build-up",
    "drop": "Drop",
    "outro": "Outro",
}
HOT_CUES = 8  # A to H
BUILDUP_BARS = (4, 8, 16, 32)


def default_prefs() -> dict:
    return {
        "on": False,
        "buildup_bars": 8,
        "kinds": {
            "start": {"on": True, "colour": "green"},
            "groove": {"on": True, "colour": "blue"},
            "buildup": {"on": True, "colour": "yellow"},
            "drop": {"on": True, "colour": "red"},
            "outro": {"on": True, "colour": "purple"},
        },
    }


def clean_prefs(d: dict | None) -> dict:
    """The user's cue choices, anything unknown or missing as the default."""
    out = default_prefs()
    if not isinstance(d, dict):
        return out
    out["on"] = bool(d.get("on", out["on"]))
    if d.get("buildup_bars") in BUILDUP_BARS:
        out["buildup_bars"] = d["buildup_bars"]
    for kind, mine in (d.get("kinds") or {}).items():
        if kind in out["kinds"] and isinstance(mine, dict):
            k = out["kinds"][kind]
            k["on"] = bool(mine.get("on", k["on"]))
            if mine.get("colour") in COLOURS:
                k["colour"] = mine["colour"]
    return out


# Which cues get the hot cue pads first; the rest are memory cues.
_PRIORITY = ("drop", "start", "groove", "outro", "buildup")


def place(s: Sections, prefs: dict) -> list[dict]:
    """Cues for a track's sections by the user's choices, each named and
    coloured by its kind ("Drop 2"). Every drop is placed. Hot cues A to H
    in time order, drops first, then start, groove, outro and build-ups;
    any that don't fit are memory cues (`num` -1)."""
    p = clean_prefs(prefs)
    kinds = p["kinds"]
    on = {k for k, v in kinds.items() if v["on"]}
    marks: list[tuple[str, str, float]] = []  # (kind, number, time)
    if "start" in on:
        marks.append(("start", "", s.start))
    if "groove" in on and s.groove is not None:
        marks.append(("groove", "", s.groove))
    if "outro" in on and s.outro is not None:
        marks.append(("outro", "", s.outro))
    drops = sorted(t for t, _ in s.drops)
    breaks = dict(s.drops)
    for n, t in enumerate(drops, 1):
        label = str(n) if len(drops) > 1 else ""
        # Not before its breakdown starts (a short one: from its start).
        back = round(t - min(p["buildup_bars"], breaks[t]) * s.bar, 3)
        if "buildup" in on and back > s.start + s.bar / 2:
            marks.append(("buildup", label, back))
        if "drop" in on:
            marks.append(("drop", label, t))
    ranked = sorted(marks, key=lambda m: (_PRIORITY.index(m[0]), m[2]))
    hot = sorted(ranked[:HOT_CUES], key=lambda m: m[2])
    memory = sorted(ranked[HOT_CUES:], key=lambda m: m[2])
    out = []
    for slot, (kind, n, t) in [*enumerate(hot), *((-1, m) for m in memory)]:
        out.append(
            {
                "name": f"{LABELS[kind]} {n}".strip(),
                "kind": kind,
                "time": t,
                "num": slot,
                "rgb": COLOURS[kinds[kind]["colour"]],
            }
        )
    return out


_ACAPELLA = re.compile(r"\ba\s?cap+el+a\b|\bacapella\b|\bvocals? only\b", re.IGNORECASE)


def is_acapella(text: str) -> bool:
    """An acapella (by its name): no beat to cue, so it gets no cues."""
    return bool(_ACAPELLA.search(text or ""))


class CueCache:
    """Sections by file (path + mtime), saved as they're found: the app's own
    cues.json. `hints` are BPMs to start the grid from (the library's tags
    or estimates); without one it's estimated from the audio."""

    def __init__(self, path: str | Path = DEFAULT_CUES_PATH):
        self.path = Path(path)
        self._lock = threading.Lock()
        self.hints: dict[str, float] = {}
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

    def known(self, path: str) -> bool:
        """Analysed as the file is now (found or not)."""
        entry = self._data.get(path)
        return bool(entry) and entry.get("m") == self._mtime(path) and entry.get("v") == RULES

    def get(self, path: str) -> Sections | None:
        entry = self._data.get(path)
        if not self.known(path) or not entry.get("s"):
            return None
        return Sections.from_dict(entry["s"])

    def analyse(self, path: str) -> None:
        try:
            bpm = self.hints.get(path)
            if not bpm:
                from dj_agent.analysis import estimate_file

                bpm = estimate_file(path)[0]
            found = analyse(path, round(float(bpm))).to_dict() if bpm else None
        except Exception:  # unreadable here (e.g. AAC): remembered, not retried
            found = None
        with self._lock:
            self._data[path] = {"m": self._mtime(path), "v": RULES, "s": found}
            tmp = self.path.with_suffix(".tmp")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(self._data), encoding="utf-8")
            tmp.replace(self.path)
