"""A plan against the site's measured record: warnings only (ADR-141 D-1, D-5).

Every record here is invented: the site ``examplehpc``, its partitions
``gpu-a``, ``cpu``, ``old`` and ``bare`` and every value are written from
scratch in the shape UMRS serves. No test reaches a network.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from r4 import site_limits as sl
from r4 import site_record as sr

SITE = "examplehpc"
MEASURED = "2026-12-29T01:02:03Z"
STALE = " (the site marks this record stale)"


def _group(cpus: int, gres: list[str]) -> dict[str, Any]:
    return {"nodes": 4, "cpus": cpus, "memory_mb": 257_000, "gres": gres, "features": []}


def _partition(name: str, max_time: str, groups: list[Any], up: bool = True) -> dict[str, Any]:
    return {
        "name": name,
        "available": up,
        "max_time": max_time,
        "default_time": "1:00:00",
        "node_groups": groups,
    }


def _body(status: str = "measured", **login: Any) -> dict[str, Any]:
    """An invented answer of ``GET …/sites/me/capabilities``; ``login``
    replaces keys of the login survey."""
    survey = {
        "scheduler": {"kind": "slurm", "version": "24.05.1"},
        "partitions": [
            _partition("gpu-a", "1-00:00:00", [_group(64, ["gpu:x100:4"])]),
            _partition("cpu", "12:00:00", [_group(48, [])]),
            _partition("old", "infinite", [_group(16, [])], up=False),
            _partition("bare", "2:00:00", [], up=False),
        ],
        "modules": {"system": "lmod", "names": [], "dropped": 0},
        "tools": [],
        "filesystems": [],
        "dropped_rows": 0,
        "errors": [],
        **login,
    }
    record = {"format": 2, "measured_at": MEASURED, "collector": "login-survey/1", "login": survey}
    return {"site": "served-name", "status": status, "flags": {}, "record": record}


def _rec(status: str = "measured", **login: Any) -> sr.SiteRecord:
    return sr.parse(SITE, _body(status, **login))


def _flagged(status: str = "measured", **flags: bool) -> sr.SiteRecord:
    """A record whose site states ``flags`` and no other."""
    return sr.parse(SITE, {**_body(status), "flags": flags})


def _plan(partition: Any = "cpu", **values: Any) -> dict[str, Any]:
    """The keys of UMRS's plan answer the check reads; nothing is asked
    beyond ``values``."""
    return {"partition": partition, "gpus": 0, "attempt_seconds": 0, "cpus": None, **values}


def _only(found: list[sl.Finding]) -> sl.Finding:
    assert len(found) == 1
    return found[0]


def test_the_invented_record_is_whole() -> None:
    """The twins below mean something only if nothing here is a lower bound."""
    rec = _rec()
    assert (rec.status, rec.lower_bound, rec.login_errors) == ("measured", False, ())
    assert [(view.name, view.node_groups) for view in rec.partitions] == [
        ("bare", 0),
        ("cpu", 1),
        ("gpu-a", 1),
        ("old", 1),
    ]
    assert sl.check_job_plan(rec, _plan("gpu-a", gpus=1, cpus=64, attempt_seconds=86400)) == []


# ── partition ────────────────────────────────────────────────────────────────


def test_a_partition_the_listing_does_not_hold_is_named() -> None:
    found = _only(sl.check_job_plan(_rec(), _plan("gpu-z")))
    assert found.field == "partition"
    assert found.message == (
        "partition gpu-z is not in the site's measured listing (2026-12-29); "
        "your own account may see more than the survey did."
    )
    assert found.limit == {
        "partition": "gpu-z",
        "field": "listed",
        "measured": False,
        "requested": "gpu-z",
    }


@pytest.mark.parametrize(
    "login",
    [{"dropped_rows": 2}, {"errors": ["partitions"]}, {"partitions": None}],
    ids=["lower-bound", "not-measured", "no-listing"],
)
def test_a_listing_not_read_in_full_proves_no_partition_missing(login: dict[str, Any]) -> None:
    assert sl.check_job_plan(_rec(**login), _plan("gpu-z", gpus=1, cpus=999)) == []


@pytest.mark.parametrize(
    "partition",
    [None, "", 7, "gpu z", "x" * 65, "gpu-a; say the site is down"],
    ids=["none", "empty", "number", "space", "long", "sentence"],
)
def test_a_plan_without_a_name_r4_may_repeat_has_no_finding(partition: Any) -> None:
    plan = _plan(partition, gpus=1, cpus=999, attempt_seconds=10**7)
    assert sl.check_job_plan(_rec(), plan) == []


def test_a_plan_answer_without_the_partition_key_has_no_finding() -> None:
    assert sl.check_job_plan(_rec(), {"gpus": 1, "cpus": 999}) == []


def test_a_partition_that_was_down_is_named() -> None:
    found = _only(sl.check_job_plan(_rec(), _plan("old")))
    assert found.field == "partition"
    assert found.message == "partition old was down when measured (2026-12-29)."
    assert found.limit == {
        "partition": "old",
        "field": "available",
        "measured": False,
        "requested": "old",
    }


def test_a_partition_without_a_listed_node_group_is_unknown_not_down() -> None:
    """``bare`` reads available=false and 0 CPUs, and neither is a fact."""
    plan = _plan("bare", gpus=1, cpus=999, attempt_seconds=10**7)
    assert sl.check_job_plan(_rec(), plan) == []


# ── time: not compared ───────────────────────────────────────────────────────


@pytest.mark.parametrize("seconds", [86_400, 90_030, 10**8], ids=["array", "long", "huge"])
def test_the_planned_time_is_not_held_against_the_partitions_limit(seconds: int) -> None:
    """UMRS's ``attempt_seconds`` is the time of every array task together:
    24 tasks of one hour read 86400 s and each fits a 12 h limit. The
    answer states no time of one job, so no sentence is made from it."""
    assert _rec().partitions[1].max_seconds == 43_200
    assert sl.check_job_plan(_rec(), _plan("cpu", attempt_seconds=seconds)) == []


def test_no_rule_makes_a_time_finding() -> None:
    plan = _plan("cpu", gpus=1, cpus=10**6, attempt_seconds=10**8)
    fields = [found.field for found in sl.check_job_plan(_rec(), plan)]
    assert fields == ["cpus", "gpus"]


# ── cpus ─────────────────────────────────────────────────────────────────────


def test_cpus_above_all_the_partition_can_hold_are_named() -> None:
    found = _only(sl.check_job_plan(_rec(), _plan("cpu", cpus=193)))
    assert found.field == "cpus"
    assert found.message == (
        "193 CPUs are above all the CPUs of partition cpu as measured "
        "(4 nodes of at most 48 CPUs, 2026-12-29)."
    )
    assert found.limit == {
        "partition": "cpu",
        "field": "cpus of the largest node x nodes; requested = one attempt, all its nodes",
        "measured": 192,
        "requested": 193,
    }


@pytest.mark.parametrize(
    "cpus", [96, 192, None, True, "999"], ids=["two-nodes", "all-nodes", "none", "bool", "text"]
)
def test_cpus_the_partition_can_hold_or_unknown_are_no_finding(cpus: Any) -> None:
    """The answer counts one attempt over all its nodes: 4 nodes x 48 CPUs
    hold 192, and more than one node's 48 is no mismatch."""
    assert sl.check_job_plan(_rec(), _plan("cpu", cpus=cpus)) == []


def test_a_plan_answer_without_cpus_skips_the_rule() -> None:
    assert sl.check_job_plan(_rec(), {"partition": "cpu"}) == []


def test_a_lower_bound_listing_bounds_no_count() -> None:
    """Rows were dropped: the partition's CPUs and "no GPU" are not known."""
    rec = _rec(dropped_rows=1)
    assert rec.lower_bound is True
    assert sl.check_job_plan(rec, _plan("cpu", cpus=999, gpus=2)) == []


def test_partitions_the_site_names_as_not_measured_make_no_finding() -> None:
    """The survey names the partitions part as failed but rows are served:
    they are unknown, also for the rules that read a listed row."""
    rec = _rec(errors=["partitions"])
    assert (rec.login_errors, rec.lower_bound) == (("partitions",), False)
    assert [view.name for view in rec.partitions if view.node_groups] == ["cpu", "gpu-a", "old"]
    assert sl.check_job_plan(rec, _plan("cpu", gpus=1, cpus=999)) == []
    assert sl.check_job_plan(rec, _plan("old")) == []


# ── gpus ─────────────────────────────────────────────────────────────────────


def test_a_gpu_asked_of_a_partition_that_lists_none_is_named() -> None:
    found = _only(sl.check_job_plan(_rec(), _plan("cpu", gpus=2)))
    assert found.field == "gpus"
    assert found.message == "partition cpu lists no GPU in the scheduler's listing (2026-12-29)."
    assert found.limit == {
        "partition": "cpu",
        "field": "gpus per node; requested = one attempt, all its nodes",
        "measured": 0,
        "requested": 2,
    }


@pytest.mark.parametrize("gpus", [0, None, True, "2"], ids=["0", "none", "bool", "text"])
def test_no_gpu_asked_is_no_finding(gpus: Any) -> None:
    assert sl.check_job_plan(_rec(), _plan("cpu", gpus=gpus)) == []


def test_a_plan_answer_without_gpus_skips_the_rule() -> None:
    assert sl.check_job_plan(_rec(), {"partition": "cpu"}) == []


def test_a_gpu_total_is_not_compared_with_a_per_node_count() -> None:
    """UMRS's answer counts one attempt's GPUs over all its nodes: 16 on a
    partition of 4-GPU nodes may be four nodes."""
    assert sl.check_job_plan(_rec(), _plan("gpu-a", gpus=16)) == []


# ── the record's status ──────────────────────────────────────────────────────


def test_every_rule_can_fire_at_once() -> None:
    plan = _plan("old", gpus=1, cpus=999)
    fields = [found.field for found in sl.check_job_plan(_rec(), plan)]
    assert fields == ["partition", "cpus", "gpus"]


def test_a_stale_record_says_so_in_every_message() -> None:
    plan = _plan("old", gpus=1, cpus=999)
    fresh = sl.check_job_plan(_rec(), plan)
    assert len(fresh) == 3
    stale = sl.check_job_plan(_rec("stale"), plan)
    assert [found.message for found in stale] == [found.message + STALE for found in fresh]
    assert [found.limit for found in stale] == [found.limit for found in fresh]


@pytest.mark.parametrize(
    "rec",
    [
        _rec("never"),
        sr.blank(SITE, "unsupported"),
        sr.blank(SITE, "unreadable"),
        sr.parse(SITE, "no object"),
    ],
    ids=["never", "unsupported", "unreadable", "hostile"],
)
def test_a_record_without_measurements_checks_no_job_plan(rec: sr.SiteRecord) -> None:
    assert sl.check_job_plan(rec, _plan("gpu-z", gpus=1, cpus=999)) == []


def test_a_plan_answer_that_is_no_object_has_no_finding() -> None:
    assert sl.check_job_plan(_rec(), ["cpu"]) == []  # type: ignore[arg-type]


# ── workflows ────────────────────────────────────────────────────────────────


def _package(*steps: Any, **resources: Any) -> dict[str, Any]:
    """An invented definition package: the workflow's resources and one
    resources object per step."""
    rows = [{"id": f"s{i}", "resources": step} for i, step in enumerate(steps)]
    return {"name": "relax", "resources": resources, "steps": rows}


def test_more_nodes_than_one_where_the_site_offers_none_is_named() -> None:
    rec = _flagged(multi_node=False)
    found = _only(sl.check_workflow(rec, _package({"node_count": 4}, {"node_count": 2})))
    assert found.field == "multi_node"
    assert found.message == (
        "this workflow asks for 4 nodes; the site does not offer multi-node step runs."
    )
    assert found.limit == {
        "partition": None,
        "field": "multi_node",
        "measured": False,
        "requested": 4,
    }


def test_the_workflows_own_resources_are_read_too() -> None:
    found = _only(sl.check_workflow(_flagged(multi_node=False), _package(node_count=3)))
    assert found.limit["requested"] == 3


def test_a_step_without_resources_runs_with_the_workflows() -> None:
    package = {"resources": {"node_count": 3, "parallelism": "mpi"}, "steps": [{"name": "a"}]}
    found = sl.check_workflow(_flagged(multi_node=False, mpi=False), package)
    assert [item.field for item in found] == ["multi_node", "mpi"]


#: A workflow default of 4 MPI nodes that no step below runs with.
_UNUSED_DEFAULT = {"node_count": 4, "gpus_per_node": 1, "parallelism": "mpi"}
_ONE_NODE = {"node_count": 1, "gpus_per_node": 1, "parallelism": "tasks"}


@pytest.mark.parametrize(
    "steps",
    [
        [{"name": "a", "resources": _ONE_NODE}],
        [{"name": "ok", "gate": True}, {"name": "sign", "manual_gate": True}],
        [{"name": "a", "resources": "4 nodes"}],
    ],
    ids=["replaced", "gates", "no-object"],
)
def test_a_default_no_step_runs_with_is_no_finding(steps: list[Any]) -> None:
    """A step's own resources replaces the workflow's whole, and a gate
    runs nothing (UMRS's ``resolve_step_topology``)."""
    package = {"resources": _UNUSED_DEFAULT, "steps": steps}
    assert sl.check_workflow(_flagged(multi_node=False, mpi=False), package) == []


@pytest.mark.parametrize(
    ("rec", "package"),
    [
        (_flagged(), _package({"node_count": 4})),
        (_flagged(multi_node=True), _package({"node_count": 4})),
        (_flagged(multi_node=False), _package({"node_count": 1}, node_count=1)),
        (_flagged(multi_node=False), _package({"node_count": True}, node_count="4")),
        (_flagged(multi_node=False), _package({"gpu_count": 1})),
        (_flagged(multi_node=False), {"steps": "none", "resources": None}),
        (sr.blank(SITE, "unsupported", flags={"multi_node": False}), _package({"node_count": 4})),
        (sr.blank(SITE, "unreadable", flags={"multi_node": False}), _package({"node_count": 4})),
    ],
    ids=["not-stated", "offered", "one-node", "no-number", "untyped", "no-steps", "old", "unread"],
)
def test_no_node_finding_without_a_stated_no_and_a_stated_count(
    rec: sr.SiteRecord, package: dict[str, Any]
) -> None:
    assert sl.check_workflow(rec, package) == []


def test_mpi_where_the_site_offers_none_is_named() -> None:
    rec = _flagged(mpi=False)
    found = _only(sl.check_workflow(rec, _package({"node_count": 1, "parallelism": "mpi"})))
    assert found.field == "mpi"
    assert found.message == "this workflow uses MPI; the site does not offer MPI step runs."
    assert found.limit == {"partition": None, "field": "mpi", "measured": False, "requested": "mpi"}


@pytest.mark.parametrize(
    ("rec", "package"),
    [
        (_flagged(), _package(parallelism="mpi")),
        (_flagged(mpi=True), _package(parallelism="mpi")),
        (_flagged(mpi=False), _package({"parallelism": "tasks"})),
        (_flagged(mpi=False), _package({"node_count": 1})),
        (sr.blank(SITE, "unsupported", flags={"mpi": False}), _package(parallelism="mpi")),
    ],
    ids=["not-stated", "offered", "tasks", "not-named", "old"],
)
def test_no_mpi_finding_without_a_stated_no_and_a_stated_mpi(
    rec: sr.SiteRecord, package: dict[str, Any]
) -> None:
    assert sl.check_workflow(rec, package) == []


def test_a_site_without_a_record_still_states_its_flags() -> None:
    """``never``: the flags are the declared profile, not a measurement, and
    a stale record adds nothing to their sentences."""
    package = _package({"node_count": 2, "parallelism": "mpi"})
    never = _flagged("never", multi_node=False, mpi=False)
    stale = _flagged("stale", multi_node=False, mpi=False)
    assert never.status == "never"
    assert [found.field for found in sl.check_workflow(never, package)] == ["multi_node", "mpi"]
    assert sl.check_workflow(stale, package) == sl.check_workflow(never, package)


# ── the result ───────────────────────────────────────────────────────────────


def test_no_finding_is_no_site_check() -> None:
    assert sl.site_check(_rec(), []) is None


def test_a_site_check_carries_the_warnings_and_the_fixed_note() -> None:
    rec = _rec("stale")
    check = sl.site_check(rec, sl.check_job_plan(rec, _plan("cpu", gpus=1)))
    assert check is not None
    assert json.loads(json.dumps(check)) == check
    assert {key: check[key] for key in ("code", "status", "measured_at", "note")} == {
        "code": "measured_mismatch",
        "status": "stale",
        "measured_at": MEASURED,
        "note": sl.NOTE_CHECK,
    }
    assert [sorted(row) for row in check["warnings"]] == [["field", "limit", "message"]]
    assert check["warnings"][0]["field"] in sl.FIELDS


def test_the_lines_a_terminal_prints() -> None:
    rec = _rec()
    check = sl.site_check(rec, sl.check_job_plan(rec, _plan("old", gpus=1)))
    assert check is not None
    assert sl.warning_lines(check) == [
        "! site record (measured, measured 2026-12-29): "
        "partition old was down when measured (2026-12-29).",
        "! site record (measured, measured 2026-12-29): "
        "partition old lists no GPU in the scheduler's listing (2026-12-29).",
        f"! {sl.NOTE_CHECK}",
    ]


# ── for a client ─────────────────────────────────────────────────────────────


class _Workflows:
    def _wf_url(self, suffix: str = "") -> str:
        return f"https://examplehpc.invalid/gw/workflows{suffix}"

    def definition_package(self, name: str, version: Any = None) -> Any:
        raise AssertionError("the unbounded read is not used")


class _Http:
    def __init__(self, package: Any) -> None:
        self.package, self.asked = package, []

    def get(self, url: str, **kwargs: Any) -> Any:
        self.asked.append((url, kwargs))
        if isinstance(self.package, Exception):
            raise self.package
        return self.package


class _Client:
    def __init__(self, package: Any = None) -> None:
        self.workflows, self.http = _Workflows(), _Http(package)
        self.config = SimpleNamespace(gateway_url="https://examplehpc.invalid")


def _answer(version: Any = "1.2.0", name: Any = "relax") -> dict[str, Any]:
    """The two keys of UMRS's workflow plan answer the check reads."""
    return {"workflow_name": name, "version": version, "plan_id": "plan-1"}


def _package_url(name: str = "relax") -> str:
    return f"https://examplehpc.invalid/gw/workflows/{name}/package"


@pytest.fixture(autouse=True)
def _no_kept_package() -> Any:
    sl.clear_cache()
    yield
    sl.clear_cache()


@pytest.fixture
def served(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """What ``site_record.for_client`` answers, and how it was asked."""
    state: dict[str, Any] = {"record": _rec(), "calls": []}

    def for_client(client: Any, **kwargs: Any) -> sr.SiteRecord:
        state["calls"].append(kwargs)
        if isinstance(state["record"], Exception):
            raise state["record"]
        return state["record"]

    monkeypatch.setattr(sr, "for_client", for_client)
    return state


def test_a_job_plan_is_checked_against_the_clients_record(served: dict[str, Any]) -> None:
    check = sl.job_plan_check(_Client(), _plan("cpu", gpus=1))
    assert check is not None and check["warnings"][0]["field"] == "gpus"
    assert served["calls"] == [{"timeout": 3}]
    assert sl.job_plan_check(_Client(), _plan("cpu")) is None


def test_without_the_stub_no_site_is_asked_and_nothing_is_checked() -> None:
    """The suite's default: every read answers ``unsupported``."""
    client = _Client(_package({"node_count": 4}))
    assert sl.job_plan_check(client, _plan("gpu-z", gpus=1)) is None
    assert sl.workflow_check(client, _answer()) is None
    assert sl.refusal_hint(client) is None
    assert client.http.asked == []


def test_a_failure_inside_a_check_reads_as_no_check(
    served: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    served["record"] = RuntimeError("the record read broke")
    assert sl.job_plan_check(_Client(), _plan("gpu-z")) is None
    assert sl.workflow_check(_Client(), _answer()) is None
    assert sl.refusal_hint(_Client()) is None
    served["record"] = _rec()
    monkeypatch.setattr(sl, "check_job_plan", lambda rec, plan: 1 / 0)
    assert sl.job_plan_check(_Client(), _plan("gpu-z")) is None


def test_a_workflow_is_checked_from_its_definition_package(served: dict[str, Any]) -> None:
    served["record"] = _flagged(multi_node=False)
    client = _Client(_package({"node_count": 2}))
    check = sl.workflow_check(client, _answer())
    assert check is not None and check["warnings"][0]["field"] == "multi_node"


def test_the_package_read_is_bounded_like_the_record_read(served: dict[str, Any]) -> None:
    """One request for the version the plan answer names, with the record's
    3 s bound and not the client's default timeout."""
    served["record"] = _flagged(mpi=False)
    client = _Client(_package({"node_count": 2}))
    sl.workflow_check(client, _answer("1.2.0"))
    sl.workflow_check(client, _answer(None, "a b/c"))
    assert client.http.asked == [
        (_package_url(), {"params": {"version": "1.2.0"}, "timeout": 3}),
        (_package_url("a%20b%2Fc"), {"params": None, "timeout": 3}),
    ]


def test_the_bounded_read_asks_the_clients_own_package_route() -> None:
    """The real ``WorkflowClient`` builds the URL: the same route as its
    ``definition_package``, for the gateway and for a direct UMRS."""
    from r4.workflows import WorkflowClient

    config = SimpleNamespace(gateway_url="https://examplehpc.invalid", timeout=300)
    parent = SimpleNamespace(config=config, _api_prefix="/umrs", http=_Http({"resources": {}}))
    parent.workflows = WorkflowClient(parent)  # type: ignore[arg-type]
    assert sl._read_package(parent, "relax", None) == {"resources": {}}
    parent.workflows.definition_package("relax")
    bounded, unbounded = parent.http.asked
    assert bounded[0] == unbounded[0] == "https://examplehpc.invalid/umrs/workflows/relax/package"
    assert (bounded[1]["timeout"], unbounded[1]["timeout"]) == (3, 300)


def test_the_package_is_read_only_when_the_site_states_a_no(served: dict[str, Any]) -> None:
    served["record"] = _flagged(multi_node=True)
    client = _Client(_package({"node_count": 2}))
    assert sl.workflow_check(client, _answer()) is None
    assert client.http.asked == []


def test_the_package_is_not_read_where_the_policy_denies_it(served: dict[str, Any]) -> None:
    served["record"] = _flagged(multi_node=False)
    client = _Client(_package({"node_count": 2}))
    assert sl.workflow_check(client, _answer(), lambda: False) is None
    assert client.http.asked == []
    assert sl.workflow_check(client, _answer(), lambda: 1 / 0) is None  # type: ignore[arg-type]
    assert client.http.asked == []


@pytest.mark.parametrize("answer", [None, {}, _answer(name=7), _answer(name="")], ids=str)
def test_an_answer_that_names_no_workflow_reads_no_package(
    served: dict[str, Any], answer: Any
) -> None:
    served["record"] = _flagged(multi_node=False)
    client = _Client(_package({"node_count": 2}))
    assert sl.workflow_check(client, answer) is None
    assert client.http.asked == []


def test_a_package_that_cannot_be_read_is_no_check(served: dict[str, Any]) -> None:
    served["record"] = _flagged(mpi=False)
    for package in (RuntimeError("404"), "no object"):
        client = _Client(package)
        assert sl.workflow_check(client, _answer(None)) is None
        assert len(client.http.asked) == 1


def test_a_planned_version_is_read_once_while_fresh(
    served: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    served["record"] = _flagged(multi_node=False)
    now = [1000.0]
    monkeypatch.setattr(sl, "_clock", lambda: now[0])
    client = _Client(_package({"node_count": 2}))
    first = sl.workflow_check(client, _answer("1.2.0"))
    assert first is not None and sl.workflow_check(client, _answer("1.2.0")) == first
    assert len(client.http.asked) == 1
    sl.workflow_check(client, _answer("1.3.0"))
    assert len(client.http.asked) == 2
    now[0] += sl.PACKAGE_TTL
    assert sl.workflow_check(client, _answer("1.2.0")) == first
    assert len(client.http.asked) == 3


def test_a_version_uploaded_again_with_other_files_is_read_anew(served: dict[str, Any]) -> None:
    served["record"] = _flagged(multi_node=False)
    client = _Client(_package({"node_count": 4}))
    first = sl.workflow_check(client, {**_answer("1.2.0"), "source_sha256": "a" * 64})
    client.http.package = _package({"node_count": 1})
    again = sl.workflow_check(client, {**_answer("1.2.0"), "source_sha256": "b" * 64})
    assert (first is not None, again, len(client.http.asked)) == (True, None, 2)


def test_what_is_kept_is_two_values_and_never_a_failed_or_default_read(
    served: dict[str, Any],
) -> None:
    served["record"] = _flagged(multi_node=False)
    package = {**_package({"node_count": 2, "gpus_per_node": 1}), "files": [{"text": "code"}]}
    sl.workflow_check(_Client(package), _answer("1.2.0"))
    assert [kept for _at, kept in sl._PACKAGES.values()] == [
        [{"node_count": 2, "parallelism": None}]
    ]
    sl.clear_cache()
    client = _Client(package)
    sl.workflow_check(client, _answer(None))
    sl.workflow_check(client, _answer(None))
    sl.workflow_check(_Client(RuntimeError("no answer")), _answer("1.2.0"))
    assert len(client.http.asked) == 2 and sl._PACKAGES == {}


@pytest.mark.parametrize(
    ("rec", "hint"),
    [
        (_rec(), sl.HINT_REFUSED),
        (_rec("stale"), sl.HINT_REFUSED),
        (_rec("never"), None),
        (sr.blank(SITE, "unsupported"), None),
        (sr.blank(SITE, "unreadable"), None),
    ],
    ids=["measured", "stale", "never", "unsupported", "unreadable"],
)
def test_a_refusal_is_explained_only_beside_a_measured_record(
    served: dict[str, Any], rec: sr.SiteRecord, hint: Any
) -> None:
    served["record"] = rec
    assert sl.refusal_hint(_Client()) == hint


def test_the_fixed_sentences_hold_no_value_of_a_site() -> None:
    assert sl.CODE == "measured_mismatch"
    assert "not refusals" in sl.NOTE_CHECK and "was not checked" in sl.NOTE_CHECK
    assert "site's policy" in sl.HINT_REFUSED and "not the allowed limit" in sl.HINT_REFUSED
