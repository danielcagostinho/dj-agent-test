"""Cue points from the audio (dj_agent/cues.py), on a made-up track whose
shape is known, and how the user's choices place them."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from dj_agent import cues

SR = 44100
BPM = 128.0
BAR = 4 * 60 / BPM  # 1.875 s


def _track(path: Path, plan: list[tuple]) -> Path:
    """A WAV of (bars, kick, bass[, melody]) sections at 128 BPM: a 55 Hz
    kick on each beat, a sustained 45 Hz bassline, an 880 Hz melody, and a
    quiet hi-hat throughout (so a breakdown isn't silence)."""
    import soundfile as sf

    beat = int(SR * 60 / BPM)
    out = []
    t_kick = np.arange(int(SR * 0.12)) / SR
    kick = np.sin(2 * np.pi * 55 * t_kick) * np.exp(-t_kick * 30)
    for bars, has_kick, has_bass, *melody in plan:
        n = bars * 4 * beat
        t = np.arange(n) / SR
        x = 0.02 * np.sin(2 * np.pi * 6000 * t) * (np.arange(n) % (beat // 2) < 400)
        if has_bass:
            x += 0.3 * np.sin(2 * np.pi * 45 * t)
        if melody and melody[0]:
            x += 0.15 * np.sin(2 * np.pi * 880 * t)
        if has_kick:
            for b in range(bars * 4):
                x[b * beat : b * beat + len(kick)] += 0.8 * kick
        out.append(x)
    sf.write(str(path), np.concatenate(out).astype(np.float32), SR)
    return path


@pytest.fixture(scope="module")
def tune(tmp_path_factory):
    # Intro (kick), groove (bass in), breakdown, drop, a 4-bar breakdown,
    # drop, the same groove without its melody (time to mix out), outro.
    return _track(
        tmp_path_factory.mktemp("cues") / "tune.wav",
        [
            (16, True, False),
            (16, True, True),
            (16, False, False),
            (16, True, True, True),
            (4, False, False),
            (8, True, True, True),
            (8, True, True),
            (16, True, False),
        ],
    )


def test_a_tracks_sections_are_found_on_its_bars(tune):
    s = cues.analyse(str(tune), 128)
    assert s.bpm == 128.0
    late = cues.offset(str(tune))
    assert s.start == pytest.approx(0 + late, abs=0.02)
    assert s.groove == pytest.approx(16 * BAR + late, abs=0.02)
    # Each drop, with the breakdown before it in bars: a short one too.
    assert [(round(t - late, 1), n) for t, n in s.drops] == [
        (round(48 * BAR, 1), 16),
        (round(68 * BAR, 1), 4),
    ]
    # The outro: the melody gone, the groove still in.
    assert s.outro == pytest.approx(76 * BAR + late, abs=0.02)
    assert s.seconds == pytest.approx(100 * BAR, abs=0.01)


def test_a_build_up_starts_no_earlier_than_its_breakdown():
    marks = cues.place(_sections(drops=[(90.0, 16), (120.0, 4)]), _on())
    ups = {m["name"]: m["time"] for m in marks if m["kind"] == "buildup"}
    assert ups == {"Build-up 1": 75.0, "Build-up 2": 120.0 - 4 * BAR}


def _sections(**kw) -> cues.Sections:
    base = dict(bar=BAR, bpm=BPM, start=0.0, groove=30.0, drops=[(90.0, 16)], outro=165.0)
    return cues.Sections(**{**base, **kw})


def _on(**kinds) -> dict:
    prefs = cues.default_prefs()
    prefs["on"] = True
    for k, v in kinds.items():
        prefs["kinds"][k].update(v)
    return prefs


def test_cues_go_on_a_to_h_in_time_order_named_and_coloured_by_kind():
    marks = cues.place(_sections(), _on())
    assert [(m["name"], m["num"], m["time"]) for m in marks] == [
        ("Start", 0, 0.0),
        ("Groove", 1, 30.0),
        ("Build-up", 2, 75.0),  # 8 bars before the drop
        ("Drop", 3, 90.0),
        ("Outro", 4, 165.0),
    ]
    assert marks[3]["rgb"] == cues.COLOURS["red"]


def test_the_user_chooses_which_cues_their_colours_and_the_build_up_length():
    prefs = _on(groove={"on": False}, drop={"colour": "pink"})
    prefs["buildup_bars"] = 16
    marks = cues.place(_sections(), prefs)
    assert [m["name"] for m in marks] == ["Start", "Build-up", "Drop", "Outro"]
    assert marks[1]["time"] == 90.0 - 16 * BAR
    assert marks[2]["rgb"] == cues.COLOURS["pink"]


def test_every_drop_gets_a_hot_cue_and_what_doesnt_fit_is_a_memory_cue():
    drops = [(60.0, 8), (120.0, 32), (180.0, 16), (240.0, 8)]
    marks = cues.place(_sections(drops=drops, outro=300.0), _on())
    hot = [m for m in marks if m["num"] >= 0]
    memory = [m for m in marks if m["num"] == -1]
    # Drops first, then start, groove and outro, then build-ups as room allows.
    assert [(m["name"], m["num"], m["time"]) for m in hot] == [
        ("Start", 0, 0.0),
        ("Groove", 1, 30.0),
        ("Build-up 1", 2, 45.0),
        ("Drop 1", 3, 60.0),
        ("Drop 2", 4, 120.0),
        ("Drop 3", 5, 180.0),
        ("Drop 4", 6, 240.0),
        ("Outro", 7, 300.0),
    ]
    # The build-ups that didn't fit are memory cues, in time order.
    assert [m["name"] for m in memory] == ["Build-up 2", "Build-up 3", "Build-up 4"]


def test_acapellas_are_known_by_name():
    for name in (
        "Odd Mob - LEFT TO RIGHT (Acappella).mp3",
        "Where You Are (Acapella)",
        "Music Is The Answer (Quantized Acapella)",
        "Song (A Cappella)",
        "Track (Vocals Only)",
    ):
        assert cues.is_acapella(name), name
    assert not cues.is_acapella("Capella Grey - Gyalis (Extended Mix)")
    assert not cues.is_acapella("Ascent (Original Mix)")


def test_a_build_up_before_the_track_starts_is_left_out():
    marks = cues.place(_sections(groove=None, drops=[(10.0, 8)]), _on())
    assert [m["name"] for m in marks] == ["Start", "Drop", "Outro"]


def test_prefs_are_cleaned_and_off_until_turned_on():
    assert cues.clean_prefs(None)["on"] is False
    p = cues.clean_prefs(
        {
            "on": True,
            "buildup_bars": 7,
            "kinds": {"drop": {"colour": "plaid", "on": False}, "bogus": {"on": True}},
        }
    )
    assert p["on"] is True
    assert p["buildup_bars"] == 8
    assert p["kinds"]["drop"] == {"on": False, "colour": "red"}
    assert "bogus" not in p["kinds"]


def _mp3(path: Path, tag: bytes) -> Path:
    # An ID3 tag, then an MPEG frame header with a Xing/Info header in it.
    id3 = b"ID3\x04\x00\x00\x00\x00\x00\x0a" + b"\x00" * 10
    frame = b"\xff\xfb\x90\x64" + b"\x00" * 32 + tag + b"\x00" * 200
    path.write_bytes(id3 + frame)
    return path


def test_mp3s_with_a_gapless_header_are_later_in_rekordbox(tmp_path):
    lame = _mp3(tmp_path / "a.mp3", b"Info\x00\x00\x00\x0f" + b"\x00" * 100 + b"LAME3.100")
    other = _mp3(tmp_path / "b.mp3", b"Xing\x00\x00\x00\x0f" + b"\x00" * 100 + b"Lavc58")
    plain = _mp3(tmp_path / "c.mp3", b"")
    wav = tmp_path / "d.wav"
    assert cues.offset(str(lame)) == pytest.approx(cues._LATE + 0.043)
    assert cues.offset(str(other)) == pytest.approx(cues._LATE + 0.026)
    assert cues.offset(str(plain)) == pytest.approx(cues._LATE)
    assert cues.offset(str(wav)) == pytest.approx(cues._LATE)


def test_the_cache_keeps_sections_by_file_and_remembers_failures(tmp_path, tune):
    cache = cues.CueCache(tmp_path / "cues.json")
    cache.hints[str(tune)] = 128.0
    assert not cache.known(str(tune))
    cache.analyse(str(tune))
    assert cache.known(str(tune))
    assert cache.get(str(tune)).groove == pytest.approx(16 * BAR, abs=0.05)
    # Read again from disk.
    again = cues.CueCache(tmp_path / "cues.json")
    assert again.get(str(tune)).to_dict() == cache.get(str(tune)).to_dict()
    bad = tmp_path / "bad.wav"
    bad.write_bytes(b"not audio")
    cache.hints[str(bad)] = 128.0
    cache.analyse(str(bad))
    assert cache.known(str(bad)) and cache.get(str(bad)) is None


def test_a_hit_inside_a_breakdown_doesnt_split_it():
    # Favour: a breakdown with one loud bar in it is still 8 bars long, so
    # the bass back after it is a drop.
    high = [True] * 8 + [False, True] + [False] * 6 + [True] * 8 + [False] * 8
    assert cues._runs(high) == [(0, 8, True), (8, 16, False), (16, 24, True), (24, 32, False)]
    # And a short dip inside a section is still a fill.
    assert cues._runs([True] * 4 + [False] + [True] * 4) == [(0, 9, True)]


def test_files_libsndfile_cant_read_go_through_the_systems_decoder(monkeypatch, tmp_path, tune):
    import soundfile as sf

    real = sf.read
    calls = []

    def picky(path, *a, **kw):
        if str(path).endswith(".m4a"):
            raise sf.LibsndfileError(0, "not here")
        return real(path, *a, **kw)

    def decode(path):
        calls.append(path)
        return real(str(tune), dtype="float32", always_2d=True)

    monkeypatch.setattr(sf, "read", picky)
    monkeypatch.setattr(cues, "_decode", decode)
    x, _sr = cues.load(str(tmp_path / "song.m4a"))
    assert calls == [str(tmp_path / "song.m4a")] and len(x) > 0


def test_sections_found_by_older_rules_are_found_again(tmp_path, tune, monkeypatch):
    cache = cues.CueCache(tmp_path / "cues.json")
    cache.hints[str(tune)] = 128.0
    cache.analyse(str(tune))
    assert cache.known(str(tune))
    monkeypatch.setattr(cues, "RULES", cues.RULES + 1)
    assert not cache.known(str(tune)) and cache.get(str(tune)) is None
