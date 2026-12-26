"""Shared test setup."""

from __future__ import annotations

import pytest

from api import server
from api import soulseek_routes as sk


@pytest.fixture(autouse=True)
def _route_modules_follow_server_config(monkeypatch):
    # Tests set the config on `server`; the other route modules read it through it.
    from api import sets_routes, shared, wishlist_routes

    for module in (sk, sets_routes, shared, wishlist_routes):
        monkeypatch.setattr(module, "load_config", lambda: server.load_config())


@pytest.fixture(autouse=True)
def _downloads_stay_in_the_test(monkeypatch, tmp_path):
    # Downloads started through the API are logged: never into the user's own log.
    from dj_agent.downloads import DownloadLog

    monkeypatch.setattr(sk, "download_log", DownloadLog(tmp_path / "downloads-log.json"))


@pytest.fixture(autouse=True)
def _bpm_key_estimates_stay_in_the_test(monkeypatch, tmp_path):
    # /api/library analyses files without tags: never into the user's own cache.
    from dj_agent.analysis import AnalysisCache

    monkeypatch.setattr(server, "analysis", AnalysisCache(tmp_path / "analysis.json"))


@pytest.fixture(autouse=True)
def _cue_points_stay_in_the_test(monkeypatch, tmp_path):
    # Tracks going to Rekordbox are analysed for cues: never into the user's own cache.
    from dj_agent.cues import CueCache

    monkeypatch.setattr(server, "cue_cache", CueCache(tmp_path / "cues.json"))


@pytest.fixture(autouse=True)
def _no_real_sign_in(monkeypatch, tmp_path):
    """The tester's account (and its token) never comes from the real app folder."""
    from api import server
    from dj_agent import account

    test_account = account.Account(tmp_path / "account.json", base="https://proxy.test")
    monkeypatch.setattr(account, "_current", test_account)
    monkeypatch.setattr(server, "account", test_account)
