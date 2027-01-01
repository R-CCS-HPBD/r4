"""X2 route inventory audit tests — baseline coverage + drift detection."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

from tools import route_inventory
from tools.route_inventory import (
    _auth_note,
    _norm_method,
    _route_auth,
    cmd_annotate,
    cmd_generate,
)


class TestAuthNote:
    def test_whitelist_covers_health_metrics_readiness(self):
        assert _auth_note(None, "/health").startswith("open")
        assert _auth_note(None, "/metrics").startswith("open")
        assert _auth_note(None, "/readiness").startswith("open")

    def test_umrs_web_open_only_for_the_static_mount_and_probes(self):
        # H-1 (2026-10-18): the "/umrs/web" prefix whitelist marked every
        # dashboard route open, though each one resolves the gateway-verified
        # caller (401 in strict mode). Only the static shell, /health and
        # /metrics are open by design now; this pin used to expect "open"
        # for /umrs/web/dashboard/overview.
        assert _auth_note(None, "/umrs/web").startswith("open")
        assert _auth_note(None, "/umrs/web/dashboard/health").startswith("open")
        assert _auth_note(None, "/umrs/web/dashboard/metrics").startswith("open")
        assert _auth_note(None, "/umrs/web/dashboard/overview") == "unknown"
        assert _auth_note(None, "/umrs/web/dashboard/jobs") == "unknown"

    def test_umrs_web_overview_resolves_to_verified(self):
        from umrs.api.web_dashboard import get_overview

        assert _auth_note(get_overview, "/umrs/web/dashboard/overview") == "verified"

    def test_route_level_scope_dependency_resolves_to_verified(self):
        from fastapi import APIRouter, Depends
        from umrs.api._scope_identity import get_caller_scope

        router = APIRouter()

        @router.get("/umrs/x", dependencies=[Depends(get_caller_scope)])
        def handler():  # pragma no-cover
            return {}

        route = router.routes[0]
        assert _route_auth(route, handler, "/umrs/x") == "verified"

    def test_same_named_local_resolver_is_not_verified(self):
        # Review follow-up: a resolver is "verified" by its qualified name, not
        # its bare __name__; a router-local get_caller reading an unsigned
        # header must stay "unknown" (so `check` still fails on it).
        from fastapi import APIRouter, Depends, Header

        def get_caller(x_user_id: str = Header(None)):  # pragma no-cover
            return x_user_id

        def handler(caller=Depends(get_caller)):  # pragma no-cover
            return {}

        router = APIRouter()
        router.add_api_route("/umrs/y", handler, dependencies=[Depends(get_caller)])
        assert _auth_note(handler, "/umrs/y") == "unknown"
        assert _route_auth(router.routes[0], handler, "/umrs/y") == "unknown"

    def test_canonical_resolvers_are_verified(self):
        from fastapi import Depends
        from umrs.api._scope_identity import get_caller_scope
        from umrs.api._verified_headers import get_caller, get_verified_caller
        from umrs.api.files import get_project_id
        from umrs.api.models import get_access_context

        for resolver in (
            get_caller_scope,
            get_caller,
            get_verified_caller,
            get_project_id,
            get_access_context,
        ):

            def handler(caller=Depends(resolver)):  # pragma no-cover
                return caller

            assert _auth_note(handler, "/umrs/z") == "verified", resolver

    def test_docstring_auth_marker_resolves(self):
        def handler():
            """X. # auth: verified"""
            pass

        assert _auth_note(handler, "/x") == "verified"

    def test_plain_endpoint_unknown(self):
        def handler():  # pragma no-cover
            """Plain, no marker"""

        assert _auth_note(handler, "/umrs/x") == "unknown"

    def test_token_parameter_flagged_suspect(self):
        def handler(authorization: str | None = None):  # pragma no-cover
            pass

        assert _auth_note(handler, "/umrs/x") == "suspect-param"


class TestNormMethod:
    def test_options_drop_head_dedup(self):
        assert _norm_method({"GET", "POST", "OPTIONS", "HEAD"}) == ["GET", "POST"]
        assert _norm_method({"POST"}) == ["POST"]
        assert _norm_method(set()) == ["GET"]


class TestInventoryBaseline:
    def test_baseline_is_well_formed(self):
        path = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
        data = json.loads(path.read_text())
        keys = {(row["path"], tuple(row["methods"])) for row in data["routes"]}
        # Duplicates (same path+method distinct register separately) are
        # acceptable — hold out for DRY duplicates across router mounts.
        assert len(keys) >= len(data["routes"]) - 2
        assert all(row["auth"] for row in data["routes"])
        assert any(k[0].startswith("/umrs/") for k in keys)

    def test_baseline_fully_annotated(self):
        """Zero-unknown floor: every baseline row carries a concrete note."""
        path = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
        data = json.loads(path.read_text())
        unknown = [r for r in data["routes"] if r["auth"] == "unknown"]
        assert unknown == [], f"{len(unknown)} routes still un-annotated"


_SYNTH_ROWS = {
    "fresh": [
        {"path": "/health", "methods": ["GET"], "router": "m", "auth": "open(white)"},
        {"path": "/umrs/jobs", "methods": ["GET"], "router": "m", "auth": "unknown"},
    ],
    "mixed": [
        {"path": "/health", "methods": ["GET"], "router": "m", "auth": "open(white)"},
        {"path": "/umrs/jobs", "methods": ["GET"], "router": "m", "auth": "unknown"},
        {"path": "/umrs/x", "methods": ["POST"], "router": "m", "auth": "unknown"},
    ],
}


@pytest.fixture()
def synth_inventory(monkeypatch):
    def _set(rows_key: str) -> None:
        rows = [dict(r) for r in _SYNTH_ROWS[rows_key]]
        monkeypatch.setattr(route_inventory, "build_inventory", lambda: rows)

    return _set


class TestGenerateMerge:
    def _seed(self, out: Path) -> None:
        out.write_text(
            json.dumps(
                {
                    "routes": [
                        {
                            "path": "/umrs/jobs",
                            "methods": ["GET"],
                            "router": "m",
                            "auth": "edge-auth(nginx)",
                        }
                    ],
                    "summary": {},
                }
            )
        )

    def test_generate_merges_existing_notes(self, tmp_path, synth_inventory):
        out = tmp_path / "base.json"
        self._seed(out)
        synth_inventory("mixed")
        assert cmd_generate(out) == 0
        written = json.loads(out.read_text())
        notes = {r["path"]: r["auth"] for r in written["routes"]}
        assert notes["/umrs/jobs"] == "edge-auth(nginx)"  # preserved
        assert notes["/umrs/x"] == "unknown"  # new row keeps inferred
        assert written["summary"]["edge-auth(nginx)"] == 1
        assert written["summary"]["unknown"] == 1

    def test_concrete_inference_supersedes_unknown_prior(self):
        rows = [{"path": "/umrs/jobs", "methods": ["GET"], "auth": "verified"}]
        prior = {"routes": [{"path": "/umrs/jobs", "methods": ["GET"], "auth": "unknown"}]}

        assert route_inventory._merged_rows(rows, prior)[0]["auth"] == "verified"

    def test_generate_fresh_ignores_existing_notes(self, tmp_path, synth_inventory):
        out = tmp_path / "base.json"
        self._seed(out)
        synth_inventory("fresh")
        assert cmd_generate(out, fresh=True) == 0
        written = json.loads(out.read_text())
        notes = {r["path"]: r["auth"] for r in written["routes"]}
        assert notes["/umrs/jobs"] == "unknown"  # re-inferred


class TestAnnotate:
    def test_annotate_rewrites_matching_rows(self, tmp_path, synth_inventory):
        out = tmp_path / "base.json"
        synth_inventory("fresh")
        cmd_generate(out, fresh=True)
        assert cmd_annotate(out, "unknown", "edge-auth(nginx)") == 0
        written = json.loads(out.read_text())
        assert all(r["auth"] != "unknown" for r in written["routes"])
        assert written["summary"]["edge-auth(nginx)"] == 1

    def test_annotate_no_match_is_noop(self, tmp_path, synth_inventory):
        out = tmp_path / "base.json"
        synth_inventory("fresh")
        cmd_generate(out, fresh=True)
        assert cmd_annotate(out, "bogus-note", "edge-auth(nginx)") == 0
        written = json.loads(out.read_text())
        assert any(r["auth"] == "unknown" for r in written["routes"])

    def test_annotate_unknown_note_rejected(self, tmp_path, synth_inventory):
        out = tmp_path / "base.json"
        synth_inventory("fresh")
        cmd_generate(out, fresh=True)
        assert cmd_annotate(out, "open(white)", "unknown") == 1


class TestDecisionWave3JoinRows:
    """Wave 2/3 join (2026-11-27): the routes A105-S6a and S-D37-3 added are
    in the baseline, and the summary counts its rows. The executions list
    resolves the caller through ``get_caller_identity``, which the auditor
    does not infer, so ``check`` failed on it as a new unauthed route."""

    _BASE = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
    JOIN_ROUTES = {
        ("/umrs/workflows/executions", ("GET",)),
        ("/umrs/infer/leases", ("POST",)),
        ("/umrs/infer/leases/{lease_id}", ("DELETE",)),
    }

    def _data(self):
        return json.loads(self._BASE.read_text())

    def test_join_routes_are_registered(self):
        keys = {(row["path"], tuple(row["methods"])) for row in self._data()["routes"]}
        assert keys >= self.JOIN_ROUTES

    def test_summary_counts_the_rows(self):
        data = self._data()
        counts: dict[str, int] = {}
        for row in data["routes"]:
            counts[row["auth"]] = counts.get(row["auth"], 0) + 1
        assert data["summary"] == counts


class TestIssue983BaselineReconciliation:
    """U3 S4a retirements and later mounted routes share one full-app baseline."""

    _BASE = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
    _RETIRED = {
        ("POST", "/umrs/companion/chat"),
        ("GET", "/umrs/companion/turns/{attempt_id}"),
        ("GET", "/umrs/companion/turns/{attempt_id}/events"),
        ("POST", "/umrs/companion/workers"),
        ("GET", "/umrs/companion/workers/{registry_key}"),
    }
    _CURRENT = {
        ("POST", "/umrs/admin/sessions/{session_id}/pause"),
        ("POST", "/umrs/admin/sessions/{session_id}/resume"),
        ("POST", "/umrs/companion/sessions"),
        ("GET", "/umrs/companion/sessions/{session_id}/events"),
        ("POST", "/umrs/companion/sessions/{session_id}/rail/view-ops"),
        ("GET", "/umrs/files/metadata/{key:path}"),
        ("GET", "/umrs/workflows/executions/{execution_id}/outputs"),
    }

    def _keys(self) -> set[tuple[str, str]]:
        data = json.loads(self._BASE.read_text())
        return {(method, row["path"]) for row in data["routes"] for method in row["methods"]}

    def test_retired_companion_worker_routes_are_absent(self):
        assert self._keys().isdisjoint(self._RETIRED)

    def test_later_full_app_routes_are_registered(self):
        assert self._keys() >= self._CURRENT


_LOOKUP_BODY = {
    "bucket": "example-bucket",
    "items": [{"rel_path": "a.bin", "size": 0, "sha256": "0" * 64}],
}
_FORGED = {
    "X-User-ID": "someone",
    "X-Verified-Project-ID": "example",
    "X-Verified-Is-Admin": "true",
    "X-Verified-HMAC": "f" * 64,
}


class _EmptyManifestStore:
    """A store the refused calls must not get an answer from."""

    def get(self, _manifest_id):
        return None

    def list(self, **_filters):
        return []


@pytest.fixture()
def strict_client(monkeypatch):
    """The three routers in process, in strict mode, with no real store."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from umrs.api import intake_uploads, media, models

    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    monkeypatch.setattr(intake_uploads, "_store", _EmptyManifestStore())
    app = FastAPI()
    for module in (intake_uploads, media, models):
        app.include_router(module.router)
    app.dependency_overrides[models.get_model_store] = lambda: None
    return TestClient(app)


class TestIssue3301RoutesRefuseAnonymous:
    """Issue #3301: six routes were filed as unauthenticated. Each one answers
    401 in strict mode, and the baseline records them as verified."""

    _BASE = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
    _MANIFEST = "/umrs/uploads/manifests/{manifest_id}"
    # baseline path, method, the URL to call, the JSON body
    _ROUTES = (
        ("/umrs/media/playable", "GET", "/umrs/media/playable?bucket=b&key=k", None),
        ("/umrs/models/{model_id}/workflow", "POST", "/umrs/models/m/workflow", None),
        ("/umrs/uploads/lookup", "POST", "/umrs/uploads/lookup", _LOOKUP_BODY),
        ("/umrs/uploads/manifests", "GET", "/umrs/uploads/manifests", None),
        (_MANIFEST, "DELETE", "/umrs/uploads/manifests/x", None),
        (f"{_MANIFEST}/parts/{{part_no}}", "PUT", "/umrs/uploads/manifests/x/parts/1", None),
    )

    @pytest.mark.parametrize(
        "headers",
        [{}, {"X-Project-ID": "example"}, _FORGED],
        ids=["no-identity", "bare-project", "forged-signature"],
    )
    @pytest.mark.parametrize(
        ("method", "url", "body"),
        [route[1:] for route in _ROUTES],
        ids=[f"{route[1]} {route[0]}" for route in _ROUTES],
    )
    def test_strict_mode_refuses_the_caller(self, strict_client, method, url, body, headers):
        response = strict_client.request(method, url, json=body, headers=headers)

        assert response.status_code == 401, response.text
        assert "gateway-verified" in response.text.lower()

    def _notes(self) -> dict[tuple[str, str], str]:
        data = json.loads(self._BASE.read_text())
        return {
            (row["path"], method): row["auth"]
            for row in data["routes"]
            for method in row["methods"]
        }

    def test_baseline_records_them_as_verified(self):
        notes = self._notes()
        found = {route[:2]: notes.get(route[:2]) for route in self._ROUTES}
        assert set(found.values()) == {"verified"}, found

    def test_retired_part_routes_are_absent(self):
        """Issue #983: the presign and client-confirmed part routes are gone."""
        part = f"{self._MANIFEST}/parts/{{part_no}}"
        assert self._notes().keys().isdisjoint({(part, "POST"), (f"{part}/presign", "POST")})


@pytest.fixture()
def graph_client(monkeypatch):
    """The graph router in strict mode, with one project graph of alice's."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from umrs.api import knowledge_agent_reads, knowledge_graphs
    from umrs.knowledge.graph_registry import KnowledgeGraphMeta

    async def no_rows(*_args, **_kwargs):
        return []

    async def no_count(*_args, **_kwargs):
        return 0

    @asynccontextmanager
    async def connection(**_kwargs):
        yield SimpleNamespace(execute=no_rows, transaction=connection)

    pool = SimpleNamespace(acquire=connection)

    async def knowledge_pool(*_args, **_kwargs):
        return pool

    graph = KnowledgeGraphMeta("g", "g", owner_id="alice", project_id="p1")
    registry = SimpleNamespace(resolve_graph=lambda _identifier: graph)
    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    for module in (knowledge_graphs, knowledge_agent_reads):
        monkeypatch.setattr(module, "_registry", lambda _request: registry)
    store = SimpleNamespace(list_graph_neighbors=no_rows, count_graph_neighbors=no_count)
    monkeypatch.setattr(knowledge_agent_reads, "_knowledge_pool", knowledge_pool)
    monkeypatch.setattr(knowledge_agent_reads, "_knowledge_store", lambda _pool, _reads: store)
    monkeypatch.setattr(knowledge_graphs, "_claim_rows", lambda *_a, **_k: [])
    empty = knowledge_graphs._empty_schema_summary
    monkeypatch.setattr(knowledge_graphs, "_schema_summary", lambda *_a: empty())
    app = FastAPI()
    app.include_router(knowledge_graphs.router)
    app.include_router(knowledge_agent_reads.router)
    return TestClient(app)


@pytest.mark.parametrize("part", ["claims", "schema", "neighbors?node_id=n"])
class TestGraphReadRoutes:
    """These routes check the caller in their body, which the audit cannot see."""

    @pytest.mark.parametrize(
        "headers",
        [{}, {"X-Project-ID": "p1", "X-User-ID": "alice"}, _FORGED],
        ids=["no-identity", "bare-headers", "forged-signature"],
    )
    def test_strict_mode_refuses_the_caller(self, graph_client, part, headers):
        response = graph_client.get(f"/umrs/knowledge/graphs/g/{part}", headers=headers)

        assert response.status_code == 401, response.text

    @pytest.mark.parametrize(("project", "status"), [("p1", 200), ("p2", 404)])
    def test_only_the_graphs_readers_get_it(self, graph_client, monkeypatch, part, project, status):
        from umrs.api import knowledge_agent_reads, knowledge_graphs
        from umrs.knowledge.access_scope import CallerScope

        scope = CallerScope(user_id="bob", project_id=project)
        for module in (knowledge_graphs, knowledge_agent_reads):
            monkeypatch.setattr(module, "get_caller_scope", lambda _request: scope)

        assert graph_client.get(f"/umrs/knowledge/graphs/g/{part}").status_code == status


_AGENT_GRAPH_READS = [
    ("POST", "find"),
    ("GET", "nodes/n"),
    ("GET", "nodes/n/lineage"),
    ("GET", "path?a=a&b=b"),
]


@pytest.fixture()
def agent_graph_client(monkeypatch):
    """The agent graph reads in strict mode; 418 says that a caller passed the check."""
    from fastapi import FastAPI, HTTPException
    from fastapi.testclient import TestClient
    from umrs.api import knowledge_agent_find, knowledge_agent_reads
    from umrs.knowledge.graph_registry import KnowledgeGraphMeta

    async def passed(_request):
        raise HTTPException(418)

    graph = KnowledgeGraphMeta("g", "g", owner_id="alice", project_id="p1")
    registry = SimpleNamespace(resolve_graph=lambda _identifier: graph)
    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    monkeypatch.setattr(knowledge_agent_find, "_registry", lambda _request: registry)
    app = FastAPI()
    for module in (knowledge_agent_find, knowledge_agent_reads):
        monkeypatch.setattr(module, "_knowledge_pool", passed)
        app.include_router(module.router)
    return TestClient(app)


def _agent_read(client, method, part, headers=None):
    body = {} if method == "POST" else None
    url = f"/umrs/knowledge/graphs/g/{part}"
    return client.request(method, url, json=body, headers=headers).status_code


@pytest.mark.parametrize(("method", "part"), _AGENT_GRAPH_READS)
class TestAgentGraphReads:
    """``find``, ``node``, ``lineage`` and ``path`` check the caller in their body too."""

    @pytest.mark.parametrize(
        "headers",
        [{}, {"X-Project-ID": "p1", "X-User-ID": "alice"}, _FORGED],
        ids=["no-identity", "bare-headers", "forged-signature"],
    )
    def test_strict_mode_refuses_the_caller(self, agent_graph_client, method, part, headers):
        assert _agent_read(agent_graph_client, method, part, headers) == 401

    @pytest.mark.parametrize(("project", "status"), [("p1", 418), ("p2", 404)])
    def test_only_the_graphs_readers_pass(
        self, agent_graph_client, monkeypatch, method, part, project, status
    ):
        from umrs.api import knowledge_agent_find
        from umrs.knowledge.access_scope import CallerScope

        scope = CallerScope(user_id="bob", project_id=project)
        monkeypatch.setattr(knowledge_agent_find, "get_caller_scope", lambda _request: scope)
        assert _agent_read(agent_graph_client, method, part) == status


_JOB_PLAN_ROUTES = [
    ("POST", "/umrs/jobs/plan", {"spec": {"script_path": "/work/run.sh"}}),
    ("POST", "/umrs/jobs/commit", {"signed": {}, "digest": "0" * 64}),
    ("GET", "/umrs/workflows/executions/wf-1/errors", None),
    ("GET", "/umrs/workflows/executions/wf-1/logs", None),
    ("POST", "/umrs/uploads/manifests/m-1/parts/1/capability", {}),
]


@pytest.fixture()
def plan_client(monkeypatch):
    """The job, workflow and upload routers in strict mode, with no real store."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from umrs.api import intake_uploads, jobs, workflows

    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    app = FastAPI()
    app.include_router(jobs.router)
    app.include_router(workflows.router)
    app.include_router(intake_uploads.router)
    app.dependency_overrides[jobs.get_job_store] = lambda: None
    return TestClient(app)


@pytest.mark.parametrize(
    "headers",
    [{}, {"X-Project-ID": "example", "X-User-ID": "someone"}, _FORGED],
    ids=["no-identity", "bare-headers", "forged-signature"],
)
@pytest.mark.parametrize(("method", "url", "body"), _JOB_PLAN_ROUTES)
def test_job_plan_routes_refuse_an_unsigned_caller(plan_client, method, url, body, headers):
    assert plan_client.request(method, url, json=body, headers=headers).status_code == 401


def test_the_baseline_holds_the_job_plan_routes():
    path = Path(__file__).resolve().parents[1] / "tools/route_inventory.base.json"
    notes = {row["path"]: row["auth"] for row in json.loads(path.read_text())["routes"]}
    found = [
        notes.get(name)
        for name in (
            "/umrs/jobs/plan",
            "/umrs/jobs/commit",
            "/umrs/workflows/executions/{execution_id}/errors",
            "/umrs/workflows/executions/{execution_id}/logs",
            "/umrs/uploads/manifests/{manifest_id}/parts/{part_no}/capability",
        )
    ]
    assert found == ["verified"] * 5


_RETENTION = {"action": "set_proposal_retention", "declined_proposal_retention_days": 30}


@pytest.fixture()
def project_client(monkeypatch):
    """The project router in strict mode; the store holds one project of alice."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from umrs.api import projects

    class _Store:
        def get(self, project_id):
            return {"project_id": project_id, "owner_id": "alice"}

    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    app = FastAPI()
    app.include_router(projects.router)
    app.dependency_overrides[projects._store_dep] = lambda: _Store()
    return TestClient(app)


@pytest.mark.parametrize(
    "headers",
    [{}, {"X-Project-ID": "example", "X-User-ID": "alice"}, _FORGED],
    ids=["no-identity", "bare-headers", "forged-signature"],
)
def test_the_proposal_retention_refuses_an_unsigned_caller(project_client, headers):
    answer = project_client.patch("/umrs/projects/example", json=_RETENTION, headers=headers)
    assert answer.status_code == 401


@pytest.mark.parametrize(
    ("user", "actor"),
    [("bob", {}), ("alice", {"X-UMRS-Actor": "agent"}), ("alice", {"X-R4-Actor": "agent"})],
    ids=["not-the-owner", "agent", "agent-r4-name"],
)
def test_the_proposal_retention_is_for_the_owner_in_person(project_client, user, actor):
    from umrs.api import projects
    from umrs.api.jobs import CallerIdentity

    identity = CallerIdentity(user_id=user, project_id="example", is_admin=False)
    project_client.app.dependency_overrides[projects.get_caller_identity] = lambda: identity
    answer = project_client.patch("/umrs/projects/example", json=_RETENTION, headers=actor)
    assert answer.status_code == 403


_SCOPE_TOKEN_SECRET = "test-scope-secret-that-is-long-enough"
_DECISIONS = [
    ("/umrs/scopes/merge", {}),
    ("/umrs/scopes/discard", {"reason": "the branch was dropped"}),
    (
        "/umrs/knowledge/redactions",
        {
            "project_id": "example",
            "target": {"kind": "artifact", "id": "art-1"},
            "reason": "case 7",
        },
    ),
]


@pytest.fixture()
def decision_client(monkeypatch):
    """Merge, discard and erase in strict mode. Who passes the check gets 418."""
    from fastapi import FastAPI, HTTPException
    from fastapi.testclient import TestClient
    from umrs.api import knowledge_redaction, scope_decisions

    async def passed(_request):
        raise HTTPException(418, "the caller passed")

    monkeypatch.setenv("UMRS_AUTH_MODE", "strict")
    monkeypatch.setattr(scope_decisions, "_secret", lambda: _SCOPE_TOKEN_SECRET)
    app = FastAPI()
    for module in (scope_decisions, knowledge_redaction):
        monkeypatch.setattr(module, "knowledge_asyncpg_pool", passed)
        app.include_router(module.router)
    return TestClient(app)


def _decide(client, url, body, headers=None, user="alice"):
    from umrs.scopes.tokens import ScopeClaims, encode

    claims = ScopeClaims(
        user=user, project="example", path="s-1/loop-a", grants=(), iat=0, exp=2**40, jti="t-1"
    )
    token = {"token": encode(claims, _SCOPE_TOKEN_SECRET)} if "scopes" in url else {}
    return client.post(url, json={**body, **token}, headers=headers).status_code


@pytest.mark.parametrize(
    "headers",
    [{}, {"X-Project-ID": "example", "X-User-ID": "alice"}, _FORGED],
    ids=["no-identity", "bare-headers", "forged-signature"],
)
@pytest.mark.parametrize(("url", "body"), _DECISIONS)
def test_merge_discard_and_erase_refuse_an_unsigned_caller(decision_client, url, body, headers):
    assert _decide(decision_client, url, body, headers) == 401


@pytest.fixture()
def signed_in(decision_client, monkeypatch):
    """Alice, an admin, as the edge would sign her; she owns the scope's root."""
    from umrs.api import knowledge_redaction, scope_decisions
    from umrs.api.jobs import CallerIdentity
    from umrs.knowledge.access_scope import CallerScope

    alice = CallerIdentity(user_id="alice", project_id="example", is_admin=True)
    scope = CallerScope(user_id="alice", project_id="example", is_admin=True)
    decision_client.app.dependency_overrides[scope_decisions.get_caller_identity] = lambda: alice
    monkeypatch.setattr(knowledge_redaction, "request_caller_scope", lambda _request: scope)
    monkeypatch.setattr(knowledge_redaction, "_refuse_disabled", lambda _user: None)
    return decision_client


@pytest.mark.parametrize(
    ("headers", "status"),
    [({}, 418), ({"X-UMRS-Actor": "agent"}, 403), ({"X-R4-Actor": "agent"}, 403)],
    ids=["in-person", "agent", "agent-r4-name"],
)
@pytest.mark.parametrize(("url", "body"), _DECISIONS)
def test_merge_discard_and_erase_are_for_a_person(signed_in, url, body, headers, status):
    assert _decide(signed_in, url, body, headers) == status


@pytest.mark.parametrize(("url", "body"), _DECISIONS[:2])
def test_a_scope_of_another_user_is_not_decided(signed_in, url, body):
    assert _decide(signed_in, url, body, user="bob") == 403


def test_only_an_admin_erases(signed_in, monkeypatch):
    from umrs.api import knowledge_redaction
    from umrs.knowledge.access_scope import CallerScope

    member = CallerScope(user_id="alice", project_id="example")
    monkeypatch.setattr(knowledge_redaction, "request_caller_scope", lambda _request: member)
    url, body = _DECISIONS[2]
    assert _decide(signed_in, url, body) == 403
