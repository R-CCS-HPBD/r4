"""D-66: workflow_wait consumes job events instead of status polling."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

# Import the sibling source tree, not an installed r4_mcp package.
from src.r4_mcp.servers.platform import PlatformServer

EXECUTION_ID = "wf-test"
STATUS_PATH = f"/gw/workflows/executions/{EXECUTION_ID}"
EVENTS_PATH = "/gw/jobs/events"


class FakePlatform:
    """In-memory status and cursor feed, with no network or real sleeping."""

    def __init__(self, statuses: list[str], pages: list[dict[str, Any] | Exception]):
        self.statuses = list(statuses)
        self.pages = list(pages)
        self.status_reads = 0
        self.event_reads: list[dict[str, Any]] = []
        self.sleeps: list[float] = []
        self.server = PlatformServer(gateway_url="http://gateway-test:8000")
        self.server._request = self._request

    async def _request(self, method, path, *, params=None, json_body=None):
        assert method == "GET"
        if path == STATUS_PATH:
            self.status_reads += 1
            status = self.statuses[min(self.status_reads - 1, len(self.statuses) - 1)]
            return {"status": 200, "body": {"execution": {"status": status}}}
        assert path == EVENTS_PATH
        self.event_reads.append(dict(params or {}))
        page = self.pages.pop(0) if self.pages else {"events": [], "cursor": 0}
        if isinstance(page, Exception):
            raise page
        return {"status": 200, "body": page}

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)

    async def wait(self, timeout_sec: int = 300):
        return await self.server.workflow_wait(EXECUTION_ID, timeout_sec=timeout_sec)


def event(execution_id: str, status: str = "succeeded") -> dict[str, Any]:
    return {
        "id": 1,
        "kind": f"job.{status}",
        "detail": {"execution_id": execution_id, "status": status},
    }


def page(events: list[dict[str, Any]], cursor: int) -> dict[str, Any]:
    return {"events": events, "cursor": cursor}


@pytest.fixture
def no_real_sleep(monkeypatch):
    async def fail_sleep(_seconds):
        raise AssertionError("workflow_wait attempted a real sleep")

    monkeypatch.setattr(asyncio, "sleep", fail_sleep)


@pytest.mark.asyncio
async def test_already_terminal_takes_cursor_then_reads_status_once(no_real_sleep):
    fake = FakePlatform(["succeeded"], [page([], 7)])

    result = await fake.wait()

    assert not result.is_error
    assert json.loads(result.content)["execution"]["status"] == "succeeded"
    assert fake.status_reads == 1
    assert fake.event_reads == [{"after": 0, "limit": 50, "tail": True}]


@pytest.mark.asyncio
async def test_matching_event_after_three_feed_reads_causes_one_status_recheck(monkeypatch):
    fake = FakePlatform(
        ["running", "succeeded"],
        [
            page([], 10),
            page([], 11),
            page([event("wf-other")], 12),
            page([event(EXECUTION_ID)], 13),
        ],
    )
    monkeypatch.setattr(asyncio, "sleep", fake.sleep)

    result = await fake.wait()

    assert not result.is_error
    assert json.loads(result.content)["execution"]["status"] == "succeeded"
    assert fake.status_reads == 2
    assert fake.event_reads == [
        {"after": 0, "limit": 50, "tail": True},
        {"after": 10, "limit": 50, "tail": False},
        {"after": 11, "limit": 50, "tail": False},
        {"after": 12, "limit": 50, "tail": False},
    ]
    assert fake.sleeps == [1.0, 2.0]


@pytest.mark.asyncio
async def test_other_execution_events_advance_cursor_without_status_reads(monkeypatch):
    fake = FakePlatform(
        ["running"],
        [
            page([], 20),
            page([event("wf-other")], 21),
            page([event("wf-another")], 22),
            page([event(EXECUTION_ID, "failed")], 23),
        ],
    )
    fake.statuses.append("failed")
    monkeypatch.setattr(asyncio, "sleep", fake.sleep)

    result = await fake.wait()

    assert json.loads(result.content)["execution"]["status"] == "failed"
    assert fake.status_reads == 2
    assert [read["after"] for read in fake.event_reads] == [0, 20, 21, 22]


@pytest.mark.asyncio
async def test_three_consecutive_feed_failures_report_events_unavailable(monkeypatch):
    fake = FakePlatform(
        ["running"],
        [page([], 30)] + [RuntimeError("feed down") for _ in range(3)],
    )
    monkeypatch.setattr(asyncio, "sleep", fake.sleep)

    result = await fake.wait()

    assert result.is_error
    assert "events_unavailable" in result.content
    assert "Timed out waiting" not in result.content
    assert fake.status_reads == 1
    assert len(fake.event_reads) == 4


@pytest.mark.asyncio
async def test_timeout_keeps_existing_error(monkeypatch):
    fake = FakePlatform(["running"], [page([], 40)])
    monkeypatch.setattr(asyncio, "sleep", fake.sleep)

    result = await fake.wait(timeout_sec=0)

    assert result.is_error
    assert result.content == f"Timed out waiting for execution {EXECUTION_ID}"
    assert fake.status_reads == 1
    assert fake.event_reads == [{"after": 0, "limit": 50, "tail": True}]
