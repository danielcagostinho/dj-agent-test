"""Shared test setup."""

from __future__ import annotations

import pytest

from api import server
from api import soulseek_routes as sk


@pytest.fixture(autouse=True)
def _soulseek_routes_follow_server_config(monkeypatch):
    # Tests set the config on `server`; the Soulseek routes read it through it.
    monkeypatch.setattr(sk, "load_config", lambda: server.load_config())
