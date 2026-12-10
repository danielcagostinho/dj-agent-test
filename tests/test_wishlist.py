"""Tests for the wishlist (dj_agent.wishlist): tracks the user wants and doesn't
have yet, added from Spotify playlists."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server
from dj_agent.config import Config
from dj_agent.wishlist import WishlistStore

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
    monkeypatch.setattr(server, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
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
    monkeypatch.setattr(server, "public_client", lambda: fake)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    res = client.post(
        "/api/wishlist/tracklist/match",
        json={"artist": "Bicep", "title": "Glue", "version": "Extended Mix"},
    ).json()

    assert res["match"]["uri"] == "spotify:track:2"
    assert res["kind"] == "exact"
    assert (res["owned"], res["wished"]) == (False, False)


def test_a_tracklist_line_already_owned_or_wished_says_so(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "Bicep - Glue.mp3").write_bytes(b"x")
    monkeypatch.setattr(server, "public_client", lambda: FakeSearch([_track()]))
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
    monkeypatch.setattr(server, "public_client", lambda: Busy())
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
    monkeypatch.setattr(server, "public_client", lambda: fake)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    res = client.post(
        "/api/wishlist/tracklist/match", json={"artist": "Allenora", "title": "YTIGAF"}
    ).json()

    assert res["match"]["title"] == "Allenora"
    assert res["swapped"] is True
