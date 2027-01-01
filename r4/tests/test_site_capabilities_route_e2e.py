"""R4 reads a site's capability record from the real UMRS route (ADR-141 D-3).

The route is ``umrs.api.site_capabilities.router`` itself, in a FastAPI app;
only the two seams the read needs are replaced (the site file and the store).
R4's real ``Client`` asks it through its own HTTP core: the network alone is
bridged to the app, with the headers the gateway sets for a verified caller.
Every name and value is invented.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

pytest.importorskip("fastapi")
api = pytest.importorskip("umrs.api.site_capabilities")
checkup = pytest.importorskip("umrs.server.site_checkup")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from r4 import site_record  # noqa: E402
from r4.client import Client  # noqa: E402
from r4.config import Config  # noqa: E402

pytestmark = pytest.mark.live_site_record

SITE = "examplehpc"
HEADERS = {"X-User-ID": "alice", "X-Verified-Project-ID": "p1"}
MEASURED = "2026-12-29T01:02:03Z"
SURVEY = {
    "format": 1,
    "collector": "login-survey/1",
    "scheduler": {"kind": "slurm", "version": "24.05.1"},
    "partitions": [
        {
            "name": "gpu-a",
            "available": True,
            "max_time": "2-00:00:00",
            "default_time": "1:00:00",
            "node_groups": [
                {
                    "nodes": 8,
                    "cpus": 64,
                    "memory_mb": 515000,
                    "gres": ["gpu:x100:4"],
                    "features": [],
                }
            ],
        },
        {
            "name": "cpu",
            "available": True,
            "max_time": "infinite",
            "default_time": "",
            "node_groups": [
                {"nodes": 40, "cpus": 128, "memory_mb": 257000, "gres": [], "features": []}
            ],
        },
        {
            "name": "debug",
            "available": False,
            "max_time": "30:00",
            "default_time": "",
            "node_groups": [],
        },
    ],
    "modules": {"system": "lmod", "names": ["gcc/13.2"], "dropped": 0},
    "tools": [{"name": "gcc", "kind": "compiler", "version": "gcc (GCC) 13.2.0"}],
    "filesystems": [],
    "dropped_rows": 0,
    "errors": [],
}


class Store:
    """The site's one record, as the capability store hands it out."""

    def __init__(self) -> None:
        self.record: dict[str, Any] | None = None

    def get(self) -> dict[str, Any] | None:
        return self.record


class World:
    """The UMRS route and an R4 client that reaches it, and what it asked."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.store = Store()
        self.asked: list[tuple[str, str]] = []
        monkeypatch.setenv("UMRS_AUTH_MODE", "mvp")
        monkeypatch.setattr(api, "_load_site", lambda: SimpleNamespace(name="served-name"))
        monkeypatch.setattr(api, "_store", lambda: self.store)
        self.app = FastAPI()
        self.app.include_router(api.router)
        self.client = Client(config=Config(gateway_url="http://umrs.test", api_key="test-key"))
        self.client._is_umrs_direct = True
        monkeypatch.setattr(self.client.http, "_client", self._bridge)

    def _bridge(self, _timeout: Any = None) -> TestClient:
        hooks = {"request": [lambda request: self.asked.append((request.method, request.url.path))]}
        bridge = TestClient(self.app, headers=HEADERS)
        bridge.event_hooks = hooks
        return bridge

    def measure(self) -> dict[str, Any]:
        """Store a record the server's own builder made of an invented survey."""
        survey = checkup.checked_survey(SURVEY)
        flags = checkup.execution_flags(None)
        targets = {"gpu-a": checkup.not_measured_from(None, "queue", MEASURED)}
        record = checkup.build_record(SITE, survey, flags, measured_at=MEASURED, compute=targets)
        self.store.record = record
        return record


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    monkeypatch.delenv("R4_COMPANION_SESSION", raising=False)
    return World(monkeypatch)


def test_r4_reads_never_before_a_checkup(world: World) -> None:
    rec = site_record.read(world.client, site=SITE)
    assert (rec.status, rec.site, rec.partitions, rec.error) == ("never", SITE, (), "")
    assert rec.flags == dict.fromkeys(site_record.FLAG_KEYS, False)
    assert world.asked == [("GET", "/umrs/sites/me/capabilities")]
    assert site_record.summary(rec)["notes"] == [site_record.NOTE_NEVER, site_record.NOTE_FLAGS]


def test_r4_reads_the_record_the_server_built(world: World) -> None:
    record = world.measure()
    rec = site_record.read(world.client, site=SITE)
    views = {view.name: view for view in rec.partitions}
    assert (rec.status, rec.measured_at, rec.dropped) == ("measured", MEASURED, 0)
    assert list(views) == sorted(row["name"] for row in record["login"]["partitions"])
    gpu = views["gpu-a"]
    assert (gpu.gpus, gpu.nodes, gpu.max_seconds) == (4, 8, 172_800)
    assert (gpu.compute, gpu.reason, gpu.attempt_at) == ("not_measured", "queue", MEASURED)
    assert rec.tools == (("gcc", "compiler", "13.2.0"),)


def test_the_raw_body_is_what_the_route_served(world: World) -> None:
    record = world.measure()
    body = site_record.raw_body(world.client)
    assert set(body) == {"site", "status", "flags", "record"}
    assert (body["site"], body["status"], body["record"]) == ("served-name", "measured", record)


def test_an_unverified_caller_reads_nothing(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(HEADERS, "X-User-ID", "")
    world.measure()
    rec = site_record.read(world.client, site=SITE)
    assert (rec.status, rec.partitions) == ("unreadable", ())
    assert rec.error


NODE = {
    "format": 1,
    "collector": "slurm-node/2",
    "cpu": {"arch": "x86_64", "model": "", "sockets": 2, "cores": 64, "threads": 128, "isa": []},
    "memory": {"total_bytes": 540000000000},
    "gpus": [],
    "gpu_devices": 0,
    "interconnect": [],
    "scratch": [],
    "errors": [],
}


def _node_view(world: World, **changed: Any) -> Any:
    """R4's view of gpu-a after the server measured a node answer there."""
    record = world.measure()
    answer = checkup.checked_compute_survey({**NODE, **changed})
    world.store.record = checkup.with_measured(record, "gpu-a", answer, measured_at=MEASURED)
    rec = site_record.read(world.client, site=SITE)
    return next(view for view in rec.partitions if view.name == "gpu-a")


@pytest.mark.parametrize(
    ("part", "pair", "words"),
    [
        ({"bwrap": True, "unshare": False}, (True, False), "could be made"),
        ({"bwrap": False, "unshare": False}, (False, False), "could not be made"),
    ],
    ids=["one-tool", "no-tool"],
)
def test_r4_reads_the_isolation_the_server_measured(
    world: World, part: dict[str, bool], pair: tuple[bool, bool], words: str
) -> None:
    view = _node_view(world, isolation=part)
    assert view.facts.isolation == pair
    assert words in site_record.isolation_text(view.facts)


def test_an_older_collector_reads_as_not_measured(world: World) -> None:
    view = _node_view(world, collector="slurm-node/1")
    assert view.facts.isolation is None
    assert site_record.isolation_text(view.facts) == "build isolation: not measured"
