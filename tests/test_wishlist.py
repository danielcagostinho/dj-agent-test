"""Tests for the wishlist (dj_agent.wishlist): tracks the user wants and doesn't
have yet, added from Spotify playlists."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server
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
