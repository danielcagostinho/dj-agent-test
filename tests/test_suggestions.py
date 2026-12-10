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
