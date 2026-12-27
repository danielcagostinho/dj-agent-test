"""Tests for the Deezer catalogue client (dj_agent.deezer): track lookups run
from each user's own computer (no key, no shared quota), answers come back in
the app's track/release shapes, and Deezer's "quota" errors are waited out."""

from __future__ import annotations

import pytest

from dj_agent.catalogue import RateLimited
from dj_agent.deezer import DeezerClient

TRACK = {
    "id": 4417905121,
    "title": "Love Forever (feat. Kuuda) (Joseph Capriati Remix)",
    "title_short": "Love Forever (feat. Kuuda)",
    "title_version": "(Joseph Capriati Remix)",
    "isrc": "NLRD52673764",
    "link": "https://www.deezer.com/track/4417905121",
    "duration": 177,
    "preview": "https://cdn/preview.mp3",
    "artist": {"id": 6469465, "name": "Max Styler"},
    "album": {
        "id": 1148407531,
        "title": "Love Forever (Remix)",
        "cover_big": "https://cdn/big.jpg",
    },
}


class FakeHttp:
    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    def __call__(self, url):
        self.calls.append(url)
        for key, answer in self.answers.items():
            if key in url:
                return answer() if callable(answer) else answer
        return {"data": []}


def _client(answers, **kw):
    http = FakeHttp(answers)
    return DeezerClient(http=http, sleep=lambda s: None, **kw), http


def test_a_track_comes_back_in_the_apps_shape():
    client, http = _client({"/search?": {"data": [TRACK]}})

    [t] = client.search_tracks("max styler love forever")

    assert t["uri"] == "deezer:track:4417905121"
    assert (t["artist"], t["title"], t["version"]) == (
        "Max Styler",
        "Love Forever",
        "Joseph Capriati Remix",
    )
    assert t["isrc"] == "NLRD52673764"
    assert t["album"] == "Love Forever (Remix)"
    assert t["album_id"] == "1148407531"
    assert t["image"] == "https://cdn/big.jpg"
    assert t["url"] == "https://www.deezer.com/track/4417905121"
    assert t["preview_url"] == "https://cdn/preview.mp3"
    assert t["artist_refs"] == [{"id": "6469465", "name": "Max Styler"}]
    assert t["source"] == "deezer"
    assert "q=max+styler+love+forever" in http.calls[0]


def test_a_release_page_has_its_label_date_and_tracks():
    album = {
        "id": 45442201,
        "title": "Glue",
        "label": "Ninja Tune",
        "release_date": "2017-08-03",
        "record_type": "single",
        "nb_tracks": 1,
        "cover_big": "https://cdn/glue.jpg",
        "link": "https://www.deezer.com/album/45442201",
        "contributors": [{"id": 2051, "name": "Bicep"}],
        "genres": {"data": [{"name": "Electro"}]},
        "tracks": {"data": [{**TRACK, "title": "Glue", "title_version": "", "album": {}}]},
    }
    client, _ = _client({"/album/45442201": album})

    page = client.album_page("45442201")

    assert page["album"]["label"] == "Ninja Tune"
    assert page["album"]["release_date"] == "2017-08-03"
    assert page["album"]["group"] == "single"
    assert page["tracks"][0]["album"] == "Glue"
    assert page["tracks"][0]["release_date"] == "2017-08-03"
    assert page["tracks"][0]["image"] == "https://cdn/glue.jpg"
    assert client.album_label("45442201") == "Ninja Tune"


def test_an_artist_page_has_their_releases_newest_first_and_real_top_tracks():
    albums = {
        "total": 3,
        "data": [
            {"id": 1, "title": "Old", "record_type": "album", "release_date": "2015-01-01"},
            {"id": 2, "title": "New", "record_type": "single", "release_date": "2024-05-01"},
            {"id": 3, "title": "Mixes", "record_type": "compile", "release_date": "2020-01-01"},
        ],
    }
    top = {
        "data": [
            {
                **TRACK,
                "contributors": [{"id": 6469465, "name": "Max Styler"}, {"id": 9, "name": "Kuuda"}],
            }
        ]
    }
    client, _ = _client(
        {
            "/artist/6469465/albums": albums,
            "/artist/6469465/top": top,
            "/artist/6469465": {
                "id": 6469465,
                "name": "Max Styler",
                "picture_xl": "https://cdn/a.jpg",
            },
        }
    )

    page = client.artist_page("6469465", groups="album,single")
    assert page["artist"]["name"] == "Max Styler"
    assert [r["name"] for r in page["releases"]] == ["New", "Old"]  # compilations aren't theirs

    [t] = client.artist_tracks("6469465", "Max Styler")
    assert t["artists"] == ["Max Styler", "Kuuda"]


def test_deezers_quota_answer_is_waited_out_then_reported():
    busy = {"error": {"type": "Exception", "message": "Quota limit exceeded", "code": 4}}
    answers = iter([busy, {"data": [TRACK]}])
    client, _ = _client({"/search?": lambda: next(answers)})
    assert len(client.search_tracks("x")) == 1

    client, _ = _client({"/search?": busy})
    with pytest.raises(RateLimited):
        client.search_tracks("x")


def test_answers_are_kept_on_disk(tmp_path):
    from dj_agent.catalogue_cache import CatalogueCache

    cache = CatalogueCache(tmp_path / "c.sqlite")
    client, http = _client({"/search?": {"data": [TRACK]}}, cache=cache)
    client.search_tracks("glue")
    client.search_tracks("glue")
    assert len(http.calls) == 1
