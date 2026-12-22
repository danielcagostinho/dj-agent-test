"""Which library tracks Rekordbox doesn't have, from its exported collection
XML (File → Export Collection in xml format). Read-only."""

from __future__ import annotations

from pathlib import Path

import pytest

from dj_agent.rekordbox import (
    RekordboxCollection,
    location_to_path,
    path_to_location,
    read_collection,
)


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
    status = client.get("/api/rekordbox").json()
    assert status["path"] is None
    assert status["import"]["sets"] == [] and "written_at" in status["import"]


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


# ---- Playlists for Rekordbox to import (the app's own file) -----------------


def test_a_path_is_a_location_rekordbox_reads_back():
    for p in ["/Users/me/Music/Bicep - Glue (Original Mix).flac", "/Users/me/Café & Co's #1.mp3"]:
        loc = path_to_location(p)
        assert loc.startswith("file://localhost/") and " " not in loc
        assert location_to_path(loc) == p
    assert path_to_location("C:\\Music\\A - B.mp3") == "file://localhost/C:/Music/A%20-%20B.mp3"


def test_import_xml_has_the_tracks_once_and_each_playlist(tmp_path):
    from dj_agent.rekordbox import build_import_xml

    a = {
        "path": "/m/A - One (Extended Mix).mp3",
        "artist": "A",
        "title": "One",
        "version": "Extended Mix",
        "album": "LP",
        "year": "2024",
        "bpm": 126.0,
        "key": "8A",
    }
    b = {"path": "/m/B - Two.flac", "artist": "B", "title": "Two", "version": ""}
    xml = build_import_xml([("Not in Rekordbox", [a, b]), ("Boiler Room", [b, a, b])])
    p = tmp_path / "import.xml"
    p.write_text(xml, encoding="utf-8")

    # It reads as a collection (the same reader as the user's export).
    assert read_collection(p).tracks == 2

    import xml.etree.ElementTree as ET

    root = ET.parse(p).getroot()
    tracks = root.find("COLLECTION").findall("TRACK")
    assert root.find("COLLECTION").get("Entries") == "2"
    one = tracks[0]
    assert one.get("Name") == "One (Extended Mix)" and one.get("Artist") == "A"
    assert one.get("AverageBpm") == "126.00" and one.get("Tonality") is None
    assert one.get("Album") == "LP" and one.get("Year") == "2024"
    assert tracks[1].get("Name") == "Two" and tracks[1].get("AverageBpm") is None
    ids = {t.get("Location"): t.get("TrackID") for t in tracks}

    rootnode = root.find("PLAYLISTS").find("NODE")
    assert rootnode.get("Type") == "0" and rootnode.get("Name") == "ROOT"
    assert rootnode.get("Count") == "2"
    lists = rootnode.findall("NODE")
    assert [(n.get("Name"), n.get("Type"), n.get("Entries")) for n in lists] == [
        ("Not in Rekordbox", "1", "2"),
        ("Boiler Room", "1", "2"),  # a track twice in a set: once
    ]
    keys = [t.get("Key") for t in lists[1].findall("TRACK")]
    assert keys == [ids[path_to_location(b["path"])], ids[path_to_location(a["path"])]]


def test_playlists_for_rekordbox_are_written_to_the_apps_own_file(monkeypatch, tmp_path):
    import xml.etree.ElementTree as ET

    from api import server
    from dj_agent.config import Config
    from dj_agent.sets import SetsStore, parse_set_url

    a = tmp_path / "A - One.mp3"
    b = tmp_path / "B - Two (Extended Mix).mp3"
    for f in (a, b):
        f.write_bytes(b"x")
    xml = _xml(tmp_path, ["file://localhost" + str(a)])
    rows = [
        {"path": str(a), "artist": "A", "title": "One", "version": ""},
        {"path": str(b), "artist": "B", "title": "Two", "version": "Extended Mix"},
    ]
    client, _ = _client(monkeypatch, tmp_path, xml, rows)
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "Boiler Room"})
    store.set_tracklist(
        s["id"],
        text="0:00 B - Two (Extended Mix)\n1:00 ID - ID\n2:00 A - One\n3:00 C - Gone",
        url=None,
    )
    monkeypatch.setattr(server.shared, "sets", store)
    target = tmp_path / "app" / "rekordbox-import.xml"
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", target)
    chosen: list[str] = []

    def set_set(set_id, on):
        chosen[:] = [x for x in chosen if x != set_id] + ([set_id] if on else [])

    monkeypatch.setattr(server, "set_rekordbox_set", set_set)
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            library_path=str(tmp_path), rekordbox_xml=str(xml), rekordbox_sets=list(chosen)
        ),
    )

    res = client.post("/api/rekordbox/import").json()
    assert res["playlists"] == [{"name": "Not in Rekordbox", "tracks": 1, "missing": 0, "ids": 0}]
    assert res["path"] == str(target) and res["written_at"]

    res = client.put(f"/api/rekordbox/sets/{s['id']}", json={"on": True}).json()
    assert res["playlists"] == [
        {"name": "Not in Rekordbox", "tracks": 1, "missing": 0, "ids": 0},
        {"name": "Boiler Room", "tracks": 2, "missing": 0, "ids": 0},
    ]
    assert res["sets"] == [s["id"]]
    lists = ET.parse(target).getroot().find("PLAYLISTS").find("NODE").findall("NODE")
    assert [n.get("Name") for n in lists] == ["Not in Rekordbox", "Boiler Room"]

    assert client.put("/api/rekordbox/sets/nope", json={"on": True}).status_code == 404
    res = client.put(f"/api/rekordbox/sets/{s['id']}", json={"on": False}).json()
    assert [p["name"] for p in res["playlists"]] == ["Not in Rekordbox"]


def test_a_track_not_downloaded_yet_is_a_placeholder_pointing_at_no_file(tmp_path):
    import xml.etree.ElementTree as ET

    from dj_agent.rekordbox import build_import_xml

    have = {"path": "/m/A - One.mp3", "artist": "A", "title": "One", "version": ""}
    gap = {
        "path": "/app/missing/Pajane - Alors On Danse.mp3",
        "artist": "PAJANE",
        "title": "Alors On Danse",
        "version": "",
        "missing": "track",
    }
    unknown = {
        "path": "/app/missing/ID/x 041.mp3",
        "artist": "ID",
        "title": "ID",
        "version": "",
        "missing": "id",
    }
    root = ET.fromstring(build_import_xml([("Set", [have, gap, unknown])]))
    one, two, three = root.find("COLLECTION").findall("TRACK")
    assert two.get("Location") == path_to_location(gap["path"])
    # Rekordbox marks its file missing; the title, colour and comment say so
    # where it's seen (the title column is always shown).
    assert (two.get("Name"), two.get("Artist")) == ("[Missing] Alors On Danse", "PAJANE")
    assert two.get("Comments") == "Not downloaded yet"
    assert two.get("Colour") == "0xFF0000"
    assert (three.get("Name"), three.get("Artist")) == ("[ID] ID", "ID")
    assert three.get("Comments") == "ID: not out yet, or not identified"
    assert three.get("Colour") == "0x660099"
    assert one.get("Name") == "One"
    assert one.get("Comments") is None and one.get("Colour") is None
    node = root.find("PLAYLISTS").find("NODE").find("NODE")
    assert node.get("Entries") == "3"


def test_a_sent_set_can_keep_its_missing_tracks_in_place(monkeypatch, tmp_path):
    import xml.etree.ElementTree as ET

    from api import server
    from dj_agent.config import Config
    from dj_agent.sets import SetsStore, parse_set_url

    a = tmp_path / "A - One.mp3"
    a.write_bytes(b"x")
    xml = _xml(tmp_path, ["file://localhost" + str(a)])
    rows = [{"path": str(a), "artist": "A", "title": "One", "version": ""}]
    client, _ = _client(monkeypatch, tmp_path, xml, rows)
    store = SetsStore(tmp_path / "sets.json")
    s, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "Boiler Room"})
    store.set_tracklist(
        s["id"],
        text="0:00 C - Gone (VIP)\n1:00 ID - ID\n2:00 A - One\n3:00 C - Gone (VIP)",
        url=None,
    )
    monkeypatch.setattr(server.shared, "sets", store)
    target = tmp_path / "app" / "rekordbox-import.xml"
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", target)
    monkeypatch.setattr(server, "REKORDBOX_MISSING_DIR", tmp_path / "app" / "missing")
    cfg = {"missing": False}

    def set_missing(on):
        cfg["missing"] = on

    monkeypatch.setattr(server, "set_rekordbox_missing", set_missing)
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            library_path=str(tmp_path),
            rekordbox_xml=str(xml),
            rekordbox_sets=[s["id"]],
            rekordbox_missing=cfg["missing"],
        ),
    )

    res = client.post("/api/rekordbox/import").json()
    assert res["playlists"][1] == {"name": "Boiler Room", "tracks": 1, "missing": 0, "ids": 0}
    assert res["missing"] is False

    res = client.put("/api/settings/rekordbox/missing", json={"on": True}).json()
    assert res["missing"] is True
    # In the set's order, IDs too; a track twice in it once.
    assert res["playlists"][1] == {"name": "Boiler Room", "tracks": 3, "missing": 1, "ids": 1}
    root = ET.parse(target).getroot()
    by_id = {t.get("TrackID"): t for t in root.find("COLLECTION").findall("TRACK")}
    node = root.find("PLAYLISTS").find("NODE").findall("NODE")[1]
    order = [by_id[t.get("Key")] for t in node.findall("TRACK")]
    assert [(t.get("Artist"), t.get("Name")) for t in order] == [
        ("C", "[Missing] Gone (VIP)"),
        ("ID", "[ID] ID"),
        ("A", "One"),
    ]
    # Each placeholder is a short silent file in the app's own folder
    # (Rekordbox won't import a track whose file isn't there).
    import wave

    holders = [Path(location_to_path(t.get("Location"))) for t in order[:2]]
    for h in holders:
        assert h.is_relative_to(tmp_path / "app" / "missing") and h.suffix == ".wav"
        with wave.open(str(h)) as w:
            assert w.getnframes() == w.getframerate()  # one second
    # Turned off: the placeholders go (only the app's own folder).
    client.put("/api/settings/rekordbox/missing", json={"on": False})
    assert not any(h.exists() for h in holders)


def test_placeholders_rekordbox_imported_are_not_reported_as_gone(monkeypatch, tmp_path):
    from api import server

    a = tmp_path / "A - One.mp3"
    a.write_bytes(b"x")
    missing_dir = tmp_path / "app" / "missing"
    xml = _xml(
        tmp_path,
        [
            "file://localhost" + str(a),
            "file://localhost" + str(tmp_path / "Gone.mp3"),
            path_to_location(str(missing_dir / "C - Gone.mp3")),
        ],
    )
    client, _ = _client(monkeypatch, tmp_path, xml, [])
    monkeypatch.setattr(server, "REKORDBOX_MISSING_DIR", missing_dir)
    assert client.get("/api/rekordbox").json()["missing"] == [str(tmp_path / "Gone.mp3")]


def test_each_id_is_its_own_placeholder(tmp_path):
    from api.sets_routes import owned_rows
    from dj_agent.match import LibraryIndex

    lines = [
        {"artist": "ID", "title": "ID", "version": "", "id": True, "n": 4},
        {"artist": "ID", "title": "ID", "version": "", "id": True, "n": 9},
        {"artist": "Dabin", "title": "Medicine", "version": "ID Remix", "id": True, "n": 12},
    ]
    rows = owned_rows(lines, LibraryIndex([]), missing_dir=tmp_path, set_key="s1")
    assert len({r["path"] for r in rows}) == 3  # never merged
    assert [r["missing"] for r in rows] == ["id", "id", "id"]
    assert rows[2]["title"] == "Medicine" and rows[2]["version"] == "ID Remix"
    # Another set's IDs are its own.
    other = owned_rows(lines[:1], LibraryIndex([]), missing_dir=tmp_path, set_key="s2")
    assert other[0]["path"] != rows[0]["path"]


def test_placeholder_paths_stay_short_for_rekordbox(tmp_path):
    from api.sets_routes import owned_rows
    from dj_agent.match import LibraryIndex

    long = "Very Long Title " * 30
    lines = [
        {"artist": "A " * 40, "title": long, "version": "", "n": 1},
        {"artist": "ID", "title": long, "version": "ID Remix", "id": True, "n": 2},
    ]
    rows = owned_rows(lines, LibraryIndex([]), missing_dir=tmp_path, set_key="x" * 36)
    assert all(len(Path(r["path"]).name) <= 120 for r in rows)
