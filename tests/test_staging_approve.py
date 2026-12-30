"""Tests for approving a staging download (dj_agent.staging): the old app's
flow. Edited details are written into the file's tags (cover too), it's renamed
to the convention, quality-checked, then moved into the library. A backup is
kept first; a file that fails the quality check stays in staging."""

from __future__ import annotations

import mutagen
import numpy as np
import pytest
import soundfile as sf

from dj_agent import staging
from dj_agent.tagging import read_cover, read_full_tags


def _flac(path, title=None):
    sf.write(str(path), np.random.default_rng(0).uniform(-0.2, 0.2, 4410), 44100, format="FLAC")
    if title:
        f = mutagen.File(str(path), easy=True)
        f["title"] = title
        f.save()
    return path


@pytest.fixture
def dirs(tmp_path):
    s, lib, bak = tmp_path / "staging", tmp_path / "library", tmp_path / "backups"
    s.mkdir()
    lib.mkdir()
    return s, lib, bak


def test_approving_tags_renames_and_moves_the_file_into_the_library(dirs):
    s, lib, bak = dirs
    src = _flac(s / "13 dabin feel alive [free dl].flac")

    dest = staging.approve(
        str(src),
        staging=s,
        library=lib,
        backups=bak,
        artist="Illenium, Dabin",
        title="Feel Alive",
        version="Extended Mix",
        genre="Melodic Bass",
        album="ODYSSEY",
        year="2026",
        cover=b"\xff\xd8\xff fake jpeg",
        gate=lambda p: (True, ""),
    )

    assert dest.parent == lib
    assert dest.name == "Illenium, Dabin - Feel Alive (Extended Mix).flac"
    assert not src.exists()  # moved, not copied
    tags = read_full_tags(str(dest))
    assert tags["artist"] == "Illenium, Dabin"
    assert tags["title"] == "Feel Alive (Extended Mix)"
    assert tags["genre"] == "Melodic Bass"
    audio = mutagen.File(str(dest), easy=True)
    assert audio["album"] == ["ODYSSEY"] and audio["date"] == ["2026"]
    assert read_cover(str(dest))[0] == b"\xff\xd8\xff fake jpeg"
    assert [p.name for p in bak.iterdir()] == [
        "13 dabin feel alive [free dl].flac"
    ]  # untouched copy


def test_a_file_that_fails_the_quality_check_stays_in_staging_untouched(dirs):
    s, lib, bak = dirs
    src = _flac(s / "x.flac", title="orig")

    with pytest.raises(staging.Rejected, match="lossy source"):
        staging.approve(
            str(src),
            staging=s,
            library=lib,
            backups=bak,
            artist="A",
            title="B",
            gate=lambda p: (False, "lossy source (cutoff 16 kHz)"),
        )

    assert src.exists()
    assert read_full_tags(str(src))["title"] == "orig"
    assert list(lib.iterdir()) == []


def test_a_taken_name_in_the_library_is_never_overwritten(dirs):
    s, lib, bak = dirs
    (lib / "A - B.flac").write_bytes(b"mine")
    src = _flac(s / "x.flac")

    dest = staging.approve(
        str(src),
        staging=s,
        library=lib,
        backups=bak,
        artist="A",
        title="B",
        gate=lambda p: (True, ""),
    )

    assert dest.name == "A - B (2).flac"
    assert (lib / "A - B.flac").read_bytes() == b"mine"


def test_only_files_in_staging_can_be_approved(dirs, tmp_path):
    s, lib, bak = dirs
    outside = _flac(tmp_path / "elsewhere.flac")
    with pytest.raises(ValueError):
        staging.approve(
            str(outside),
            staging=s,
            library=lib,
            backups=bak,
            artist="A",
            title="B",
            gate=lambda p: (True, ""),
        )


def test_the_suggestion_comes_from_the_tags_else_the_name_cleaned(dirs):
    s, _, _ = dirs
    tagged = _flac(s / "whatever.flac")
    f = mutagen.File(str(tagged), easy=True)
    f["artist"], f["title"], f["genre"] = "Bicep", "Glue (Extended Mix)", "Electronica"
    f.save()
    assert staging.suggestion(str(tagged)) == {
        "artist": "Bicep",
        "title": "Glue",
        "version": "Extended Mix",
        "genre": "Electronica",
    }

    named = _flac(s / "07 Four Tet - Baby [FREE DOWNLOAD].flac")
    assert staging.suggestion(str(named)) == {
        "artist": "Four Tet",
        "title": "Baby",
        "version": "",
        "genre": "",
    }


def test_the_api_approves_with_the_deezer_details_and_saves_them(monkeypatch, dirs, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config
    from dj_agent.metadata import MetadataStore

    s, lib, bak = dirs
    src = _flac(s / "x.flac")
    store = MetadataStore(tmp_path / "metadata.json")
    monkeypatch.setattr(
        server, "load_config", lambda: Config(library_path=str(lib), staging_path=str(s))
    )
    monkeypatch.setattr(server, "metadata_store", store)
    monkeypatch.setattr(server, "staging_backups", bak)
    monkeypatch.setattr(server, "_quality_gate", lambda p: (True, ""))
    monkeypatch.setattr(server.covers, "get", lambda url: b"\xff\xd8 art")
    client = TestClient(server.api, base_url="http://127.0.0.1")
    match = {
        "uri": "deezer:track:1",
        "artist": "Bicep",
        "title": "Glue",
        "version": "",
        "album": "Glue",
        "image": "https://cdn-images.dzcdn.net/images/cover/81a6151bb6969e916aeac546c61cdf49/500x500-000000-80-0-0.jpg",
    }

    res = client.post(
        "/api/staging/approve",
        json={
            "path": str(src),
            "artist": "Bicep",
            "title": "Glue",
            "version": "",
            "genre": "Electro",
            "album": "Glue",
            "year": "2017",
            "match": match,
        },
    )

    assert res.status_code == 200, res.text
    assert res.json()["to"] == str(lib / "Bicep - Glue.flac")
    assert read_cover(str(lib / "Bicep - Glue.flac"))[0] == b"\xff\xd8 art"
    entry = store.all()["Bicep - Glue.flac"]
    assert entry["status"] == "confirmed" and entry["spotify"]["uri"] == "deezer:track:1"


def test_the_api_says_why_a_file_was_turned_down(monkeypatch, dirs):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    s, lib, bak = dirs
    src = _flac(s / "x.flac")
    monkeypatch.setattr(
        server, "load_config", lambda: Config(library_path=str(lib), staging_path=str(s))
    )
    monkeypatch.setattr(server, "staging_backups", bak)
    monkeypatch.setattr(server, "_quality_gate", lambda p: (False, "low quality (cutoff 16 kHz)"))
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.post("/api/staging/approve", json={"path": str(src), "artist": "A", "title": "B"})

    assert res.status_code == 422
    assert "low quality" in res.json()["detail"]
    assert src.exists()


def test_downloads_of_the_same_song_are_grouped_best_first():
    rows = [
        {
            "path": "/s/a.mp3",
            "format": "mp3",
            "size_mb": 9.0,
            "artist": "Bicep",
            "title": "Glue",
            "version": "",
        },
        {
            "path": "/s/b.flac",
            "format": "flac",
            "size_mb": 30.0,
            "artist": "BICEP",
            "title": "glue",
            "version": "",
        },
        {
            "path": "/s/c.flac",
            "format": "flac",
            "size_mb": 40.0,
            "artist": "Bicep",
            "title": "Glue",
            "version": "Four Tet Remix",
        },
        {
            "path": "/s/d.wav",
            "format": "wav",
            "size_mb": 60.0,
            "artist": "Illenium, Dabin",
            "title": "Feel Alive",
            "version": "",
        },
        {
            "path": "/s/e.flac",
            "format": "flac",
            "size_mb": 35.0,
            "artist": "13 ILLENIUM",
            "title": "Feel Alive",
            "version": "",
        },
        {
            "path": "/s/f.flac",
            "format": "flac",
            "size_mb": 99.0,
            "artist": "Someone Else",
            "title": "Feel Alive",
            "version": "",
        },
    ]
    quality = {"/s/d.wav": {"suspect": True}}  # fake lossless: never the pick

    groups = staging.duplicate_groups(rows, quality)

    as_paths = sorted([[f["path"] for f in g] for g in groups])
    assert as_paths == [["/s/b.flac", "/s/a.mp3"], ["/s/e.flac", "/s/d.wav"]]


def test_the_staging_list_groups_copies_and_flags_ones_in_the_library(monkeypatch, dirs):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    s, lib, _ = dirs
    a = _flac(s / "Bicep - Glue.flac")
    b = s / "Bicep - Glue.mp3"
    b.write_bytes(b"x")
    c = _flac(s / "Four Tet - Baby.flac")
    (lib / "Four Tet - Baby.flac").write_bytes(b"x")
    monkeypatch.setattr(
        server, "load_config", lambda: Config(library_path=str(lib), staging_path=str(s))
    )
    monkeypatch.setattr(
        server.dj,
        "staging_view",
        lambda: {
            "rows": [
                {"name": p.name, "path": str(p), "format": p.suffix[1:], "size_mb": 1.0}
                for p in (a, b, c)
            ]
        },
    )
    monkeypatch.setattr(server.quality_cache, "known", lambda paths: {})

    rows = {
        r["name"]: r
        for r in TestClient(server.api, base_url="http://127.0.0.1")
        .get("/api/staging")
        .json()["rows"]
    }

    assert (
        rows["Bicep - Glue.flac"]["dup_group"] == rows["Bicep - Glue.mp3"]["dup_group"] is not None
    )
    assert rows["Bicep - Glue.flac"]["dup_best"] is True
    assert rows["Bicep - Glue.mp3"]["dup_best"] is False
    assert rows["Four Tet - Baby.flac"]["dup_group"] is None
    assert rows["Four Tet - Baby.flac"]["in_library"] is True
    assert rows["Bicep - Glue.flac"]["in_library"] is False


def test_a_remixer_tagged_as_the_artist_still_groups_with_the_original_artist():
    rows = [
        {
            "path": "/s/a.mp3",
            "format": "mp3",
            "size_mb": 5,
            "artist": "John Summit & Julia Wolf",
            "title": "WITH ME",
            "version": "Crankdat Remix",
        },
        {
            "path": "/s/b.flac",
            "format": "flac",
            "size_mb": 30,
            "artist": "Crankdat",
            "title": "WITH ME",
            "version": "Crankdat Remix",
        },
    ]
    assert [[f["path"] for f in g] for g in staging.duplicate_groups(rows)] == [
        ["/s/b.flac", "/s/a.mp3"]
    ]


def test_a_files_name_counts_as_well_as_its_tags():
    rows = [
        {
            "path": "/s/a.mp3",
            "format": "mp3",
            "size_mb": 5,
            "artist": "Someone",
            "name_artist": "Four Tet",
            "title": "Baby",
            "version": "",
        },
        {
            "path": "/s/b.flac",
            "format": "flac",
            "size_mb": 30,
            "artist": "Four Tet",
            "title": "Baby",
            "version": "",
        },
    ]
    assert len(staging.duplicate_groups(rows)) == 1


def test_suggestions_for_names_peers_give_files(dirs):
    s, _, _ = dirs
    for name, want in [
        (
            "130 - Stromae - Alors On Danse - Pajane Remix",
            ("Stromae", "Alors On Danse", "Pajane Remix"),
        ),
        (
            "Veng, Pandem¡C, Vengdemix - Ydkwytb (Original Mix) 131",
            ("Veng, Pandem¡C, Vengdemix", "Ydkwytb", "Original Mix"),
        ),
        (
            "Mishell, NEVOS - All The Ladies (Extended) - 8A - 126",
            ("Mishell, NEVOS", "All The Ladies", "Extended"),
        ),
    ]:
        got = staging.suggestion(str(_flac(s / f"{name}.flac")))
        assert (got["artist"], got["title"], got["version"]) == want, name


def _tagged(path, artist, title, bpm):
    _flac(path)
    f = mutagen.File(str(path), easy=True)
    f["artist"], f["title"], f["bpm"] = artist, title, bpm
    f.save()
    return path


def test_a_sharers_bpm_on_the_end_of_a_title_is_taken_off(dirs):
    """Soulseek files like "Diamonds 134 (Extended Mix)" tagged BPM 134."""
    s, _, _ = dirs
    cases = [
        ("Diamonds 134 (Extended Mix)", "134", "Diamonds", "Extended Mix"),
        ("125 130 (Extended Mix)", "130", "125", "Extended Mix"),
        ("Too Much 128", "128", "Too Much", ""),
        # A number that's the title, or isn't its BPM, stays.
        ("365 (Original Mix)", "127", "365", "Original Mix"),
        ("Room 101", "126", "Room 101", ""),
    ]
    for n, (title, bpm, want, version) in enumerate(cases):
        got = staging.suggestion(str(_tagged(s / f"{n}.flac", "A", title, bpm)))
        assert (got["title"], got["version"]) == (want, version), title
