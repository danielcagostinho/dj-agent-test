"""Reviewing files imported from another folder, one by one, like Staging:
each picked file is copied into the library under the convention's name, and
the checked details are written into the copy's tags. The original is never
touched."""

from __future__ import annotations

import hashlib

import mutagen
import numpy as np
import pytest
import soundfile as sf

from dj_agent import importer
from dj_agent.tagging import read_cover, read_full_tags


def _flac(path, title=None):
    sf.write(str(path), np.random.default_rng(0).uniform(-0.2, 0.2, 4410), 44100, format="FLAC")
    if title:
        f = mutagen.File(str(path), easy=True)
        f["title"] = title
        f.save()
    return path


def _digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def dirs(tmp_path):
    src, lib = tmp_path / "old drive", tmp_path / "library"
    src.mkdir()
    lib.mkdir()
    (lib / "Bass").mkdir()
    return src, lib


def test_approving_copies_tags_the_copy_and_leaves_the_original(dirs):
    src, lib = dirs
    original = _flac(src / "07 dabin - feel alive.flac", title="feel alive")
    before = _digest(original)

    dest = importer.approve_copy(
        str(original),
        source=src,
        library=lib,
        folder="Bass",
        artist="Illenium, Dabin",
        title="Feel Alive",
        version="Extended Mix",
        genre="Melodic Bass",
        album="ODYSSEY",
        year="2026",
        cover=b"\xff\xd8\xff fake jpeg",
    )

    assert dest == lib / "Bass" / "Illenium, Dabin - Feel Alive (Extended Mix).flac"
    tags = read_full_tags(str(dest))
    assert (tags["artist"], tags["title"], tags["genre"]) == (
        "Illenium, Dabin",
        "Feel Alive (Extended Mix)",
        "Melodic Bass",
    )
    assert read_cover(str(dest))[0] == b"\xff\xd8\xff fake jpeg"
    # The original: still there, byte for byte, tags and all.
    assert _digest(original) == before
    assert read_full_tags(str(original))["title"] == "feel alive"


def test_a_taken_name_gets_a_number_never_overwrites(dirs):
    src, lib = dirs
    (lib / "Bicep - Glue.flac").write_bytes(b"mine")
    dest = importer.approve_copy(
        str(_flac(src / "glue.flac")), source=src, library=lib, artist="Bicep", title="Glue"
    )
    assert dest.name == "Bicep - Glue (2).flac"
    assert (lib / "Bicep - Glue.flac").read_bytes() == b"mine"


def test_only_files_from_the_folder_and_only_into_the_library(dirs, tmp_path):
    src, lib = dirs
    elsewhere = _flac(tmp_path / "elsewhere.flac")
    inside = _flac(src / "x.flac")
    with pytest.raises(ValueError):
        importer.approve_copy(str(elsewhere), source=src, library=lib, artist="A", title="B")
    with pytest.raises(ValueError):
        importer.approve_copy(
            str(inside), source=src, library=lib, folder="../out", artist="A", title="B"
        )
    with pytest.raises(ValueError):
        importer.approve_copy(str(inside), source=src, library=lib, artist=" ", title="B")
    assert list(lib.rglob("*.flac")) == []


def test_a_copy_that_cant_be_tagged_isnt_left_behind(dirs, monkeypatch):
    src, lib = dirs
    original = _flac(src / "x.flac")

    def broken(path, writes):
        raise OSError("disk said no")

    monkeypatch.setattr(importer, "write_tags", broken)
    with pytest.raises(OSError):
        importer.approve_copy(str(original), source=src, library=lib, artist="A", title="B")
    assert list(lib.rglob("*.flac")) == []
    assert original.exists()


def test_the_api_suggests_then_approves_with_the_deezer_details(monkeypatch, dirs, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config
    from dj_agent.metadata import MetadataStore

    src, lib = dirs
    original = _flac(src / "03 bicep - glue [free dl].flac")
    store = MetadataStore(tmp_path / "metadata.json")
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    monkeypatch.setattr(server, "metadata_store", store)
    monkeypatch.setattr(server.covers, "get", lambda url: b"\xff\xd8 art")
    client = TestClient(server.api, base_url="http://127.0.0.1")

    # Only for the folder being imported from.
    assert client.get("/api/import/suggestion", params={"path": str(original)}).status_code == 403
    client.post("/api/import/preview", json={"source": str(src)})
    got = client.get("/api/import/suggestion", params={"path": str(original)}).json()
    assert (got["artist"], got["title"]) == ("bicep", "glue")

    match = {
        "uri": "deezer:track:1",
        "artist": "Bicep",
        "title": "Glue",
        "version": "",
        "album": "Glue",
        "image": "https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg",
    }
    res = client.post(
        "/api/import/approve",
        json={
            "path": str(original),
            "artist": "Bicep",
            "title": "Glue",
            "genre": "Electro",
            "album": "Glue",
            "year": "2017",
            "match": match,
            "folder": "Bass",
        },
    )

    assert res.status_code == 200, res.text
    dest = lib / "Bass" / "Bicep - Glue.flac"
    assert res.json() == {"to": str(dest), "name": dest.name}
    assert read_cover(str(dest))[0] == b"\xff\xd8 art"
    assert original.exists()
    entry = store.all()["Bass/Bicep - Glue.flac"]
    assert entry["status"] == "confirmed" and entry["spotify"]["uri"] == "deezer:track:1"
