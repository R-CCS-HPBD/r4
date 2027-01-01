"""Machine-readable request errors for the live governance views."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace

import pytest

from r4._cli.governance import AdminGovernanceCommand, GovernanceCommand


class _FailingClient:
    _api_prefix = "/gw"

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    def get(self, path: str, params=None):
        self.calls.append((path, params))
        raise RuntimeError("governance backend unavailable")


def _args(action: str, *, as_json: bool, scoped: bool = False) -> Namespace:
    args = Namespace(
        governance_action=action,
        as_json=as_json,
        project_id=None,
        owner=None,
        project=None,
        since=None,
        limit=25,
        resource_type=None,
        resource_id=None,
    )
    if not scoped:
        return args
    if action == "quotas":
        args.project_id = "project-7"
    elif action == "ownership":
        args.owner = "user-3"
        args.project = "project-7"
        args.resource_type = "dataset"
    elif action == "audit":
        args.project = "project-7"
    elif action == "shares":
        args.resource_type = "dataset"
        args.resource_id = "resource-9"
    return args


def _handle_failure(monkeypatch, action: str, *, as_json: bool, scoped: bool = False):
    client = _FailingClient()
    monkeypatch.setattr("r4.config.get_config", lambda: object())
    monkeypatch.setattr("r4.client.Client", lambda config: client)
    result = GovernanceCommand().handle(_args(action, as_json=as_json, scoped=scoped))
    return result, client


@pytest.mark.parametrize(
    ("action", "scoped", "expected_path", "expected_params"),
    [
        ("quotas", True, "/gw/ops/governance/quotas", {"project_id": "project-7"}),
        (
            "ownership",
            True,
            "/gw/ops/governance/ownership",
            {"owner_id": "user-3", "project_id": "project-7", "resource_type": "dataset"},
        ),
        ("ownership", False, "/gw/ops/governance/ownership", {}),
        (
            "audit",
            True,
            "/gw/ops/audit/trace",
            {"limit": 25, "project_id": "project-7", "event": "governance."},
        ),
        ("audit", False, "/gw/ops/audit/trace", {"limit": 25, "event": "governance."}),
        (
            "shares",
            True,
            "/gw/ops/governance/shares",
            {"resource_type": "dataset", "resource_id": "resource-9"},
        ),
        ("shares", False, "/gw/ops/governance/shares", {}),
    ],
    ids=[
        "quotas-project",
        "ownership-project",
        "ownership-unscoped",
        "audit-project",
        "audit-unscoped",
        "shares-filtered",
        "shares-unscoped",
    ],
)
def test_governance_json_failure_is_machine_readable(
    monkeypatch, capsys, action: str, scoped: bool, expected_path: str, expected_params: dict
):
    result, client = _handle_failure(monkeypatch, action, as_json=True, scoped=scoped)

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {"error": "governance backend unavailable"}
    assert captured.out.count("\n") == 1
    assert captured.err == ""
    assert "Error:" not in captured.out
    assert "Traceback" not in captured.out
    assert client.calls == [(expected_path, expected_params)]


@pytest.mark.parametrize("action", ["quotas", "ownership", "audit", "shares"])
def test_governance_non_json_failure_keeps_human_error(monkeypatch, capsys, action: str):
    result, _ = _handle_failure(monkeypatch, action, as_json=False)

    captured = capsys.readouterr()
    assert result == 1
    assert captured.out == ""
    assert captured.err == "Error: governance backend unavailable\n"


def test_analytics_since_is_forwarded_and_json_errors_stay_machine_readable(monkeypatch, capsys):
    client = _FailingClient()
    monkeypatch.setattr("r4.client.Client", lambda config: client)
    parser = ArgumentParser()
    subparsers = parser.add_subparsers()
    command = AdminGovernanceCommand()
    command.register(subparsers)
    args = parser.parse_args(["analytics", "--project", "project-7", "--since", "2d", "--json"])

    result = command.handle(args)

    captured = capsys.readouterr()
    assert result == 1
    assert json.loads(captured.out) == {"error": "governance backend unavailable"}
    assert captured.out.count("\n") == 1
    assert captured.err == ""
    assert "Traceback" not in captured.out
    assert client.calls == [
        (
            "/gw/ops/governance/analytics",
            {"project_id": "project-7", "since": "2d"},
        )
    ]
