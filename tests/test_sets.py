"""Tests for saved sets (dj_agent.sets): YouTube and SoundCloud mixes the user
keeps to go back to, with their details from the sites' oEmbed and an
optional tracklist."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from api import server, sets_routes, shared
from dj_agent.sets import SetsStore, fetch_details, parse_set_url

T0 = 1_700_000_000.0


@pytest.mark.parametrize(
    ("url", "platform", "key"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "dQw4w9WgXcQ"),
        ("https://youtube.com/watch?v=dQw4w9WgXcQ&t=120s", "youtube", "dQw4w9WgXcQ"),
        ("https://m.youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "dQw4w9WgXcQ"),
        ("https://youtu.be/dQw4w9WgXcQ?si=abc", "youtube", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/live/dQw4w9WgXcQ", "youtube", "dQw4w9WgXcQ"),
        ("youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "dQw4w9WgXcQ"),
        ("https://soundcloud.com/bicep/glue-live", "soundcloud", "bicep/glue-live"),
        ("https://m.soundcloud.com/bicep/glue-live?utm_source=x", "soundcloud", "bicep/glue-live"),
    ],
)
def test_youtube_and_soundcloud_links_are_recognised(url, platform, key):
    s = parse_set_url(url)
    assert (s["platform"], s["key"]) == (platform, key)


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/watch?v=dQw4w9WgXcQ",
        "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=short",
        "https://soundcloud.com/bicep",  # a profile, not a set
        "javascript:alert(1)",
        "",
    ],
)
def test_other_links_are_refused(url):
    assert parse_set_url(url) is None


def test_details_come_from_youtube_oembed():
    calls = []

    def http(url):
        calls.append(url)
        return {
            "title": "Bicep @ Boiler Room",
            "author_name": "Boiler Room",
            "thumbnail_url": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        }

    d = fetch_details(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), http=http)

    assert calls[0].startswith("https://www.youtube.com/oembed?")
    assert d == {
        "title": "Bicep @ Boiler Room",
        "description": "",
        "author": "Boiler Room",
        "image": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        "embed": "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?enablejsapi=1",
    }


def test_details_come_from_soundcloud_oembed_with_its_player():
    def http(url):
        assert url.startswith("https://soundcloud.com/oembed?")
        return {
            "title": "Glue (Live)",
            "author_name": "Bicep",
            "thumbnail_url": "https://i1.sndcdn.com/artworks-x.jpg",
            "html": '<iframe width="100%" src="https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F123&show_artwork=true"></iframe>',
        }

    d = fetch_details(parse_set_url("https://soundcloud.com/bicep/glue-live"), http=http)

    assert d["embed"].startswith("https://w.soundcloud.com/player/?")
    assert d["author"] == "Bicep"


def test_a_soundcloud_player_from_anywhere_else_is_not_trusted():
    def http(url):
        return {"title": "x", "html": '<iframe src="https://evil.example/player"></iframe>'}

    d = fetch_details(parse_set_url("https://soundcloud.com/bicep/glue-live"), http=http)
    assert d["embed"] is None


def test_saving_a_set_once_and_listing_newest_first(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    link = parse_set_url("https://youtu.be/dQw4w9WgXcQ")
    first, new = store.add(link, {"title": "A"}, now=T0)
    again, new_again = store.add(
        parse_set_url("https://youtube.com/watch?v=dQw4w9WgXcQ"), {}, now=T0 + 1
    )
    store.add(parse_set_url("https://soundcloud.com/bicep/glue-live"), {"title": "B"}, now=T0 + 2)

    assert (new, new_again, again["id"]) == (True, False, first["id"])
    assert [s["title"] for s in SetsStore(tmp_path / "sets.json").all()] == ["B", "A"]


def test_a_set_keeps_its_tracklist_and_can_be_removed(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)

    updated = store.set_tracklist(
        s["id"], text="0:00 Bicep - Glue\n4:10 ID - ID", url="https://1001.tl/abc"
    )

    assert [(t["title"], t["at"]) for t in updated["tracklist"]] == [("Glue", 0), ("ID", 250)]
    assert updated["tracklist_url"] == "https://1001.tl/abc"
    assert store.remove(s["id"]) is True
    assert store.all() == []


def test_the_api_saves_a_set_and_its_tracklist(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(
        sets_routes,
        "fetch_details",
        lambda link: {"title": "Set", "author": "Me", "image": None, "embed": None},
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"})
    assert made.status_code == 201
    sid = made.json()["set"]["id"]

    assert client.post("/api/sets", json={"url": "https://evil.example/x"}).status_code == 400
    res = client.put(f"/api/sets/{sid}/tracklist", json={"text": "Bicep - Glue", "url": None})
    assert res.json()["set"]["tracklist"][0]["title"] == "Glue"
    bad = client.put(f"/api/sets/{sid}/tracklist", json={"text": "x", "url": "file:///etc"})
    assert bad.status_code == 400

    assert [s["title"] for s in client.get("/api/sets").json()["sets"]] == ["Set"]
    assert client.delete(f"/api/sets/{sid}").status_code == 204
    assert client.delete(f"/api/sets/{sid}").status_code == 404


def test_the_api_says_when_a_set_cant_be_found(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))

    def gone(link):
        raise LookupError("not found")

    monkeypatch.setattr(sets_routes, "fetch_details", gone)
    client = TestClient(server.api, base_url="http://127.0.0.1")
    res = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"})
    assert res.status_code == 404


def test_a_video_offers_its_chapters_and_its_description():
    from dj_agent.sets import fetch_youtube_sources

    def http(url):
        assert url.endswith("/yt/video/dQw4w9WgXcQ")
        return {
            "description": "Great set!\n00:00 Intro\n02:15 Bicep - Glue\n"
            "Tracklist:\nBicep - No time\nFred - Delilah\nOvermono - So U Kno"
        }

    found = fetch_youtube_sources("dQw4w9WgXcQ", http=http)
    # Chapters: the timestamped lines. Description: every track line in it.
    assert found["chapters"] == "02:15 Bicep - Glue"
    assert found["description"].splitlines() == [
        "02:15 Bicep - Glue",
        "Bicep - No time",
        "Fred - Delilah",
        "Overmono - So U Kno",
    ]
    assert "comment" not in found  # comments are only read when there are no chapters


def test_the_api_fills_a_youtube_sets_tracklist_from_its_chapters(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(
        sets_routes,
        "fetch_youtube_sources",
        lambda vid, **kw: {
            "chapters": "02:15 Bicep - Glue\n05:00 ID - ID",
            "description": "Bicep - Glue\nID - ID\nA - B",
        },
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]

    # Saving a YouTube set looks on its page straight away; chapters come first.
    assert [t["at"] for t in made["tracklist"]] == [135, 300]
    assert made["tracklist_source"] == "chapters"
    assert set(made["tracklist_sources"]) == {"chapters", "description"}
    assert made["sources_checked"] is True
    again = client.post(f"/api/sets/{made['id']}/sources").json()["set"]
    assert len(again["tracklist"]) == 2


def test_no_chapters_is_not_an_error_when_saving(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"})
    assert made.status_code == 201
    assert made.json()["set"]["tracklist"] is None
    res = client.post(f"/api/sets/{made.json()['set']['id']}/sources")
    assert res.status_code == 200
    assert res.json()["set"]["tracklist_sources"] == {}


def test_favourite_sets_come_first(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    old, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "Old"}, now=T0)
    store.add(parse_set_url("https://soundcloud.com/bicep/glue-live"), {"title": "New"}, now=T0 + 1)

    store.set_favorite(old["id"], True)
    assert [s["title"] for s in store.all()] == ["Old", "New"]
    assert store.all()[0]["favorite"] is True

    store.set_favorite(old["id"], False)
    assert [s["title"] for s in SetsStore(tmp_path / "sets.json").all()] == ["New", "Old"]
    assert store.set_favorite("nope", True) is None


def test_saved_tracklists_are_read_again_with_the_current_rules(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)
    store.set_tracklist(s["id"], text="0:00 A - B w/ C - D", url=None)
    # Simulate a tracklist stored by an older version (mashup not split).
    store._sets[0]["tracklist"] = [{"title": "B w/ C - D"}]

    assert [t["title"] for t in store.all()[0]["tracklist"]] == ["B", "D"]


def test_the_api_favourites_a_set(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    sid = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]["id"]

    res = client.put(f"/api/sets/{sid}/favorite", json={"favorite": True})
    assert res.json()["set"]["favorite"] is True
    assert client.put("/api/sets/nope/favorite", json={"favorite": True}).status_code == 404


def test_a_set_remembers_where_you_left_off(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)
    assert store.all()[0]["position"] == 0

    store.set_position(s["id"], 2054.7)
    assert SetsStore(tmp_path / "sets.json").all()[0]["position"] == 2054
    store.set_position(s["id"], -5)
    assert store.all()[0]["position"] == 0
    assert store.set_position("nope", 10) is False


def test_the_api_saves_a_position(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    sid = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]["id"]

    assert client.put(f"/api/sets/{sid}/position", json={"at": 754}).status_code == 204
    assert client.get("/api/sets").json()["sets"][0]["position"] == 754
    assert client.put("/api/sets/nope/position", json={"at": 1}).status_code == 404


def _two_sets(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    a, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)
    b, _ = store.add(parse_set_url("https://soundcloud.com/x/b"), {"title": "B"}, now=T0 + 1)
    return store, a["id"], b["id"]


def test_a_position_remembers_when_it_was_played_and_how_long_the_set_is(tmp_path):
    store, a, _ = _two_sets(tmp_path)

    store.set_position(a, 600, duration=3600.4, now=T0 + 50)

    got = next(s for s in SetsStore(tmp_path / "sets.json").all() if s["id"] == a)
    assert (got["position"], got["duration"], got["played_at"]) == (600, 3600, T0 + 50)


def test_crates_are_made_renamed_filled_and_removed(tmp_path):
    store, a, b = _two_sets(tmp_path)

    peak = store.add_crate("Peak time")
    warm = store.add_crate("  Warm-up ")
    assert store.add_crate("peak TIME")["id"] == peak["id"]  # same name: same crate
    assert [c["name"] for c in store.crates()] == ["Peak time", "Warm-up"]

    assert store.set_crates(a, [peak["id"], warm["id"], "nope"])["crates"] == [
        peak["id"],
        warm["id"],
    ]
    store.set_crates(b, [peak["id"]])
    reloaded = SetsStore(tmp_path / "sets.json")
    assert {s["id"]: s["crates"] for s in reloaded.all()} == {
        a: [peak["id"], warm["id"]],
        b: [peak["id"]],
    }

    assert store.rename_crate(warm["id"], "Opening")["name"] == "Opening"
    assert store.remove_crate(peak["id"]) is True
    assert [c["name"] for c in store.crates()] == ["Opening"]
    assert {s["id"]: s["crates"] for s in store.all()} == {a: [warm["id"]], b: []}
    assert store.remove_crate(peak["id"]) is False
    assert store.set_crates("nope", []) is None


def test_a_blank_crate_name_is_refused(tmp_path):
    store, _, _ = _two_sets(tmp_path)
    with pytest.raises(ValueError):
        store.add_crate("   ")


def test_the_api_files_sets_into_crates(monkeypatch, tmp_path):
    store, a, _ = _two_sets(tmp_path)
    monkeypatch.setattr(shared, "sets", store)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    crate = client.post("/api/sets/crates", json={"name": "Peak time"}).json()["crate"]
    assert client.post("/api/sets/crates", json={"name": " "}).status_code == 400
    put = client.put(f"/api/sets/{a}/crates", json={"crates": [crate["id"]]})
    assert put.json()["set"]["crates"] == [crate["id"]]
    renamed = client.put(f"/api/sets/crates/{crate['id']}", json={"name": "Peak"})
    assert renamed.json()["crate"]["name"] == "Peak"

    body = client.get("/api/sets").json()
    assert body["crates"] == [{"id": crate["id"], "name": "Peak"}]

    assert client.delete(f"/api/sets/crates/{crate['id']}").status_code == 204
    assert client.delete(f"/api/sets/crates/{crate['id']}").status_code == 404
    assert client.put("/api/sets/nope/crates", json={"crates": []}).status_code == 404
    client.put(f"/api/sets/{a}/position", json={"at": 90, "duration": 3000})
    got = next(s for s in client.get("/api/sets").json()["sets"] if s["id"] == a)
    assert (got["position"], got["duration"], got["crates"]) == (90, 3000, [])


SC_DESCRIPTION = """By far my favourite set.

FOLLOW TINY TEAZE:
Instagram: www.instagram.com/tinyteaze/

Tracklist:
YTIGAF \u2013 Allenora
RUSH \u2013 Tanfa
HIGHER \u2013 Juelz
Propaganda (Kill The Noise Remix)
"""


def test_soundcloud_details_include_the_description():
    def http(url):
        return {"title": "Mix", "description": SC_DESCRIPTION, "html": ""}

    d = fetch_details(parse_set_url("https://soundcloud.com/tinyteaze/graveyard-mix"), http=http)
    assert d["description"] == SC_DESCRIPTION


def test_a_soundcloud_sets_tracklist_comes_from_its_description(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(
        sets_routes, "fetch_details", lambda link: {"title": "Mix", "description": SC_DESCRIPTION}
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post(
        "/api/sets", json={"url": "https://soundcloud.com/tinyteaze/graveyard-mix"}
    ).json()["set"]

    assert [t["artist"] for t in made["tracklist"]] == ["YTIGAF", "RUSH", "HIGHER"]
    assert made["tracklist_source"] == "description"

    # Looking again on SoundCloud works the same way as on YouTube.
    again = client.post(f"/api/sets/{made['id']}/sources").json()["set"]
    assert len(again["tracklist"]) == 3


def test_a_description_without_a_tracklist_leaves_it_empty(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(
        sets_routes, "fetch_details", lambda link: {"title": "Mix", "description": "Enjoy - x"}
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")
    made = client.post("/api/sets", json={"url": "https://soundcloud.com/a/b"}).json()["set"]
    assert made["tracklist"] is None


def test_youtube_search_goes_through_the_proxy():
    from dj_agent.sets import search_youtube

    def http(url):
        assert "/yt/search?q=bicep+boiler+room" in url
        return {"items": [{"id": "dQw4w9WgXcQ", "title": "Bicep", "channel": "BR"}]}

    assert search_youtube("bicep boiler room", http=http)[0]["id"] == "dQw4w9WgXcQ"


def test_the_api_searches_youtube_and_remembers_the_answer(monkeypatch, tmp_path):
    from dj_agent.catalogue_cache import CatalogueCache

    calls = []

    def search(q):
        calls.append(q)
        return [{"id": "dQw4w9WgXcQ", "title": "Bicep", "channel": "BR", "image": None}]

    monkeypatch.setattr(sets_routes, "search_youtube", search)
    monkeypatch.setattr(shared, "catalogue_cache", CatalogueCache(tmp_path / "c.sqlite"))
    client = TestClient(server.api, base_url="http://127.0.0.1")

    first = client.get("/api/sets/search", params={"q": "Bicep  Boiler Room"}).json()
    client.get("/api/sets/search", params={"q": "bicep boiler room"})

    assert first["items"][0]["url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert calls == ["bicep boiler room"]
    assert client.get("/api/sets/search", params={"q": " "}).status_code == 400


def test_searches_kept_from_when_youtube_gave_ten_results_are_asked_again(monkeypatch, tmp_path):
    from dj_agent.catalogue_cache import CatalogueCache

    cache = CatalogueCache(tmp_path / "c.sqlite")
    cache.put("/yt/search?q=bicep", {"items": [{"id": "old", "title": "Old"}]}, 86_400)
    monkeypatch.setattr(shared, "catalogue_cache", cache)
    monkeypatch.setattr(
        sets_routes, "search_youtube", lambda q: [{"id": "new", "title": "New", "image": None}]
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    (item,) = client.get("/api/sets/search", params={"q": "bicep"}).json()["items"]
    assert item["id"] == "new"


def test_a_busy_youtube_search_says_so(monkeypatch, tmp_path):
    from dj_agent.catalogue_cache import CatalogueCache
    from dj_agent.sets import SearchBusy

    def busy(q):
        raise SearchBusy(3600)

    monkeypatch.setattr(sets_routes, "search_youtube", busy)
    monkeypatch.setattr(shared, "catalogue_cache", CatalogueCache(tmp_path / "c.sqlite"))
    res = TestClient(server.api, base_url="http://127.0.0.1").get(
        "/api/sets/search", params={"q": "x"}
    )
    assert res.status_code == 429
    assert res.headers["Retry-After"] == "3600"


def test_search_says_when_its_not_available_rather_than_unreachable(monkeypatch, tmp_path):
    from dj_agent.catalogue_cache import CatalogueCache

    def not_there(q):
        raise LookupError("not found")

    monkeypatch.setattr(sets_routes, "search_youtube", not_there)
    monkeypatch.setattr(shared, "catalogue_cache", CatalogueCache(tmp_path / "c.sqlite"))
    res = TestClient(server.api, base_url="http://127.0.0.1").get(
        "/api/sets/search", params={"q": "john summit"}
    )
    assert res.status_code == 503
    assert "isn't available" in res.json()["detail"]


def test_when_the_video_has_no_chapters_the_best_comment_is_offered():
    from dj_agent.sets import fetch_youtube_sources

    def http(url):
        if "/yt/video/" in url:
            return {"description": "Follow me: https://instagram.com/x"}
        assert url.endswith("/yt/comments/dQw4w9WgXcQ")
        return {
            "items": [
                {"text": "12:34 this drop - insane", "likes": 900},
                {
                    "text": "\n".join(f"{m}:00 Artist {m} - Track {m}" for m in range(0, 30, 5)),
                    "likes": 10,
                },
                {"text": "0:00 A - B\n4:00 C - D\n8:00 E - F", "likes": 50},
            ]
        }

    found = fetch_youtube_sources("dQw4w9WgXcQ", http=http)
    assert list(found) == ["comment"]
    assert found["comment"].splitlines()[0] == "0:00 Artist 0 - Track 0"


def test_a_comment_needs_a_real_tracklist_to_count():
    from dj_agent.sets import fetch_youtube_sources

    def http(url):
        if "/yt/video/" in url:
            return {"description": ""}
        return {"items": [{"text": "0:00 A - B\n4:00 C - D", "likes": 5}]}

    assert fetch_youtube_sources("dQw4w9WgXcQ", http=http) == {}


def test_a_set_with_no_tracklist_anywhere_is_only_checked_once(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]
    assert made["sources_checked"] is True
    assert client.post(f"/api/sets/{made['id']}/sources").json()["set"]["tracklist"] is None
    assert client.get("/api/sets").json()["sets"][0]["sources_checked"] is True


def test_a_set_can_be_previewed_without_saving_it(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(
        sets_routes,
        "fetch_details",
        lambda link: {"title": "Set", "embed": "https://www.youtube-nocookie.com/embed/x"},
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.get("/api/sets/preview", params={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()

    assert res["set"]["id"] == "preview:youtube:dQw4w9WgXcQ"
    assert res["set"]["title"] == "Set"
    assert res["saved"] is None
    assert client.get("/api/sets").json()["sets"] == []  # nothing saved
    bad = client.get("/api/sets/preview", params={"url": "https://evil.example/x"})
    assert bad.status_code == 400


def test_previewing_a_saved_set_points_to_it(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]

    res = client.get("/api/sets/preview", params={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()
    assert res["saved"] == made["id"]


def test_a_preview_includes_the_tracklist_from_the_page(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(
        sets_routes,
        "fetch_youtube_sources",
        lambda vid, **kw: {"comment": "0:00 A - B\n3:00 C - D"},
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.get("/api/sets/preview", params={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()

    assert [t["title"] for t in res["set"]["tracklist"]] == ["B", "D"]
    assert res["set"]["tracklist_source"] == "comment"
    assert client.get("/api/sets").json()["sets"] == []  # still nothing saved


def test_a_sets_tracks_say_which_are_owned_or_wished_for(monkeypatch, tmp_path):
    from dj_agent.config import Config
    from dj_agent.wishlist import WishlistStore

    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "Dabin, Said the Sky - In the End (Roy Knox Extended Remix).mp3").write_bytes(b"x")
    staging = tmp_path / "staging"
    staging.mkdir()
    (staging / "Someone - Else - 8A (126 (Extended)).aiff").write_bytes(b"x")
    monkeypatch.setattr(
        server, "load_config", lambda: Config(library_path=str(lib), staging_path=str(staging))
    )
    wl = WishlistStore(tmp_path / "w.json")
    wl.add_unmatched(
        [{"artist": "Knock2", "title": "crank the bass", "version": "", "line": "", "n": 1}],
        source={},
    )
    monkeypatch.setattr(shared, "wishlist", wl)
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "Set"})
    store.set_tracklist(
        s["id"],
        text="0:00 Dabin, Said the Sky, Clara Mae - In the End (Roy Knox Remix)\n"
        "1:00 Knock2 - crank the bass\n2:00 Someone - Else\n3:00 ID - ID",
        url=None,
    )
    monkeypatch.setattr(shared, "sets", store)
    from api import soulseek_routes as sk
    from dj_agent.soulseek_watch import FoundStore

    found = FoundStore(tmp_path / "found.json")
    wish = wl.all()[0]["uri"]
    found.watch(wish, True)
    monkeypatch.setattr(sk, "soulseek_found", found)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.get(f"/api/sets/{s['id']}/status").json()

    none = {"wish": None, "watched": False}
    mine = str(lib / "Dabin, Said the Sky - In the End (Roy Knox Extended Remix).mp3")
    assert res["tracks"] == [
        # The library file it is, so the set can show it in the Library.
        {"owned": True, "staged": False, "path": mine, "wished": False, **none},
        # The wish it matches, so a Soulseek download from the set counts for it.
        {
            "owned": False,
            "staged": False,
            "path": None,
            "wished": True,
            "wish": wish,
            "watched": True,
        },
        # Downloaded, waiting in Staging.
        {"owned": False, "staged": True, "path": None, "wished": False, **none},
        {"owned": False, "staged": False, "path": None, "wished": False, **none},
    ]
    assert client.get("/api/sets/nope/status").status_code == 404
    unsaved = client.post(
        "/api/sets/tracklist-status",
        json={
            "tracks": [{"artist": "Knock2", "title": "crank the bass", "version": "", "id": False}]
        },
    ).json()
    assert unsaved["tracks"] == [
        {
            "owned": False,
            "staged": False,
            "path": None,
            "wished": True,
            "wish": wish,
            "watched": True,
        }
    ]


def test_a_track_lists_the_saved_sets_it_was_played_in(monkeypatch, tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    a, _ = store.add(parse_set_url("https://youtu.be/aaaaaaaaaaa"), {"title": "Red Rocks"})
    store.set_tracklist(
        a["id"],
        text="0:00 Dabin - Intro\n4:10 Absolutely & John Summit - Don't Believe It\n9:00 ID - ID",
        url=None,
    )
    b, _ = store.add(parse_set_url("https://youtu.be/bbbbbbbbbbb"), {"title": "Other"})
    store.set_tracklist(b["id"], text="0:00 Someone - Else", url=None)
    monkeypatch.setattr(shared, "sets", store)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    found = client.get(
        "/api/track/sets",
        params={
            "artist": "Absolutely, John Summit",
            "title": "DON'T BELIEVE IT",
            "version": "Extended Mix",
        },
    ).json()["sets"]

    assert [(s["title"], s["n"], s["at"]) for s in found] == [("Red Rocks", 2, 250)]
    assert found[0]["id"] == a["id"]


def test_a_tracks_sets_say_what_was_played_around_it(monkeypatch, tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    a, _ = store.add(parse_set_url("https://youtu.be/aaaaaaaaaaa"), {"title": "Red Rocks"})
    store.set_tracklist(
        a["id"],
        text=(
            "0:00 Dabin - Intro\n"
            "3:00 Illenium, Dabin - Feel Alive w/ Knock2 - Rock Ur World\n"
            "6:00 Said The Sky - Stars"
        ),
        url=None,
    )
    monkeypatch.setattr(shared, "sets", store)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    found = client.get(
        "/api/track/sets", params={"artist": "Illenium, Dabin", "title": "Feel Alive"}
    ).json()["sets"][0]

    assert found["before"]["title"] == "Intro"
    assert found["after"]["title"] == "Stars"
    assert [t["title"] for t in found["with"]] == ["Rock Ur World"]


# ---- Choosing where a set's tracklist comes from ---------------------------------


def _youtube_set(store):
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)
    return s


def test_what_the_page_offers_is_kept_and_the_first_found_is_chosen(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _youtube_set(store)

    got = store.set_sources(
        s["id"], {"description": "A - B\nC - D\nE - F", "chapters": "0:00 A - B"}
    )

    assert got["tracklist_source"] == "chapters"
    assert [t["title"] for t in got["tracklist"]] == ["B"]
    assert got["sources_checked"] is True


def test_switching_source_shows_that_tracklist(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _youtube_set(store)
    store.set_sources(s["id"], {"chapters": "0:00 A - B", "description": "A - B\nC - D\nE - F"})

    got = store.select_source(s["id"], "description")

    assert got["tracklist_source"] == "description"
    assert len(got["tracklist"]) == 3
    with pytest.raises(KeyError):
        store.select_source(s["id"], "1001")  # nothing from there yet


def test_editing_a_tracklist_makes_it_your_own_and_keeps_the_original(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _youtube_set(store)
    store.set_sources(s["id"], {"chapters": "0:00 A - B\n3:00 C - D"})

    got = store.set_tracklist(s["id"], text="0:00 A - B\n3:00 C - D (VIP)", url=None)

    assert got["tracklist_source"] == "custom"
    assert got["tracklist_sources"]["chapters"] == "0:00 A - B\n3:00 C - D"
    back = store.select_source(s["id"], "chapters")
    assert back["tracklist"][1]["version"] == ""
    assert store.select_source(s["id"], "custom")["tracklist"][1]["version"] == "VIP"


def test_looking_again_keeps_the_choice_and_your_own_and_1001_tracklists(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _youtube_set(store)
    store.set_tracklist(s["id"], text="A - B", url="https://1001.tl/x", source="1001")
    store.set_tracklist(s["id"], text="A - B\nC - D", url=None)

    got = store.set_sources(s["id"], {"chapters": "0:00 X - Y"})

    assert got["tracklist_source"] == "custom"  # the user's choice stays
    assert set(got["tracklist_sources"]) == {"1001", "custom", "chapters"}


def test_sets_saved_before_sources_name_where_theirs_came_from(tmp_path):
    path = tmp_path / "sets.json"
    old = [
        ("youtube", "0:00 A - B", None, "chapters"),
        ("youtube_comment", "0:00 A - B", None, "comment"),
        ("soundcloud", "A - B", None, "description"),
        ("pasted", "A - B", "https://www.1001tracklists.com/tracklist/x", "1001"),
        ("pasted", "A - B", "https://1001.tl/x", "1001"),
        ("pasted", "A - B", None, "custom"),
    ]
    path.write_text(
        json.dumps(
            {
                "sets": [
                    {
                        "id": f"s{i}",
                        "platform": "youtube",
                        "key": f"k{i}",
                        "url": "u",
                        "title": "t",
                        "added_at": T0,
                        "tracklist_text": text,
                        "tracklist_url": url,
                        "tracklist_source": src,
                    }
                    for i, (src, text, url, _) in enumerate(old)
                ]
            }
        )
    )

    got = {s["id"]: s for s in SetsStore(path).all()}

    for i, (_, text, _, now) in enumerate(old):
        assert got[f"s{i}"]["tracklist_source"] == now
        assert got[f"s{i}"]["tracklist_sources"] == {now: text}
        assert got[f"s{i}"]["sources_checked"] is False  # look on the page once


def test_the_api_switches_and_imports_tracklists(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(
        sets_routes, "fetch_youtube_sources", lambda vid, **kw: {"chapters": "0:00 A - B"}
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")
    made = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"})
    sid = made.json()["set"]["id"]

    imported = client.put(
        f"/api/sets/{sid}/tracklist",
        json={"text": "A - B\nC - D", "url": "https://1001.tl/x", "source": "1001"},
    ).json()["set"]
    assert imported["tracklist_source"] == "1001"

    back = client.put(f"/api/sets/{sid}/tracklist/source", json={"source": "chapters"})
    assert back.json()["set"]["tracklist_source"] == "chapters"
    missing = client.put(f"/api/sets/{sid}/tracklist/source", json={"source": "description"})
    assert missing.status_code == 404
    bad = client.put(f"/api/sets/{sid}/tracklist", json={"text": "x", "source": "chapters"})
    assert bad.status_code == 422  # only your own or a 1001Tracklists import are saved


# ---- Tracklists saved from 1001Tracklists, with no video or upload -----------

TL_URL = "https://www.1001tracklists.com/tracklist/hk18l4k/odd-mob-apple-music-mixes-club-mix-012-2026-10-07.html"
TL_TEXT = """Odd Mob @ Apple Music Mixes: Club Mix 012 2026-10-07
1. Odd Mob - Super High
2. Bicep - Glue
3. ID - ID
"""


def test_a_1001_tracklist_link_is_recognised():
    from dj_agent.sets import tracklist_link

    assert tracklist_link(TL_URL) == {
        "platform": "1001",
        "key": "hk18l4k",
        "url": "https://www.1001tracklists.com/tracklist/hk18l4k/",
    }
    assert tracklist_link("https://1001tracklists.com/tracklist/hk18l4k/x.html")["key"] == "hk18l4k"
    for bad in (
        "https://www.1001tracklists.com/dj/oddmob/index.html",
        "https://evil.example/tracklist/hk18l4k/",
        "http://www.1001tracklists.com/tracklist/hk18l4k/",
    ):
        assert tracklist_link(bad) is None
    # Never saved through the link box: that would fetch their page.
    assert parse_set_url(TL_URL) is None


def test_the_api_saves_a_1001_tracklist_as_a_set_without_a_player(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))

    def no_page(*_):
        raise AssertionError("1001Tracklists' page is never fetched")

    monkeypatch.setattr(sets_routes, "fetch_details", no_page)
    monkeypatch.setattr(sets_routes, "fetch_shared", no_page)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    made = client.post("/api/sets/from-1001", json={"text": TL_TEXT, "url": TL_URL})
    assert made.status_code == 201
    s = made.json()["set"]
    assert s["platform"] == "1001"
    assert s["title"] == "Odd Mob @ Apple Music Mixes: Club Mix 012 2026-10-07"
    assert s["embed"] is None
    assert s["tracklist_source"] == "1001"
    assert s["tracklist_url"] == TL_URL
    assert [t["title"] for t in s["tracklist"]][:2] == ["Super High", "Glue"]

    # Importing it again updates the same set.
    again = client.post(
        "/api/sets/from-1001", json={"text": TL_TEXT + "4. Bicep - Atlas\n", "url": TL_URL}
    )
    assert again.status_code == 200
    assert again.json()["set"]["id"] == s["id"]
    assert len(again.json()["set"]["tracklist"]) == 4
    assert len(client.get("/api/sets").json()["sets"]) == 1

    # No page to look on again, and nothing shared or asked of other testers.
    assert client.post(f"/api/sets/{s['id']}/sources").json()["set"]["id"] == s["id"]
    assert client.post(f"/api/sets/{s['id']}/shared").json()["set"]["id"] == s["id"]
    assert shared.sets.share_payload(s["id"]) is None
    client.put(f"/api/sets/{s['id']}/tracklist", json={"text": "Bicep - Glue", "source": "custom"})
    assert shared.sets.share_payload(s["id"]) is None


def test_only_1001_links_and_tracklists_are_saved_that_way(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    client = TestClient(server.api, base_url="http://127.0.0.1")
    bad = client.post(
        "/api/sets/from-1001", json={"text": TL_TEXT, "url": "https://youtu.be/dQw4w9WgXcQ"}
    )
    assert bad.status_code == 400
    empty = client.post("/api/sets/from-1001", json={"text": "  ", "url": TL_URL})
    assert empty.status_code == 400


def test_a_1001_export_named_with_a_dash_keeps_its_name(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    client = TestClient(server.api, base_url="http://127.0.0.1")
    text = "Odd Mob - Apple Music Mixes Club Mix 012 2026-10-07\n\n01. Odd Mob & FAST BOY - Super High [OCTOBER]\n02. Bicep - Glue\n"
    # Saved before the fix: named by its link. Saving it again names it.
    old = client.post(
        "/api/sets/from-1001", json={"text": "1. Bicep - Glue", "url": TL_URL}
    ).json()["set"]
    assert old["title"] == "https://www.1001tracklists.com/tracklist/hk18l4k/"
    s = client.post("/api/sets/from-1001", json={"text": text, "url": TL_URL}).json()["set"]
    assert s["id"] == old["id"]
    assert s["title"] == "Odd Mob - Apple Music Mixes Club Mix 012 2026-10-07"
    assert [t["title"] for t in s["tracklist"]] == ["Super High", "Glue"]


EO_TEXT = """John Summit - Experts Only Radio 065 2026-10-13

[00:10] Greggio - Let's Go Down [AETERNA]
[04:40] Mita Gami - Looking For You [MACCABI HOUSE]
[35:10] Audio Killers - Not Satisfied (NO STATIC Edit)

Please set a backlink to keep the tracklist up-to-date: https://1001.tl/1ddy3fnt
"""


def test_a_pasted_1001_copy_with_only_its_short_link_is_saved(monkeypatch, tmp_path):
    from dj_agent.sets import tracklist_link

    assert tracklist_link("https://1001.tl/1ddy3fnt") == {
        "platform": "1001",
        "key": "tl-1ddy3fnt",
        "url": "https://1001.tl/1ddy3fnt",
    }
    assert tracklist_link("http://1001.tl/1ddy3fnt") is None
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    client = TestClient(server.api, base_url="http://127.0.0.1")
    s = client.post(
        "/api/sets/from-1001", json={"text": EO_TEXT, "url": "https://1001.tl/1ddy3fnt"}
    ).json()["set"]
    # A timestamped list's first line is its name too.
    assert s["title"] == "John Summit - Experts Only Radio 065 2026-10-13"
    assert [t["title"] for t in s["tracklist"]] == [
        "Let's Go Down",
        "Looking For You",
        "Not Satisfied",
    ]
    assert s["tracklist"][2]["at"] == 35 * 60 + 10
