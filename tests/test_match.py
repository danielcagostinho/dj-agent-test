"""Tests for matching streaming tracks against the local library (dj_agent.match)."""

from __future__ import annotations

from dj_agent.match import LibraryIndex


def _lib(*rows):
    return LibraryIndex([{"artist": a, "title": t, "version": v} for a, t, v in rows])


def _sp(artists, title, version=""):
    return {"artists": list(artists), "title": title, "version": version}


def test_the_same_track_and_version_is_owned():
    idx = _lib(("Bicep", "Glue", "Extended Mix"))
    assert idx.owns(_sp(["Bicep"], "Glue", "Extended Mix"))


def test_a_different_version_is_not_owned():
    # A remix or extended cut is a different track: never a match for another cut.
    idx = _lib(("Bicep", "Glue", ""))
    assert not idx.owns(_sp(["Bicep"], "Glue", "Extended Mix"))
    assert not idx.owns(_sp(["Bicep"], "Glue", "Four Tet Remix"))


def test_original_mix_counts_as_no_version():
    idx = _lib(("Demo Unit", "Pulse", ""))
    assert idx.owns(_sp(["Demo Unit"], "Pulse", "Original Mix"))
    assert _lib(("Demo Unit", "Pulse", "Original Mix")).owns(_sp(["Demo Unit"], "Pulse"))


def test_any_credited_artist_can_match_a_combined_library_artist():
    idx = _lib(("Sample Collective & Demo Unit", "Concrete", "Demo Unit Remix"))
    assert idx.owns(_sp(["Sample Collective", "Demo Unit"], "Concrete", "Demo Unit Remix"))


def test_case_accents_and_punctuation_are_ignored():
    idx = _lib(("Röyksopp", "What Else Is There?", ""))
    assert idx.owns(_sp(["ROYKSOPP"], "what else is there", ""))


def test_a_different_artist_with_the_same_title_is_not_owned():
    idx = _lib(("Someone Else", "Glue", ""))
    assert not idx.owns(_sp(["Bicep"], "Glue"))


def test_an_empty_library_owns_nothing():
    assert not LibraryIndex([]).owns(_sp(["Bicep"], "Glue"))


def test_find_returns_the_matching_rows_themselves():
    rows = [
        {"artist": "Bicep", "title": "Glue", "version": "", "path": "/m/a.mp3"},
        {"artist": "Bicep", "title": "Glue", "version": "Extended Mix", "path": "/m/b.mp3"},
    ]
    found = LibraryIndex(rows).find(_sp(["Bicep"], "Glue", "Original Mix"))
    # The exact cut first; the extended one covers it too.
    assert [r["path"] for r in found] == ["/m/a.mp3", "/m/b.mp3"]
    remix = LibraryIndex(rows).find(_sp(["Bicep"], "Glue", "Four Tet Remix"))
    assert remix == []


def test_an_extended_version_counts_as_having_the_shorter_cut():
    # For a DJ the extended cut is the one to have: owning it covers the plain
    # one (not the other way round, as above).
    assert _lib(("Bicep", "Glue", "Extended Mix")).owns(_sp(["Bicep"], "Glue"))
    idx = _lib(("Tiga", "Party Time", "AYYBO Extended Remix"))
    assert idx.owns(_sp(["Tiga"], "Party Time", "AYYBO Remix"))
    assert not idx.owns(_sp(["Tiga"], "Party Time", "Radio Edit"))


def test_a_tracklist_crediting_the_remixer_finds_the_remix():
    # Sets' tracklists often name a remix by its remixer, without a version:
    # "PAJANE - Alors On Danse" is Stromae's track in Pajane's remix.
    lib = LibraryIndex(
        [{"artist": "Stromae", "title": "Alors On Danse", "version": "Pajane Remix", "path": "p"}]
    )
    assert lib.owns({"artists": ["PAJANE"], "title": "Alors On Danse", "version": ""})
    assert lib.owns({"artists": ["Pajane"], "title": "Alors On Danse", "version": None})
    # Not another artist's, and not when the line names a version.
    assert not lib.owns({"artists": ["Fisher"], "title": "Alors On Danse", "version": ""})
    assert not lib.owns(
        {"artists": ["Pajane"], "title": "Alors On Danse", "version": "Extended Mix"}
    )
    # The track's own artist, who remixed it too: the line is the original.
    lib = LibraryIndex(
        [
            {
                "artist": "ILLENIUM, Tori Kelly",
                "title": "Blame Myself",
                "version": "ILLENIUM and Virtual Riot Remix",
            }
        ]
    )
    assert not lib.owns(
        {"artists": ["ILLENIUM", "Tori Kelly"], "title": "Blame Myself", "version": ""}
    )
    # A name that's only part of a word isn't the remixer.
    lib = LibraryIndex([{"artist": "X", "title": "Song", "version": "Kassian Remix"}])
    assert not lib.owns({"artists": ["Kass"], "title": "Song", "version": ""})
