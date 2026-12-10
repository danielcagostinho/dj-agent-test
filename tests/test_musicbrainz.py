"""Tests for the MusicBrainz genre lookup (dj_agent.musicbrainz). HTTP is faked."""

from __future__ import annotations

import urllib.parse

import pytest

from dj_agent.musicbrainz import MusicBrainz, MusicBrainzError

REC = "5fc2f070-a762-4f00-93b6-123f68d3aedc"
ART = "10e8f0df-90f9-4957-aedd-c4e0d187e3a8"


class FakeHttp:
    def __init__(self):
        self.calls = []
        self.routes = {}

    def on(self, path, *responses):
        self.routes[path] = list(responses)

    def __call__(self, url, headers):
        parsed = urllib.parse.urlparse(url)
        self.calls.append((parsed.path, urllib.parse.parse_qs(parsed.query), headers))
        queue = self.routes[parsed.path]
        return queue.pop(0) if len(queue) > 1 else queue[0]


class Clock:
    def __init__(self):
        self.t = 0.0
        self.slept = []

    def now(self):
        return self.t

    def sleep(self, s):
        self.slept.append(s)
        self.t += s


def _mb(http, clock=None):
    clock = clock or Clock()
    return MusicBrainz(http=http, sleep=clock.sleep, clock=clock.now), clock


def _genres(*pairs):
    return [{"name": n, "count": c} for n, c in pairs]


def test_genres_come_from_the_recording_most_voted_first():
    http = FakeHttp()
    http.on("/ws/2/isrc/GBCFB1700229", (200, {"recordings": [{"id": REC}]}))
    http.on(
        f"/ws/2/recording/{REC}",
        (
            200,
            {
                "genres": _genres(("house", 1), ("breaks", 3), ("progressive breaks", 2)),
                "artist-credit": [{"artist": {"id": ART}}],
            },
        ),
    )
    mb, _ = _mb(http)

    assert mb.genres_for_isrc("GBCFB1700229") == ["Breaks", "Progressive Breaks", "House"]
    assert http.calls[1][1]["inc"] == ["genres artists"]


def test_without_recording_genres_it_falls_back_to_the_artist():
    http = FakeHttp()
    http.on("/ws/2/isrc/X", (200, {"recordings": [{"id": REC}]}))
    http.on(
        f"/ws/2/recording/{REC}", (200, {"genres": [], "artist-credit": [{"artist": {"id": ART}}]})
    )
    http.on(
        f"/ws/2/artist/{ART}", (200, {"genres": _genres(("techno", 2), ("house", 2), ("edm", 1))})
    )
    mb, _ = _mb(http)

    assert mb.genres_for_isrc("X") == ["House", "Techno", "Edm"]


def test_artist_genres_are_fetched_once_per_artist():
    http = FakeHttp()
    http.on("/ws/2/isrc/A", (200, {"recordings": [{"id": REC}]}))
    http.on("/ws/2/isrc/B", (200, {"recordings": [{"id": REC}]}))
    http.on(
        f"/ws/2/recording/{REC}", (200, {"genres": [], "artist-credit": [{"artist": {"id": ART}}]})
    )
    http.on(f"/ws/2/artist/{ART}", (200, {"genres": _genres(("techno", 1))}))
    mb, _ = _mb(http)

    mb.genres_for_isrc("A")
    mb.genres_for_isrc("B")

    assert sum(1 for path, *_ in http.calls if path.startswith("/ws/2/artist/")) == 1


def test_an_unknown_isrc_has_no_genres():
    http = FakeHttp()
    http.on("/ws/2/isrc/NOPE", (404, {"error": "Not Found"}))
    mb, _ = _mb(http)

    assert mb.genres_for_isrc("NOPE") == []


def test_requests_are_spaced_at_least_a_second_apart_and_identify_the_app():
    http = FakeHttp()
    http.on("/ws/2/isrc/X", (200, {"recordings": [{"id": REC}]}))
    http.on(f"/ws/2/recording/{REC}", (200, {"genres": _genres(("house", 1))}))
    mb, clock = _mb(http)

    mb.genres_for_isrc("X")

    assert clock.slept and min(clock.slept) >= 1.0
    assert http.calls[0][2]["User-Agent"].startswith("dj-agent-test/")
    assert "github.com" in http.calls[0][2]["User-Agent"]


def test_busy_responses_are_retried():
    http = FakeHttp()
    http.on("/ws/2/isrc/X", (503, {"error": "busy"}), (200, {"recordings": [{"id": REC}]}))
    http.on(f"/ws/2/recording/{REC}", (200, {"genres": _genres(("house", 1))}))
    mb, _ = _mb(http)

    assert mb.genres_for_isrc("X") == ["House"]


def test_persistent_busy_raises():
    http = FakeHttp()
    http.on("/ws/2/isrc/X", (503, {"error": "busy"}))
    mb, _ = _mb(http)

    with pytest.raises(MusicBrainzError):
        mb.genres_for_isrc("X")


def test_at_most_three_genres():
    http = FakeHttp()
    http.on("/ws/2/isrc/X", (200, {"recordings": [{"id": REC}]}))
    http.on(
        f"/ws/2/recording/{REC}",
        (200, {"genres": _genres(("a", 5), ("b", 4), ("c", 3), ("d", 2))}),
    )
    mb, _ = _mb(http)

    assert mb.genres_for_isrc("X") == ["A", "B", "C"]
