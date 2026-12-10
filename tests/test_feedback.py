"""Tests for the feedback throttle (dj_agent.feedback): how often testers can
send the developer a report from inside the app."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api import server
from dj_agent.feedback import FeedbackThrottle

T0 = 1_700_000_000.0
DAY = 86_400


def _t(tmp_path):
    return FeedbackThrottle(tmp_path / "feedback.json", min_gap=120, per_day=3)


def test_the_first_report_is_allowed(tmp_path):
    assert _t(tmp_path).reserve(now=T0) == (True, 0)


def test_a_second_report_within_two_minutes_must_wait(tmp_path):
    t = _t(tmp_path)
    t.reserve(now=T0)

    allowed, wait = t.reserve(now=T0 + 30)

    assert (allowed, wait) == (False, 90)


def test_at_most_three_reports_a_day(tmp_path):
    t = _t(tmp_path)
    for i in range(3):
        assert t.reserve(now=T0 + i * 600)[0]

    allowed, wait = t.reserve(now=T0 + 3 * 600)

    assert not allowed
    assert wait == DAY - 3 * 600  # until the oldest of the three is a day old


def test_reports_older_than_a_day_stop_counting(tmp_path):
    t = _t(tmp_path)
    for i in range(3):
        t.reserve(now=T0 + i * 600)

    assert t.reserve(now=T0 + DAY + 1)[0]


def test_the_limit_survives_a_restart(tmp_path):
    _t(tmp_path).reserve(now=T0)

    assert not _t(tmp_path).reserve(now=T0 + 10)[0]


def test_a_refused_reservation_is_not_counted(tmp_path):
    t = _t(tmp_path)
    t.reserve(now=T0)
    t.reserve(now=T0 + 10)  # refused

    assert t.reserve(now=T0 + 121)[0]


def test_a_corrupt_record_does_not_block_reports(tmp_path):
    (tmp_path / "feedback.json").write_text("{nope")

    assert _t(tmp_path).reserve(now=T0)[0]


def test_the_api_reserves_a_send_slot(monkeypatch, tmp_path):
    monkeypatch.setattr(server, "feedback_throttle", _t(tmp_path))
    client = TestClient(server.api, base_url="http://127.0.0.1")

    first = client.post("/api/feedback/reserve")
    second = client.post("/api/feedback/reserve")

    assert first.status_code == 200
    assert second.status_code == 429
    assert int(second.headers["retry-after"]) > 0
