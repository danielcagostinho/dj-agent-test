from itertools import permutations
from types import SimpleNamespace
from xml.etree import ElementTree as ET

import pytest

from dj_agent import staging
from dj_agent.config import Config
from dj_agent.match import LibraryIndex
from dj_agent.remixes import shorter_cuts


def row(artist, title, version=""):
    return dict(
        artist=artist,
        title=title,
        version=version,
        path=f"/sample/{artist}-{title}.mp3",
        format="mp3",
    )


@pytest.mark.parametrize(("a", "b"), [("夜空", "朝日"), ("!!!", "???"), ("は", "ば")])
def test_distinct_titles_are_never_removal_candidates(a, b):
    first, second = row("Nova", a), row("Nova", b)
    assert not LibraryIndex([first]).owns(second)
    assert not staging.duplicate_groups([first, second])
    assert not shorter_cuts("Nova", b, "Extended Mix", [first])


def test_collaboration_cannot_bridge_two_solos():
    for rows in permutations([row(a, "Home") for a in ["Nova", "Nova & Rin", "Rin"]]):
        for group in staging.duplicate_groups(rows):
            assert not {"Nova", "Rin"} <= {r["artist"] for r in group}


def test_other_artists_do_not_hide_a_remix():
    remix = row("Nova", "Sky", "Rin Remix")
    direct = row("Rin", "Sky")
    for rows in permutations([remix, row("Third", "Sky")]):
        assert LibraryIndex(rows).find(direct) == [remix]
        assert LibraryIndex([*rows, direct]).find(direct) == [direct]


def test_failed_approval_preserves_source(tmp_path, monkeypatch):
    src = tmp_path / "demo.mp3"
    src.write_bytes(b"original")
    lib = tmp_path / "library"

    def edit(path, tags):
        from pathlib import Path

        Path(path).write_bytes(b"tagged")
        raise OSError("full")

    monkeypatch.setattr(staging, "write_tags", edit)
    with pytest.raises(OSError):
        staging.approve(
            str(src),
            staging=tmp_path,
            library=lib,
            backups=tmp_path / "bak",
            artist="Nova",
            title="Sky",
            gate=lambda p: (True, ""),
        )
    assert src.read_bytes() == b"original"
    assert not lib.exists() or not list(lib.iterdir())


@pytest.fixture
def export(monkeypatch, tmp_path):
    from api import server

    cfg = Config(library_path=str(tmp_path), rekordbox_sets=["a", "b"], rekordbox_missing=False)
    rows = [row("Nova", t) for t in ("First", "Second")]
    sets = [
        dict(id=k, title="Friday", tracklist=[r])
        for k, r in zip(cfg.rekordbox_sets, rows, strict=True)
    ]
    monkeypatch.setattr(server, "load_config", lambda: cfg)
    monkeypatch.setattr(server.dj, "library_view", lambda: rows)
    monkeypatch.setattr(server, "_rekordbox", lambda: (None, None))
    monkeypatch.setattr(server.shared, "sets", SimpleNamespace(all=lambda: sets, crates=lambda: []))
    monkeypatch.setattr(server, "_with_cues", lambda *args: 0)
    monkeypatch.setattr(server, "REKORDBOX_MISSING_DIR", tmp_path / "missing")
    monkeypatch.setattr(server, "REKORDBOX_IMPORT_PATH", tmp_path / "demo.xml")
    return server, cfg


def test_same_named_sets_export_different_tracks(export):
    server, _ = export
    server._write_rekordbox_import()
    root = ET.parse(server.REKORDBOX_IMPORT_PATH)
    tracks = {t.get("TrackID"): t.get("Name") for t in root.findall(".//COLLECTION/TRACK")}
    lists = root.findall(".//PLAYLISTS/NODE/NODE")
    assert [tracks[n.find("TRACK").get("Key")] for n in lists] == ["First", "Second"]
    assert len({n.get("Name") for n in lists}) == 2


def test_failed_xml_write_does_not_save_selection(export, monkeypatch):
    server, cfg = export
    saved = []
    monkeypatch.setattr(server, "set_rekordbox_set", lambda *args: saved.append(args))

    def fail(*args):
        raise OSError("full")

    monkeypatch.setattr(server, "build_import_xml", fail)
    with pytest.raises(OSError):
        server.rekordbox_set("b", server.RekordboxSetIn(on=False))
    assert not saved
    assert cfg.rekordbox_sets == ["a", "b"]


def test_preferences_failure_restores_previous_xml(export, monkeypatch):
    server, _ = export
    target = server.REKORDBOX_IMPORT_PATH
    target.write_bytes(b"last good export")

    def fail(*args):
        raise OSError("preferences unavailable")

    monkeypatch.setattr(server, "set_rekordbox_crate", fail)
    with pytest.raises(OSError):
        server.rekordbox_crate("old", server.RekordboxSetIn(on=False))
    assert target.read_bytes() == b"last good export"


def test_failed_publication_preserves_source_and_other_files(tmp_path, monkeypatch):
    from pathlib import Path

    src = tmp_path / "demo.mp3"
    src.write_bytes(b"original")
    lib = tmp_path / "library"
    lib.mkdir()
    other = lib / "Nova - Sky.mp3"
    other.write_bytes(b"unrelated")

    def fail(self, target):
        raise OSError("unavailable")

    monkeypatch.setattr(staging, "write_tags", lambda path, tags: Path(path).write_bytes(b"tagged"))
    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(OSError):
        staging.approve(
            str(src),
            staging=tmp_path,
            library=lib,
            backups=tmp_path / "backup",
            artist="Nova",
            title="Sky",
            gate=lambda p: (True, ""),
        )
    assert src.read_bytes() == b"original"
    assert list(lib.iterdir()) == [other]
    assert other.read_bytes() == b"unrelated"
