"""Apple Music DJ-mix albums as sets: the album's page lists its tracks in
order (schema.org JSON), Apple's public lookup gives each one's artists and
length; the tracklist is those, timed by adding up the lengths."""

import json
from urllib.parse import parse_qs, urlparse

import pytest

from dj_agent.apple import album_details, clean_title
from dj_agent.sets import parse_set_url

ALBUM = "https://music.apple.com/us/album/club-mix-012-odd-mob-dj-mix/6818344209"


def _page(tracks):
    ld = {
        "@type": "MusicAlbum",
        "name": "Club Mix 012: Odd Mob (DJ Mix)",
        "byArtist": [{"@type": "MusicGroup", "name": "Odd Mob"}],
        "image": "https://is1-ssl.mzstatic.com/image/thumb/x/1200x630bb.jpg",
        "tracks": [
            {
                "@type": "MusicRecording",
                "name": name,
                "duration": dur,
                "url": f"https://music.apple.com/us/song/x/{sid}",
            }
            for sid, name, dur in tracks
        ],
    }
    return (
        '<html><script id=schema:music-album type="application/ld+json">'
        f"{json.dumps(ld)}</script></html>"
    )


SONGS = {
    "11": ("FAST BOY & Odd Mob", "Super High (Mixed)", 228_949),
    "12": ("Abel Balder & Chris Lake", "Ease My Mind (Odd Mob Remix) [Mixed]", 280_567),
    "13": ("ID", "ID (from Club Mix 012: Odd Mob) [Mixed]", 132_981),
    "14": ("Mau P", "Rock The Rhythm (I Like That) [feat. Luciana] [Mixed]", 177_000),
}


def _http(page, songs=SONGS, calls=None):
    def get_text(url):
        assert url.startswith("https://music.apple.com/")
        return page

    def get_json(url):
        if calls is not None:
            calls.append(url)
        assert url.startswith("https://itunes.apple.com/lookup?")
        ids = parse_qs(urlparse(url).query)["id"][0].split(",")
        return {
            "results": [
                {
                    "wrapperType": "track",
                    "trackId": int(i),
                    "artistName": songs[i][0],
                    "trackName": songs[i][1],
                    "trackTimeMillis": songs[i][2],
                }
                for i in ids
                if i in songs
            ]
        }

    return get_text, get_json


def test_an_apple_music_album_link_is_a_set():
    link = parse_set_url(ALBUM + "?l=en")
    assert link == {"platform": "apple", "key": "6818344209", "url": ALBUM}
    # Any storefront, with or without the album's name in the path.
    assert parse_set_url("music.apple.com/gb/album/6818344209")["key"] == "6818344209"


@pytest.mark.parametrize(
    "url",
    [
        "https://music.apple.com/us/playlist/x/pl.u-abc",  # not an album
        "https://music.apple.com/us/album/x/notanid",
        "https://evil.example/us/album/x/6818344209",
    ],
)
def test_other_apple_links_arent_sets(url):
    assert parse_set_url(url) is None


def test_mixed_and_feat_come_off_a_title():
    assert clean_title("Super High (Mixed)") == "Super High"
    assert clean_title("Ease My Mind (Odd Mob Remix) [Mixed]") == "Ease My Mind (Odd Mob Remix)"
    assert clean_title("Rock The Rhythm (I Like That) [feat. Luciana] [Mixed]") == (
        "Rock The Rhythm (I Like That)"
    )
    assert clean_title("Rhyme Dust / Soulseeker (Edit) [Mixed]") == "Rhyme Dust / Soulseeker (Edit)"


def test_the_album_is_a_timed_tracklist():
    page = _page(
        [
            ("11", "Super High (Mixed)", "PT3M48S"),
            ("12", "Ease My Mind (Odd Mob Remix) [Mixed]", "PT4M40S"),
            ("13", "ID (from Club Mix 012: Odd Mob) [Mixed]", "PT2M12S"),
            ("14", "Rock The Rhythm (I Like That) [feat. Luciana] [Mixed]", "PT2M57S"),
        ]
    )
    d = album_details(parse_set_url(ALBUM), http_text=_http(page)[0], http_json=_http(page)[1])
    assert d["title"] == "Club Mix 012: Odd Mob (DJ Mix)"
    assert d["author"] == "Odd Mob"
    assert d["image"].startswith("https://is1-ssl.mzstatic.com/")
    assert d["embed"] is None  # Apple's player can't be driven from the app
    assert d["tracklist"].splitlines() == [
        "0:00 FAST BOY & Odd Mob - Super High",
        "3:48 Abel Balder & Chris Lake - Ease My Mind (Odd Mob Remix)",
        # 228.9 + 280.6 s in
        "8:29 ID - ID",
        "10:42 Mau P - Rock The Rhythm (I Like That)",
    ]


def test_a_song_the_lookup_doesnt_know_keeps_the_pages_name_and_length():
    page = _page([("11", "Super High (Mixed)", "PT3M48S"), ("99", "Lost One (Mixed)", "PT1M5S")])
    get_text, get_json = _http(page)
    d = album_details(parse_set_url(ALBUM), http_text=get_text, http_json=get_json)
    assert d["tracklist"].splitlines() == [
        "0:00 FAST BOY & Odd Mob - Super High",
        # No artist on the page: an ID until someone names it.
        "3:48 ID - Lost One",
    ]


def test_a_page_without_the_album_is_not_found():
    with pytest.raises(LookupError):
        album_details(
            parse_set_url(ALBUM), http_text=lambda u: "<html></html>", http_json=lambda u: {}
        )


def test_the_lookup_down_still_gives_the_pages_tracks():
    page = _page([("11", "Super High (Mixed)", "PT3M48S")])

    def down(url):
        raise OSError("offline")

    d = album_details(parse_set_url(ALBUM), http_text=_http(page)[0], http_json=down)
    assert d["tracklist"] == "0:00 ID - Super High"
