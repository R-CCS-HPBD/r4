"""Default MCP registrations declare their front-end placement (D-21)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from tests.test_frontend_default_mcp_registration import launcher

__all__ = ["launcher"]


def test_default_registrations_include_frontend_placement(
    launcher, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    requests: list[dict[str, Any]] = []

    def capture_post(
        url: str,
        method: str = "GET",
        body: dict[str, Any] | None = None,
        timeout: int = 10,
        token: str = "",
    ) -> dict[str, Any]:
        assert method == "POST"
        assert url.endswith("/gw/mcp/servers")
        assert body is not None
        requests.append(body)
        return {}

    monkeypatch.setattr(launcher, "_http_json", capture_post)

    for package, runtime_port in launcher.DEFAULT_PACKAGES.items():
        assert launcher._register(18080, package, runtime_port, [], tmp_path, "test-token")

    assert [body["name"] for body in requests] == [
        f"default-{package}" for package in launcher.DEFAULT_PACKAGES
    ]
    for body in requests:
        assert body["placement"] == "frontend"
        assert body["trust_class"] == "front-end"
