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
