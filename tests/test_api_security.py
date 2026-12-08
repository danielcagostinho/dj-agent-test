"""Hardening of the local HTTP sidecar against other software on the machine and
web pages in the user's browser (see the security audit, 2026-12-07):

- Host allowlist: a DNS-rebinding page reaches 127.0.0.1 under its own hostname;
  rejecting any Host but 127.0.0.1/localhost shuts that door.
- Launch token: Electron generates a secret per launch and hands it to both the
  sidecar (env) and its own window (preload). Every request must carry it — as a
  header, or a `token` query param for <audio>/<img> URLs that can't set headers.
- No interactive API docs: they'd map the API for anyone who reaches it.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api import server

TOKEN = "launch-secret"


def _client(host: str = "127.0.0.1") -> TestClient:
    return TestClient(server.api, base_url=f"http://{host}")


@pytest.fixture
def token(monkeypatch):
    monkeypatch.setenv(server.TOKEN_ENV, TOKEN)


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "127.0.0.1:8765", "localhost:8766"])
def test_loopback_hosts_are_accepted(host):
    assert _client(host).get("/api/health").status_code == 200


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8765", "192.168.1.5:8765"])
def test_other_hosts_are_rejected(host):
    # What a DNS-rebinding page looks like: our port, someone else's hostname.
    assert _client(host).get("/api/health").status_code == 400


def test_requests_without_the_token_are_refused(token):
    assert _client().get("/api/health").status_code == 401


def test_wrong_token_is_refused(token):
    res = _client().get("/api/health", headers={server.TOKEN_HEADER: "guess"})
    assert res.status_code == 401


def test_token_header_is_accepted(token):
    res = _client().get("/api/health", headers={server.TOKEN_HEADER: TOKEN})
    assert res.status_code == 200


def test_token_query_param_is_accepted_for_media_urls(token):
    # <audio src> / <img src> can't send headers.
    assert _client().get(f"/api/health?token={TOKEN}").status_code == 200


def test_cors_preflight_is_not_blocked_by_the_token(token):
    # Browsers send preflights without custom headers; CORS answers them.
    res = _client().options(
        "/api/settings/folders",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": f"content-type,{server.TOKEN_HEADER}",
        },
    )
    assert res.status_code == 200


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_docs_are_not_served(path):
    assert _client().get(path).status_code == 404
