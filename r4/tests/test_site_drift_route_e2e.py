"""R4 reads a site's drift report from the real UMRS route (ADR-141 slice 6).

The route is ``umrs.api.site_capabilities.router`` itself and the report is
made by ``umrs.server.site_drift``; R4's ``Client`` reaches it over an
in-process bridge. A difference in shape between the two sides fails here.
Every site, partition and value is invented.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

api = pytest.importorskip("umrs.api.site_capabilities")
checkup = pytest.importorskip("umrs.server.site_checkup")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from r4 import site_drift  # noqa: E402
from r4.client import Client  # noqa: E402
from r4.config import Config  # noqa: E402

SITE = "examplehpc"
USER = {"X-User-ID": "alice", "X-Verified-Project-ID": "p1"}
ADMIN = {**USER, "X-User-ID": "root", "X-Verified-Is-Admin": "true"}
MEASURED = "2026-12-29T01:02:03Z"
PATH = "/umrs/sites/me/capabilities/drift"


def _row(name: str, max_time: str, gres: list[str]) -> dict[str, Any]:
    group = {"nodes": 8, "cpus": 64, "memory_mb": 515000, "gres": gres, "features": []}
    return {
        "name": name,
        "available": True,
        "max_time": max_time,
        "default_time": "",
        "node_groups": [group],
    }


SURVEY = {
    "format": 1,
    "collector": "login-survey/1",
    "scheduler": {"kind": "slurm", "version": "24.05.1"},
    "partitions": [_row("gpu-a", "2-00:00:00", ["gpu:x100:4"])],
    "modules": {"system": "lmod", "names": [], "dropped": 0},
    "tools": [],
    "filesystems": [],
    "dropped_rows": 0,
    "errors": [],
}


def _declared() -> SimpleNamespace:
    """A declaration that asks three days on gpu-a and names a partition
    the listing does not hold."""
    step = SimpleNamespace(
        partition="gpu-a,gone-b", time_limit="3-00:00:00", gpu=True, gpus=1, gpu_flag="gres", cpus=4
    )
    scheduler = SimpleNamespace(kind="slurm", partition="")
    return SimpleNamespace(
        name="served-name", step_executor=step, partition_profiles={}, scheduler=scheduler
    )


class World:
    def __init__(self, monkeypatch: pytest.MonkeyPatch, headers: dict[str, str]) -> None:
        self.record: dict[str, Any] | None = None
        self.headers = headers
        monkeypatch.setenv("UMRS_AUTH_MODE", "mvp")
        monkeypatch.setattr(api, "_load_site", _declared)
        monkeypatch.setattr(api, "_store", lambda: self)
        self.app = FastAPI()
        self.app.include_router(api.router)
        self.client = Client(config=Config(gateway_url="http://umrs.test", api_key="test-key"))
        self.client._is_umrs_direct = True
        monkeypatch.setattr(self.client.http, "_client", self._bridge)

    def get(self) -> dict[str, Any] | None:
        return self.record

    def _bridge(self, _timeout: Any = None) -> TestClient:
        return TestClient(self.app, headers=self.headers)

    def measure(self) -> None:
        survey = checkup.checked_survey(SURVEY)
        flags = checkup.execution_flags(None)
        self.record = checkup.build_record(SITE, survey, flags, measured_at=MEASURED, compute={})


@pytest.fixture
def admin(monkeypatch: pytest.MonkeyPatch) -> World:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    return World(monkeypatch, ADMIN)


def _kinds(report: Any, name: str) -> list[str]:
    part = next(p for p in report.partitions if p.name == name)
    return [finding.kind for finding in part.findings]


def test_r4_reads_the_findings_the_server_made(admin: World) -> None:
    admin.measure()
    report = site_drift.read(admin.client, site=SITE)
    assert (report.status, report.declaration, report.dropped) == ("measured", "read", 0)
    assert report.complete_listing is True
    assert _kinds(report, "gpu-a") == ["time_above_max"]
    assert _kinds(report, "gone-b") == ["partition_not_listed"]
    text = "\n".join(site_drift.lines(report))
    assert "(259200 s)" in text and "(172800 s, 2026-12-29)" in text
    assert "partition gone-b is declared for the step lane" in text


def test_r4_reads_never_and_compares_nothing(admin: World) -> None:
    report = site_drift.read(admin.client, site=SITE)
    assert report.status == "never" and report.dropped == 0
    assert all(not part.findings and not part.agreed for part in report.partitions)


def test_a_caller_who_is_not_an_admin_gets_no_report(monkeypatch: pytest.MonkeyPatch) -> None:
    from r4.errors import R4Error

    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    world = World(monkeypatch, USER)
    world.measure()
    with pytest.raises(R4Error) as refused:
        site_drift.read(world.client, site=SITE)
    assert getattr(refused.value, "status_code", 403) == 403
