"""Tracklists shared between testers (dj_agent/shared_tracklists.py and the
sets store): rows linked to a catalogue track, a tester's edits sent to the
proxy, and other testers' versions offered as sources."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server, sets_routes, shared
from dj_agent import shared_tracklists as st
from dj_agent.sets import SetsStore, parse_set_url

T0 = 1_700_000_000.0
LINK = {
    "uri": "deezer:track:123",
    "artist": "Fred again..",
    "title": "Delilah",
    "version": "",
    "name": "Delilah (pull me out of this)",
    "url": "https://www.deezer.com/track/123",
    "image": None,
    "album": "Actual Life 3",
}


def _set(store):
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "A"}, now=T0)
    return s


def test_a_row_key_survives_renumbering_and_retiming_but_tells_ids_apart():
    a = {"artist": "A", "title": "One", "version": "", "id": False, "at": 0, "n": 1}
    b = {**a, "at": 300, "n": 4}
    assert st.row_key(a) == st.row_key(b)
    id1 = {"artist": "ID", "title": "ID", "version": "", "id": True, "at": 60, "n": 2}
    id2 = {**id1, "at": 120, "n": 3}
    assert st.row_key(id1) != st.row_key(id2)
    assert st.row_key({**id1, "at": None}) != st.row_key({**id2, "at": None})


def test_linking_a_row_shows_the_exact_track_and_can_be_undone(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _set(store)
    store.set_sources(s["id"], {"chapters": "0:00 A - One\n1:00 ID - ID"})
    key = store.all()[0]["tracklist"][1]["key"]

    got = store.set_link(s["id"], key, LINK)
    row = got["tracklist"][1]
    assert (row["artist"], row["title"], row["id"]) == ("Fred again..", "Delilah", False)
    assert row["link"]["uri"] == "deezer:track:123"
    assert row["line"] == "1:00 ID - ID"  # what the tracklist said
    # Kept across restarts, and undone.
    again = SetsStore(tmp_path / "sets.json").all()[0]["tracklist"][1]
    assert again["title"] == "Delilah"
    assert store.set_link(s["id"], key, None)["tracklist"][1]["id"] is True


def test_a_link_must_be_a_catalogue_track():
    assert st.clean_link({**LINK, "uri": "javascript:x"}) is None
    assert st.clean_link({**LINK, "url": "https://evil.example/"})["url"] is None
    assert st.clean_link({**LINK, "extra": 1}).get("extra") is None


def test_other_testers_versions_are_offered_newest_first(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _set(store)
    store.set_sources(s["id"], {"chapters": "0:00 A - One"})
    versions = [
        {"text": "A - One\nB - Two", "links": {}, "updated_at": "2026-12-26", "mine": False},
        {"text": "A - One (mine)", "links": {}, "updated_at": "2026-12-25", "mine": True},
        {"text": "A - One\nID - ID", "links": {}, "updated_at": "2026-12-24", "mine": False},
    ]
    got = store.set_shared(s["id"], versions)
    assert got["tracklist_source"] == "chapters"  # the user's choice stays
    assert got["tracklist_sources"]["shared"] == "A - One\nB - Two"
    assert got["tracklist_sources"]["shared-2"] == "A - One\nID - ID"
    assert "shared-3" not in got["tracklist_sources"]

    # Their links come with them.
    key = st.row_key({"artist": "ID", "title": "ID", "version": "", "id": True, "at": None, "n": 2})
    versions[2]["links"] = {key: LINK}
    store.set_shared(s["id"], versions)
    shown = store.select_source(s["id"], "shared-2")
    assert shown["tracklist"][1]["title"] == "Delilah"

    # Gone from the proxy: gone here, and the shown one falls back.
    got = store.set_shared(s["id"], [])
    assert not any(k.startswith("shared") for k in got["tracklist_sources"])
    assert got["tracklist_source"] == "chapters"


def test_what_is_shared_is_the_shown_tracklist_and_its_links(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _set(store)
    store.set_tracklist(s["id"], text="A - One\nID - ID", url=None)
    key = store.all()[0]["tracklist"][1]["key"]
    store.set_link(s["id"], key, LINK)
    platform, set_key, text, links = store.share_payload(s["id"])
    assert (platform, set_key, text) == ("youtube", "dQw4w9WgXcQ", "A - One\nID - ID")
    assert links == {key: LINK}

    # A 1001Tracklists import isn't shared (it's their page, not the tester's).
    store.set_tracklist(s["id"], text="X - Y", url="https://1001.tl/x", source="1001")
    assert store.share_payload(s["id"]) is None


def test_the_api_links_rows_shares_edits_and_fetches_others(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})
    sent = []
    monkeypatch.setattr(sets_routes, "share_tracklist", lambda *a: sent.append(a))
    monkeypatch.setattr(sets_routes, "_later", lambda f: f())
    monkeypatch.setattr(
        sets_routes,
        "fetch_shared",
        lambda platform, key: [
            {"text": "Q - R", "links": {}, "updated_at": "2026-12-26", "mine": False}
        ],
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")
    sid = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]["id"]

    client.put(f"/api/sets/{sid}/tracklist", json={"text": "A - One\nID - ID"})
    assert sent[-1][:3] == ("youtube", "dQw4w9WgXcQ", "A - One\nID - ID")

    key = client.get("/api/sets").json()["sets"][0]["tracklist"][1]["key"]
    res = client.put(f"/api/sets/{sid}/links", json={"key": key, "track": LINK})
    assert res.json()["set"]["tracklist"][1]["title"] == "Delilah"
    assert sent[-1][3] == {key: LINK}
    bad = client.put(f"/api/sets/{sid}/links", json={"key": key, "track": {"uri": "x"}})
    assert bad.status_code == 400

    got = client.post(f"/api/sets/{sid}/shared").json()["set"]
    assert got["tracklist_sources"]["shared"] == "Q - R"
    picked = client.put(f"/api/sets/{sid}/tracklist/source", json={"source": "shared"})
    assert picked.json()["set"]["tracklist_source"] == "shared"


def test_fetching_others_quietly_does_nothing_when_it_cant(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(sets_routes, "fetch_youtube_sources", lambda vid, **kw: {})

    def down(platform, key):
        raise OSError("offline")

    monkeypatch.setattr(sets_routes, "fetch_shared", down)
    client = TestClient(server.api, base_url="http://127.0.0.1")
    sid = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]["id"]
    res = client.post(f"/api/sets/{sid}/shared")
    assert res.status_code == 200
    assert res.json()["shared_error"]


def _track(uri, artist, title, version=""):
    name = f"{title} ({version})" if version else title
    return {
        "uri": uri,
        "artist": artist,
        "artists": [artist],
        "title": title,
        "version": version,
        "name": name,
        "album": "X",
        "url": "https://www.deezer.com/track/1",
        "image": None,
        "duration_ms": 200_000,
    }


def test_rows_are_matched_from_the_shared_cache_first_then_the_catalogue():
    rows = [
        {"artist": "A", "title": "One", "version": "", "id": False, "at": 0, "n": 1},
        {"artist": "B", "title": "Two", "version": "VIP", "id": False, "at": 60, "n": 2},
        {"artist": "C", "title": "Three", "version": "", "id": False, "at": 90, "n": 3},
        {"artist": "ID", "title": "ID", "version": "", "id": True, "at": 120, "n": 4},
    ]
    k = [st.row_key(r) for r in rows]
    asked, searched, saved = [], [], []

    def cached(keys):
        asked.extend(keys)
        return {k[0]: LINK}

    def search(q):
        searched.append(q)
        if q.startswith("B Two"):
            return [_track("deezer:track:2", "B", "Two")]  # the original, not the VIP
        if q.startswith("C Three"):
            return [_track("deezer:track:3", "C", "Three")]
        return []

    found = st.auto_links(rows, cached=cached, search=search, save=saved.append)

    assert k[3] not in asked  # IDs aren't matched
    assert found[k[0]]["uri"] == "deezer:track:123"  # from the cache: no search
    assert not any(q.startswith("A One") for q in searched)
    assert found[k[1]] is None  # only an exact cut counts
    assert found[k[2]]["uri"] == "deezer:track:3"
    # What was looked up goes to the cache for everyone, including "nothing exact".
    assert saved == [{k[1]: None, k[2]: found[k[2]]}]


def test_matching_stops_quietly_when_the_catalogue_is_busy():
    from dj_agent.catalogue import RateLimited

    rows = [{"artist": "A", "title": "One", "version": "", "id": False, "at": 0, "n": 1}]

    def busy(q):
        raise RateLimited(60)

    saved = []
    found = st.auto_links(rows, cached=lambda keys: {}, search=busy, save=saved.append)
    assert found == {}
    assert saved == []


def test_automatic_links_come_after_your_own_and_shared_ones(tmp_path):
    store = SetsStore(tmp_path / "sets.json")
    s = _set(store)
    store.set_sources(s["id"], {"chapters": "0:00 A - One\n1:00 B - Two"})
    rows = store.all()[0]["tracklist"]
    auto = {rows[0]["key"]: LINK, rows[1]["key"]: None}

    got = store.set_auto_links(s["id"], auto)
    assert got["tracklist"][0]["link"]["uri"] == "deezer:track:123"
    assert got["tracklist"][0]["link_auto"] is True
    assert "link" not in got["tracklist"][1]
    assert store.unmatched_rows(s["id"]) == []  # both looked up already

    mine = {**LINK, "uri": "deezer:track:7", "title": "One (mine)"}
    got = store.set_link(s["id"], rows[0]["key"], mine)
    assert got["tracklist"][0]["link"]["uri"] == "deezer:track:7"
    assert not got["tracklist"][0].get("link_auto")
    # Automatic links aren't shared as the tester's own.
    store.set_link(s["id"], rows[0]["key"], None)
    assert store.share_payload(s["id"])[3] == {}


def test_the_api_matches_a_sets_rows(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "sets", SetsStore(tmp_path / "sets.json"))
    monkeypatch.setattr(sets_routes, "fetch_details", lambda link: {"title": "Set"})
    monkeypatch.setattr(
        sets_routes, "fetch_youtube_sources", lambda vid, **kw: {"chapters": "0:00 A - One"}
    )
    monkeypatch.setattr(sets_routes, "lookup_matches", lambda keys: {k: LINK for k in keys})
    monkeypatch.setattr(sets_routes, "save_matches", lambda entries: None)
    client = TestClient(server.api, base_url="http://127.0.0.1")
    sid = client.post("/api/sets", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["set"]["id"]

    got = client.post(f"/api/sets/{sid}/auto-link").json()["set"]
    assert got["tracklist"][0]["link"]["uri"] == "deezer:track:123"
    assert got["tracklist"][0]["link_auto"] is True
