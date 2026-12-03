"""ADR-108 W4 (S-W4a): loops and teamups hold child scope tokens.

A local loop opens its scope at start with its start-time grants; its
iterations' platform requests carry the token; stopping it (from any runtime
instance) revokes its subtree, so the loop's token and a teamup's child token
beneath it are both refused afterwards (401 ``scopes.revoked``). A write the
grants do not cover is refused by name (403 ``scopes.grant_missing``).
Without a platform nothing issues a token.

The platform is an in-test fake with the server's rules (umrs
``scopes/tokens.py``: a child sits beneath its parent with a subset of its
grants; a revocation covers a path and its subtree). Every request goes
through the real ``HTTPCore.build_headers``, so the header a request carries
is the one r4 would send.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

import pytest
from r4_contracts.team_engine.events import EventKind
from r4_teamengine_spi.testing import MemoryAgentBroker, make_engine_context, make_services

from r4._http import HTTPCore
from r4.errors import APIError, AuthenticationError
from r4.runtime import LocalRuntime, LoopSpec
from r4.runtime.api import TERMINAL_STATUSES
from r4.runtime.resolver import get_runtime
from r4.scopes import (
    HEADER,
    LevelScopeError,
    LevelScopes,
    acting_in_scope,
    level_scopes_for,
)
from r4.teams.plan import PlanEngine, spec_from_plan
from r4.teams.plan.run import SCOPE_GRANTS_KEY

INGEST = "/gw/knowledge/ingest"


class FakePlatform:
    """``/gw/scopes`` issue/revoke and one grant-checked write route."""

    def __init__(self) -> None:
        self.tokens: dict[str, dict[str, Any]] = {}
        self.revoked: list[str] = []
        self.issued: list[dict[str, Any]] = []
        self.writes: list[str] = []  # the X-R4-Scope header each write carried
        self.down = False

    def handle(self, path: str, body: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
        routes: dict[str, Callable[..., dict[str, Any]]] = {
            "/gw/scopes": self._issue,
            "/gw/scopes/revoke": self._revoke,
            INGEST: self._ingest,
        }
        return routes[path](body, headers)

    def _issue(self, body: dict[str, Any], _headers: dict[str, str]) -> dict[str, Any]:
        if self.down:
            raise APIError("scope store down", status_code=503, error_code="scopes.unavailable")
        self.issued.append(dict(body))
        parent = self._parent(body)
        grants = list(body["grants"])
        if parent is not None:
            beneath = body["path"].startswith(parent["path"] + "/")
            if not beneath or not set(grants) <= set(parent["grants"]):
                raise AuthenticationError(
                    "Access denied (403): scopes.forbidden: wider than the parent",
                    status_code=403,
                )
        token = f"tok-{len(self.tokens) + 1}"
        self.tokens[token] = {"path": body["path"], "grants": grants}
        return {"status": "ok", "token": token, "scope": dict(self.tokens[token])}

    def _parent(self, body: dict[str, Any]) -> dict[str, Any] | None:
        parent_token = body.get("parent_token")
        return self._check(parent_token) if parent_token else None

    def _revoke(self, body: dict[str, Any], _headers: dict[str, str]) -> dict[str, Any]:
        self.revoked.append(body["path"])
        return {"status": "ok", "revoked": body["path"]}

    def _check(self, token: str) -> dict[str, Any]:
        claims = self.tokens.get(token)
        if claims is None:
            raise AuthenticationError("Authentication failed: scopes.invalid", status_code=401)
        path = claims["path"]
        if any(path == p or path.startswith(p + "/") for p in self.revoked):
            raise AuthenticationError(
                f"Authentication failed: scopes.revoked: scope {path} was revoked",
                status_code=401,
            )
        return claims

    def _ingest(self, _body: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
        token = headers.get(HEADER, "")
        self.writes.append(token)
        if not token:
            return {"status": "ok", "scope_path": ""}
        claims = self._check(token)
        if "ingest" not in claims["grants"]:
            raise AuthenticationError(
                f"Access denied (403): scopes.grant_missing: scope {claims['path']} "
                "does not grant ingest",
                status_code=403,
            )
        return {"status": "ok", "scope_path": claims["path"]}


class FakeClient:
    """An r4 client's ``post`` over the fake platform, with r4's real headers."""

    _api_prefix = "/gw"

    def __init__(self, platform: FakePlatform) -> None:
        self.platform = platform
        self.config = SimpleNamespace(gateway_url="https://platform.example")
        self._core = HTTPCore(
            SimpleNamespace(  # type: ignore[arg-type]
                api_key="k",
                timeout=1,
                verify_ssl=False,
                project_id="proj",
                umrs_username=None,
                bound_source="x",
            )
        )

    def post(self, path: str, json: Any = None, **_kw: Any) -> dict[str, Any]:
        return self.platform.handle(path, dict(json or {}), self._core.build_headers())


def _ingest(client: FakeClient) -> dict[str, Any]:
    """One write; the outcome or the refusal's text."""
    try:
        return client.post(INGEST, json={"source": "paper.pdf"})
    except AuthenticationError as exc:
        return {"refused": str(exc)}


def _wait_terminal(runtime: LocalRuntime, loop_id: str) -> None:
    deadline = time.monotonic() + 10
    while runtime.get_loop(loop_id).status not in TERMINAL_STATUSES:
        assert time.monotonic() < deadline, "loop did not end"
        time.sleep(0.01)


def _wait_scope_revoked(runtime: LocalRuntime, loop_id: str) -> None:
    """The worker revokes its scope in finally, after writing terminal status."""
    deadline = time.monotonic() + 10
    while runtime.get_loop(loop_id).metadata["scope"].get("revoked") is not True:
        assert time.monotonic() < deadline, "loop scope was not revoked"
        time.sleep(0.01)


@pytest.fixture
def platform() -> FakePlatform:
    return FakePlatform()


@pytest.fixture
def client(platform: FakePlatform) -> FakeClient:
    return FakeClient(platform)


def _runtime(tmp_path: Path, client: FakeClient | None) -> LocalRuntime:
    scopes = LevelScopes(client) if client is not None else None
    return LocalRuntime(tmp_path / "loops.db", poll_seconds=0.01, scopes=scopes)


def _spec(**over: Any) -> LoopSpec:
    base: dict[str, Any] = {
        "project_id": "proj",
        "research_goal": "map the phase diagram",
        "max_iterations": 1,
        "session_id": "sess 1",
    }
    base.update(over)
    return LoopSpec(**base)


# ── loops ───────────────────────────────────────────────────────────────────


def test_loop_ingest_carries_the_loop_scope(tmp_path, platform, client) -> None:
    seen: list[dict[str, Any]] = []
    runtime = _runtime(tmp_path, client)
    state = runtime.start_loop(
        _spec(grants=("ingest",)), executor=lambda *_a: seen.append(_ingest(client)) or {}
    )
    _wait_terminal(runtime, state.loop_id)
    _wait_scope_revoked(runtime, state.loop_id)

    path = f"s-sess-1/loop-{state.loop_id}"
    assert platform.issued == [{"path": path, "grants": ["ingest"]}]
    assert platform.writes == ["tok-1"]
    assert seen == [{"status": "ok", "scope_path": path}]
    scope = runtime.get_loop(state.loop_id).metadata["scope"]
    assert scope["path"] == path and scope["grants"] == ["ingest"]
    assert "tok-1" not in json.dumps(runtime.get_loop(state.loop_id).metadata)
    # A loop that ends on its own closes its level too.
    assert platform.revoked == [path] and scope["revoked"] is True


def test_stop_revokes_the_loop_and_the_teamup_beneath_it(tmp_path, platform, client) -> None:
    started, release = threading.Event(), threading.Event()
    held: dict[str, Any] = {}
    scopes = LevelScopes(client)

    def iteration(*_args: Any) -> dict[str, Any]:
        held["child"] = scopes.open_child("team", "r1.1", None)  # a teamup inside it
        held["before"] = _ingest(client)
        started.set()
        release.wait(10)
        return {}

    runtime = _runtime(tmp_path, client)
    state = runtime.start_loop(_spec(grants=("ingest",), max_iterations=3), executor=iteration)
    assert started.wait(10)
    loop_path = f"s-sess-1/loop-{state.loop_id}"
    child = held["child"]
    assert (child.path, child.grants) == (f"{loop_path}/team-r1.1", ("ingest",))
    assert platform.issued[1]["parent_token"] == "tok-1"
    assert held["before"]["scope_path"] == loop_path

    # A stop from a fresh instance (every chat tool call builds one) revokes.
    stopped = _runtime(tmp_path, client).stop_loop(state.loop_id)
    release.set()
    assert stopped.status == "stopped"
    assert platform.revoked[0] == loop_path
    _assert_refused_after_stop(client, ["tok-1", child])
    _wait_terminal(runtime, state.loop_id)
    assert runtime.get_loop(state.loop_id).metadata["scope"]["revoked"] is True


def _assert_refused_after_stop(client: FakeClient, levels: list[Any]) -> None:
    for level in levels:
        with acting_in_scope(level):
            assert "scopes.revoked" in _ingest(client)["refused"]


def test_a_write_outside_the_grants_is_refused_by_name(tmp_path, platform, client) -> None:
    seen: list[dict[str, Any]] = []
    runtime = _runtime(tmp_path, client)
    state = runtime.start_loop(_spec(), executor=lambda *_a: seen.append(_ingest(client)) or {})
    _wait_terminal(runtime, state.loop_id)

    assert platform.issued[0]["grants"] == []
    assert "403" in seen[0]["refused"] and "scopes.grant_missing" in seen[0]["refused"]


def test_without_a_platform_no_token_is_issued(tmp_path, platform, client, monkeypatch) -> None:
    seen: list[dict[str, Any]] = []
    runtime = _runtime(tmp_path, None)
    state = runtime.start_loop(
        _spec(grants=("ingest",)), executor=lambda *_a: seen.append(_ingest(client)) or {}
    )
    _wait_terminal(runtime, state.loop_id)

    assert platform.issued == [] and platform.writes == [""]
    assert "scope" not in runtime.get_loop(state.loop_id).metadata
    monkeypatch.delenv("R4_GATEWAY_URL", raising=False)
    assert level_scopes_for(None) is None
    assert level_scopes_for(SimpleNamespace(post=client.post, config=None)) is None
    assert level_scopes_for(client) is None  # a gateway URL but no platform source
    monkeypatch.setenv("R4_GATEWAY_URL", "https://platform.example")
    assert isinstance(level_scopes_for(client), LevelScopes)


def test_the_resolver_hands_the_local_runtime_its_scopes(tmp_path, client, monkeypatch) -> None:
    monkeypatch.setenv("R4_GATEWAY_URL", "https://platform.example")
    with_platform = get_runtime(mode="local", client=client, local_db_path=tmp_path / "a.db")
    offline = get_runtime(mode="local", local_db_path=tmp_path / "b.db")
    assert isinstance(with_platform._scopes, LevelScopes)  # type: ignore[attr-defined]
    assert offline._scopes is None  # type: ignore[attr-defined]


def test_a_refused_scope_starts_nothing(tmp_path, platform, client) -> None:
    runtime = _runtime(tmp_path, client)
    with pytest.raises(LevelScopeError) as bad:
        runtime.start_loop(_spec(grants=("delete-everything",)))
    assert bad.value.code == "scopes.bad_request" and platform.issued == []

    platform.down = True
    with pytest.raises(LevelScopeError) as down:
        runtime.start_loop(_spec(grants=("ingest",)))
    assert down.value.code == "scopes.unavailable"
    assert runtime.list_loops() == []


# ── teamups (plan runs) ─────────────────────────────────────────────────────


def _plan_run(tmp_path: Path, client: FakeClient, grants: Any = None):
    """A one-agent plan whose agent makes one platform write."""
    raw = {
        "plan_version": 1,
        "name": "t",
        "description": "scope",
        "budget": {"max_tokens": 100_000},
        "phases": [{"id": "p1", "steps": [{"id": "a", "kind": "agent", "prompt": "go"}]}],
    }
    spec, problems = spec_from_plan(raw, {}, project="proj")
    assert not problems, problems
    if grants is not None:
        spec = dataclasses.replace(spec, context={**(spec.context or {}), SCOPE_GRANTS_KEY: grants})
    broker = MemoryAgentBroker({"": lambda _req: _ingest(client)})
    services = make_services(agents=broker, run_id="run-9")
    services.run = dataclasses.replace(services.run, working_dir=str(tmp_path))
    services.scopes = LevelScopes(client)
    return PlanEngine().compile(spec, make_engine_context()), services


async def _drive(compiled: Any, services: Any) -> list[Any]:
    run = await PlanEngine().start(compiled, services)
    return [event async for event in run.events()]


def test_a_teamup_in_a_loop_acts_in_a_child_scope(tmp_path, platform, client) -> None:
    loop = LevelScopes(client).open("s-1/loop-7", ["ingest", "web"])
    compiled, services = _plan_run(tmp_path, client)
    with acting_in_scope(loop):
        events = asyncio.run(_drive(compiled, services))

    child = platform.issued[1]
    assert child["path"] == "s-1/loop-7/team-run-9.1"
    assert child["parent_token"] == loop.token and child["grants"] == ["ingest", "web"]
    assert platform.writes == ["tok-2"]
    assert events[-1].kind is EventKind.RUN_COMPLETED
    assert platform.revoked == ["s-1/loop-7/team-run-9.1"]


def test_a_teamup_wider_than_its_loop_is_refused_before_any_agent(
    tmp_path, platform, client
) -> None:
    loop = LevelScopes(client).open("s-1/loop-7", ["ingest"])
    compiled, services = _plan_run(tmp_path, client, grants=["upload"])
    with acting_in_scope(loop):
        events = asyncio.run(_drive(compiled, services))

    assert events[-1].kind is EventKind.RUN_FAILED
    assert "scopes.forbidden" in events[-1].payload["error"]
    assert platform.writes == [] and services.agents.calls == []


def test_a_top_level_teamup_is_scoped_only_when_it_declares_grants(
    tmp_path, platform, client
) -> None:
    compiled, services = _plan_run(tmp_path / "a", client)
    asyncio.run(_drive(compiled, services))
    assert platform.issued == [] and platform.writes == [""]

    compiled, services = _plan_run(tmp_path / "b", client, grants=["ingest"])
    asyncio.run(_drive(compiled, services))
    assert platform.issued == [{"path": "team-run-9.1", "grants": ["ingest"]}]
    assert platform.writes[-1] == "tok-1"
    assert platform.revoked == ["team-run-9.1"]


# ── review (S-W4a): the CLI's runtime is a stop like any other ──────────────


def test_a_cli_built_runtime_holds_scopes_and_its_stop_revokes(
    tmp_path, platform, client, monkeypatch
) -> None:
    """``r4 project loop stop`` builds its runtime with ``client_factory``
    only. In local mode no client was built, so that runtime had no scopes
    and its stop never revoked the loop: the running iteration kept a valid
    token until its next boundary (hours for a long iteration)."""
    monkeypatch.setenv("R4_GATEWAY_URL", "https://platform.example")
    started, release = threading.Event(), threading.Event()

    def iteration(*_args: Any) -> dict[str, Any]:
        started.set()
        release.wait(10)
        return {}

    runtime = _runtime(tmp_path, client)
    state = runtime.start_loop(_spec(grants=("ingest",), max_iterations=2), executor=iteration)
    assert started.wait(10)
    cli = get_runtime(
        mode="local", client_factory=lambda: client, local_db_path=tmp_path / "loops.db"
    )
    cli.stop_loop(state.loop_id)
    assert platform.revoked == [f"s-sess-1/loop-{state.loop_id}"]  # before the boundary
    release.set()
    _wait_terminal(runtime, state.loop_id)


def test_local_mode_without_a_platform_builds_no_client(tmp_path, monkeypatch) -> None:
    """Offline-safe: no platform configured, the factory is never called."""
    monkeypatch.delenv("R4_GATEWAY_URL", raising=False)

    def factory() -> Any:
        raise AssertionError("local mode built a client without a platform")

    runtime = get_runtime(mode="local", client_factory=factory, local_db_path=tmp_path / "c.db")
    assert runtime._scopes is None  # type: ignore[attr-defined]


def test_a_client_factory_that_fails_leaves_local_mode_unscoped(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("R4_GATEWAY_URL", "https://platform.example")

    def factory() -> Any:
        raise RuntimeError("no credentials")

    runtime = get_runtime(mode="local", client_factory=factory, local_db_path=tmp_path / "d.db")
    assert runtime._scopes is None  # type: ignore[attr-defined]
