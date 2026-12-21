"""Tests for importing songs from another folder into the library
(dj_agent.importer): a preview first (what each file is, its tidy name, and
whether the library already has that cut), then a copy. Originals are never
touched, and nothing in the library is overwritten."""

from __future__ import annotations

import pytest

from dj_agent.importer import copy_into_library, preview, tidy_name


def _folders(tmp_path):
    src, lib = tmp_path / "downloads", tmp_path / "lib"
    (src / "sub").mkdir(parents=True)
    (lib / "House").mkdir(parents=True)
    (src / "Bicep - Glue.mp3").write_bytes(b"new")
    (src / "sub" / "01 four tet baby (extended mix).flac").write_bytes(b"x" * 10)
    (src / "cover.jpg").write_bytes(b"img")
    (lib / "House" / "Bicep - Glue (Original Mix).mp3").write_bytes(b"old")
    return src, lib


def test_tidy_names_follow_the_library_convention():
    assert tidy_name("Bicep", "Glue", "", ".mp3") == "Bicep - Glue.mp3"
    assert (
        tidy_name("Four Tet", "Baby", "Extended Mix", ".FLAC")
        == "Four Tet - Baby (Extended Mix).flac"
    )
    assert tidy_name("A/B", "C: D?", "", ".mp3") == "A-B - C- D.mp3"  # no path or bad characters


def test_the_preview_lists_audio_files_and_what_the_library_already_has(tmp_path):
    src, lib = _folders(tmp_path)

    items = preview(src, lib)

    assert [i["file"] for i in items] == [
        "Bicep - Glue.mp3",
        "01 four tet baby (extended mix).flac",
    ]
    glue = items[0]
    assert (glue["artist"], glue["title"]) == ("Bicep", "Glue")
    assert [d["path"] for d in glue["in_library"]] == [
        str(lib / "House" / "Bicep - Glue (Original Mix).mp3")
    ]
    assert items[1]["in_library"] == []


def test_copying_puts_files_in_the_chosen_folder_and_leaves_originals(tmp_path):
    src, lib = _folders(tmp_path)
    (lib / "House" / "Bicep - Glue.mp3").write_bytes(b"mine")  # the name is taken
    picks = [{"path": str(src / "Bicep - Glue.mp3"), "rename": None}]

    out = copy_into_library(picks, source=src, library=lib, folder="House")

    assert (src / "Bicep - Glue.mp3").exists()  # the original stays
    # A file of that name is there already: the copy never overwrites it.
    assert out == [
        {"from": str(src / "Bicep - Glue.mp3"), "to": str(lib / "House" / "Bicep - Glue (2).mp3")}
    ]
    assert (lib / "House" / "Bicep - Glue (2).mp3").read_bytes() == b"new"
    assert (lib / "House" / "Bicep - Glue.mp3").read_bytes() == b"mine"  # untouched


def test_a_copy_can_be_renamed_to_the_convention(tmp_path):
    src, lib = _folders(tmp_path)
    f = src / "sub" / "01 four tet baby (extended mix).flac"

    out = copy_into_library(
        [{"path": str(f), "rename": "Four Tet - Baby (Extended Mix).flac"}],
        source=src,
        library=lib,
        folder="",
    )

    assert out[0]["to"] == str(lib / "Four Tet - Baby (Extended Mix).flac")


def test_nothing_is_copied_outside_the_library_or_from_outside_the_source(tmp_path):
    src, lib = _folders(tmp_path)
    good = {"path": str(src / "Bicep - Glue.mp3"), "rename": None}

    with pytest.raises(ValueError):
        copy_into_library([good], source=src, library=lib, folder="../escape")
    with pytest.raises(ValueError):
        copy_into_library(
            [{"path": "/etc/hosts", "rename": None}], source=src, library=lib, folder=""
        )
    with pytest.raises(ValueError):
        copy_into_library([{**good, "rename": "../../x.mp3"}], source=src, library=lib, folder="")
    with pytest.raises(ValueError):
        copy_into_library([{**good, "rename": "x.exe"}], source=src, library=lib, folder="")


def test_the_api_previews_then_copies(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config

    src, lib = _folders(tmp_path)
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    client = TestClient(server.api, base_url="http://127.0.0.1")

    pre = client.post("/api/import/preview", json={"source": str(src)}).json()
    assert len(pre["items"]) == 2
    assert pre["folders"] == ["", "House"]
    # Files in the chosen folder can be quality-checked (to compare).
    assert server._within_configured_folders(str(src / "Bicep - Glue.mp3"))

    res = client.post(
        "/api/import/copy",
        json={
            "items": [{"path": str(src / "Bicep - Glue.mp3"), "rename": None}],
            "folder": "House",
        },
    )
    assert res.json()["copied"][0]["to"].endswith("House/Bicep - Glue.mp3")

    bad = client.post("/api/import/copy", json={"items": [{"path": "/etc/hosts"}], "folder": ""})
    assert bad.status_code == 400
    assert client.post("/api/import/preview", json={"source": "/nope"}).status_code == 400


def test_a_track_the_library_has_under_other_credits_is_flagged(tmp_path):
    src, lib = tmp_path / "in", tmp_path / "lib"
    src.mkdir()
    lib.mkdir()
    (lib / "Illenium, Dabin - Feel Alive.flac").write_bytes(b"x")
    (src / "13 ILLENIUM, Bastille & Dabin - Feel Alive.flac").write_bytes(b"y")

    item = preview(src, lib)[0]

    assert [d["file"] for d in item["in_library"]] == ["Illenium, Dabin - Feel Alive.flac"]


def test_a_leading_track_number_is_dropped_when_its_clearly_one(tmp_path):
    src, lib = tmp_path / "in", tmp_path / "lib"
    src.mkdir()
    lib.mkdir()
    (lib / "Illenium - Good Things Fall Apart.flac").write_bytes(b"x")
    for name in (
        "13 ILLENIUM, Bastille & Dabin - Feel Alive.flac",  # ILLENIUM is known
        "07 Bicep - Glue.mp3",  # zero-padded
        "3. Four Tet - Baby.mp3",  # "3."
        "50 Cent - In Da Club.mp3",  # "Cent" isn't known: a real artist name
    ):
        (src / name).write_bytes(b"y")

    read = {i["file"]: (i["artist"], i["tidy_name"]) for i in preview(src, lib)}

    assert read["13 ILLENIUM, Bastille & Dabin - Feel Alive.flac"] == (
        "ILLENIUM, Bastille & Dabin",
        "ILLENIUM, Bastille & Dabin - Feel Alive.flac",
    )
    assert read["07 Bicep - Glue.mp3"][0] == "Bicep"
    assert read["3. Four Tet - Baby.mp3"][0] == "Four Tet"
    assert read["50 Cent - In Da Club.mp3"][0] == "50 Cent"


def test_a_copy_with_spotify_details_saves_them_as_its_metadata(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server
    from dj_agent.config import Config
    from dj_agent.metadata import MetadataStore

    src, lib = _folders(tmp_path)
    store = MetadataStore(tmp_path / "metadata.json")
    monkeypatch.setattr(server, "metadata_store", store)
    monkeypatch.setattr(server, "load_config", lambda: Config(library_path=str(lib)))
    client = TestClient(server.api, base_url="http://127.0.0.1")
    client.post("/api/import/preview", json={"source": str(src)})
    spotify = {
        "uri": "spotify:track:glue",
        "artist": "Bicep",
        "artists": ["Bicep"],
        "title": "Glue",
        "version": "",
        "album": "Bicep",
        "release_date": "2017-09-01",
    }

    client.post(
        "/api/import/copy",
        json={
            "items": [
                {
                    "path": str(src / "Bicep - Glue.mp3"),
                    "rename": "Bicep - Glue.mp3",
                    "spotify": spotify,
                }
            ],
            "folder": "",
        },
    )

    entry = store.all()["Bicep - Glue.mp3"]
    assert entry["status"] == "confirmed"
    assert entry["spotify"]["album"] == "Bicep"
    assert (entry["artist"], entry["title"]) == ("Bicep", "Glue")


def test_a_number_before_artist_dash_title_is_not_the_artist():
    from dj_agent.importer import _drop_track_number

    # "130 - Stromae - Alors On Danse - Pajane Remix": a number (BPM or
    # track), then the artist and title.
    assert (
        _drop_track_number("130 - Stromae - Alors On Danse - Pajane Remix", set())
        == "Stromae - Alors On Danse - Pajane Remix"
    )
    # A number that's the artist stays.
    assert _drop_track_number("2 Unlimited - No Limit", set()) == "2 Unlimited - No Limit"
    assert _drop_track_number("808 - Title", set()) == "808 - Title"
