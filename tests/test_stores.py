from urllib.parse import parse_qs, urlparse

from dj_agent.stores import ItunesStore, store_query


def test_store_query_drops_original_mix():
    assert store_query("Mau P", "Neck", "Original Mix") == "Mau P Neck"
    assert store_query("Mau P", "Neck", "Extended Mix") == "Mau P Neck Extended Mix"


def _result(artist, name, url="https://music.apple.com/us/album/x/1?i=2", price=1.29):
    return {
        "artistName": artist,
        "trackName": name,
        "trackViewUrl": url,
        "trackPrice": price,
        "currency": "USD",
    }


def _store(results, calls=None):
    def http(url):
        if calls is not None:
            calls.append(url)
        return {"results": results}

    return ItunesStore(http=http)


def test_itunes_picks_the_matching_version():
    s = _store(
        [
            _result("Mau P", "Neck", url="https://music.apple.com/us/album/a/1?i=1"),
            _result(
                "Mau P",
                "Neck (Extended Mix)",
                url="https://music.apple.com/us/album/b/1?i=2",
                price=1.49,
            ),
        ]
    )
    hit = s.find("Mau P", "Neck", "Extended Mix", country="US")
    assert hit["found"] is True
    assert hit["url"] == "https://music.apple.com/us/album/b/1?i=2&app=itunes"
    assert hit["price"] == "1.49 USD"


def test_itunes_original_matches_bare_title():
    s = _store(
        [
            _result("Mau P", "Neck (Extended Mix)"),
            _result("Mau P", "Neck", url="https://music.apple.com/us/album/a/1?i=1"),
        ]
    )
    assert s.find("Mau P", "Neck", "Original Mix")["url"].startswith(
        "https://music.apple.com/us/album/a/1?i=1"
    )


def test_itunes_needs_the_artist():
    s = _store([_result("Someone Else", "Neck")])
    hit = s.find("Mau P", "Neck", "", country="CA")
    assert hit["found"] is False
    u = urlparse(hit["url"])
    assert u.netloc == "music.apple.com" and u.path == "/ca/search"
    assert parse_qs(u.query)["term"] == ["Mau P Neck"]


def test_itunes_failure_falls_back_to_search():
    def http(url):
        raise OSError("offline")

    hit = ItunesStore(http=http).find("Mau P", "Neck", "")
    assert hit["found"] is False and "/us/search" in hit["url"]


def test_itunes_asks_the_country_store_and_caches():
    calls = []
    s = _store([_result("Mau P", "Neck")], calls)
    s.find("Mau P", "Neck", "", country="gb")
    s.find("Mau P", "Neck", "", country="gb")
    assert len(calls) == 1
    q = parse_qs(urlparse(calls[0]).query)
    assert q["country"] == ["GB"] and q["entity"] == ["song"] and q["term"] == ["Mau P Neck"]


def test_itunes_bad_country_is_us():
    calls = []
    _store([], calls).find("A", "B", "", country="../x")
    assert parse_qs(urlparse(calls[0]).query)["country"] == ["US"]
