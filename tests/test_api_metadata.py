"""Tests for the sidecar's metadata routes: the background scan job and review."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server, shared
from dj_agent.config import Config
from dj_agent.metadata import MetadataStore


def _client() -> TestClient:
    return TestClient(server.api, base_url="http://127.0.0.1")


TRACK = {
    "uri": "spotify:track:1",
    "artists": ["Demo Unit"],
    "artist": "Demo Unit",
    "title": "Pulse",
    "version": "",
    "album": "A",
    "release_date": "2020",
    "isrc": "X",
    "image": None,
    "url": None,
}


class FakeSpotify:
    def search_tracks(self, q):
        return [TRACK] if "Pulse" in q else []

    def album_label(self, album_id):
        return "Label"


class FakeAuth:
    def __init__(self, connected=True):
        self._c = connected

    def connected(self):
        return self._c


def _wire(monkeypatch, tmp_path, connected=True):
    lib = tmp_path / "lib"
    (lib / "Techno").mkdir(parents=True)
    (lib / "Techno" / "Demo Unit - Pulse.mp3").write_bytes(b"")
    (lib / "Nobody - Nothing.mp3").write_bytes(b"")
    store = MetadataStore(tmp_path / "metadata.json")
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    monkeypatch.setattr(server, "metadata_store", store)
    monkeypatch.setattr(shared, "spotify_auth", FakeAuth(connected))
    monkeypatch.setattr(shared, "spotify_client", lambda: FakeSpotify())
    monkeypatch.setattr(shared, "catalogue", FakeSpotify())  # lookups are Deezer's
    monkeypatch.setattr(server.metadata_scanner, "pause", 0)
    monkeypatch.setattr(server.musicbrainz, "genres_for_isrc", lambda isrc: ["Techno"])
    return store


def _scan(mode="missing"):
    res = _client().post("/api/metadata/scan", json={"mode": mode})
    server.metadata_scanner.join()
    return res


def test_a_scan_looks_up_every_library_file_keyed_by_relative_path(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)

    assert _scan().status_code == 202
    body = _client().get("/api/metadata").json()

    entries = body["entries"]
    assert entries["Techno/Demo Unit - Pulse.mp3"]["status"] == "suggested"
    assert entries["Nobody - Nothing.mp3"]["status"] == "not_found"
    assert body["scan"]["running"] is False
    assert body["scan"]["done"] == body["scan"]["total"] == 2
    assert body["scan"]["results"] == {"suggested": 1, "not_found": 1, "genres": 1}
    assert entries["Techno/Demo Unit - Pulse.mp3"]["genres"]["names"] == ["Techno"]


def test_a_scan_doesnt_need_spotify(monkeypatch, tmp_path):
    # Lookups are Deezer's, so no Spotify connection is needed.
    _wire(monkeypatch, tmp_path, connected=False)

    res = _client().post("/api/metadata/scan", json={"mode": "missing"})

    assert res.status_code == 202


def test_a_scan_needs_a_library(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)
    monkeypatch.setattr(server, "load_config", lambda: Config())

    assert _client().post("/api/metadata/scan", json={"mode": "missing"}).status_code == 400


def test_review_confirms_or_rejects_a_suggestion(monkeypatch, tmp_path):
    store = _wire(monkeypatch, tmp_path)
    _scan()
    key = "Techno/Demo Unit - Pulse.mp3"

    ok = _client().post("/api/metadata/confirm", json={"path": key})
    assert ok.json()["status"] == "confirmed"
    assert store.get(key)["spotify"]["uri"] == "spotify:track:1"

    _client().post("/api/metadata/reject", json={"path": key})
    assert store.get(key)["status"] == "rejected"


def test_a_track_found_by_hand_can_be_confirmed(monkeypatch, tmp_path):
    store = _wire(monkeypatch, tmp_path)
    _scan()

    _client().post("/api/metadata/confirm", json={"path": "Nobody - Nothing.mp3", "track": TRACK})

    assert store.get("Nobody - Nothing.mp3")["status"] == "confirmed"


def test_confirming_an_unknown_file_is_a_404(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)

    assert _client().post("/api/metadata/confirm", json={"path": "nope.mp3"}).status_code == 404


def test_stopping_a_scan_that_is_not_running_is_fine(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)

    assert _client().post("/api/metadata/scan/stop").status_code == 200


def test_all_exact_matches_can_be_accepted_at_once(monkeypatch, tmp_path):
    store = _wire(monkeypatch, tmp_path)
    _scan()

    res = _client().post("/api/metadata/confirm-exact")

    assert res.json() == {"confirmed": 1}
    assert store.get("Techno/Demo Unit - Pulse.mp3")["status"] == "confirmed"


def test_details_can_be_edited(monkeypatch, tmp_path):
    store = _wire(monkeypatch, tmp_path)
    _scan()

    res = _client().post(
        "/api/metadata/edit", json={"path": "Nobody - Nothing.mp3", "fields": {"genre": "Techno"}}
    )

    assert res.status_code == 200
    assert store.get("Nobody - Nothing.mp3")["edits"] == {"genre": "Techno"}


def test_editing_an_unknown_file_is_a_404(monkeypatch, tmp_path):
    _wire(monkeypatch, tmp_path)

    res = _client().post("/api/metadata/edit", json={"path": "nope.mp3", "fields": {}})

    assert res.status_code == 404


def test_matches_for_files_not_in_the_current_library_arent_shown(monkeypatch, tmp_path):
    store = _wire(monkeypatch, tmp_path)
    entry = {"artist": "x", "title": "y", "version": "", "status": "suggested"}
    store.put("Techno/Demo Unit - Pulse.mp3", entry)
    store.put("Real/Bicep - Glue.mp3", entry)  # from another library folder

    entries = _client().get("/api/metadata").json()["entries"]

    assert set(entries) == {"Techno/Demo Unit - Pulse.mp3"}
    # Kept, not deleted: switching back to that folder brings it back.
    assert "Real/Bicep - Glue.mp3" in store.all()


def test_written_wishes_are_looked_up_on_deezer_in_the_background(tmp_path, monkeypatch):
    import time as _time

    from api import soulseek_routes as sk
    from dj_agent.soulseek_watch import FoundStore
    from dj_agent.wishlist import WishlistStore

    store = WishlistStore(tmp_path / "wishlist.json")
    store.add_unmatched([{"artist": "Bicep", "title": "Glue", "version": ""}])
    monkeypatch.setattr(shared, "wishlist", store)
    monkeypatch.setattr(sk, "soulseek_found", FoundStore(tmp_path / "found.json"))

    class Catalogue:
        def search_tracks(self, q):
            return [
                {
                    "uri": "deezer:track:9",
                    "artist": "Bicep",
                    "artists": ["Bicep"],
                    "title": "Glue",
                    "version": "",
                    "image": "https://cdn-images.dzcdn.net/images/cover/g/500x500.jpg",
                }
            ]

    monkeypatch.setattr(shared, "catalogue", Catalogue())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    assert client.get("/api/wishlist/lookup").json()["waiting"] == 1
    client.post("/api/wishlist/lookup")
    for _ in range(100):
        state = client.get("/api/wishlist/lookup").json()
        if not state["running"]:
            break
        _time.sleep(0.01)

    assert state["result"] == {"looked_up": 1, "identified": 1, "covers": 0}
    assert state["waiting"] == 0
    assert [w["uri"] for w in store.all()] == ["deezer:track:9"]
