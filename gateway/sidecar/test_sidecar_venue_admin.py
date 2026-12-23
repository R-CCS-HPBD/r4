"""An admin token counts only with an admin record at this venue (ADR-135 D-2).

``GATEWAY_VENUE_ADMIN``: off (the token's role alone), report, enforce.
"""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path

import httpx
import main as sidecar_main
import pytest
from test_sidecar import _ask, _LiveUmrs, live_umrs  # noqa: F401 (fixture)

ADMIN = ["admin", "workflow_author"]


@pytest.fixture
def enforce(live_umrs: _LiveUmrs, monkeypatch: pytest.MonkeyPatch) -> _LiveUmrs:  # noqa: F811
    monkeypatch.setattr(sidecar_main, "GATEWAY_VENUE_ADMIN", "enforce")
    monkeypatch.setattr(sidecar_main, "_venue_admin_logged", {})
    return live_umrs


def _admin(resp: httpx.Response) -> str:
    assert resp.status_code == 200, resp.text
    return str(resp.headers["x-verified-is-admin"])


def test_a_local_admin_keeps_every_project(enforce: _LiveUmrs) -> None:
    enforce.role = "admin"
    resp = _ask("secret-lab", roles=ADMIN)
    assert _admin(resp) == "true"
    assert resp.headers["x-verified-project-id"] == "secret-lab"


@pytest.mark.parametrize("role", ["user", "", None])
def test_any_other_record_makes_an_ordinary_user(enforce: _LiveUmrs, role: str | None) -> None:
    enforce.role = role
    assert _admin(_ask(roles=ADMIN)) == "false"
    refused = _ask("secret-lab", roles=ADMIN)
    assert refused.status_code == 403
    assert refused.headers["x-auth-error"] == "project_not_member"


def test_the_signature_covers_the_lowered_role(
    enforce: _LiveUmrs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UMRS_HANDSHAKE_HMAC_SECRET", "s" * 40)
    enforce.role = "user"
    headers = _ask(roles=ADMIN).headers
    signed = sidecar_main._signed_headers("s" * 40, "researcher2", "default", False, {"roles": []})
    assert headers["x-verified-hmac"] == signed["X-Verified-HMAC"]


def test_a_failed_lookup_is_not_an_admin(enforce: _LiveUmrs) -> None:
    enforce.fail = True
    assert _admin(_ask(roles=ADMIN)) == "false"
    assert _ask("secret-lab", roles=ADMIN).status_code == 503


def test_a_token_without_a_user_is_not_an_admin(
    enforce: _LiveUmrs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sidecar_main, "JWT_REQUIRE_SUB", False)
    enforce.role = "admin"
    assert _admin(_ask(roles=ADMIN, sub="")) == "false"


def test_token_membership_mode_checks_admin_tokens_only(
    enforce: _LiveUmrs, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sidecar_main, "GATEWAY_PROJECT_MEMBERSHIP", "token")
    enforce.role = "user"
    assert _admin(_ask()) == "false"
    assert enforce.calls == 0
    assert _admin(_ask(roles=ADMIN)) == "false"
    assert enforce.calls == 1


def test_the_record_alone_adds_no_role(enforce: _LiveUmrs) -> None:
    enforce.role = "admin"
    assert _admin(_ask()) == "false"


@pytest.mark.parametrize("role", ["user", "admin"])
def test_report_changes_nothing_and_logs_once(
    enforce: _LiveUmrs,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    role: str,
) -> None:
    """Both results print at the level plain uvicorn leaves this module at."""
    monkeypatch.setattr(sidecar_main, "GATEWAY_VENUE_ADMIN", "report")
    enforce.role = role
    with caplog.at_level(logging.WARNING):
        for _ in range(3):
            assert _admin(_ask("secret-lab", roles=ADMIN)) == "true"
    lines = [r.getMessage() for r in caplog.records if "venue_admin mode=" in r.getMessage()]
    assert len(lines) == 1
    assert f"record={role}" in lines[0]


def test_off_ignores_the_record(live_umrs: _LiveUmrs) -> None:  # noqa: F811
    live_umrs.role = "user"
    assert sidecar_main.GATEWAY_VENUE_ADMIN == "off"
    assert _admin(_ask("secret-lab", roles=ADMIN)) == "true"


def test_a_misspelt_mode_stops_the_start(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GATEWAY_VENUE_ADMIN", "enforced")
    spec = importlib.util.spec_from_file_location("sidecar_typo", sidecar_main.__file__)
    assert spec is not None and spec.loader is not None
    with pytest.raises(ValueError, match="GATEWAY_VENUE_ADMIN"):
        spec.loader.exec_module(importlib.util.module_from_spec(spec))


def test_the_fleet_template_carries_the_switch() -> None:
    template = (
        Path(__file__).resolve().parents[2]
        / "deploy/ansible/roles/login_node/templates/gateway-sidecar.rccs.env.j2"
    )
    if not template.is_file():
        pytest.skip("deploy/ not in this checkout (sidecar image build context)")
    line = "GATEWAY_VENUE_ADMIN={{ rccs_gateway_venue_admin | default('off') }}"
    assert line in template.read_text(encoding="utf-8")
