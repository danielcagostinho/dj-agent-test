"""Tests for "For you" set suggestions (dj_agent.suggestions): the user's
artists, from what's already in the app, and sets of theirs they haven't seen."""

from __future__ import annotations

from dj_agent.suggestions import (
    DAILY_SEARCHES,
    ForYouStore,
    looks_like_a_set,
    rank_artists,
    split_artists,
)

DAY = 86_400.0
T0 = 1_700_000_000.0


def test_credits_are_split_into_artists():
    assert split_artists("Said The Sky & William Black ft. Dia Frampton") == [
        "Said The Sky",
        "William Black",
        "Dia Frampton",
    ]
    assert split_artists("Dabin, Audra Miller x IKU") == ["Dabin", "Audra Miller", "IKU"]
    assert split_artists("ID") == []


def test_artists_are_ranked_from_the_library_wishlist_and_sets():
    ranked = rank_artists(
        library=["Bicep", "Bicep", "Four Tet"],
        wishlist=["Four Tet & Bicep", "Overmono"],
        sets=["Overmono", "ID"],
    )
    names = [a["name"] for a in ranked]
    assert names[0] == "Bicep"  # 2 library + 2 wishlist
    assert set(names) == {"Bicep", "Four Tet", "Overmono"}
    bicep = ranked[0]
    assert bicep["from"] == {"library": 2, "wishlist": 1, "sets": 0}


def test_names_differing_only_in_case_or_accents_are_one_artist():
    ranked = rank_artists(library=["Tiësto", "TIESTO"], wishlist=[], sets=[])
    assert [a["name"] for a in ranked] == ["Tiësto"]


def test_only_titles_that_look_like_sets_count():
    assert looks_like_a_set("Bicep @ Boiler Room London")
    assert looks_like_a_set("John Summit - Experts Only Radio #069")
    assert looks_like_a_set("Four Tet DJ Set | Printworks")
    assert looks_like_a_set("Overmono (Full Set) Live at Coachella")
    assert not looks_like_a_set("Bicep - Glue (Official Video)")
    assert not looks_like_a_set("Four Tet - Baby")


def test_pinned_artists_come_first_and_hidden_ones_never(tmp_path):
    store = ForYouStore(tmp_path / "for_you.json")
    store.set_artist("Overmono", "pin")
    store.set_artist("Bicep", "hide")
    ranked = [{"name": n, "score": s} for n, s in (("Bicep", 9), ("Four Tet", 5), ("Overmono", 1))]

    assert [a["name"] for a in store.pick(ranked, limit=5)] == ["Overmono", "Four Tet"]


def test_suggestions_are_cached_a_week_and_searches_limited_per_day(tmp_path):
    clock = {"t": T0}
    searched = []

    def search(q):
        searched.append(q)
        return [
            {"id": f"{q[:3]}xxxxxxxx", "title": f"{q} @ Boiler Room", "channel": "BR"},
            {"id": "nopexxxxxxx", "title": "Glue (Official Video)", "channel": "x"},
        ]

    store = ForYouStore(tmp_path / "for_you.json", clock=lambda: clock["t"])
    artists = [f"Artist {i}" for i in range(DAILY_SEARCHES + 2)]

    first = store.suggestions(artists, search=search, exclude=set())
    assert len(searched) == DAILY_SEARCHES  # the rest wait for tomorrow
    assert first["waiting"] == 2
    row = first["rows"][0]
    assert [v["title"] for v in row["sets"]] == ["Artist 0 full set @ Boiler Room"]

    store.suggestions(artists, search=search, exclude=set())
    assert len(searched) == DAILY_SEARCHES  # cached, and today's searches are used

    clock["t"] += DAY
    store.suggestions(artists, search=search, exclude=set())
    assert len(searched) == DAILY_SEARCHES + 2  # the waiting two, next day

    clock["t"] += 7 * DAY
    store.suggestions(artists, search=search, exclude=set())
    assert len(searched) == 2 * DAILY_SEARCHES + 2  # a week on: refreshed again


def test_saved_and_dismissed_sets_are_left_out(tmp_path):
    def search(q):
        return [
            {"id": "aaaaaaaaaaa", "title": "A @ Boiler Room", "channel": "BR"},
            {"id": "bbbbbbbbbbb", "title": "A Live Set", "channel": "BR"},
            {"id": "ccccccccccc", "title": "A DJ Set", "channel": "BR"},
        ]

    store = ForYouStore(tmp_path / "for_you.json")
    store.dismiss("bbbbbbbbbbb")
    out = store.suggestions(["A"], search=search, exclude={"aaaaaaaaaaa"})

    assert [v["id"] for v in out["rows"][0]["sets"]] == ["ccccccccccc"]


def test_the_api_suggests_sets_for_the_users_artists(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server, sets_routes, shared
    from dj_agent.config import Config
    from dj_agent.sets import SetsStore, parse_set_url
    from dj_agent.wishlist import WishlistStore

    lib = tmp_path / "lib"
    lib.mkdir()
    for name in ("Bicep - Glue.mp3", "Bicep - Apricots.mp3", "Overmono - So U Kno.mp3"):
        (lib / name).write_bytes(b"x")
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "w.json"))
    saved = SetsStore(tmp_path / "sets.json")
    saved.add(parse_set_url("https://youtu.be/savedsetxxx"), {"title": "Saved"})
    monkeypatch.setattr(shared, "sets", saved)
    monkeypatch.setattr(sets_routes, "for_you", ForYouStore(tmp_path / "for_you.json"))
    monkeypatch.setattr(
        sets_routes,
        "search_youtube",
        lambda q: [
            {"id": "savedsetxxx", "title": f"{q} @ Boiler Room", "channel": "BR"},
            {"id": "newsetxxxxx", "title": f"{q} DJ Set", "channel": "BR"},
        ],
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    out = client.get("/api/sets/for-you").json()

    assert [a["name"] for a in out["artists"]][:2] == ["Bicep", "Overmono"]
    first = out["rows"][0]
    assert first["artist"] == "Bicep"
    assert [v["id"] for v in first["sets"]] == ["newsetxxxxx"]  # the saved one is left out
    assert first["sets"][0]["url"] == "https://www.youtube.com/watch?v=newsetxxxxx"

    client.post("/api/sets/for-you/artist", json={"name": "Bicep", "action": "hide"})
    client.post("/api/sets/for-you/dismiss", json={"id": "newsetxxxxx"})
    again = client.get("/api/sets/for-you").json()
    assert "Bicep" not in [a["name"] for a in again["artists"]]
    assert all(v["id"] != "newsetxxxxx" for r in again["rows"] for v in r["sets"])
    bad = client.post("/api/sets/for-you/artist", json={"name": "X", "action": "nuke"})
    assert bad.status_code == 400
