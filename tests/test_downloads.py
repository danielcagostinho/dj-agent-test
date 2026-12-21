"""Downloads started in the app, followed from Soulseek into Staging and on
into the library, for the Downloads panel."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from api import server
from api import soulseek_routes as sk
from dj_agent.config import Config
from dj_agent.downloads import DownloadLog

WANT = {"artist": "Bicep", "title": "Glue", "version": ""}


def test_a_download_is_followed_to_where_it_lands(tmp_path):
    log = DownloadLog(tmp_path / "downloads.json")
    d = log.add("peer", "Music\\Bicep\\Bicep - Glue.flac", 30, WANT, uri="deezer:track:1", now=10)
    assert d["name"] == "Bicep - Glue.flac"

    log.landed([("Bicep - Glue.flac", tmp_path / "Bicep - Glue (2).flac")], now=20)

    (got,) = DownloadLog(tmp_path / "downloads.json").items()
    assert got["path"] == str(tmp_path / "Bicep - Glue (2).flac")
    assert got["landed_at"] == 20
    assert got["uri"] == "deezer:track:1"


def test_the_same_file_twice_lands_oldest_first(tmp_path):
    log = DownloadLog(tmp_path / "downloads.json")
    a = log.add("one", "x/Glue.flac", 1, WANT, now=1)
    b = log.add("two", "y/Glue.flac", 1, WANT, now=2)
    log.landed([("Glue.flac", Path("/s/Glue.flac"))], now=3)
    log.landed([("Glue.flac", Path("/s/Glue (2).flac"))], now=4)
    by_id = {d["id"]: d for d in log.items()}
    assert by_id[a["id"]]["path"] == "/s/Glue.flac"
    assert by_id[b["id"]]["path"] == "/s/Glue (2).flac"


def test_approving_follows_it_into_the_library_and_dismissing_hides_it(tmp_path):
    log = DownloadLog(tmp_path / "downloads.json")
    d = log.add("peer", "Glue.flac", 1, WANT, now=1)
    log.landed([("Glue.flac", Path("/staging/Glue.flac"))], now=2)

    log.approved("/staging/Glue.flac", "/library/Bicep - Glue.flac", now=3)
    (got,) = log.items()
    assert (got["library_path"], got["approved_at"]) == ("/library/Bicep - Glue.flac", 3)

    log.dismiss(d["id"])
    assert log.items() == []


def test_newest_first_and_only_the_last_hundred_kept(tmp_path):
    log = DownloadLog(tmp_path / "downloads.json")
    for i in range(105):
        log.add("p", f"{i}.flac", 1, WANT, now=i)
    items = log.items()
    assert len(items) == 100
    assert items[0]["name"] == "104.flac"


def _api(monkeypatch, tmp_path, transfers):
    staging = tmp_path / "staging"
    staging.mkdir()
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(staging_path=str(staging), features={"soulseek": True}),
    )
    monkeypatch.setattr(sk, "download_log", DownloadLog(tmp_path / "downloads.json"))
    monkeypatch.setattr(sk, "soulseek_arrivals", sk.soulseek.ArrivalLog(tmp_path / "a.json"))

    class Client:
        def download(self, username, filename, size):
            pass

        def downloads(self):
            return transfers

    monkeypatch.setattr(sk, "_client", lambda: Client())
    monkeypatch.setattr(sk, "_running_client", lambda: Client())
    return TestClient(server.api, base_url="http://127.0.0.1"), staging


def test_the_downloads_panel_shows_progress_then_the_file_in_staging(monkeypatch, tmp_path):
    transfers = [
        {
            "username": "peer",
            "directories": [
                {
                    "files": [
                        {
                            "filename": "Music\\Bicep - Glue.flac",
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
    client, staging = _api(monkeypatch, tmp_path, transfers)

    res = client.post(
        "/api/soulseek/download",
        json={
            "username": "peer",
            "filename": "Music\\Bicep - Glue.flac",
            "size": 1,
            **WANT,
            "set_id": "s1",
        },
    )
    assert res.status_code == 202
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert (d["state"], d["percent"], d["artist"], d["set_id"]) == (
        "downloading",
        45,
        "Bicep",
        "s1",
    )

    # Finished: the collector moves it into Staging.
    transfers[0]["directories"][0]["files"][0].update(state="Completed, Succeeded")
    inbox = tmp_path / "inbox" / "Music"
    inbox.mkdir(parents=True)
    (inbox / "Bicep - Glue.flac").write_bytes(b"x")
    sk._collect_once(tmp_path / "inbox", str(staging), now=50.0)

    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert d["state"] == "arrived"
    assert d["path"] == str(staging / "Bicep - Glue.flac")

    # Gone from Staging without being approved (removed by hand).
    (staging / "Bicep - Glue.flac").unlink()
    assert client.get("/api/soulseek/transfers").json()["downloads"][0]["state"] == "gone"

    assert client.delete(f"/api/soulseek/transfers/{d['id']}").status_code == 204
    assert client.get("/api/soulseek/transfers").json()["downloads"] == []


# --- Stuck downloads: found, cancelled, replaced by another file -----------


def test_a_download_is_stuck_when_nothing_has_come_in_for_a_while():
    from dj_agent.downloads import ProgressWatch

    w = ProgressWatch()
    # Waiting (no bytes): counted from when it was started.
    assert w.stalled("a", 0, started_at=100, now=150) == 50
    # Bytes arriving: counted from the last time they changed.
    assert w.stalled("a", 10, started_at=100, now=200) == 0
    assert w.stalled("a", 10, started_at=100, now=260) == 60
    assert w.stalled("a", 20, started_at=100, now=270) == 0


def _file(**kw):
    return {
        "id": "slskd-1",
        "filename": "Music\\Bicep - Glue.flac",
        "state": "Queued, Remotely",
        "bytesTransferred": 0,
        "size": 1000,
        **kw,
    }


def _one_transfer(**kw):
    return [{"username": "peer", "directories": [{"files": [_file(**kw)]}]}]


def _start(client, filename="Music\\Bicep - Glue.flac", username="peer", **extra):
    res = client.post(
        "/api/soulseek/download",
        json={"username": username, "filename": filename, "size": 1000, **WANT, **extra},
    )
    assert res.status_code == 202
    return res


def test_a_download_waiting_too_long_or_stalled_is_marked_stuck(monkeypatch, tmp_path):
    transfers = _one_transfer(placeInQueue=12)
    client, _ = _api(monkeypatch, tmp_path, transfers)
    now = [1000.0]
    monkeypatch.setattr(sk, "_now", lambda: now[0])
    monkeypatch.setattr(sk, "progress_watch", sk.ProgressWatch())
    _start(client)

    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert (d["state"], d["stuck"], d["queue_place"]) == ("queued", False, 12)

    now[0] += sk.STUCK_WAITING + 1
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert d["stuck"] is True

    # Coming in again: not stuck; then no new bytes for a while: stuck.
    transfers[0]["directories"][0]["files"][0].update(state="InProgress", bytesTransferred=300)
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert (d["state"], d["stuck"]) == ("downloading", False)
    now[0] += sk.STUCK_STALLED + 1
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert d["stuck"] is True


def test_cancelling_a_download_stops_it_in_soulseek_and_takes_it_off(monkeypatch, tmp_path):
    client, _ = _api(monkeypatch, tmp_path, _one_transfer())
    cancelled = []
    monkeypatch.setattr(
        sk, "_cancel_in_slskd", lambda username, filename: cancelled.append((username, filename))
    )
    _start(client)
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]

    assert client.post(f"/api/soulseek/transfers/{d['id']}/cancel").status_code == 204
    assert cancelled == [("peer", "Music\\Bicep - Glue.flac")]
    assert client.get("/api/soulseek/transfers").json()["downloads"] == []
    assert client.post("/api/soulseek/transfers/nope/cancel").status_code == 404


def test_another_file_replaces_a_stuck_download(monkeypatch, tmp_path):
    client, _ = _api(monkeypatch, tmp_path, _one_transfer())
    cancelled = []
    monkeypatch.setattr(
        sk, "_cancel_in_slskd", lambda username, filename: cancelled.append((username, filename))
    )
    _start(client)
    (old,) = client.get("/api/soulseek/transfers").json()["downloads"]

    _start(client, filename="Other\\Bicep - Glue.wav", username="fast", replaces=old["id"])

    assert cancelled == [("peer", "Music\\Bicep - Glue.flac")]
    (new,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert new["username"] == "fast"


def test_slskd_cancels_a_download_by_its_own_id():
    calls = []

    def http(method, url, headers, body):
        calls.append((method, url))
        if method == "GET":
            return _one_transfer()
        return {}

    client = sk.soulseek.SlskdClient("http://x", "k", http=http)
    assert client.cancel_download("peer", "Music\\Bicep - Glue.flac") is True
    assert calls[-1] == ("DELETE", "http://x/api/v0/transfers/downloads/peer/slskd-1")
    assert client.cancel_download("peer", "missing.flac") is False


# --- Downloads started in slskd's own page (the Soulseek tab) --------------


def _peer(*files):
    return [
        {
            "username": "peer",
            "directories": [
                {"files": [{"filename": f, "size": 9, "state": "Queued, Remotely"} for f in files]}
            ],
        }
    ]


def test_downloads_started_on_the_soulseek_page_are_followed_too(monkeypatch, tmp_path):
    transfers = _peer("old\\Before - Launch.flac")
    client, staging = _api(monkeypatch, tmp_path, transfers)
    monkeypatch.setattr(sk, "tab_downloads", sk.TabDownloads())

    # What slskd already had when the app started is history, not new.
    sk._adopt_once(now=1.0)
    assert client.get("/api/soulseek/transfers").json()["downloads"] == []

    # The user downloads a file on the Soulseek page: it shows up, the track
    # read from its file name.
    transfers[0]["directories"][0]["files"].append(
        {"filename": "Music\\Bicep - Glue (Dub).flac", "size": 9, "state": "Queued, Remotely"}
    )
    sk._adopt_once(now=2.0)
    sk._adopt_once(now=3.0)  # once only
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert (d["name"], d["username"], d["state"]) == ("Bicep - Glue (Dub).flac", "peer", "queued")
    assert (d["artist"], d["title"], d["version"]) == ("Bicep", "Glue", "Dub")

    # Then followed into Staging like any other.
    inbox = tmp_path / "inbox"
    inbox.mkdir()
    (inbox / "Bicep - Glue (Dub).flac").write_bytes(b"x")
    sk._collect_once(inbox, str(staging), now=4.0)
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert d["state"] == "arrived"

    # Taken off the panel, it doesn't come back.
    client.delete(f"/api/soulseek/transfers/{d['id']}")
    sk._adopt_once(now=5.0)
    assert client.get("/api/soulseek/transfers").json()["downloads"] == []


def test_a_download_started_in_the_app_is_not_counted_twice(monkeypatch, tmp_path):
    transfers = _peer()
    client, _ = _api(monkeypatch, tmp_path, transfers)
    monkeypatch.setattr(sk, "tab_downloads", sk.TabDownloads())
    sk._adopt_once(now=1.0)

    # The app's own download: slskd lists it as soon as it's asked, and the
    # collector may look right then.
    class Lists:
        def download(self, username, filename, size):
            transfers[0]["directories"][0]["files"].append(
                {"filename": filename, "size": size, "state": "Queued, Remotely"}
            )
            sk._adopt_once(now=2.0)

        def downloads(self):
            return transfers

    monkeypatch.setattr(sk, "_client", lambda: Lists())
    monkeypatch.setattr(sk, "_running_client", lambda: Lists())
    client.post(
        "/api/soulseek/download",
        json={"username": "peer", "filename": "x\\Glue.flac", "size": 9, **WANT},
    )
    (d,) = client.get("/api/soulseek/transfers").json()["downloads"]
    assert d["artist"] == "Bicep"


def test_a_refused_download_leaves_nothing_on_the_panel(monkeypatch, tmp_path):
    client, _ = _api(monkeypatch, tmp_path, _peer())

    class Refuses:
        def download(self, *a):
            raise RuntimeError("no")

    monkeypatch.setattr(sk, "_client", lambda: Refuses())
    res = client.post(
        "/api/soulseek/download",
        json={"username": "peer", "filename": "x\\Glue.flac", "size": 9, **WANT},
    )
    assert res.status_code == 502
    assert client.get("/api/soulseek/transfers").json()["downloads"] == []


def test_asking_again_for_a_file_on_its_way_is_the_same_download(tmp_path):
    # slskd treats it as one transfer, so only one file lands: a second row
    # would wait on "Moving it into Staging" for ever.
    log = DownloadLog(tmp_path / "downloads.json")
    a = log.add("peer", "x\\Glue.flac", 1, WANT, now=1)
    b = log.add("peer", "x\\Glue.flac", 1, WANT, now=2)
    assert a["id"] == b["id"]
    assert len(log.items()) == 1

    # Once it's landed, downloading it again is a new download.
    log.landed([("Glue.flac", Path("/s/Glue.flac"))], now=3)
    c = log.add("peer", "x\\Glue.flac", 1, WANT, now=4)
    assert c["id"] != a["id"]
    # Another peer's file of the same name is its own download too.
    d = log.add("other", "x\\Glue.flac", 1, WANT, now=5)
    assert d["id"] not in (a["id"], c["id"])


def test_rows_already_doubled_land_together(tmp_path):
    # downloads.json from before: two rows for one transfer.
    log = DownloadLog(tmp_path / "downloads.json")
    log.add("peer", "x\\Glue.flac", 1, WANT, now=1)
    log._items.append({**log._items[0], "id": "dup", "started_at": 2})
    log.landed([("Glue.flac", Path("/s/Glue.flac"))], now=3)
    assert [d.get("path") for d in log.items()] == ["/s/Glue.flac", "/s/Glue.flac"]


def test_a_refused_repeat_keeps_the_download_already_on_its_way(monkeypatch, tmp_path):
    client, _ = _api(monkeypatch, tmp_path, _peer())
    body = {"username": "peer", "filename": "x\\Glue.flac", "size": 9, **WANT}
    assert client.post("/api/soulseek/download", json=body).status_code == 202

    class Refuses:
        def download(self, *a):
            raise RuntimeError("no")

    monkeypatch.setattr(sk, "_client", lambda: Refuses())
    assert client.post("/api/soulseek/download", json=body).status_code == 502
    assert len(client.get("/api/soulseek/transfers").json()["downloads"]) == 1
