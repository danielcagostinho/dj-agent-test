"""Tests for noticing a newer release (dj_agent.updates)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server
from dj_agent.updates import UpdateChecker, is_newer


def test_versions_compare_as_numbers():
    assert is_newer("0.10.0", "0.9.3")
    assert is_newer("1.0.0", "0.99.99")
    assert not is_newer("0.5.0", "0.5.0")
    assert not is_newer("0.4.9", "0.5.0")
    assert not is_newer("garbage", "0.5.0")


def test_the_latest_release_is_read_from_github_and_cached():
    calls = []
    clock = {"t": 0.0}

    def http(url):
        calls.append(url)
        return {
            "tag_name": "desktop-v0.6.0",
            "html_url": "https://github.com/danielcagostinho/dj-agent-releases/releases/tag/desktop-v0.6.0",
        }

    checker = UpdateChecker(http=http, clock=lambda: clock["t"])
    first = checker.latest()
    clock["t"] += 14 * 60
    checker.latest()  # still cached
    clock["t"] += 2 * 60
    checker.latest()

    assert first == {
        "version": "0.6.0",
        "url": "https://github.com/danielcagostinho/dj-agent-releases/releases/latest",
    }
    assert len(calls) == 2  # cached for 15 minutes
    assert calls[0].endswith("/repos/danielcagostinho/dj-agent-releases/releases/latest")


def test_no_answer_is_not_an_error():
    def offline(url):
        raise OSError("offline")

    assert UpdateChecker(http=offline).latest() is None


def test_the_api_says_whether_a_newer_version_exists(monkeypatch):
    class Fake:
        def latest(self):
            return {"version": "0.6.0", "url": "https://example/releases/latest"}

    monkeypatch.setattr(server, "update_checker", Fake())
    client = TestClient(server.api, base_url="http://127.0.0.1")

    newer = client.get("/api/update", params={"current": "0.5.0"}).json()
    same = client.get("/api/update", params={"current": "0.6.0"}).json()

    assert newer == {
        "available": True,
        "version": "0.6.0",
        "url": "https://example/releases/latest",
    }
    assert same["available"] is False
