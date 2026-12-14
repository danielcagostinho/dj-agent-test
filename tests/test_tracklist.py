"""Tests for reading pasted tracklists (dj_agent.tracklist): DJ set lists in the
formats people copy them in, turned into (artist, title, version)."""

from __future__ import annotations

from dj_agent.tracklist import parse_tracklist


def _ids(text):
    return [(t["artist"], t["title"], t["version"]) for t in parse_tracklist(text)]


def test_plain_lines():
    assert _ids("Bicep - Glue\nFred again.. - Delilah") == [
        ("Bicep", "Glue", ""),
        ("Fred again..", "Delilah", ""),
    ]


def test_numbering_and_dashes_of_any_kind():
    text = "01. Bicep \u2013 Glue (Extended Mix)\n2) Overmono \u2014 So U Kno\n#3 Four Tet - Baby"
    assert _ids(text) == [
        ("Bicep", "Glue", "Extended Mix"),
        ("Overmono", "So U Kno", ""),
        ("Four Tet", "Baby", ""),
    ]


def test_timestamps_and_labels_are_dropped():
    text = "[00:12:34] Bicep - Glue [NINJA TUNE]\n1:02:03 Overmono - So U Kno [XL]"
    assert _ids(text) == [("Bicep", "Glue", ""), ("Overmono", "So U Kno", "")]


def test_a_numbered_list_without_punctuation():
    text = "01 Bicep - Glue\n02 Overmono - So U Kno\n03 2 Unlimited - Get Ready"
    assert _ids(text)[2] == ("2 Unlimited", "Get Ready", "")


def test_an_artist_starting_with_a_number_is_kept_in_an_unnumbered_list():
    assert _ids("2 Unlimited - Get Ready\nBicep - Glue")[0] == ("2 Unlimited", "Get Ready", "")


def test_subtitles_stay_in_the_title_and_feat_credits_go():
    assert _ids("Fred again.. - Delilah (pull me out of this)\nA - B (feat. C) (VIP)") == [
        ("Fred again..", "Delilah (pull me out of this)", ""),
        ("A", "B", "VIP"),
    ]


def test_played_with_lines_count():
    assert _ids("w/ Bicep - Glue") == [("Bicep", "Glue", "")]


def test_unidentified_tracks_are_marked_not_dropped():
    tracks = parse_tracklist("ID - ID\nBicep - ID\nBicep - Glue")
    assert [t["id"] for t in tracks] == [True, True, False]


def test_headers_labels_and_blank_lines_are_ignored():
    text = "Tracklist:\n\nBicep - Glue\nNINJA TUNE\n---\n"
    assert _ids(text) == [("Bicep", "Glue", "")]


def test_repeats_are_listed_once():
    assert len(parse_tracklist("Bicep - Glue\n01. Bicep - Glue")) == 1


def test_each_track_keeps_its_original_line():
    assert parse_tracklist("  01. Bicep - Glue  ")[0]["line"] == "01. Bicep - Glue"


def test_tracks_are_numbered_in_set_order_ids_included():
    tracks = parse_tracklist("Bicep - Glue\nID - ID\nOvermono - So U Kno")
    assert [t["n"] for t in tracks] == [1, 2, 3]


def test_a_link_in_the_pasted_text_is_found():
    from dj_agent.tracklist import find_url

    text = "Bicep @ Boiler Room\nhttps://www.1001tracklists.com/tracklist/abc/bicep.html\n01. A - B"
    assert find_url(text) == "https://www.1001tracklists.com/tracklist/abc/bicep.html"
    assert find_url("no link here") is None


# A 1001Tracklists copy: the set's name first, numbered tracks, "w/" mashups,
# labels, repeated tracks, unidentified tracks and remixes, a backlink.
TL1001 = """Said The Sky & William Black @ Give Thanks Festival, United States 2026-11-27

01. Said The Sky & William Black - All Falls Down [THRIVE MUSIC]
w/ William Black & Afinity & No/Me - Let Me Go [LOST IN DREAMS]
02. Britney Spears - Toxic (ID Remix) [JIVE]
03. ID - ID
04. IKU - ALLSYSTEMSGO [DISTROKID]
05. William Black - Unlove U [LOST IN DREAMS]
06. William Black - Unlove U [LOST IN DREAMS]
w/ William Black - Unlove U (STAR SEED Remix) [LOST IN DREAMS]
07. ID - ID
08. Said The Sky & William Black - All Falls Down [THRIVE MUSIC]
09. William Black & Fairlane ft. Dia Frampton - Butterflies [LOWLY (TRAP NATION)]
32. Skrillex & Porter Robinson & Bibi Bourelly - Still Here (With The Ones That I Came With) (ID Remix) [OWSLA/ATLANTIC]
37. Linkin Park - Numb (William Black Edit)

Please set a backlink to keep the tracklist up-to-date: https://1001.tl/14yts0k1
"""


def test_a_1001tracklists_paste_gives_the_sets_name_and_link():
    from dj_agent.tracklist import find_url, tracklist_title

    assert tracklist_title(TL1001) == (
        "Said The Sky & William Black @ Give Thanks Festival, United States 2026-11-27"
    )
    assert find_url(TL1001) == "https://1001.tl/14yts0k1"


def test_a_paste_with_no_header_has_no_title():
    from dj_agent.tracklist import tracklist_title

    assert tracklist_title("01. Bicep - Glue\n02. ID - ID") is None


def test_the_sets_own_numbers_are_kept_and_mashups_share_them():
    tracks = parse_tracklist(TL1001)
    by_line = {(t["artist"], t["title"], t["version"]): t["n"] for t in tracks}
    assert by_line[("William Black & Afinity & No/Me", "Let Me Go", "")] == 1
    assert by_line[("IKU", "ALLSYSTEMSGO", "")] == 4
    assert by_line[("Linkin Park", "Numb", "William Black Edit")] == 37


def test_every_unidentified_track_is_kept_but_repeats_are_not():
    tracks = parse_tracklist(TL1001)
    ids = [t["n"] for t in tracks if t["id"]]
    assert ids == [2, 3, 7, 32]  # two ID remixes and two ID - ID
    unlove = [t for t in tracks if t["title"] == "Unlove U" and not t["version"]]
    assert [t["n"] for t in unlove] == [5]
    assert sum(t["title"] == "All Falls Down" for t in tracks) == 1


def test_an_id_remix_keeps_the_known_original():
    toxic = next(t for t in parse_tracklist(TL1001) if t["title"] == "Toxic")
    assert (toxic["artist"], toxic["version"], toxic["id"]) == ("Britney Spears", "ID Remix", True)


def test_a_title_with_two_parentheticals_keeps_the_subtitle():
    still = next(t for t in parse_tracklist(TL1001) if t["n"] == 32)
    assert still["title"] == "Still Here (With The Ones That I Came With)"
    assert still["version"] == "ID Remix"


def test_timestamps_are_kept_in_seconds_for_jumping_to_a_track():
    tracks = parse_tracklist(
        "0:00 Bicep - Glue\n[12:34] Overmono - So U Kno\n1:02:03 Four Tet - Baby\nA - B"
    )
    assert [t["at"] for t in tracks] == [0, 754, 3723, None]


def test_a_youtube_description_with_chapters():
    desc = """Recorded live at Printworks.

Tracklist:
00:00 Intro
02:15 Bicep - Glue
1. 07:40 Overmono - So U Kno
Four Tet - Baby (12:05)
Fred again.. \u2013 Delilah 1:01:30

Follow us: https://instagram.com/x - socials"""
    tracks = parse_tracklist(desc)
    assert [(t["title"], t["at"]) for t in tracks] == [
        ("Glue", 135),
        ("So U Kno", 460),
        ("Baby", 725),
        ("Delilah", 3690),
    ]


def test_a_mashup_on_one_line_is_split_into_its_tracks():
    tracks = parse_tracklist(
        "0:00 Said The Sky & William Black - All Falls Down w/ William Black & Afinity - Let Me Go"
    )
    assert [(t["artist"], t["title"], t["n"], t["at"]) for t in tracks] == [
        ("Said The Sky & William Black", "All Falls Down", 1, 0),
        ("William Black & Afinity", "Let Me Go", 1, 0),
    ]


def test_list_bullets_are_not_part_of_the_artist():
    text = "- Odd Mob - Never Alone\n• Bicep - Glue\n* Four Tet - Baby"
    assert _ids(text) == [
        ("Odd Mob", "Never Alone", ""),
        ("Bicep", "Glue", ""),
        ("Four Tet", "Baby", ""),
    ]


def test_a_featured_artist_without_brackets_is_left_out_of_the_title():
    text = (
        "Odd Mob - Never Alone Ft. Lizzy Land\n"
        "A - Song feat. Someone (Extended Mix)\n"
        "B - Tune featuring C"
    )
    assert _ids(text) == [
        ("Odd Mob", "Never Alone", ""),
        ("A", "Song", "Extended Mix"),
        ("B", "Tune", ""),
    ]


def test_a_dash_after_the_timestamp_is_not_part_of_the_artist():
    tracks = parse_tracklist(
        "0:00 - Dabin - EDC Intro\n1:28 - Dabin, Said the Sky - In the End (Roy Knox Remix)"
    )
    assert [(t["artist"], t["title"], t["at"]) for t in tracks] == [
        ("Dabin", "EDC Intro", 0),
        ("Dabin, Said the Sky", "In the End", 88),
    ]


def test_an_x_mashup_of_two_tracks_is_split():
    tracks = parse_tracklist(
        "6:09 - Yeah Yeah Yeahs - Heads Will Roll x Afrojack, Eva Simons - Take Over Control\n"
        "7:23 - Dabin x Trella - Worlds Away"
    )
    assert [(t["artist"], t["title"], t["n"], t["at"]) for t in tracks] == [
        ("Yeah Yeah Yeahs", "Heads Will Roll", 1, 369),
        ("Afrojack, Eva Simons", "Take Over Control", 1, 369),
        ("Dabin x Trella", "Worlds Away", 2, 443),
    ]


def test_a_time_out_of_order_is_not_trusted():
    # The uploader typed 21:18 for a track between 22:40 and 23:56.
    tracks = parse_tracklist(
        "22:00 MUST DIE! - Gem Shards\n"
        "22:40 Tisoki & Oliverse - Friends Forever\n"
        "21:18 Tokyo Machine - Spooky (Tisoki Remix)\n"
        "23:56 Skrillex - Fuji Opener\n"
    )
    assert [t["at"] for t in tracks] == [1320, 1360, None, 1436]
    assert tracks[2]["listed_at"] == 1278  # what the tracklist says, to show
    assert "listed_at" not in tracks[1]


def test_a_time_too_late_is_the_one_not_trusted():
    tracks = parse_tracklist("10:00 A - B\n50:00 C - D\n20:00 E - F\n30:00 G - H")
    assert [t["at"] for t in tracks] == [600, None, 1200, 1800]


def test_tracks_played_together_keep_their_shared_time():
    tracks = parse_tracklist("1:00 A - B\n2:00 C - D w/ E - F\n3:00 G - H")
    assert [t["at"] for t in tracks] == [60, 120, 120, 180]


def test_two_tracks_joined_by_a_comma_are_split():
    tracks = parse_tracklist(
        "4:28 Ray Volpe - Growing Wild, Kaskade & Deadmau5 - Move For Me (Dave Darrel Remix)"
    )
    assert [(t["artist"], t["title"], t["version"], t["n"]) for t in tracks] == [
        ("Ray Volpe", "Growing Wild", "", 1),
        ("Kaskade & Deadmau5", "Move For Me", "Dave Darrel Remix", 1),
    ]
    # A comma in a title is just a comma.
    (one,) = parse_tracklist("Bicep - Glue, Again")
    assert one["title"] == "Glue, Again"
