"""Which library tracks Rekordbox doesn't have, from its exported collection
XML (File → Export Collection in xml format). Read-only."""

from __future__ import annotations

from pathlib import Path

import pytest

from dj_agent.rekordbox import RekordboxCollection, location_to_path, read_collection


def _xml(tmp_path: Path, locations: list[str]) -> Path:
    tracks = "\n".join(
        f'    <TRACK TrackID="{i}" Name="x" Artist="y" Location="{loc}"/>'
        for i, loc in enumerate(locations, 1)
    )
    p = tmp_path / "rekordbox.xml"
    p.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<DJ_PLAYLISTS Version="1.0.0">\n'
        '  <PRODUCT Name="rekordbox" Version="7.1.0" Company="AlphaTheta"/>\n'
        f'  <COLLECTION Entries="{len(locations)}">\n{tracks}\n  </COLLECTION>\n'
        "</DJ_PLAYLISTS>\n",
        encoding="utf-8",
    )
    return p


def test_a_location_is_a_file_url():
    assert (
        location_to_path("file://localhost/Users/me/Music/Bicep%20-%20Glue%20(Original%20Mix).flac")
        == "/Users/me/Music/Bicep - Glue (Original Mix).flac"
    )
    # Windows: a drive letter after the slash.
    assert location_to_path("file://localhost/C:/Music/A%20-%20B.mp3") == "C:/Music/A - B.mp3"
    assert location_to_path("file://localhost/Users/me/Caf%C3%A9.mp3") == "/Users/me/Café.mp3"


def test_library_files_are_in_rekordbox_moved_or_not_there(tmp_path):
    lib = tmp_path / "lib"
    lib.mkdir()
    there = lib / "Bicep - Glue.flac"
    moved = lib / "House" / "Fred again.. - Delilah (pull me out of this).mp3"
    new = lib / "Mau P - Neck (Extended Mix).flac"
    for f in (there, moved, new):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
    old_place = (
        "file://localhost"
        + str(lib).replace(" ", "%20")
        + ("/Fred%20again..%20-%20Delilah%20(pull%20me%20out%20of%20this).mp3")
    )
    xml = _xml(tmp_path, ["file://localhost" + str(there).replace(" ", "%20"), old_place])

    rb = read_collection(xml)
    assert rb.status(str(there)) == "in"
    # The same track at another path (moved or renamed): Rekordbox shows it
    # missing, but it isn't a track to add.
    assert rb.status(str(moved)) == "moved"
    assert rb.status(str(new)) == "out"
    assert rb.tracks == 2


def test_tracks_whose_files_are_gone_are_listed(tmp_path):
    here = tmp_path / "A - Here.mp3"
    here.write_bytes(b"x")
    xml = _xml(
        tmp_path,
        ["file://localhost" + str(here), "file://localhost/nowhere/B%20-%20Gone.mp3"],
    )
    assert read_collection(xml).missing() == ["/nowhere/B - Gone.mp3"]


def test_paths_compare_without_case_or_unicode_form(tmp_path):
    # macOS paths are case-insensitive and may be stored decomposed (NFD).
    xml = _xml(tmp_path, ["file://localhost/Music/Cafe%CC%81%20-%20One.MP3"])
    assert read_collection(xml).status("/music/Café - One.mp3") == "in"


def test_not_a_rekordbox_export_is_refused(tmp_path):
    p = tmp_path / "other.xml"
    p.write_text("<plist><dict/></plist>", encoding="utf-8")
    with pytest.raises(ValueError):
        read_collection(p)
    with pytest.raises(ValueError):
        read_collection(tmp_path / "missing.xml")


def test_an_empty_collection_reads(tmp_path):
    rb = read_collection(_xml(tmp_path, []))
    assert isinstance(rb, RekordboxCollection)
    assert rb.tracks == 0


# --- In the app ---------------------------------------------------------------


def test_the_export_is_remembered_and_checked_first(tmp_path):
    from dj_agent.config import load_config, set_rekordbox_xml

    cfg = tmp_path / "config.json"
    xml = _xml(tmp_path, [])
    set_rekordbox_xml(str(xml), config_path=cfg)
    assert load_config(cfg).rekordbox_xml == str(xml)
    set_rekordbox_xml(None, config_path=cfg)
    assert load_config(cfg).rekordbox_xml is None


def _client(monkeypatch, tmp_path, xml, rows):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    cfg = tmp_path / "config.json"
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(library_path=str(tmp_path), rekordbox_xml=str(xml) if xml else None),
    )
    monkeypatch.setattr(server.dj, "library_view", lambda: [dict(r) for r in rows])
    saved = []
    monkeypatch.setattr(server, "set_rekordbox_xml", lambda p: saved.append(p))
    monkeypatch.setattr(server.dj, "settings_status", lambda: {"ok": True})
    del cfg
    return TestClient(server.api, base_url="http://127.0.0.1"), saved


def test_library_rows_say_whether_rekordbox_has_them(monkeypatch, tmp_path):
    a = tmp_path / "A - One.mp3"
    a.write_bytes(b"x")
    xml = _xml(tmp_path, ["file://localhost" + str(a), "file://localhost/gone/B%20-%20Two.mp3"])
    rows = [
        {"path": str(a), "bpm": 120, "key": "8A"},
        {"path": str(tmp_path / "C - Three.mp3"), "bpm": 120, "key": "8A"},
    ]
    client, _ = _client(monkeypatch, tmp_path, xml, rows)

    got = client.get("/api/library").json()["rows"]
    assert [r["rekordbox"] for r in got] == ["in", "out"]

    status = client.get("/api/rekordbox").json()
    assert status["path"] == str(xml)
    assert status["tracks"] == 2
    assert status["missing"] == ["/gone/B - Two.mp3"]
    assert status["exported_at"] > 0
    assert status["error"] is None


def test_without_an_export_rows_say_nothing(monkeypatch, tmp_path):
    client, _ = _client(monkeypatch, tmp_path, None, [{"path": "/x.mp3", "bpm": 1, "key": "1A"}])
    assert "rekordbox" not in client.get("/api/library").json()["rows"][0]
    assert client.get("/api/rekordbox").json() == {"path": None}


def test_an_export_that_cant_be_read_says_so(monkeypatch, tmp_path):
    bad = tmp_path / "rekordbox.xml"
    bad.write_text("<nope/>", encoding="utf-8")
    client, _ = _client(monkeypatch, tmp_path, bad, [{"path": "/x.mp3", "bpm": 1, "key": "1A"}])
    assert "rekordbox" not in client.get("/api/library").json()["rows"][0]
    assert client.get("/api/rekordbox").json()["error"]


def test_choosing_the_export_checks_it_first(monkeypatch, tmp_path):
    client, saved = _client(monkeypatch, tmp_path, None, [])
    good = _xml(tmp_path, [])
    bad = tmp_path / "bad.xml"
    bad.write_text("<plist/>", encoding="utf-8")

    assert client.put("/api/settings/rekordbox", json={"path": str(bad)}).status_code == 400
    assert client.put("/api/settings/rekordbox", json={"path": str(good)}).status_code == 200
    assert client.put("/api/settings/rekordbox", json={"path": None}).status_code == 200
    assert saved == [str(good), None]


def test_a_new_export_reloads_the_library(monkeypatch, tmp_path):
    import os

    xml = _xml(tmp_path, [])
    client, _ = _client(monkeypatch, tmp_path, xml, [])
    before = client.get("/api/folders/changes").json()["library"]
    os.utime(xml, (1, 1))
    assert client.get("/api/folders/changes").json()["library"] != before
