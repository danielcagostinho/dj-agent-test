"""Tests for Deezer cover art fetched by the sidecar (dj_agent.covers): only
Deezer's image server, kept on disk, refusals (its burst limit) retried."""

from __future__ import annotations

import pytest

from dj_agent.covers import CoverCache, Refused

URL = "https://cdn-images.dzcdn.net/images/cover/81a6151bb6969e916aeac546c61cdf49/500x500-000000-80-0-0.jpg"


def test_a_cover_is_fetched_once_then_kept(tmp_path):
    calls = []

    def http(url):
        calls.append(url)
        return b"jpeg"

    covers = CoverCache(tmp_path, http=http, sleep=lambda s: None)
    assert covers.get(URL) == b"jpeg"
    assert covers.get(URL) == b"jpeg"
    assert calls == [URL]


def test_a_refusal_is_waited_out_and_retried(tmp_path):
    answers = iter([Refused(), Refused(), b"jpeg"])

    def http(url):
        a = next(answers)
        if isinstance(a, Exception):
            raise a
        return a

    slept = []
    covers = CoverCache(tmp_path, http=http, sleep=slept.append)
    assert covers.get(URL) == b"jpeg"
    assert len(slept) == 2


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/images/cover/81a6151bb6969e916aeac546c61cdf49/500x500-000000-80-0-0.jpg",
        "http://cdn-images.dzcdn.net/images/cover/81a6151bb6969e916aeac546c61cdf49/500x500-000000-80-0-0.jpg",
        "https://cdn-images.dzcdn.net/../../etc/passwd",
    ],
)
def test_only_deezer_cover_addresses_are_fetched(tmp_path, url):
    covers = CoverCache(tmp_path, http=lambda u: b"x", sleep=lambda s: None)
    with pytest.raises(ValueError):
        covers.get(url)


def test_the_api_serves_a_cover(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server

    monkeypatch.setattr(
        server, "covers", CoverCache(tmp_path, http=lambda u: b"jpeg", sleep=lambda s: None)
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.get("/api/cover", params={"u": URL})
    assert res.status_code == 200
    assert res.content == b"jpeg"
    assert res.headers["content-type"] == "image/jpeg"
    assert client.get("/api/cover", params={"u": "https://evil.example/x.jpg"}).status_code == 400


def test_known_covers_are_saved_ahead_and_a_refusal_stops_the_round(tmp_path):
    from dj_agent.covers import prefetch

    other = URL.replace("81a6151bb6969e916aeac546c61cdf49", "dd0b52b15233718e16abd0e2105bb8e4")
    third = URL.replace("81a6151bb6969e916aeac546c61cdf49", "ee03035db01f84973b252d80020e5ddf")
    fetched = []

    def http(url):
        if url == third:
            raise Refused()
        fetched.append(url)
        return b"jpeg"

    covers = CoverCache(tmp_path, http=http, sleep=lambda s: None)
    urls = [URL, "https://i.scdn.co/image/abc", other, third, URL]

    saved = prefetch(covers, urls, sleep=lambda s: None)

    assert saved == 2  # the Spotify image isn't Deezer's; the repeat is skipped
    assert fetched == [URL, other]
    assert covers.has(URL) and covers.has(other) and not covers.has(third)
