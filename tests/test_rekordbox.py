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
    assert res["playlists"] == [
        {"name": "Not in Rekordbox", "tracks": 1, "missing": 0, "ids": 0, "cued": 0}
    ]
    assert res["path"] == str(target) and res["written_at"]

    res = client.put(f"/api/rekordbox/sets/{s['id']}", json={"on": True}).json()
    assert res["playlists"] == [
        {"name": "Not in Rekordbox", "tracks": 1, "missing": 0, "ids": 0, "cued": 0},
        {"name": "Boiler Room", "tracks": 2, "missing": 0, "ids": 0, "cued": 0},
    ]
    assert res["sets"] == [s["id"]]
    lists = ET.parse(target).getroot().find("PLAYLISTS").find("NODE").findall("NODE")
    assert [n.get("Name") for n in lists] == ["Not in Rekordbox", "Boiler Room"]

    assert client.put("/api/rekordbox/sets/nope", json={"on": True}).status_code == 404
    res = client.put(f"/api/rekordbox/sets/{s['id']}", json={"on": False}).json()
    assert [p["name"] for p in res["playlists"]] == ["Not in Rekordbox"]


def test_gaps_are_one_missing_track_and_one_id_track_repeated(tmp_path):
    # So Rekordbox's collection gets two placeholders, not one per gap.
    import xml.etree.ElementTree as ET

    from dj_agent.rekordbox import build_import_xml

    have = {"path": "/m/A - One.mp3", "artist": "A", "title": "One", "version": ""}
    gap = {"path": "/app/missing/Missing.wav", "title": "Not downloaded yet", "missing": "track"}
    unknown = {
        "path": "/app/missing/ID.wav",
        "title": "Not out yet, or not identified",
        "missing": "id",
    }
    root = ET.fromstring(build_import_xml([("Set", [gap, have, unknown, gap, unknown])]))
    one, two, three = root.find("COLLECTION").findall("TRACK")
    assert root.find("COLLECTION").get("Entries") == "3"
    assert (one.get("Name"), one.get("Colour"), one.get("Comments")) == (
        "[Missing] Not downloaded yet",
        "0xFF0000",
        "Not downloaded yet",
    )
    assert (three.get("Name"), three.get("Colour")) == (
        "[ID] Not out yet, or not identified",
        "0x660099",
    )
    assert two.get("Name") == "One" and two.get("Colour") is None
    node = root.find("PLAYLISTS").find("NODE").find("NODE")
    assert node.get("Entries") == "5"
    keys = [t.get("Key") for t in node.findall("TRACK")]
    assert keys == ["1", "2", "3", "1", "3"]  # each gap in its place


def test_a_sent_set_can_keep_its_gaps_in_place(monkeypatch, tmp_path):
    import wave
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
        text="0:00 C - Gone (VIP)\n1:00 ID - ID\n2:00 A - One\n3:00 D - Away\n"
        "4:00 C - Gone (VIP)\n5:00 ID - ID",
        url=None,
    )
    monkeypatch.setattr(server.shared, "sets", store)
    target = tmp_path / "app" / "rekordbox-import.xml"
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", target)
    monkeypatch.setattr(server, "REKORDBOX_MISSING_DIR", tmp_path / "app" / "missing")
    cfg = {"missing": False}
    monkeypatch.setattr(server, "set_rekordbox_missing", lambda on: cfg.update(missing=on))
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
    assert res["playlists"][1] == {
        "name": "Boiler Room",
        "tracks": 1,
        "missing": 0,
        "ids": 0,
        "cued": 0,
    }
    assert res["missing"] is False

    res = client.put("/api/settings/rekordbox/missing", json={"on": True}).json()
    assert res["missing"] is True
    # In the set's order: each ID line, each missing track once (C twice: once).
    assert res["playlists"][1] == {
        "name": "Boiler Room",
        "tracks": 5,
        "missing": 2,
        "ids": 2,
        "cued": 0,
    }
    root = ET.parse(target).getroot()
    by_id = {t.get("TrackID"): t for t in root.find("COLLECTION").findall("TRACK")}
    node = root.find("PLAYLISTS").find("NODE").findall("NODE")[1]
    names = [by_id[t.get("Key")].get("Name") for t in node.findall("TRACK")]
    assert names == [
        "[Missing] Not downloaded yet",
        "[ID] Not out yet, or not identified",
        "One",
        "[Missing] Not downloaded yet",
        "[ID] Not out yet, or not identified",
    ]
    # Two silent files in the app's own folder (Rekordbox won't import a
    # track whose file isn't there).
    holders = sorted((tmp_path / "app" / "missing").glob("*.wav"))
    assert [h.name for h in holders] == ["ID.wav", "Missing.wav"]
    with wave.open(str(holders[0])) as w:
        assert w.getnframes() == w.getframerate()  # one second
    # Turned off: they go (only the app's own folder).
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


def test_cues_go_with_the_details_rekordbox_needs_for_them(tmp_path):
    import xml.etree.ElementTree as ET

    from dj_agent.rekordbox import build_import_xml

    marks = [
        {"name": "Start", "kind": "start", "time": 0.05, "num": 0, "rgb": (40, 226, 20)},
        {"name": "Drop 1", "kind": "drop", "time": 90.0625, "num": 1, "rgb": (230, 40, 40)},
    ]
    a = {"path": "/m/A - One.mp3", "artist": "A", "title": "One", "bpm": 128.0}
    a |= {"cues": marks, "seconds": 301.7}
    b = {"path": "/m/B - Two.flac", "artist": "B", "title": "Two"}
    root = ET.fromstring(build_import_xml([("Set", [a, b])]).split("\n", 1)[1])
    one, two = root.find("COLLECTION").findall("TRACK")
    # Without Kind, TotalTime and AverageBpm Rekordbox drops the cues.
    assert one.get("Kind") == "MP3 File"
    assert one.get("TotalTime") == "301"
    assert one.get("AverageBpm") == "128.00"
    assert [m.attrib for m in one.findall("POSITION_MARK")] == [
        {
            "Name": "Start",
            "Type": "0",
            "Start": "0.050",
            "Num": "0",
            "Red": "40",
            "Green": "226",
            "Blue": "20",
        },
        {
            "Name": "Drop 1",
            "Type": "0",
            "Start": "90.062",
            "Num": "1",
            "Red": "230",
            "Green": "40",
            "Blue": "40",
        },
    ]
    assert two.get("Kind") is None and two.find("POSITION_MARK") is None


def test_only_tracks_new_to_rekordbox_get_cues_found_in_the_background(monkeypatch, tmp_path):
    import xml.etree.ElementTree as ET

    from api import server
    from dj_agent.config import Config
    from dj_agent.cues import RULES, Sections

    have = tmp_path / "A - Have.mp3"
    new = tmp_path / "B - New.mp3"
    for f in (have, new):
        f.write_bytes(b"x")
    xml = _xml(tmp_path, ["file://localhost" + str(have)])
    acapella = tmp_path / "C - Words (Acapella).mp3"
    acapella.write_bytes(b"x")
    rows = [
        {"path": str(have), "artist": "A", "title": "Have", "version": ""},
        {"path": str(new), "artist": "B", "title": "New", "version": "", "bpm": 126.0},
        # No beat to cue.
        {"path": str(acapella), "artist": "C", "title": "Words", "version": "Acapella"},
    ]
    client, _ = _client(monkeypatch, tmp_path, xml, rows)
    target = tmp_path / "app" / "rekordbox-import.xml"
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", target)
    prefs: dict = {}
    monkeypatch.setattr(server, "set_rekordbox_cues", lambda p: prefs.update(p))
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(library_path=str(tmp_path), rekordbox_xml=str(xml), rekordbox_cues=prefs),
    )
    analysed: list[tuple[str, float | None]] = []

    def fake_analyse(path):
        analysed.append((path, server.cue_cache.hints.get(path)))
        found = Sections(bar=1.875, bpm=126.0, start=0.0, groove=30.0, outro=200.0, seconds=240.0)
        server.cue_cache._data[path] = {
            "m": server.cue_cache._mtime(path),
            "v": RULES,
            "s": found.to_dict(),
        }

    monkeypatch.setattr(server.cue_cache, "analyse", fake_analyse)

    # Off until turned on.
    res = client.post("/api/rekordbox/import").json()
    assert res["cues"]["on"] is False and res["cued"] == 0
    assert analysed == []

    res = client.put("/api/settings/rekordbox/cues", json={"on": True}).json()
    assert res["cues"]["on"] is True
    server.cue_scanner.join()
    # Only the track Rekordbox doesn't have, from its tagged BPM; then the
    # file is written again with its cues.
    assert analysed == [(str(new), 126.0)]
    tracks = ET.parse(target).getroot().find("COLLECTION").findall("TRACK")
    by_name = {t.get("Name"): t for t in tracks}
    assert [m.get("Name") for m in by_name["New"].findall("POSITION_MARK")] == [
        "Start",
        "Groove",
        "Outro",
    ]
    res = client.post("/api/rekordbox/import").json()
    assert res["cued"] == 1
    assert res["playlists"][0]["cued"] == 1


def test_a_playlist_name_keeps_what_follows_a_hash_sign():
    # Rekordbox cuts a playlist's name at "#" ("Radio #070 | Best of" came in
    # as "Radio #"): the look-alike full-width sign goes in its place.
    import xml.etree.ElementTree as ET

    from dj_agent.rekordbox import build_import_xml

    root = ET.fromstring(build_import_xml([("Experts Only Radio #070 | Best of 2026", [])]))
    names = [n.get("Name") for n in root.iter("NODE") if n.get("Type") == "1"]
    assert names == ["Experts Only Radio \uff03070 | Best of 2026"]


def test_a_crate_is_one_playlist_of_its_sets_tracks(monkeypatch, tmp_path):
    """Send a crate: its sets' tracks you have, each once, in the sets' order
    (oldest set first), with no placeholders."""
    import xml.etree.ElementTree as ET

    from api import server
    from dj_agent.config import Config
    from dj_agent.sets import SetsStore, parse_set_url

    a, b, c = (tmp_path / n for n in ("A - One.mp3", "B - Two.mp3", "C - Three.mp3"))
    for f in (a, b, c):
        f.write_bytes(b"x")
    rows = [
        {"path": str(a), "artist": "A", "title": "One", "version": ""},
        {"path": str(b), "artist": "B", "title": "Two", "version": ""},
        {"path": str(c), "artist": "C", "title": "Three", "version": ""},
    ]
    xml = _xml(tmp_path, [])
    client, _ = _client(monkeypatch, tmp_path, xml, rows)
    store = SetsStore(tmp_path / "sets.json")
    s1, _ = store.add(parse_set_url("https://youtu.be/dQw4w9WgXcQ"), {"title": "One"}, now=1)
    s2, _ = store.add(parse_set_url("https://youtu.be/aaaaaaaaaaa"), {"title": "Two"}, now=2)
    store.set_tracklist(s1["id"], text="B - Two\nID - ID\nA - One\nX - Not Mine", url=None)
    store.set_tracklist(s2["id"], text="A - One\nC - Three", url=None)
    crate = store.add_crate("oddy")
    store.set_crates(s1["id"], [crate["id"]])
    store.set_crates(s2["id"], [crate["id"]])
    monkeypatch.setattr(server.shared, "sets", store)
    target = tmp_path / "app" / "rekordbox-import.xml"
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", target)
    chosen: list[str] = []

    def set_crate(crate_id, on):
        chosen[:] = [x for x in chosen if x != crate_id] + ([crate_id] if on else [])

    monkeypatch.setattr(server, "set_rekordbox_crate", set_crate)
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(
            library_path=str(tmp_path),
            rekordbox_xml=str(xml),
            rekordbox_missing=True,
            rekordbox_crates=list(chosen),
        ),
    )

    res = client.put(f"/api/rekordbox/crates/{crate['id']}", json={"on": True}).json()
    assert res["crates"] == [crate["id"]]
    assert {"name": "oddy (all tracks)", "tracks": 3, "missing": 0, "ids": 0, "cued": 0} in res[
        "playlists"
    ]
    root = ET.parse(target).getroot()
    # A folder named after the crate: its all-tracks playlist, then each set's.
    top = root.find("PLAYLISTS").find("NODE")
    folder = next(n for n in top.findall("NODE") if n.get("Name") == "oddy")
    assert folder.get("Type") == "0"
    assert [n.get("Name") for n in folder.findall("NODE")] == ["oddy (all tracks)", "One", "Two"]
    assert folder.get("Count") == "3"
    # The sets aren't loose at the top as well.
    assert [n.get("Name") for n in top.findall("NODE")] == ["Not in Rekordbox", "oddy"]
    node = folder.findall("NODE")[0]
    locs = {t.get("TrackID"): t.get("Location") for t in root.find("COLLECTION")}
    order = [locs[t.get("Key")].rsplit("/", 1)[-1] for t in node.findall("TRACK")]
    assert order == ["B%20-%20Two.mp3", "A%20-%20One.mp3", "C%20-%20Three.mp3"]

    assert client.put("/api/rekordbox/crates/nope", json={"on": True}).status_code == 404
    res = client.put(f"/api/rekordbox/crates/{crate['id']}", json={"on": False}).json()
    assert "oddy (all tracks)" not in [p["name"] for p in res["playlists"]]
