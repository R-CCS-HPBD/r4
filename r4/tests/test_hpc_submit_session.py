"""``hpc_submit`` names the session that called it (ADR-139).

UMRS stamps a job with the ``x-r4-session-id`` of the request that creates it:
the session's job watch adopts the job and its receipt names the session.
The tool builds its own client, which is bound to no session, so each
session's tool set carries that session's id. One process hosts several
sessions that share one client, so the id is never read from the client.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest

from r4._http import HTTPCore
from r4.companion import tools as tools_mod

HEADER = "x-r4-session-id"


class Platform:
    """The fresh client the tool builds; it records each request's session."""

    _api_prefix = "/gw"

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("r4._http.auth_headers", lambda _cfg: {})
        self.config = SimpleNamespace(
            gateway_url="http://gw", project_id="p", timeout=5, verify_ssl=True
        )
        self.sessions: list[str | None] = []
        self.http = HTTPCore(self.config)
        transport = httpx.MockTransport(self._answer)
        monkeypatch.setattr(self.http, "_client", lambda _t=None: httpx.Client(transport=transport))

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.sessions.append(request.headers.get(HEADER))
        return httpx.Response(200, json={"job_id": "job-1"})

    def post(self, path: str, json: Any = None, **kwargs: Any) -> Any:
        return self.http.post(f"http://gw{path}", json_body=json, **kwargs)


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch) -> Platform:
    found = Platform(monkeypatch)
    monkeypatch.setattr("r4.client.Client", lambda: found)
    monkeypatch.setattr(shutil, "which", lambda _name: "/usr/bin/sbatch")
    return found


@pytest.fixture
def script(tmp_path: Path) -> str:
    path = tmp_path / "job.sh"
    path.write_text("#!/bin/bash\necho hi\n")
    return str(path)


def _submit_tool(tools: list[dict[str, Any]]) -> Any:
    return next(tool["execute"] for tool in tools if tool["name"] == "hpc_submit")


def test_each_sessions_submit_names_its_own_session(platform: Platform, script: str) -> None:
    """Two tool sets alive at once: the header follows the calling set, in
    either order of calls."""
    first = _submit_tool(tools_mod.get_builtin_tools(session_id=lambda: "sess-a"))
    second = _submit_tool(tools_mod.get_builtin_tools(session_id=lambda: "sess-b"))
    out = first(script_path=script)
    second(script_path=script)
    first(script_path=script)
    assert "Submitted via UMRS durable job job-1" in out
    assert platform.sessions == ["sess-a", "sess-b", "sess-a"]


def test_two_sessions_sharing_one_client_each_send_their_own_id(
    platform: Platform, script: str
) -> None:
    """The shared client carries the id of the session whose turn started
    last; the submit of the other session still names its own."""
    from r4.companion.session import CompanionSession, _bind_client_session

    shared = MagicMock()
    one = CompanionSession(session_id="sess-one", name="one", client=shared)
    two = CompanionSession(session_id="sess-two", name="two", client=shared)
    _bind_client_session(shared, two.session_id)
    _submit_tool(one.tools)(script_path=script)
    _submit_tool(two.tools)(script_path=script)
    assert platform.sessions == ["sess-one", "sess-two"]


def test_the_id_is_read_at_each_call(platform: Platform, script: str) -> None:
    current = {"id": "sess-a"}
    submit = _submit_tool(tools_mod.get_builtin_tools(session_id=lambda: current["id"]))
    submit(script_path=script)
    current["id"] = "sess-b"
    submit(script_path=script)
    assert platform.sessions == ["sess-a", "sess-b"]


def test_a_tool_set_without_a_session_sends_no_header(platform: Platform, script: str) -> None:
    """A team role or a recipe has no session: the request is as before."""
    _submit_tool(tools_mod.get_builtin_tools())(script_path=script)
    tools_mod._hpc_submit(script)
    assert platform.sessions == [None, None]


def test_a_dry_run_keeps_its_answer_and_sends_nothing(platform: Platform, script: str) -> None:
    submit = _submit_tool(tools_mod.get_builtin_tools(session_id=lambda: "sess-a"))
    assert submit(script_path=script, dry_run=True).startswith("[DRY RUN] Would submit")
    assert platform.sessions == []
