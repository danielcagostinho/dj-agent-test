"""The tester's account: signed in once, kept on disk, sent with proxy calls;
and problem reports with the app's logs."""

from __future__ import annotations

import os
import sys
import urllib.error

import pytest

from dj_agent.account import Account, BadLogin, collect_logs


class Http:
    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    def __call__(self, method, url, headers, body):
        self.calls.append((method, url, headers, body))
        status, payload = self.answers[url.rsplit("/", 1)[-1]]
        if status >= 400:
            raise urllib.error.HTTPError(url, status, "x", {}, None)
        return payload


BASE = "https://proxy.example"


def test_signing_in_once_is_kept_for_every_launch(tmp_path):
    http = Http({"login": (200, {"username": "alex", "token": "tok"})})
    a = Account(tmp_path / "account.json", base=BASE, http=http, version="0.8.0")
    assert a.status() == {"username": None, "signed_in": False, "expired": False}

    assert a.sign_in(" Alex ", "pw") == "alex"
    method, url, headers, body = http.calls[0]
    assert (method, url) == ("POST", f"{BASE}/auth/login")
    assert body == {"username": "alex", "password": "pw"}
    assert headers["X-DJ-Agent-Client"] == f"dj-agent-test/0.8.0 ({sys.platform})"

    # The next launch: no sign-in needed.
    again = Account(tmp_path / "account.json", base=BASE, http=http, version="0.8.0")
    assert again.status() == {"username": "alex", "signed_in": True, "expired": False}
    assert again.headers()["Authorization"] == "Bearer tok"
    if os.name != "nt":
        assert oct((tmp_path / "account.json").stat().st_mode & 0o777) == "0o600"
    # The password itself is never kept.
    assert "pw" not in (tmp_path / "account.json").read_text()


def test_a_wrong_password_says_so(tmp_path):
    a = Account(tmp_path / "a.json", base=BASE, http=Http({"login": (401, {})}))
    with pytest.raises(BadLogin):
        a.sign_in("alex", "nope")
    assert a.status()["signed_in"] is False


def test_a_refused_token_asks_to_sign_in_again(tmp_path):
    http = Http({"login": (200, {"username": "alex", "token": "tok"})})
    a = Account(tmp_path / "a.json", base=BASE, http=http)
    a.sign_in("alex", "pw")
    a.rejected()  # the proxy said the sign-in is no good (reset or disabled)
    assert a.status() == {"username": "alex", "signed_in": False, "expired": True}
    assert "Authorization" not in a.headers()
    a.sign_out()
    assert a.status() == {"username": None, "signed_in": False, "expired": False}


def test_signed_out_requests_still_name_the_app(tmp_path):
    a = Account(tmp_path / "a.json", base=BASE, http=Http({}), version="0.8.0")
    h = a.headers()
    assert h["User-Agent"].startswith("dj-agent-test/0.8.0")
    assert "Authorization" not in h


def test_a_report_goes_to_the_proxy_with_the_token(tmp_path):
    http = Http({"login": (200, {"username": "alex", "token": "tok"}), "report": (200, {"id": 7})})
    a = Account(tmp_path / "a.json", base=BASE, http=http)
    a.sign_in("alex", "pw")
    assert a.send_report("soulseek", "won't start", "the logs") == 7
    _method, url, headers, body = http.calls[-1]
    assert url == f"{BASE}/report" and headers["Authorization"] == "Bearer tok"
    assert body == {"problem": "soulseek", "note": "won't start", "logs": "the logs"}


def test_logs_are_the_ends_of_the_apps_log_files(tmp_path):
    (tmp_path / "logs").mkdir()
    (tmp_path / "logs" / "sidecar.log").write_text("old\n" + "a" * 50 + "\nnewest line\n")
    (tmp_path / "slskd").mkdir()
    (tmp_path / "slskd" / "slskd.log").write_text("[10:00 FTL] port in use\n")
    text = collect_logs(tmp_path, limit=30, extra={"Platform": "win32"})
    assert "Platform: win32" in text
    assert "newest line" in text and "old" not in text  # each log's end
    assert "port in use" in text
    assert "== sidecar.log" in text and "== slskd.log" in text


def test_the_api_signs_in_and_reports(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    from api import server

    http = Http({"login": (200, {"username": "alex", "token": "tok"}), "report": (200, {"id": 3})})
    acct = Account(tmp_path / "a.json", base=BASE, http=http)
    monkeypatch.setattr(server, "account", acct)
    monkeypatch.setattr(server, "LOGS_DIR", tmp_path)
    client = TestClient(server.api, base_url="http://127.0.0.1")

    assert client.get("/api/account").json()["signed_in"] is False
    res = client.post("/api/account/sign-in", json={"username": "alex", "password": "pw"})
    assert res.status_code == 200 and res.json()["username"] == "alex"

    sent = client.post("/api/report", json={"problem": "p", "note": "n", "logs": True})
    assert sent.status_code == 200 and sent.json() == {"id": 3}
    assert "App: dj-agent-test" in http.calls[-1][3]["logs"]

    assert client.delete("/api/account").status_code == 200
    assert client.post("/api/report", json={"problem": "p", "note": "n"}).status_code == 401

    http.answers["login"] = (401, {})
    bad = client.post("/api/account/sign-in", json={"username": "alex", "password": "x"})
    assert bad.status_code == 401


def _signed_in(tmp_path):
    from dj_agent import account

    http = Http({"login": (200, {"username": "alex", "token": "tok"})})
    a = Account(tmp_path / "signed.json", base=BASE, http=http)
    a.sign_in("alex", "pw")
    account._current = a  # the conftest restores the test account after
    return a


def test_proxy_searches_carry_the_sign_in(tmp_path):
    from dj_agent.spotify import SpotifyClient
    from tests.test_spotify import FakeHttp, _track

    _signed_in(tmp_path)
    http = FakeHttp()
    http.on("GET", "/v1/search", body={"tracks": {"items": [_track(1)]}})
    SpotifyClient(None, http=http, api_base="https://proxy.example/v1").search_tracks("bicep")
    assert http.calls[0]["headers"]["Authorization"] == "Bearer tok"


def test_a_refused_sign_in_on_a_search_asks_to_sign_in_again(tmp_path):
    from dj_agent.spotify import SpotifyClient, SpotifyError
    from tests.test_spotify import FakeHttp

    a = _signed_in(tmp_path)
    http = FakeHttp()
    http.on(
        "GET",
        "/v1/search",
        status=401,
        body={"error": {"status": 401, "reason": "LOGIN", "message": "sign in again"}},
    )
    with pytest.raises(SpotifyError) as err:
        SpotifyClient(None, http=http, api_base="https://proxy.example/v1").search_tracks("x")
    assert "Sign in" in str(err.value)
    assert a.status()["expired"] is True


def test_youtube_lookups_carry_the_sign_in(tmp_path, monkeypatch):
    import io

    from dj_agent import sets

    _signed_in(tmp_path)
    seen = {}

    class Res(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

    def urlopen(req, timeout=10):
        seen.update(dict(req.header_items()))
        return Res(b'{"items": []}')

    monkeypatch.setattr(sets.urllib.request, "urlopen", urlopen)
    sets._proxy_json("https://proxy.example/yt/search?q=x")
    assert seen["Authorization"] == "Bearer tok"


def test_a_refused_sign_in_on_youtube_asks_to_sign_in_again(tmp_path, monkeypatch):
    from dj_agent import sets

    a = _signed_in(tmp_path)

    def urlopen(req, timeout=10):
        raise urllib.error.HTTPError(req.full_url, 401, "x", {}, None)

    monkeypatch.setattr(sets.urllib.request, "urlopen", urlopen)
    with pytest.raises(sets.SignInNeeded):
        sets._proxy_json("https://proxy.example/yt/video/abcdefghijk")
    assert a.status()["expired"] is True
