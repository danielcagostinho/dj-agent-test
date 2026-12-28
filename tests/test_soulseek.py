"""Tests for Soulseek through the app's own slskd: the settings, the feature
flag, starting slskd (faked) with the right environment, and the API."""

from __future__ import annotations

import json

import pytest

from api import soulseek_routes as sk
from dj_agent.slskd_runtime import SlskdRuntime
from dj_agent.soulseek import SlskdClient, load_settings, save_settings

WANT = {"artist": "Bicep", "title": "Glue", "version": ""}


class FakeProc:
    pid = 4242

    def __init__(self, args, **kw):
        self.args, self.kw = args, kw
        self.stopped = False

    def poll(self):
        return 0 if self.stopped else None

    def terminate(self):
        self.stopped = True

    def wait(self, timeout=None):
        return 0

    def kill(self):
        self.stopped = True


def _runtime(tmp_path):
    exe_dir = tmp_path / "bin"
    exe_dir.mkdir()
    (exe_dir / "slskd").write_text("")
    started = []

    def popen(args, **kw):
        started.append(FakeProc(args, **kw))
        return started[-1]

    rt = SlskdRuntime(
        tmp_path / "app",
        binary_dir=exe_dir,
        popen=popen,
        port=lambda: 51234,
        copies=lambda exe: [],  # never look at (or stop) the machine's real processes
    )
    return rt, started


def test_slskd_starts_local_only_signed_in_and_saving_to_staging(tmp_path):
    rt, started = _runtime(tmp_path)

    rt.start(username="djname", password="pw", downloads=str(tmp_path / "staging"))

    env = started[0].kw["env"]
    assert env["SLSKD_HTTP_IP_ADDRESS"] == "127.0.0.1"
    assert env["SLSKD_HTTP_PORT"] == "51234"
    assert env["SLSKD_SLSK_USERNAME"] == "djname"
    assert env["SLSKD_SLSK_PASSWORD"] == "pw"  # in the environment, never on the command line
    assert "pw" not in " ".join(started[0].args)
    assert env["SLSKD_DOWNLOADS_DIR"] == str(tmp_path / "staging")
    assert "SLSKD_SHARED_DIR" not in env  # shares nothing unless asked
    assert (tmp_path / "app" / "incomplete").is_dir()  # slskd needs it to exist
    assert env["SLSKD_API_KEY"].endswith(rt.api_key)
    assert "cidr=127.0.0.1/32" in env["SLSKD_API_KEY"]
    assert rt.base_url == "http://127.0.0.1:51234"
    assert (tmp_path / "app" / "slskd.pid").read_text() == "4242"


def test_each_start_gets_fresh_secrets_and_stops_the_last_one(tmp_path):
    rt, started = _runtime(tmp_path)
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    first_key = rt.api_key

    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))

    assert started[0].stopped is True
    assert rt.api_key != first_key
    rt.stop()
    assert started[1].stopped is True
    assert not (tmp_path / "app" / "slskd.pid").exists()


def test_sharing_the_library_passes_its_folder(tmp_path):
    rt, started = _runtime(tmp_path)
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"), share="/music/library")
    assert started[0].kw["env"]["SLSKD_SHARED_DIR"] == "/music/library"


def test_without_a_bundled_slskd_it_says_so(tmp_path, monkeypatch):
    monkeypatch.setattr("dj_agent.slskd_runtime.bundled_dir", lambda: None)
    rt = SlskdRuntime(tmp_path)
    with pytest.raises(FileNotFoundError):
        rt.start(username="a", password="b", downloads=str(tmp_path / "s"))


def test_a_search_is_started_in_slskd():
    calls = []

    def http(method, url, headers, body):
        calls.append((method, url, headers["X-API-Key"], body))
        return {"id": "s1"}

    assert SlskdClient("http://127.0.0.1:5030", "key", http=http).start_search(WANT) == "s1"
    assert calls == [
        ("POST", "http://127.0.0.1:5030/api/v0/searches", "key", {"searchText": "Bicep Glue"})
    ]


def test_the_soulseek_sign_in_is_kept_private(tmp_path):
    path = tmp_path / "slskd.json"
    save_settings(" djname ", "pw", path=path)

    assert load_settings(path) == {"username": "djname", "password": "pw"}
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    with pytest.raises(ValueError):
        save_settings("", "pw", path=path)


def test_soulseek_is_off_until_its_feature_flag_is_on(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    cfg = Config()
    monkeypatch.setattr(server, "load_config", lambda: cfg)
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    client = TestClient(server.api, base_url="http://127.0.0.1")

    assert client.get("/api/soulseek/status").status_code == 404
    assert client.post("/api/soulseek/search", json=WANT).status_code == 404

    cfg.features["soulseek"] = True
    status = client.get("/api/soulseek/status").json()
    assert status["signed_in_as"] is None
    assert status["running"] is False


def test_saving_the_sign_in_starts_slskd_and_a_search_opens_in_it(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            staging_path=str(tmp_path), library_path=str(tmp_path), features={"soulseek": True}
        ),
    )
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    rt, started = _runtime(tmp_path)
    rt._ready = lambda base, key: True
    monkeypatch.setattr(sk, "slskd", rt)
    monkeypatch.setattr(
        sk.soulseek,
        "_http",
        lambda method, url, headers, body: (
            {"id": "s9"}
            if url.endswith("/searches")
            else {"isConnected": True, "isLoggedIn": True, "state": "Connected, LoggedIn"}
        ),
    )
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.put("/api/soulseek/settings", json={"username": "djname", "password": "pw"})
    assert res.status_code == 200
    assert res.json()["running"] is True
    assert started[0].kw["env"]["SLSKD_DOWNLOADS_DIR"] == str(rt.app_dir / "downloads")
    assert (rt.app_dir / "downloads").is_dir()
    assert json.loads((tmp_path / "slskd.json").read_text())["username"] == "djname"
    assert "password" not in res.text  # never sent back to the window

    assert client.post("/api/soulseek/search", json=WANT).json() == {"id": "s9"}


def test_downloads_go_to_staging_unless_another_folder_is_chosen(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    staging, other = tmp_path / "staging", tmp_path / "other"
    staging.mkdir()
    other.mkdir()
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            staging_path=str(staging), library_path=str(tmp_path), features={"soulseek": True}
        ),
    )
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    rt, _started = _runtime(tmp_path)
    rt._ready = lambda base, key: True
    monkeypatch.setattr(sk, "slskd", rt)
    monkeypatch.setattr(sk.soulseek, "_http", lambda *a: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    client.put("/api/soulseek/settings", json={"username": "djname", "password": "pw"})
    assert sk.downloads_target() == str(staging)
    assert client.get("/api/soulseek/status").json()["downloads"] is None  # = Staging

    res = client.put("/api/soulseek/downloads", json={"folder": str(other)})
    assert res.json()["downloads"] == str(other)
    assert sk.downloads_target() == str(other)

    client.put("/api/soulseek/downloads", json={"folder": None})
    assert sk.downloads_target() == str(staging)
    assert (
        client.put("/api/soulseek/downloads", json={"folder": str(tmp_path / "nope")}).status_code
        == 400
    )


def test_results_wait_for_the_search_then_it_is_removed():
    calls = []
    states = iter([{"isComplete": False}, {"isComplete": True}, {"isComplete": True}])

    def http(method, url, headers, body):
        calls.append((method, url.rsplit("/api/v0", 1)[1]))
        if url.endswith("/responses"):
            return [{"username": "peer", "files": []}]
        if method == "GET":
            return next(states)
        return {}

    client = SlskdClient("http://127.0.0.1:5030", "key", http=http, sleep=lambda s: None)
    assert client.results("s1") == [{"username": "peer", "files": []}]
    client.delete_search("s1")
    assert calls == [
        ("GET", "/searches/s1"),
        ("GET", "/searches/s1"),
        ("GET", "/searches/s1/responses"),
        ("GET", "/searches/s1"),  # finished: removed straight away
        ("DELETE", "/searches/s1"),
    ]


def test_finished_downloads_are_moved_in_as_just_the_file(tmp_path):
    from dj_agent.soulseek import collect

    inbox, staging = tmp_path / "inbox", tmp_path / "staging"
    album = inbox / "Bicep - Bicep (2017) [FLAC]"
    album.mkdir(parents=True)
    (album / "03 Glue.flac").write_bytes(b"x")
    (album / "cover.jpg").write_bytes(b"x")  # not music: left in the inbox
    staging.mkdir()
    (staging / "03 Glue.flac").write_bytes(b"taken")

    moved = collect(inbox, staging)

    assert [p.name for p in moved] == ["03 Glue (2).flac"]
    assert (staging / "03 Glue.flac").read_bytes() == b"taken"  # never overwritten
    assert (staging / "03 Glue (2).flac").exists()
    assert not (album / "03 Glue.flac").exists()
    assert (album / "cover.jpg").exists()
    assert collect(inbox, staging) == []


def test_downloads_land_in_the_inbox_unless_folders_are_kept(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    staging = tmp_path / "staging"
    staging.mkdir()
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            staging_path=str(staging), library_path=str(tmp_path), features={"soulseek": True}
        ),
    )
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    rt, started = _runtime(tmp_path)
    rt._ready = lambda base, key: True
    monkeypatch.setattr(sk, "slskd", rt)
    monkeypatch.setattr(sk.soulseek, "_http", lambda *a: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    client.put("/api/soulseek/settings", json={"username": "djname", "password": "pw"})
    assert started[-1].kw["env"]["SLSKD_DOWNLOADS_DIR"] == str(rt.app_dir / "downloads")

    res = client.put("/api/soulseek/downloads", json={"folder": None, "keep_folders": True})
    assert res.json()["keep_folders"] is True
    assert started[-1].kw["env"]["SLSKD_DOWNLOADS_DIR"] == str(staging)


def test_watching_a_wish_shows_on_the_wishlist(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server, shared, wishlist_routes
    from dj_agent.config import Config
    from dj_agent.soulseek_watch import FoundStore
    from dj_agent.wishlist import WishlistStore

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
    monkeypatch.setattr(sk, "soulseek_found", FoundStore(tmp_path / "found.json"))
    monkeypatch.setattr(wishlist_routes, "_wishlist_files", lambda: [])
    shared.wishlist.add({"uri": "spotify:track:glue", "artist": "Bicep", "title": "Glue"})
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.put("/api/soulseek/watch", json={"uri": "spotify:track:glue", "on": True})
    assert res.status_code == 200
    item = client.get("/api/wishlist").json()["items"][0]
    assert item["soulseek"]["watched"] is True


def test_sharing_a_folder_restarts_slskd_sharing_it(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            staging_path=str(tmp_path), library_path=str(library), features={"soulseek": True}
        ),
    )
    monkeypatch.setattr(sk, "slskd_settings_path", tmp_path / "slskd.json")
    rt, started = _runtime(tmp_path)
    rt._ready = lambda base, key: True
    monkeypatch.setattr(sk, "slskd", rt)
    monkeypatch.setattr(sk.soulseek, "_http", lambda *a: {})
    client = TestClient(server.api, base_url="http://127.0.0.1")
    client.put("/api/soulseek/settings", json={"username": "djname", "password": "pw"})
    assert "SLSKD_SHARED_DIR" not in started[-1].kw["env"]
    assert client.get("/api/soulseek/status").json()["sharing"] is None

    res = client.put("/api/soulseek/share", json={"folder": str(library)})
    assert res.json()["sharing"] == str(library)
    assert started[-1].kw["env"]["SLSKD_SHARED_DIR"] == str(library)

    client.put("/api/soulseek/share", json={"folder": None})
    assert "SLSKD_SHARED_DIR" not in started[-1].kw["env"]
    assert (
        client.put("/api/soulseek/share", json={"folder": str(tmp_path / "nope")}).status_code
        == 400
    )


def test_a_search_still_running_is_stopped_before_it_is_removed():
    calls = []

    def http(method, url, headers, body):
        calls.append((method, url.rsplit("/api/v0", 1)[1]))
        return {"isComplete": False} if method == "GET" else {}

    client = SlskdClient("http://127.0.0.1:5030", "key", http=http, sleep=lambda s: None)
    client.delete_search("s1")
    assert calls == [
        ("GET", "/searches/s1"),
        ("PUT", "/searches/s1"),
        ("GET", "/searches/s1"),
        ("DELETE", "/searches/s1"),
    ] or calls[:2] == [("GET", "/searches/s1"), ("PUT", "/searches/s1")]
    assert calls[-1] == ("DELETE", "/searches/s1")


def test_a_quick_search_is_stopped_early_and_comes_back_ranked(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    calls = []

    class Client:
        def search_state(self, sid):
            return {"isComplete": False, "responseCount": 7, "fileCount": 20}

        def stop_search(self, sid):
            calls.append(("stop", sid))

        def results(self, sid, timeout=30.0):
            return [
                {
                    "username": "slow",
                    "hasFreeUploadSlot": False,
                    "uploadSpeed": 100,
                    "queueLength": 9,
                    "files": [{"filename": "Bicep - Glue.mp3", "size": 9_000_000, "bitRate": 320}],
                },
                {
                    "username": "fast",
                    "hasFreeUploadSlot": True,
                    "uploadSpeed": 2_000_000,
                    "files": [
                        {"filename": "Music\\\\Bicep - Glue.flac", "size": 30_000_000},
                        {"filename": "Music\\\\Bicep - Apricots.flac", "size": 30_000_000},
                    ],
                },
            ]

        def delete_search(self, sid):
            calls.append(("delete", sid))

        def download(self, username, filename, size):
            calls.append(("download", username, filename, size))

    monkeypatch.setattr(sk, "_client", lambda: Client())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    assert client.get("/api/soulseek/search/s1").json() == {
        "complete": False,
        "responses": 7,
        "files": 20,
    }

    res = client.post("/api/soulseek/search/s1/finish", json=WANT).json()
    assert ("stop", "s1") in calls and ("delete", "s1") in calls
    names = [(r["username"], r["name"], r["match"]) for r in res["results"]]
    assert names[0] == ("fast", "Bicep - Glue.flac", True)  # lossless, free slot first
    assert names[1] == ("slow", "Bicep - Glue.mp3", True)
    assert names[2] == ("fast", "Bicep - Apricots.flac", False)  # other results after

    assert (
        client.post(
            "/api/soulseek/download",
            json={"username": "fast", "filename": "Music\\\\Bicep - Glue.flac", "size": 30_000_000},
        ).status_code
        == 202
    )
    assert calls[-1] == ("download", "fast", "Music\\\\Bicep - Glue.flac", 30_000_000)


def test_the_search_words_are_short_enough_to_find_things():
    from dj_agent.soulseek import search_text

    assert (
        search_text(
            {
                "artist": "Max Styler & Kuuda & Joseph Capriati",
                "title": "Love Forever",
                "version": "Joseph Capriati Remix",
            }
        )
        == "Max Styler Love Forever Joseph Capriati"
    )
    assert search_text(
        {"artist": "Adam Ten, Kino Todo, Tair Haim", "title": "Justice", "version": ""}
    ) == ("Adam Ten Justice")
    assert (
        search_text({"artist": "Bicep", "title": "Glue", "version": "Extended Mix"}) == "Bicep Glue"
    )
    assert search_text(
        {"artist": "Fred again..", "title": "Delilah (pull me out of this)", "version": ""}
    ) == ("Fred again Delilah pull me out of this")


def test_a_download_for_a_wish_is_followed_for_its_row(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server, shared, wishlist_routes
    from dj_agent.config import Config
    from dj_agent.soulseek_watch import FoundStore
    from dj_agent.wishlist import WishlistStore

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
    monkeypatch.setattr(sk, "soulseek_found", FoundStore(tmp_path / "found.json"))
    monkeypatch.setattr(wishlist_routes, "_wishlist_files", lambda: [])
    shared.wishlist.add({"uri": "spotify:track:glue", "artist": "Bicep", "title": "Glue"})
    transfers = [
        {
            "username": "peer",
            "directories": [
                {
                    "files": [
                        {
                            "filename": "Music\\\\Bicep - Glue.flac",
                            "state": "InProgress",
                            "percentComplete": 45.2,
                            "bytesTransferred": 452,
                            "size": 1000,
                        }
                    ]
                }
            ],
        }
    ]

    class Client:
        def download(self, username, filename, size):
            pass

        def downloads(self):
            return transfers

    monkeypatch.setattr(sk, "_client", lambda: Client())
    monkeypatch.setattr(sk, "_running_client", lambda: Client())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    client.post(
        "/api/soulseek/download",
        json={
            "username": "peer",
            "filename": "Music\\\\Bicep - Glue.flac",
            "size": 1,
            "uri": "spotify:track:glue",
        },
    )
    # The row finds it in the download log by the wish's uri.
    (dl,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert (dl["uri"], dl["name"]) == ("spotify:track:glue", "Bicep - Glue.flac")
    assert (dl["state"], dl["percent"]) == ("downloading", 45)
    # The wishlist itself no longer asks slskd how it's going.
    assert "download" not in client.get("/api/wishlist").json()["items"][0]["soulseek"]

    transfers[0]["directories"][0]["files"][0].update(
        state="Completed, Rejected",
        exception="Transfer rejected: Please share files to download from me",
    )
    (dl,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert dl["state"] == "failed"
    assert "share files" in dl["reason"]


def test_files_moved_in_from_soulseek_are_remembered_and_shown_in_staging(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config
    from dj_agent.soulseek import ArrivalLog

    staging_dir = tmp_path / "staging"
    staging_dir.mkdir()
    (staging_dir / "Old - Track.flac").write_bytes(b"x")
    inbox = tmp_path / "inbox" / "Peer Folder"
    inbox.mkdir(parents=True)
    (inbox / "Bicep - Glue.flac").write_bytes(b"x")
    log = ArrivalLog(tmp_path / "arrivals.json")
    monkeypatch.setattr(sk, "soulseek_arrivals", log)
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(staging_path=str(staging_dir), features={"soulseek": True}),
    )

    sk._collect_once(tmp_path / "inbox", str(staging_dir), now=1000.0)
    monkeypatch.setattr(
        server.dj,
        "staging_view",
        lambda: {"rows": [{"name": p.name, "path": str(p)} for p in sorted(staging_dir.iterdir())]},
    )

    rows = {
        r["name"]: r
        for r in TestClient(server.api, base_url="http://127.0.0.1")
        .get("/api/staging")
        .json()["rows"]
    }
    assert rows["Bicep - Glue.flac"]["soulseek_at"] == 1000.0
    assert rows["Old - Track.flac"].get("soulseek_at") is None


def test_earlier_soulseek_downloads_are_found_from_slskds_list(tmp_path):
    from dj_agent.soulseek import ArrivalLog, backfill_arrivals

    staging_dir = tmp_path / "staging"
    staging_dir.mkdir()
    (staging_dir / "01 - Love Forever.flac").write_bytes(b"x")
    log = ArrivalLog(tmp_path / "arrivals.json")
    downloads = [
        {
            "username": "peer",
            "directories": [
                {
                    "files": [
                        {
                            "filename": "shared\\\\Max Styler\\\\01 - Love Forever.flac",
                            "state": "Completed, Succeeded",
                            "endedAt": "2026-12-10T13:55:06.123Z",
                        },
                        {"filename": "shared\\\\Other.flac", "state": "Completed, Rejected"},
                        {"filename": "shared\\\\Gone.flac", "state": "Completed, Succeeded"},
                    ]
                }
            ],
        }
    ]

    backfill_arrivals(log, downloads, staging_dir)

    assert log.when(str(staging_dir / "01 - Love Forever.flac")) == pytest.approx(
        1796910906.123, abs=1
    )
    assert log.when(str(staging_dir / "Gone.flac")) is None


def test_a_wish_downloaded_from_its_soulseek_button_is_got_without_asking(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server, shared
    from dj_agent.config import Config
    from dj_agent.soulseek_watch import FoundStore
    from dj_agent.wishlist import WishlistStore

    staging_dir = tmp_path / "staging"
    staging_dir.mkdir()
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(staging_path=str(staging_dir), features={"soulseek": True}),
    )
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
    monkeypatch.setattr(sk, "soulseek_found", FoundStore(tmp_path / "found.json"))
    monkeypatch.setattr(sk, "download_states", lambda: {})
    shared.wishlist.add({"uri": "spotify:track:glue", "artist": "Bicep", "title": "Glue"})
    shared.wishlist.add({"uri": "spotify:track:baby", "artist": "Four Tet", "title": "Baby"})
    sk.soulseek_found.downloading("spotify:track:glue", "peer", "Music\\\\Bicep - Glue.flac", 1.0)
    (staging_dir / "Bicep - Glue.flac").write_bytes(b"x")
    (staging_dir / "Four Tet - Baby.flac").write_bytes(b"x")
    client = TestClient(server.api, base_url="http://127.0.0.1")

    items = {i["uri"]: i for i in client.get("/api/wishlist").json()["items"]}

    assert items["spotify:track:glue"].get("got_at")  # downloaded from its button: no review
    assert not items["spotify:track:baby"].get("got_at")  # turned up on its own: review it
    assert items["spotify:track:baby"]["arrival"]


def test_the_search_is_just_the_words():
    # Soulseek matches words in file names, which often leave punctuation out;
    # a "-" before a word even means "without it".
    from dj_agent.soulseek import search_text

    assert search_text({"artist": "Tiësto", "title": "Don't Be Shy", "version": ""}) == (
        "Tiësto Don Be Shy"
    )
    assert search_text(
        {"artist": "Ray Volpe", "title": "Growing Wild - Move For Me", "version": "Remix"}
    ) == ("Ray Volpe Growing Wild Move For Me")
    assert search_text({"artist": "Jay-Z", "title": "99 Problems", "version": ""}) == (
        "Jay 99 Problems"
    )
    assert search_text({"artist": "MUST DIE!", "title": "Gem Shards", "version": ""}) == (
        "MUST DIE Gem Shards"
    )


def test_progress_only_shows_once_data_is_coming_in():
    from dj_agent.soulseek import download_state

    # Asked for, or setting up: still waiting, whatever slskd's percent says.
    for state in ("Requested", "Queued, Remotely", "Initializing"):
        got = download_state({"state": state, "percentComplete": 50, "size": 100})
        assert got == {"state": "queued", "percent": 0}, state
    # Coming in: the share of the file actually received.
    got = download_state(
        {"state": "InProgress", "percentComplete": 50, "bytesTransferred": 25, "size": 100}
    )
    assert got == {"state": "downloading", "percent": 25}
    # In progress but nothing received yet: still starting.
    got = download_state({"state": "InProgress", "bytesTransferred": 0, "size": 100})
    assert got == {"state": "queued", "percent": 0}
    assert download_state({"state": "Completed, Succeeded"})["percent"] == 100


def _watch_client(monkeypatch, tmp_path, search):
    from fastapi.testclient import TestClient

    from api import server, shared
    from dj_agent.config import Config
    from dj_agent.soulseek_watch import FoundStore
    from dj_agent.wishlist import WishlistStore

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(shared, "wishlist", WishlistStore(tmp_path / "wishlist.json"))
    monkeypatch.setattr(sk, "soulseek_found", FoundStore(tmp_path / "found.json"))

    class Catalogue:
        def search_tracks(self, q):
            return search(q)

    monkeypatch.setattr(shared, "catalogue", Catalogue())
    monkeypatch.setattr(sk, "lookup", lambda row, s: sk_lookup(row, s))
    return TestClient(server.api, base_url="http://127.0.0.1"), shared


def sk_lookup(row, search):
    from dj_agent.metadata import lookup

    return lookup(row, search, sleep=lambda s: None)


GLUE_DEEZER = {
    "uri": "deezer:track:1",
    "artist": "Bicep",
    "artists": ["Bicep"],
    "title": "Glue",
    "version": "",
    "album": "Glue",
}


def test_watching_a_track_not_on_the_wishlist_adds_it(monkeypatch, tmp_path):
    client, shared = _watch_client(monkeypatch, tmp_path, lambda q: [GLUE_DEEZER])

    res = client.post("/api/soulseek/watch-track", json={"artist": "Bicep", "title": "Glue"})

    assert res.status_code == 200, res.text
    assert res.json()["uri"] == "deezer:track:1"  # found on Deezer: a proper wish
    (wish,) = shared.wishlist.all()
    assert wish["uri"] == "deezer:track:1"
    assert sk.soulseek_found.get("deezer:track:1")["watched"] is True


def test_a_track_deezer_doesnt_have_is_wished_for_as_written(monkeypatch, tmp_path):
    client, shared = _watch_client(monkeypatch, tmp_path, lambda q: [])

    uri = client.post(
        "/api/soulseek/watch-track",
        json={"artist": "Ray Volpe", "title": "Torch Dub", "version": "VIP"},
    ).json()["uri"]

    assert uri.startswith("manual:")
    (wish,) = shared.wishlist.all()
    assert (wish["artist"], wish["title"], wish["version"]) == ("Ray Volpe", "Torch Dub", "VIP")
    assert sk.soulseek_found.get(uri)["watched"] is True


def test_watching_a_track_already_wished_for_reuses_its_wish(monkeypatch, tmp_path):
    client, shared = _watch_client(monkeypatch, tmp_path, lambda q: [GLUE_DEEZER])
    shared.wishlist.add({**GLUE_DEEZER, "uri": "spotify:track:glue"})

    uri = client.post(
        "/api/soulseek/watch-track", json={"artist": "Bicep", "title": "Glue"}
    ).json()["uri"]

    assert uri == "spotify:track:glue"
    assert len(shared.wishlist.all()) == 1


def test_a_stopped_search_is_asked_again_until_its_answers_are_handed_over():
    # Stopped early, slskd says it's done (and how many answered) a moment
    # before it hands over the files: an empty list then isn't the answer.
    answers = iter([[], [], [{"username": "peer", "files": [{"filename": "a.flac"}]}]])

    def http(method, url, headers, body):
        if url.endswith("/responses"):
            return next(answers)
        return {"isComplete": True, "responseCount": 23}

    client = SlskdClient("http://127.0.0.1:5030", "key", http=http, sleep=lambda s: None)
    assert client.results("s1") == [{"username": "peer", "files": [{"filename": "a.flac"}]}]


def test_a_search_nobody_answered_is_empty_straight_away():
    asked = []

    def http(method, url, headers, body):
        if url.endswith("/responses"):
            asked.append(1)
            return []
        return {"isComplete": True, "responseCount": 0}

    client = SlskdClient("http://127.0.0.1:5030", "key", http=http, sleep=lambda s: None)
    assert client.results("s1") == []
    assert len(asked) == 1


def test_slskd_listens_on_soulseeks_usual_port_unless_its_taken(tmp_path):
    import socket

    from dj_agent.slskd_runtime import _soulseek_port

    rt, started = _runtime(tmp_path)
    rt._listen_port = lambda: 50300
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    assert started[0].kw["env"]["SLSKD_SLSK_LISTEN_PORT"] == "50300"

    # Another Soulseek program has the port: a free one instead.
    with socket.socket() as s:
        s.bind(("0.0.0.0", 0))
        s.listen()
        taken = s.getsockname()[1]
        got = _soulseek_port(preferred=taken)
        assert got != taken and 0 < got < 65536


def test_why_slskd_didnt_start_is_read_from_its_log(tmp_path):
    rt, _ = _runtime(tmp_path)
    log = tmp_path / "app" / "slskd.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text("[10:00:00 FTL] An old failure from another day\n")
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    assert rt.failure_reason() is None  # nothing new in the log since this start
    with open(log, "a") as f:
        f.write("[10:01:00 INF] Starting slskd\n")
        f.write("[10:01:01 FTL] Failed to start: Address already in use\n")
        f.write("   at Soulseek.Network.Listener.Start()\n")
    assert rt.failure_reason() == "Failed to start: Address already in use"


def test_a_slow_first_start_stops_being_an_error_once_slskd_answers(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(sk, "_slskd_error", "Soulseek didn't start in time")
    monkeypatch.setattr(sk.slskd, "running", lambda: True)
    monkeypatch.setattr(sk.slskd, "base_url", "http://127.0.0.1:1")

    class Client:
        def server(self):
            return {"isLoggedIn": True}

    monkeypatch.setattr(sk, "_client", lambda: Client())
    status = TestClient(server.api, base_url="http://127.0.0.1").get("/api/soulseek/status").json()
    assert status["connected"] is True and status["error"] is None


def test_slskd_keeps_its_data_in_the_apps_folder_under_its_own_name(tmp_path):
    rt, started = _runtime(tmp_path)
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    env = started[0].kw["env"]
    # Not slskd's default folder or instance, which a slskd the user runs
    # themselves also uses ("An instance of slskd is already running").
    assert env["SLSKD_APP_DIR"] == str(tmp_path / "app")
    assert env["SLSKD_INSTANCE_NAME"] == "dj-agent-test"


def test_copies_of_the_apps_slskd_left_running_are_stopped_first(tmp_path, monkeypatch):
    from dj_agent import slskd_runtime

    killed = []
    monkeypatch.setattr(slskd_runtime, "_kill", killed.append)
    rt, started = _runtime(tmp_path)
    rt._copies = lambda exe: [111, 222]
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    assert killed == [111, 222]
    assert started  # then it starts


def test_another_copy_running_is_given_as_the_reason(tmp_path):
    rt, _ = _runtime(tmp_path)
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    with open(tmp_path / "app" / "slskd.log", "a") as f:
        f.write("An instance of slskd is already running\n")
    assert "already running" in rt.failure_reason()


def test_a_name_and_password_soulseek_turns_down_is_noticed(tmp_path):
    rt, _ = _runtime(tmp_path)
    rt.start(username="a", password="b", downloads=str(tmp_path / "s"))
    log = tmp_path / "app" / "slskd.log"
    assert rt.login_rejected() is False
    with open(log, "a") as f:
        f.write(
            "[15:27:13 ERR] Failed to reconnect: The server rejected login attempt: INVALIDPASS\n"
        )
    assert rt.login_rejected() is True
    with open(log, "a") as f:
        f.write("[15:28:00 INF] Logged in to the Soulseek server as a\n")
    assert rt.login_rejected() is False


def test_settings_say_when_soulseek_turns_down_the_sign_in(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    monkeypatch.setattr(server, "load_config", lambda: Config(features={"soulseek": True}))
    monkeypatch.setattr(sk, "_slskd_error", None)
    monkeypatch.setattr(sk.slskd, "running", lambda: True)
    monkeypatch.setattr(sk.slskd, "base_url", "http://127.0.0.1:1")
    monkeypatch.setattr(sk.slskd, "login_rejected", lambda: True)

    class Client:
        def server(self):
            return {"isLoggedIn": False}

    monkeypatch.setattr(sk, "_client", lambda: Client())
    status = TestClient(server.api, base_url="http://127.0.0.1").get("/api/soulseek/status").json()
    assert status["connected"] is False
    assert "turned down" in status["error"]


def test_an_acapella_s_original_is_the_track_without_it():
    from dj_agent.soulseek import without_acapella

    def orig(title, version=""):
        o = without_acapella({"artist": "Bicep", "title": title, "version": version, "uri": "x"})
        return o and (o["title"], o["version"])

    assert orig("Glue", "Acapella") == ("Glue", "")
    assert orig("Glue", "Acappella Version") == ("Glue", "")
    assert orig("Glue", "A Cappella") == ("Glue", "")
    assert orig("Glue", "Joseph Capriati Remix Acapella") == ("Glue", "Joseph Capriati Remix")
    assert orig("Glue", "Vocals Only") == ("Glue", "")
    assert orig("Glue Acapella") == ("Glue", "")
    assert orig("Glue (Acapella)") == ("Glue", "")
    # Not an acapella: nothing to fall back to.
    assert orig("Glue", "Extended Mix") is None
    assert orig("Cappella Sistina") is None
    # The original isn't the wish: no uri, so finding it confirms nothing.
    o = without_acapella({"artist": "Bicep", "title": "Glue", "version": "Acapella", "uri": "x"})
    assert o["uri"] is None and o["artist"] == "Bicep"
