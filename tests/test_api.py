"""Tests for the desktop HTTP sidecar (api.server).

The endpoints are thin: they delegate to dj_agent.app (tested elsewhere) and
shape the JSON. Here we pin that shaping and the path guards.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server
from dj_agent.config import Config


def _client() -> TestClient:
    return TestClient(server.api, base_url="http://127.0.0.1")


def _folders(monkeypatch, library):
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(library)))


def test_health_is_ok():
    assert _client().get("/api/health").json() == {"status": "ok"}


def test_library_wraps_the_rows(monkeypatch):
    rows = [{"artist": "A", "title": "x"}, {"artist": "B", "title": "y"}]
    monkeypatch.setattr(server.dj, "library_view", lambda: rows)

    body = _client().get("/api/library").json()

    assert body == {"configured": True, "total": 2, "rows": rows}


def test_library_reports_unconfigured_instead_of_erroring(monkeypatch):
    def _boom():
        raise RuntimeError("no library configured")

    monkeypatch.setattr(server.dj, "library_view", _boom)

    assert _client().get("/api/library").json() == {"configured": False, "total": 0, "rows": []}


def test_staging_reports_unconfigured_instead_of_erroring(monkeypatch):
    def _boom():
        raise RuntimeError("no staging folder configured")

    monkeypatch.setattr(server.dj, "staging_view", _boom)

    body = _client().get("/api/staging").json()

    assert body["configured"] is False
    assert body["rows"] == []


def test_settings_get_returns_status(monkeypatch):
    monkeypatch.setattr(server.dj, "settings_status", lambda: {"library_path": "/x"})
    assert _client().get("/api/settings").json() == {"library_path": "/x"}


def test_settings_folders_rejects_a_bad_directory(monkeypatch):
    def boom(_p):
        raise NotADirectoryError("not a library folder")

    monkeypatch.setattr(server, "configure", boom)

    res = _client().put("/api/settings/folders", json={"library_path": "/nope"})

    assert res.status_code == 400


def test_audio_refuses_a_path_outside_the_configured_folders():
    res = _client().get("/api/audio", params={"path": "/etc/passwd"})
    assert res.status_code == 403


def test_art_refuses_a_path_outside_the_configured_folders():
    res = _client().get("/api/library/art", params={"path": "/etc/passwd"})
    assert res.status_code == 403


def test_waveform_refuses_a_path_outside_the_configured_folders():
    res = _client().get("/api/waveform", params={"path": "/etc/passwd"})
    assert res.status_code == 403


def test_audio_serves_a_file_inside_a_configured_folder(tmp_path, monkeypatch):
    song = tmp_path / "a.mp3"
    song.write_bytes(b"ID3 fake mp3 bytes")
    _folders(monkeypatch, tmp_path)

    res = _client().get("/api/audio", params={"path": str(song)})

    assert res.status_code == 200
    assert res.headers["content-type"] == "audio/mpeg"
    assert res.headers.get("accept-ranges") == "bytes"  # seekable


def test_art_is_404_when_the_file_has_none(tmp_path, monkeypatch):
    song = tmp_path / "a.mp3"
    song.write_bytes(b"not really an mp3")
    _folders(monkeypatch, tmp_path)

    assert _client().get("/api/library/art", params={"path": str(song)}).status_code == 404


def test_there_is_no_way_to_write_to_the_users_files():
    # The app is read-only over the user's music: the only non-GET route is the
    # folder setting, which writes the app's own config.
    writes = {
        (method, route.path)
        for route in server.api.routes
        for method in getattr(route, "methods", set())
        if method not in {"GET", "HEAD"}
    }
    assert writes == {("PUT", "/api/settings/folders")}


def test_folder_preview_counts_tracks_before_saving(tmp_path):
    (tmp_path / "A - One.mp3").write_bytes(b"")
    (tmp_path / "B - Two.wav").write_bytes(b"")
    (tmp_path / "cover.jpg").write_bytes(b"")

    res = _client().get("/api/folder-preview", params={"path": str(tmp_path)})

    assert res.status_code == 200
    assert res.json() == {"tracks": 2}


def test_folder_preview_rejects_a_missing_folder(tmp_path):
    res = _client().get("/api/folder-preview", params={"path": str(tmp_path / "nope")})

    assert res.status_code == 400
