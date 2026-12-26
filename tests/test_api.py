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


def _folders(monkeypatch, library, history=False):
    monkeypatch.setattr(
        server,
        "load_config",
        lambda: Config(library_path=str(library), history_enabled=history),
    )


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


def _all_routes(routes):
    """Every route, including those of included routers (api/soulseek_routes.py)."""
    for route in routes:
        inner = getattr(route, "original_router", None)
        yield from _all_routes(inner.routes) if inner is not None else [route]


def test_there_is_no_way_to_write_to_the_users_files():
    # The app only reads the user's music, with one exception: importing copies
    # files into the library (never moving, deleting or overwriting). Every other
    # non-GET route writes the app's own files (settings, history, caches).
    # Spotify routes write to the user's Spotify account and metadata routes to the
    # app's own metadata.json / wishlist.json / sets.json; none touch the user's files.
    writes = {
        (method, route.path)
        for route in _all_routes(server.api.routes)
        for method in getattr(route, "methods", set())
        if method not in {"GET", "HEAD"}
        and not route.path.startswith(
            ("/api/spotify/", "/api/metadata", "/api/wishlist", "/api/sets")
        )
    }
    assert (
        writes
        == {
            ("PUT", "/api/settings/folders"),
            ("PUT", "/api/settings/history"),
            ("PUT", "/api/settings/downloads"),  # preferred format, Extended Mixes first
            ("PUT", "/api/settings/rekordbox"),  # where the user's Rekordbox export is
            ("PUT", "/api/settings/rekordbox/missing"),  # sent sets keep missing tracks
            ("PUT", "/api/settings/rekordbox/cues"),  # cue points for new tracks
            # Playlists for Rekordbox to import: the app's own file (never Rekordbox's).
            ("POST", "/api/rekordbox/import"),
            ("PUT", "/api/rekordbox/sets/{set_id}"),
            ("PUT", "/api/settings/hidden-playlists"),
            ("POST", "/api/settings/onboarding"),
            ("POST", "/api/history/played"),
            ("POST", "/api/feedback/reserve"),
            ("POST", "/api/quality/scan"),
            ("POST", "/api/quality/scan/stop"),
            ("POST", "/api/import/preview"),
            ("POST", "/api/staging/approve"),  # tags + moves a download into the library
            ("POST", "/api/import/copy"),
            # Copies one reviewed file in and tags the copy (never the original).
            ("POST", "/api/import/approve"),  # copies into the library; never moves or overwrites
            ("PUT", "/api/settings/features"),
            ("PUT", "/api/soulseek/settings"),
            ("PUT", "/api/soulseek/downloads"),
            ("PUT", "/api/soulseek/share"),  # which folder the app's slskd shares
            ("PUT", "/api/soulseek/watch"),  # which wishes the app checks on Soulseek
            ("POST", "/api/soulseek/watch-track"),  # a track's wish (added if needed), watched
            ("DELETE", "/api/soulseek/settings"),  # forgets the app's own Soulseek sign-in
            ("POST", "/api/soulseek/search"),  # starts a search in the app's slskd
            ("POST", "/api/soulseek/search/{search_id}/finish"),  # stops + reads a search
            ("POST", "/api/soulseek/download"),  # slskd downloads into the app's inbox
            # Takes a download off the Downloads panel (the app's downloads.json only).
            ("DELETE", "/api/soulseek/transfers/{download_id}"),
            # Cancels a download in the app's slskd (nothing reaches the user's files).
            ("POST", "/api/soulseek/transfers/{download_id}/cancel"),
            # Finds the best file for each of a set's tracks (searches only).
            ("POST", "/api/soulseek/set-search"),
            ("PUT", "/api/soulseek/blocked"),
            ("POST", "/api/account/sign-in"),  # the app's own account.json only
            ("DELETE", "/api/account"),  # forgets the sign-in
            (
                "POST",
                "/api/report",
            ),  # sends a report (and the app's logs) to the developer  # Soulseek users whose files are left out
            ("DELETE", "/api/soulseek/set-search/{job_id}"),  # stops that
        }
    )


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


def test_a_play_in_the_library_is_recorded_in_history(tmp_path, monkeypatch):
    song = tmp_path / "Artist - Title (Dub Mix).mp3"
    song.write_bytes(b"")
    _folders(monkeypatch, tmp_path, history=True)
    plays = []
    monkeypatch.setattr(server, "record_play", lambda track: plays.append(track))

    res = _client().post("/api/history/played", json={"path": str(song)})

    assert res.status_code == 204
    assert [(t["artist"], t["title"], t["version"]) for t in plays] == [
        ("Artist", "Title", "Dub Mix")
    ]


def test_a_play_outside_the_configured_folders_is_refused(tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    lib.mkdir()
    outside = tmp_path / "elsewhere.mp3"
    outside.write_bytes(b"")
    _folders(monkeypatch, lib)
    monkeypatch.setattr(server, "record_play", lambda track: None)

    res = _client().post("/api/history/played", json={"path": str(outside)})

    assert res.status_code == 403


def test_a_play_is_not_recorded_unless_history_is_on(tmp_path, monkeypatch):
    song = tmp_path / "Artist - Title.mp3"
    song.write_bytes(b"")
    _folders(monkeypatch, tmp_path, history=False)
    plays = []
    monkeypatch.setattr(server, "record_play", lambda track: plays.append(track))

    res = _client().post("/api/history/played", json={"path": str(song)})

    assert res.status_code == 204
    assert plays == []


def test_the_history_choice_can_be_set(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "set_history", lambda on: calls.append(on))
    monkeypatch.setattr(server.dj, "settings_status", lambda: {"history_enabled": True})

    res = _client().put("/api/settings/history", json={"enabled": True})

    assert res.status_code == 200
    assert calls == [True]
    assert res.json() == {"history_enabled": True}


def test_completed_onboarding_steps_are_saved(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "complete_onboarding_steps", lambda steps: calls.append(steps))
    monkeypatch.setattr(server.dj, "settings_status", lambda: {"onboarding_completed": ["x"]})

    res = _client().post("/api/settings/onboarding", json={"completed": ["privacy"]})

    assert res.status_code == 200
    assert calls == [["privacy"]]


def test_folder_changes_reports_a_fingerprint_per_configured_folder(tmp_path, monkeypatch):
    lib, stg = tmp_path / "lib", tmp_path / "stg"
    lib.mkdir()
    stg.mkdir()
    monkeypatch.setattr(
        server, "load_config", lambda: Config(library_path=str(lib), staging_path=str(stg))
    )
    first = _client().get("/api/folders/changes").json()

    (stg / "A - New.mp3").write_bytes(b"x")
    second = _client().get("/api/folders/changes").json()

    assert first["library"] == second["library"]
    assert first["staging"] != second["staging"]


def test_folder_changes_is_null_for_folders_not_set(monkeypatch):
    monkeypatch.setattr(server, "load_config", lambda: Config())
    assert _client().get("/api/folders/changes").json() == {"library": None, "staging": None}


def test_library_rows_without_bpm_or_key_tags_get_estimates(tmp_path, monkeypatch):
    from dj_agent.analysis import AnalysisCache

    song = tmp_path / "Bicep - Glue.mp3"
    song.write_bytes(b"x")
    cache = AnalysisCache(tmp_path / "analysis.json")
    cache.analyse(str(song), estimator=lambda p: (130.0, "4A"))
    rows = [
        {"title": "Glue", "path": str(song), "bpm": 129.0, "key": None},  # tagged BPM kept
        {"title": "Atlas", "path": str(tmp_path / "Atlas.mp3"), "bpm": None, "key": None},
    ]
    monkeypatch.setattr(server.dj, "library_view", lambda: [dict(r) for r in rows])
    monkeypatch.setattr(server, "analysis", cache)
    started = []
    monkeypatch.setattr(server.analysis_scanner, "start", lambda paths, c: started.append(paths))

    body = _client().get("/api/library").json()

    glue, atlas = body["rows"]
    assert (glue["bpm"], glue["key"], glue["estimated"]) == (129.0, "4A", ["key"])
    assert atlas.get("estimated") is None
    assert started == [[str(tmp_path / "Atlas.mp3")]]  # only what isn't analysed yet


def test_itunes_link(monkeypatch):
    monkeypatch.setattr(
        server.itunes,
        "find",
        lambda a, t, v, country: {"found": False, "url": f"{a}/{t}/{v}/{country}"},
    )
    r = _client().get(
        "/api/stores/itunes",
        params={"artist": "Mau P", "title": "Neck", "version": "Extended Mix", "country": "CA"},
    )
    assert r.status_code == 200
    assert r.json() == {"found": False, "url": "Mau P/Neck/Extended Mix/CA"}
