"""Tests for the filesystem library — scanning a folder and parsing identity
from 'Artist - Title (Version).ext' filenames."""

import pytest

from dj_agent.library import FilesystemLibrary, _parse_filename, count_audio_files
from dj_agent.track import Track


def _touch(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"audio")


# Real filenames from the library — (filename stem, artist, title, version).
REAL_CASES = [
    ("AMMIL - Play Funky (Original Mix)", "AMMIL", "Play Funky", "Original Mix"),
    (
        "AC Slater, Chris Lorenzo - Fly Kicks (Wax Motif Remix)",
        "AC Slater, Chris Lorenzo",
        "Fly Kicks",
        "Wax Motif Remix",
    ),
    ("ARMNHMR - Falling Apart", "ARMNHMR", "Falling Apart", None),
    # feat credits are stripped (never a version), both cases + capitalisation
    ("Ariana Grande - Break Free (Feat. Zedd)", "Ariana Grande", "Break Free", None),
    ("Disco Lines - Wide Open (feat. No_Me)", "Disco Lines", "Wide Open", None),
    (
        "Armand van Helden - You Don't Know Me (feat. Duane Harden)",
        "Armand van Helden",
        "You Don't Know Me",
        None,
    ),
    # version BEFORE the feat credit (feat is the trailing group)
    (
        "deadmau5 - Strobe (KREAM Extended Remix) (feat. Frank Ocean)",
        "deadmau5",
        "Strobe",
        "KREAM Extended Remix",
    ),
    # feat BEFORE the version
    (
        "NGHTMRE, Crankdat - TYPE SH*T (feat. Duke Deuce) (Original Mix)",
        "NGHTMRE, Crankdat",
        "TYPE SH*T",
        "Original Mix",
    ),
    # a subtitle in parens is NOT a version — it stays in the title
    (
        "Fred again.., India Jordan - Admit It (U Don't Want 2)",
        "Fred again.., India Jordan",
        "Admit It (U Don't Want 2)",
        None,
    ),
    # subtitle AND version together
    (
        "AYYBO - All We Need (Deep Inside) (Original Mix)",
        "AYYBO",
        "All We Need (Deep Inside)",
        "Original Mix",
    ),
    # acapella counts as a version
    (
        "John Summit, Hayla - Where You Are (Acapella)",
        "John Summit, Hayla",
        "Where You Are",
        "Acapella",
    ),
]


@pytest.mark.parametrize(("stem", "artist", "title", "version"), REAL_CASES)
def test_filename_parsing_on_real_cases(tmp_path, stem, artist, title, version):
    (tmp_path / f"{stem}.mp3").write_bytes(b"audio")

    track = FilesystemLibrary(tmp_path).owned()[0].track

    assert (track.artist, track.title, track.version) == (artist, title, version)


def test_owned_parses_artist_title_and_version_from_filenames(tmp_path):
    _touch(tmp_path / "Bicep - Glue.mp3")
    _touch(tmp_path / "John Summit - Shadows (Extended Mix).mp3")

    owned = {lt.track.format() for lt in FilesystemLibrary(tmp_path).owned()}

    assert owned == {"Bicep - Glue", "John Summit - Shadows (Extended Mix)"}


def test_owned_scans_subfolders_and_ignores_non_audio(tmp_path):
    _touch(tmp_path / "House" / "Bicep - Glue.mp3")
    _touch(tmp_path / "notes.txt")
    _touch(tmp_path / "cover.jpg")

    tracks = [lt.track for lt in FilesystemLibrary(tmp_path).owned()]

    assert tracks == [Track(artist="Bicep", title="Glue")]


def test_owned_returns_the_real_file_path(tmp_path):
    audio = tmp_path / "Bicep - Glue.mp3"
    _touch(audio)

    assert FilesystemLibrary(tmp_path).owned()[0].path == str(audio)


def test_owned_handles_flac_wav_and_aiff(tmp_path):
    for name in ["A - B.flac", "C - D.wav", "E - F.aiff"]:
        _touch(tmp_path / name)

    assert len(FilesystemLibrary(tmp_path).owned()) == 3


def test_owned_of_an_empty_library_is_empty(tmp_path):
    assert FilesystemLibrary(tmp_path).owned() == []


def test_count_audio_files_counts_supported_audio_in_subfolders(tmp_path):
    (tmp_path / "House").mkdir()
    (tmp_path / "A - One.mp3").write_bytes(b"")
    (tmp_path / "House" / "B - Two.FLAC").write_bytes(b"")
    (tmp_path / "House" / "C - Three.aiff").write_bytes(b"")
    (tmp_path / "cover.jpg").write_bytes(b"")
    (tmp_path / "notes.txt").write_bytes(b"")

    assert count_audio_files(tmp_path) == 3


def test_count_audio_files_rejects_a_missing_folder(tmp_path):
    with pytest.raises(NotADirectoryError):
        count_audio_files(tmp_path / "nope")


# --- folder fingerprints: how the app notices files added or removed --------

from dj_agent.library import folder_fingerprint  # noqa: E402


def test_a_fingerprint_is_stable_while_nothing_changes(tmp_path):
    (tmp_path / "A - One.mp3").write_bytes(b"x")
    assert folder_fingerprint(tmp_path) == folder_fingerprint(tmp_path)


def test_adding_a_track_changes_the_fingerprint_even_in_a_subfolder(tmp_path):
    (tmp_path / "A - One.mp3").write_bytes(b"x")
    before = folder_fingerprint(tmp_path)
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "B - Two.flac").write_bytes(b"y")
    assert folder_fingerprint(tmp_path) != before


def test_removing_or_renaming_a_track_changes_the_fingerprint(tmp_path):
    song = tmp_path / "A - One.mp3"
    song.write_bytes(b"x")
    before = folder_fingerprint(tmp_path)
    song.rename(tmp_path / "A - Uno.mp3")
    renamed = folder_fingerprint(tmp_path)
    (tmp_path / "A - Uno.mp3").unlink()
    assert len({before, renamed, folder_fingerprint(tmp_path)}) == 3


def test_a_file_still_copying_in_changes_the_fingerprint_as_it_grows(tmp_path):
    song = tmp_path / "A - One.wav"
    song.write_bytes(b"x")
    before = folder_fingerprint(tmp_path)
    song.write_bytes(b"x" * 1000)
    assert folder_fingerprint(tmp_path) != before


def test_non_audio_files_dont_count(tmp_path):
    (tmp_path / "A - One.mp3").write_bytes(b"x")
    before = folder_fingerprint(tmp_path)
    (tmp_path / "cover.jpg").write_bytes(b"img")
    (tmp_path / ".DS_Store").write_bytes(b"")
    assert folder_fingerprint(tmp_path) == before


def test_a_missing_folder_has_no_fingerprint(tmp_path):
    assert folder_fingerprint(tmp_path / "gone") is None


def test_a_spotify_style_version_after_a_dash_is_read_as_the_version():
    t = _parse_filename(
        "Tiga, Chris Lake, AYYBO, Aatig - Party Time (feat. Aatig) - AYYBO Remix (AYYBO Extended Remix)"
    )
    assert (t.artist, t.title, t.version) == (
        "Tiga, Chris Lake, AYYBO, Aatig",
        "Party Time",
        "AYYBO Extended Remix",
    )
    plain = _parse_filename("Bicep - Glue - Four Tet Remix")
    assert (plain.title, plain.version) == ("Glue", "Four Tet Remix")
    # A dash that isn't a version stays in the title.
    assert _parse_filename("A - Title - Part Two").title == "Title - Part Two"


def test_a_bare_featured_credit_at_the_end_of_a_title_is_dropped():
    from dj_agent.catalogue import parse_title
    from dj_agent.library import _parse_filename

    t = _parse_filename("Dixon, Trikk, Tri_xon - MAD_NESS feat. Umar Bin Hassan of The Last Poets")
    assert t.title == "MAD_NESS"
    t = _parse_filename("Bicep - Glue ft. Someone (Extended Mix)")
    assert (t.title, t.version) == ("Glue", "Extended Mix")
    assert parse_title("Heartbeat featuring X") == ("Heartbeat", "")
    assert _parse_filename("Daft Punk - Left Right").title == "Left Right"  # not a credit


def test_a_key_and_bpm_after_the_title_are_not_part_of_it():
    # Soulseek uploads named "Artist - Title - Key (BPM (Version))".
    t = _parse_filename("Mishell, NEVOS - All The Ladies - 8A (126 (Extended))")
    assert (t.artist, t.title, t.version) == ("Mishell, NEVOS", "All The Ladies", "Extended")
    t = _parse_filename("A - Title - 11B (124)")
    assert (t.title, t.version) == ("Title", None)
    t = _parse_filename("A - Title - Fm")
    assert (t.title, t.version) == ("Title", None)
    # A dash ending that isn't a key stays what it was.
    t = _parse_filename("Bicep - Glue - Four Tet Remix")
    assert (t.title, t.version) == ("Glue", "Four Tet Remix")


def test_a_key_and_bpm_ending_the_name_with_dashes_are_dropped():
    # As peers name them: "Title (Version) - Key - BPM".
    t = _parse_filename("Mishell, NEVOS - All The Ladies (Extended) - 8A - 126")
    assert (t.artist, t.title, t.version) == ("Mishell, NEVOS", "All The Ladies", "Extended")
    t = _parse_filename("A - Title - 11B - 124")
    assert (t.title, t.version) == ("Title", None)


def test_a_bpm_after_the_version_is_dropped():
    t = _parse_filename("Veng, Pandem¡C, Vengdemix - Ydkwytb (Original Mix) 131")
    assert (t.title, t.version) == ("Ydkwytb", "Original Mix")
    # A number that's part of the title stays.
    assert _parse_filename("Prince - 1999").title == "1999"
    assert _parse_filename("A - Song 2 (Extended Mix)").title == "Song 2"
