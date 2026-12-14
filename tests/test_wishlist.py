"""Tests for the wishlist (dj_agent.wishlist): tracks the user wants and doesn't
have yet, added from Spotify playlists."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server, shared
from dj_agent.config import Config
from dj_agent.wishlist import WishlistStore, find_in_catalogue

T0 = 1_700_000_000.0


def _track(uri="spotify:track:1", title="Glue", version="", artists=("Bicep",)):
    return {
        "uri": uri,
        "id": uri.rsplit(":", 1)[-1],
        "artists": list(artists),
        "artist": ", ".join(artists),
        "title": title,
        "version": version,
        "album": "Bicep",
        "image": "https://i.scdn.co/image/x",
        "url": "https://open.spotify.com/track/1",
        "owned": False,
    }


SOURCE = {"playlist_id": "p1", "playlist_name": "Digging"}


def test_adding_a_track_records_where_it_came_from(tmp_path):
    w = WishlistStore(tmp_path / "wishlist.json")

    item, added = w.add(_track(), source=SOURCE, now=T0)

    assert added
    assert (item["title"], item["added_at"], item["source"]) == ("Glue", T0, SOURCE)
    assert "owned" not in item  # a library fact, not part of the wish


def test_the_same_track_is_only_added_once(tmp_path):
    w = WishlistStore(tmp_path / "wishlist.json")
    w.add(_track(), source=SOURCE, now=T0)

    _, added = w.add(_track(), source={"playlist_id": "p2", "playlist_name": "Other"}, now=T0 + 1)

    assert not added
    assert len(w.all()) == 1


def test_the_same_cut_under_another_spotify_id_is_a_duplicate(tmp_path):
    # Spotify often has one recording on several releases (single, album, compilation).
    w = WishlistStore(tmp_path / "wishlist.json")
    w.add(_track(uri="spotify:track:single"), source=SOURCE, now=T0)

    _, added = w.add(_track(uri="spotify:track:compilation"), source=SOURCE, now=T0)

    assert not added


def test_a_different_version_is_a_different_wish(tmp_path):
    w = WishlistStore(tmp_path / "wishlist.json")
    w.add(_track(), source=SOURCE, now=T0)

    _, added = w.add(_track(uri="spotify:track:2", version="Extended Mix"), source=SOURCE, now=T0)

    assert added
    assert len(w.all()) == 2


def test_removing_a_track(tmp_path):
    w = WishlistStore(tmp_path / "wishlist.json")
    w.add(_track(), source=SOURCE, now=T0)

    assert w.remove("spotify:track:1")
    assert w.all() == []
    assert not w.remove("spotify:track:1")


def test_newest_first_and_survives_a_restart(tmp_path):
    w = WishlistStore(tmp_path / "wishlist.json")
    w.add(_track(uri="spotify:track:a", title="A"), source=SOURCE, now=T0)
    w.add(_track(uri="spotify:track:b", title="B"), source=SOURCE, now=T0 + 5)

    titles = [i["title"] for i in WishlistStore(tmp_path / "wishlist.json").all()]

    assert titles == ["B", "A"]


def test_a_corrupt_file_starts_empty(tmp_path):
    (tmp_path / "wishlist.json").write_text("{nope")
    assert WishlistStore(tmp_path / "wishlist.json").all() == []


# ---- API ---------------------------------------------------------------------------


def _client(monkeypatch, tmp_path):
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
    return TestClient(server.api, base_url="http://127.0.0.1")


def test_the_api_adds_lists_and_removes(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)

    first = client.post("/api/wishlist", json={"track": _track(), "source": SOURCE})
    again = client.post("/api/wishlist", json={"track": _track(), "source": SOURCE})
    listed = client.get("/api/wishlist").json()["items"]
    removed = client.post("/api/wishlist/remove", json={"uri": "spotify:track:1"})

    assert first.status_code == 201 and first.json()["added"] is True
    assert again.status_code == 200 and again.json()["added"] is False
    assert [i["uri"] for i in listed] == ["spotify:track:1"]
    assert removed.status_code == 200
    assert client.get("/api/wishlist").json()["items"] == []


def test_a_track_needs_a_spotify_uri_and_a_title(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)

    res = client.post("/api/wishlist", json={"track": {"title": "x"}, "source": SOURCE})

    assert res.status_code == 400


def test_removing_something_not_on_the_wishlist_is_a_404(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)

    assert client.post("/api/wishlist/remove", json={"uri": "spotify:track:x"}).status_code == 404


# --- arrivals: a wished-for track turns up in staging or the library ----------


def _file(folder, artist, title, version="", path=None):
    name = f"{artist} - {title}{f' ({version})' if version else ''}.mp3"
    return {
        "folder": folder,
        "artist": artist,
        "title": title,
        "version": version,
        "path": path or f"/{folder}/{name}",
        "name": name,
    }


def test_a_wish_whose_track_lands_in_staging_is_flagged_for_review(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)

    arrived = store.check([_file("staging", "Bicep", "Glue")], now=T0 + 5)

    assert [i["uri"] for i in arrived] == ["spotify:track:1"]
    arrival = store.all()[0]["arrival"]
    assert arrival == {
        "folder": "staging",
        "path": "/staging/Bicep - Glue.mp3",
        "name": "Bicep - Glue.mp3",
        "found_at": T0 + 5,
    }


def test_a_different_version_does_not_count_as_arrived(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(version="Extended Mix"), now=T0)

    assert store.check([_file("staging", "Bicep", "Glue")]) == []
    assert "arrival" not in store.all()[0]


def test_an_arrival_is_only_announced_once(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    files = [_file("staging", "Bicep", "Glue")]
    store.check(files)

    assert store.check(files) == []
    assert WishlistStore(tmp_path / "w.json").all()[0]["arrival"]["folder"] == "staging"


def test_moving_the_file_into_the_library_follows_it_without_announcing_again(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    store.check([_file("staging", "Bicep", "Glue")], now=T0 + 1)

    again = store.check([_file("library", "Bicep", "Glue")], now=T0 + 2)

    assert again == []
    arrival = store.all()[0]["arrival"]
    assert (arrival["folder"], arrival["found_at"]) == ("library", T0 + 1)


def test_the_library_copy_is_preferred_over_staging(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    store.check([_file("staging", "Bicep", "Glue"), _file("library", "Bicep", "Glue")])
    assert store.all()[0]["arrival"]["folder"] == "library"


def test_if_the_file_goes_away_the_arrival_is_withdrawn(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    store.check([_file("staging", "Bicep", "Glue")])

    store.check([])

    assert "arrival" not in store.all()[0]


def test_confirming_marks_the_wish_as_got(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    store.check([_file("library", "Bicep", "Glue")])

    item = store.confirm("spotify:track:1", now=T0 + 9)

    assert item["got_at"] == T0 + 9
    # A got wish isn't matched again, even if the file later moves or goes.
    store.check([])
    assert store.all()[0]["arrival"]["folder"] == "library"


def test_saying_not_this_one_stops_that_file_matching(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    wrong = _file("staging", "Bicep", "Glue", path="/staging/wrong.mp3")
    store.check([wrong])

    store.reject("spotify:track:1")

    assert store.check([wrong]) == []
    assert "arrival" not in store.all()[0]
    right = _file("library", "Bicep", "Glue")
    assert [i["uri"] for i in store.check([wrong, right])] == ["spotify:track:1"]


def test_confirm_and_reject_need_an_arrival(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)
    assert store.confirm("spotify:track:1") is None
    assert store.reject("spotify:track:1") is None


def test_the_api_checks_the_folders_and_reviews_arrivals(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    staging = tmp_path / "staging"
    staging.mkdir()
    (staging / "Bicep - Glue.mp3").write_bytes(b"x")
    monkeypatch.setattr(server, "load_config", lambda: Config(staging_path=str(staging)))
    client.post("/api/wishlist", json={"track": _track()})

    items = client.get("/api/wishlist").json()["items"]
    assert items[0]["arrival"]["folder"] == "staging"

    res = client.post("/api/wishlist/reject", json={"uri": "spotify:track:1"})
    assert res.status_code == 200
    # Rejected: the same file no longer matches.
    assert "arrival" not in client.get("/api/wishlist").json()["items"][0]

    (staging / "Bicep - Glue (Original Mix).flac").write_bytes(b"y")
    client.get("/api/wishlist")
    got = client.post("/api/wishlist/confirm", json={"uri": "spotify:track:1"}).json()
    assert got["item"]["got_at"]
    assert client.post("/api/wishlist/confirm", json={"uri": "nope"}).status_code == 404


# --- pasted tracklists ------------------------------------------------------


def test_adding_many_at_once_skips_ones_already_wished(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(_track(), now=T0)

    added = store.add_many(
        [_track(), _track(uri="spotify:track:2", title="Apricots")],
        source={"tracklist": "Boiler Room"},
        now=T0 + 1,
    )

    assert added == 1
    assert store.all()[0]["source"] == {"tracklist": "Boiler Room"}
    assert store.wished(_track(uri="spotify:track:9")) is True  # same cut, other ID
    assert store.wished(_track(uri="spotify:track:9", title="Other")) is False


class FakeSearch:
    def __init__(self, results):
        self.results = results
        self.queries = []

    def search_tracks(self, q, offset=0):
        self.queries.append(q)
        return self.results


def test_the_api_reads_a_pasted_tracklist(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    res = client.post(
        "/api/wishlist/tracklist/parse", json={"text": "01. Bicep - Glue\nID - ID"}
    ).json()
    assert [(t["artist"], t["title"], t["id"]) for t in res["tracks"]] == [
        ("Bicep", "Glue", False),
        ("ID", "ID", True),
    ]


def test_the_api_matches_one_tracklist_line_on_spotify(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    fake = FakeSearch([_track(), _track(uri="spotify:track:2", version="Extended Mix")])
    monkeypatch.setattr(server, "catalogue", fake)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    res = client.post(
        "/api/wishlist/tracklist/match",
        json={"artist": "Bicep", "title": "Glue", "version": "Extended Mix"},
    ).json()

    assert res["match"]["uri"] == "spotify:track:2"
    assert res["kind"] == "exact"
    assert (res["owned"], res["wished"]) == (False, False)


def test_lines_for_a_spotify_playlist_are_matched_on_spotify(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    spotify = FakeSearch([_track(uri="spotify:track:9")])
    monkeypatch.setattr(server, "public_client", lambda: spotify)
    monkeypatch.setattr(server, "catalogue", FakeSearch([]))
    monkeypatch.setattr(server, "load_config", lambda: Config())

    res = client.post(
        "/api/wishlist/tracklist/match",
        json={"artist": "Bicep", "title": "Glue", "service": "spotify"},
    ).json()

    assert res["match"]["uri"] == "spotify:track:9"


def test_a_tracklist_line_already_owned_or_wished_says_so(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "Bicep - Glue.mp3").write_bytes(b"x")
    monkeypatch.setattr(server, "catalogue", FakeSearch([_track()]))
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    client.post("/api/wishlist", json={"track": _track()})

    res = client.post(
        "/api/wishlist/tracklist/match", json={"artist": "Bicep", "title": "Glue"}
    ).json()

    assert (res["owned"], res["wished"]) == (True, True)


def test_a_long_spotify_wait_is_passed_to_the_window_not_slept(monkeypatch, tmp_path):
    from dj_agent.spotify import RateLimited

    class Busy:
        def search_tracks(self, q, offset=0):
            raise RateLimited(30)

    client = _client(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "catalogue", Busy())
    res = client.post("/api/wishlist/tracklist/match", json={"artist": "Bicep", "title": "Glue"})
    assert res.status_code == 429
    assert res.headers["Retry-After"] == "30"


def test_the_api_adds_a_tracklists_picks_in_one_go(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    res = client.post(
        "/api/wishlist/bulk",
        json={
            "tracks": [_track(), _track(uri="spotify:track:2", title="Apricots")],
            "source": {"tracklist": "Boiler Room"},
        },
    )
    assert res.json() == {"added": 2}
    assert len(client.get("/api/wishlist").json()["items"]) == 2
    bad = client.post("/api/wishlist/bulk", json={"tracks": [{"title": "x"}]})
    assert bad.status_code == 400


# --- unidentified tracks (IDs) from a tracklist -----------------------------

URL = "https://www.1001tracklists.com/tracklist/abc/set.html"


def _id_line(n, artist="ID"):
    return {"artist": artist, "title": "ID", "version": "", "line": f"{n}. {artist} - ID", "n": n}


def test_ids_from_a_tracklist_are_kept_with_where_they_came_from(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    source = {"tracklist": "Boiler Room", "tracklist_url": URL}

    added = store.add_ids([_id_line(4, "Bicep"), _id_line(9)], source=source, now=T0)

    assert added == 2
    first = store.all()[0]
    assert first["kind"] == "id"
    assert (first["artist"], first["title"], first["position"]) == ("Bicep", "ID", 4)
    assert first["source"] == source
    assert first["uri"].startswith("id:")


def test_the_same_id_from_the_same_tracklist_is_only_added_once(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    source = {"tracklist": "Boiler Room", "tracklist_url": URL}
    store.add_ids([_id_line(4)], source=source)
    assert store.add_ids([_id_line(4)], source=source) == 0
    other = {"tracklist": "Another set", "tracklist_url": URL + "?2"}
    assert store.add_ids([_id_line(4)], source=other) == 1


def test_ids_never_match_files_or_count_as_wished(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add_ids([_id_line(1, "Bicep")], source={"tracklist_url": URL})

    assert store.check([_file("staging", "Bicep", "ID")]) == []
    assert store.wished(_track(title="ID")) is False


def test_the_api_adds_ids_only_with_a_link_to_the_tracklist(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    ok = client.post(
        "/api/wishlist/bulk",
        json={"ids": [_id_line(3)], "source": {"tracklist": "Set", "tracklist_url": URL}},
    )
    assert ok.json() == {"added": 1}

    for bad_url in (None, "javascript:alert(1)", "file:///etc/passwd"):
        res = client.post(
            "/api/wishlist/bulk",
            json={"ids": [_id_line(5)], "source": {"tracklist_url": bad_url}},
        )
        assert res.status_code == 400


def test_the_api_returns_the_link_found_in_a_paste(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    res = client.post("/api/wishlist/tracklist/parse", json={"text": f"{URL}\n01. ID - ID"}).json()
    assert res["url"] == URL
    assert res["title"] is None
    named = client.post(
        "/api/wishlist/tracklist/parse", json={"text": f"Bicep @ Boiler Room\n{URL}\n01. A - B"}
    ).json()
    assert named["title"] == "Bicep @ Boiler Room"


def test_a_line_written_title_first_is_tried_the_other_way_round(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)

    class Search:
        def __init__(self):
            self.queries = []

        def search_tracks(self, q, offset=0):
            self.queries.append(q)
            return [_track(title="Allenora", artists=("YTIGAF",))] if "YTIGAF" in q else []

    fake = Search()
    monkeypatch.setattr(server, "catalogue", fake)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    res = client.post(
        "/api/wishlist/tracklist/match", json={"artist": "Allenora", "title": "YTIGAF"}
    ).json()

    assert res["match"]["title"] == "Allenora"
    assert res["swapped"] is True


# --- tracks not on Spotify, added as written ---------------------------------


def _line(artist, title, version="", n=1):
    return {
        "artist": artist,
        "title": title,
        "version": version,
        "line": f"{artist} - {title}",
        "n": n,
    }


def test_a_track_not_on_spotify_can_be_wished_for_as_written(tmp_path):
    store = WishlistStore(tmp_path / "w.json")

    added = store.add_unmatched(
        [_line("Odd Mob", "Never Alone"), _line("Odd Mob", "Never Alone")],
        source={"tracklist": "Set"},
        now=T0,
    )

    assert added == 1
    item = store.all()[0]
    assert item["kind"] == "manual"
    assert (item["artist"], item["title"]) == ("Odd Mob", "Never Alone")
    assert item["uri"].startswith("manual:")
    # The same cut later found on Spotify counts as already wished for.
    assert store.wished(_track(title="Never Alone", artists=("Odd Mob",))) is True


def test_a_track_not_on_spotify_still_arrives_when_its_file_turns_up(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add_unmatched([_line("Odd Mob", "Never Alone")], source={})

    arrived = store.check([_file("staging", "Odd Mob", "Never Alone")])

    assert [i["title"] for i in arrived] == ["Never Alone"]


def test_the_api_adds_tracks_not_on_spotify(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    res = client.post(
        "/api/wishlist/bulk",
        json={"unmatched": [_line("Odd Mob", "Never Alone")], "source": {"tracklist": "Set"}},
    )
    assert res.json() == {"added": 1}
    bad = client.post("/api/wishlist/bulk", json={"unmatched": [{"artist": "", "title": ""}]})
    assert bad.status_code == 400


# --- a remix Spotify only has the original of ---------------------------------


def test_a_remix_is_wished_for_with_the_originals_details(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    original = _track(uri="spotify:track:orig", title="Party Time", artists=("Tiga", "Chris Lake"))

    added = store.add_remixes([{"track": original, "version": "AYYBO Remix"}], source={}, now=T0)

    assert added == 1
    item = store.all()[0]
    assert item["kind"] == "remix"
    assert (item["title"], item["version"]) == ("Party Time", "AYYBO Remix")
    assert (item["image"], item["album"]) == (original["image"], original["album"])
    assert item["original_uri"] == "spotify:track:orig"
    assert item["uri"] != "spotify:track:orig"
    # The original itself isn't wished for; the remix is.
    assert store.wished(original) is False
    assert (
        store.wished(
            _track(
                uri="spotify:track:x", title="Party Time", version="AYYBO Remix", artists=("Tiga",)
            )
        )
        is True
    )


def test_the_remix_arrives_not_the_original(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add_remixes(
        [{"track": _track(title="Party Time", artists=("Tiga",)), "version": "AYYBO Remix"}],
        source={},
    )

    assert store.check([_file("staging", "Tiga", "Party Time")]) == []
    arrived = store.check([_file("staging", "Tiga", "Party Time", "AYYBO Extended Remix")])
    assert [i["version"] for i in arrived] == ["AYYBO Remix"]


def test_the_api_adds_remixes(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    res = client.post(
        "/api/wishlist/bulk",
        json={"remixes": [{"track": _track(), "version": "Four Tet Remix"}], "source": {}},
    )
    assert res.json() == {"added": 1}
    bad = client.post("/api/wishlist/bulk", json={"remixes": [{"track": _track(), "version": ""}]})
    assert bad.status_code == 400


def test_an_original_only_line_is_checked_as_the_remix(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "Bicep - Glue.mp3").write_bytes(b"x")  # the original, not the remix
    monkeypatch.setattr(server, "catalogue", FakeSearch([_track()]))
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))

    res = client.post(
        "/api/wishlist/tracklist/match",
        json={"artist": "Bicep", "title": "Glue", "version": "Four Tet Remix"},
    ).json()

    assert res["kind"] == "original"
    assert res["owned"] is False  # owning the original isn't owning the remix


def test_a_track_added_as_written_isnt_a_duplicate_of_an_existing_wish(tmp_path):
    store = WishlistStore(tmp_path / "w.json")
    store.add(
        _track(title="In the End", version="Roy Knox Remix", artists=("Dabin", "Said the Sky"))
    )

    added = store.add_unmatched(
        [_line("Dabin, Said the Sky, Clara Mae", "In the End", "Roy Knox Remix")], source={}
    )

    assert added == 0
    assert len(store.all()) == 1


def test_duplicate_wishes_for_the_same_song_are_merged(tmp_path):
    import json

    path = tmp_path / "w.json"
    # Two wishes for one song, saved by an older version: one as written,
    # one from Spotify, credited differently.
    manual = {
        **_line("ILLENIUM & Dabin ft. Bastille", "Feel Alive"),
        "kind": "manual",
        "uri": "manual:1",
        "artists": ["ILLENIUM & Dabin ft. Bastille"],
        "added_at": T0,
        "source": {"tracklist": "Set"},
    }
    spotify = {
        **_track(
            uri="spotify:track:fa", title="Feel Alive", artists=("ILLENIUM", "Bastille", "Dabin")
        ),
        "added_at": T0 + 5,
        "source": {},
    }
    path.write_text(json.dumps({"items": [manual, spotify]}))

    items = WishlistStore(path).all()

    assert len(items) == 1
    kept = items[0]
    assert kept["uri"] == "spotify:track:fa"  # the Spotify one: cover, link
    assert kept["added_at"] == T0  # the earliest
    assert len(WishlistStore(path).all()) == 1  # saved merged


def test_a_wish_added_as_written_is_matched_by_any_credited_artist(tmp_path):
    store = WishlistStore(tmp_path / "wishlist.json")
    store.add_unmatched(
        [
            {
                "artist": "Max Styler & Kuuda & Joseph Capriati",
                "title": "Love Forever",
                "version": "Joseph Capriati Remix",
            }
        ]
    )

    found = {
        "uri": "deezer:track:4417905121",
        "artist": "Max Styler",
        "artists": ["Max Styler"],
        "title": "Love Forever",
        "version": "Joseph Capriati Remix",
    }
    assert store.wished(found) is True
    assert store.add_many([found]) == 0  # not added twice
    assert store.wished({**found, "uri": "deezer:track:2", "version": "Extended Mix"}) is False


def test_a_wish_from_a_saved_sets_tracklist_links_back_to_when_it_plays(monkeypatch, tmp_path):
    from dj_agent.sets import SetsStore

    client = _client(monkeypatch, tmp_path)
    store = SetsStore(tmp_path / "sets.json")
    monkeypatch.setattr(shared, "sets", store)
    monkeypatch.setattr(server, "load_config", lambda: Config())
    s, _ = store.add(
        {"url": "https://www.youtube.com/watch?v=abc", "platform": "youtube", "key": "abc"},
        {"title": "John Summit - Experts Only"},
    )
    store.set_tracklist(
        s["id"], text="0:00 Bicep - Glue\n12:34 Dixon, Trikk - MAD NESS\n20:00 ID - ID", url=None
    )
    shared.wishlist.add_many(
        [_track(uri="spotify:track:mad", artists=("Dixon",), title="MAD NESS")],
        source={"tracklist": "John Summit - Experts Only"},
    )
    shared.wishlist.add({**_track(uri="spotify:track:other", title="Elsewhere")})

    items = {i["uri"]: i for i in client.get("/api/wishlist").json()["items"]}

    assert items["spotify:track:mad"]["from_set"] == {
        "id": s["id"],
        "title": "John Summit - Experts Only",
        "at": 754,
    }
    assert "from_set" not in items["spotify:track:other"]


def test_each_wish_lists_the_saved_sets_that_play_it(monkeypatch, tmp_path):
    from dj_agent.sets import SetsStore

    client = _client(monkeypatch, tmp_path)
    store = SetsStore(tmp_path / "sets.json")
    monkeypatch.setattr(shared, "sets", store)
    monkeypatch.setattr(server, "load_config", lambda: Config())
    a, _ = store.add(
        {"url": "https://www.youtube.com/watch?v=aaa", "platform": "youtube", "key": "aaa"},
        {"title": "Set A"},
    )
    b, _ = store.add(
        {"url": "https://www.youtube.com/watch?v=bbb", "platform": "youtube", "key": "bbb"},
        {"title": "Set B"},
    )
    store.set_tracklist(a["id"], text="0:00 Dixon, Trikk - MAD NESS\n5:00 Bicep - Glue", url=None)
    store.set_tracklist(b["id"], text="0:00 Dixon - MAD NESS", url=None)
    # Wished for from a Spotify playlist, but both sets play it.
    shared.wishlist.add(_track(uri="spotify:track:mad", artists=("Dixon",), title="MAD NESS"))
    shared.wishlist.add(_track(uri="spotify:track:other", title="Elsewhere"))

    items = {i["uri"]: i for i in client.get("/api/wishlist").json()["items"]}

    assert items["spotify:track:mad"]["in_sets"] == [
        {"id": a["id"], "title": "Set A"},
        {"id": b["id"], "title": "Set B"},
    ]
    assert items["spotify:track:other"]["in_sets"] == []


def test_a_sets_wishes_can_be_cleared_from_the_wishlist(monkeypatch, tmp_path):
    from dj_agent.sets import SetsStore

    client = _client(monkeypatch, tmp_path)
    store = SetsStore(tmp_path / "sets.json")
    monkeypatch.setattr(shared, "sets", store)
    monkeypatch.setattr(server, "load_config", lambda: Config())
    s, _ = store.add(
        {"url": "https://www.youtube.com/watch?v=abc", "platform": "youtube", "key": "abc"},
        {"title": "Experts Only"},
    )
    store.set_tracklist(s["id"], text="0:00 Bicep - Glue\n1:00 Four Tet - Baby", url=None)
    shared.wishlist.add_many(
        [
            _track(uri="spotify:track:glue"),
            _track(uri="spotify:track:baby", title="Baby", artists=("Four Tet",)),
        ],
        source={"tracklist": "Experts Only"},
    )
    shared.wishlist.add(_track(uri="spotify:track:keep", title="Elsewhere"))

    assert client.get(f"/api/sets/{s['id']}/wishes").json() == {"count": 2}
    res = client.delete(f"/api/sets/{s['id']}/wishes")

    assert res.json() == {"removed": 2}
    assert [i["uri"] for i in shared.wishlist.all()] == ["spotify:track:keep"]


def test_tracks_found_on_deezer_can_be_wished_for(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    deezer = {
        **_track(uri="deezer:track:4425850641", title="Dimma (Rush)"),
        "url": "https://www.deezer.com/track/4425850641",
    }

    assert client.post("/api/wishlist", json={"track": deezer}).status_code == 201
    res = client.post(
        "/api/wishlist/bulk",
        json={
            "tracks": [{**deezer, "uri": "deezer:track:2", "title": "Other"}],
            "source": {"tracklist": "X"},
        },
    )
    assert res.status_code == 200
    assert (
        client.post("/api/wishlist", json={"track": {**deezer, "uri": "file:///x"}}).status_code
        == 400
    )


# --- looking written wishes up in the catalogue ----------------------------------------


def _manual_store(tmp_path):
    store = WishlistStore(tmp_path / "wishlist.json")
    store.add_unmatched(
        [{"artist": "ATC", "title": "Around The World", "version": "Odd Mob Remix", "line": "x"}],
        source={"tracklist": "Set", "tracklist_url": "https://example.com/set"},
        now=100.0,
    )
    return store


def _deezer(**over):
    return {
        "uri": "deezer:track:1",
        "id": "1",
        "artist": "ATC",
        "artists": ["ATC", "Odd Mob"],
        "title": "Around The World",
        "version": "Odd Mob Remix",
        "album": "Around The World (Remixes)",
        "image": "https://cdn-images.dzcdn.net/images/cover/a/500x500.jpg",
        "url": "https://www.deezer.com/track/1",
        **over,
    }


def test_a_written_wish_found_in_the_catalogue_becomes_that_track(tmp_path):
    store = _manual_store(tmp_path)
    old = store.all()[0]["uri"]

    def search(q):
        return [_deezer()]

    renamed = []
    result = find_in_catalogue(store, search, renamed=lambda a, b: renamed.append((a, b)))

    [wish] = store.all()
    assert wish["uri"] == "deezer:track:1"
    assert wish["image"].endswith("500x500.jpg")
    assert "kind" not in wish
    # What it came from is kept: the set, its line, when it was added.
    assert wish["source"]["tracklist"] == "Set"
    assert wish["line"] == "x"
    assert wish["added_at"] == 100.0
    assert renamed == [(old, "deezer:track:1")]
    assert result == {"looked_up": 1, "identified": 1, "covers": 0}


def test_only_the_original_found_gives_a_written_wish_its_cover(tmp_path):
    store = _manual_store(tmp_path)

    def search(q):
        return [_deezer(uri="deezer:track:2", version="", album="Around The World")]

    result = find_in_catalogue(store, search)

    [wish] = store.all()
    assert wish["kind"] == "manual"  # still the remix, written
    assert wish["uri"].startswith("manual:")
    assert wish["image"].endswith("500x500.jpg")
    assert result == {"looked_up": 1, "identified": 0, "covers": 1}


def test_wishes_with_a_cover_and_ids_are_not_looked_up(tmp_path):
    store = WishlistStore(tmp_path / "wishlist.json")
    store.add(_deezer(), now=1.0)
    store.add_ids(
        [{"artist": "ID", "title": "ID", "n": 3, "line": "ID - ID"}],
        source={"tracklist_url": "https://example.com/set"},
    )
    asked = []

    result = find_in_catalogue(store, lambda q: asked.append(q) or [])

    assert asked == []
    assert result == {"looked_up": 0, "identified": 0, "covers": 0}
