"""``r4 catalog`` command handler (gap row D-39, Phase 1).

Thin wrapper over the gateway's ``/gw/scientific-catalogs*`` routes (or
``/umrs/scientific-catalogs*`` in direct-UMRS mode): the Scientific
Catalog as a named, versioned object — member graph/skill/MCP/embedding
ids plus contributors, licence and provenance. One row per
(project, name, version); versions are immutable in membership; retire
is a tombstone, never a delete.

``from-iteration`` promotes a candidate a research-loop round already
staged (D-39): the loop and its iteration are read through the runtime
API, the version itself is written through the same catalog routes.
``from-workflow`` does the same for a server-described workflow version,
without copying its source files.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tempfile
from argparse import ArgumentParser, ArgumentTypeError, Namespace
from pathlib import Path
from typing import Any

from r4_contracts.workflows import resolve_workflow_ref, workflow_ref_label

from .base import CommandHandler
from .registry import command

_CATALOG_BUNDLE_FORMAT = "r4-scientific-catalog"
_CATALOG_BUNDLE_FORMAT_VERSION = 1
_CATALOG_MEMBER_FIELDS = (
    ("graphs", "member_graph_ids"),
    ("skills", "skill_ids"),
    ("mcps", "mcp_server_ids"),
    ("embeds", "embedding_model_ids"),
)
_CATALOG_METADATA_FIELDS = (
    "description",
    "ontology",
    "contributors",
    "licence",
    "provenance",
    "change_note",
    "redaction_rules",
    "status",
)
_REDACT_TARGETS = ("contributors", "licence", "provenance", "description", "ontology", "raw")


def _non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise ArgumentTypeError("must be a non-negative integer") from exc
    if parsed < 0:
        raise ArgumentTypeError("must be a non-negative integer")
    return parsed


@command
class CatalogCommand(CommandHandler):
    """``r4 catalog`` — Scientific Catalog registry."""

    name = "catalog"
    help = "Scientific Catalogs: named, versioned knowledge objects (D-39)"

    def register(self, subparsers) -> ArgumentParser:
        p = subparsers.add_parser(
            self.name,
            help=self.help,
            description=(
                "Scientific Catalog registry (gap row D-39). A catalog bundles "
                "the ids of its members (knowledge graphs, skills, MCP servers, "
                "embedding models) plus contributors, licence and provenance. "
                "This is NOT the data catalog — that lives under `r4 data catalog`."
            ),
        )
        sub = p.add_subparsers(dest="catalog_command", metavar="<catalog-command>")
        sub.required = True

        create = sub.add_parser("create", help="Create a catalog version (idempotent)")
        create.add_argument("name")
        create.add_argument("--project", required=True, help="Owning project id")
        create.add_argument("--version", default="0.1.0")
        create.add_argument("--description", default="")
        create.add_argument("--ontology", default="")
        create.add_argument("--graph", action="append", default=[], dest="graphs")
        create.add_argument("--skill", action="append", default=[], dest="skills")
        create.add_argument("--mcp", action="append", default=[], dest="mcps")
        create.add_argument("--embedding-model", action="append", default=[], dest="embeds")
        create.add_argument("--contributor", action="append", default=[], dest="contributors")
        create.add_argument("--licence", default="")
        create.add_argument(
            "--provenance",
            default=None,
            metavar="JSON",
            help="Catalog provenance as a JSON object",
        )
        create.add_argument("--change-note", default="", dest="change_note")
        create.add_argument(
            "--redact",
            action="append",
            default=[],
            dest="redact",
            metavar="FIELD:ACTION",
            help="Export redaction rule (D-46), e.g. contributors:drop, provenance:hash",
        )
        create.add_argument("--json", "-j", action="store_true", dest="as_json")

        from_iter = sub.add_parser(
            "from-iteration",
            help="Promote a staged research-loop candidate into a version",
        )
        from_iter.add_argument("loop_id", help="Research loop id")
        from_iter.add_argument("iteration", type=int, help="Iteration number")
        from_iter.add_argument("name", help="Catalog name")
        from_iter.add_argument("--version", default="0.1.0")
        from_iter.add_argument("--description", default="")
        from_iter.add_argument("--ontology", default="")
        from_iter.add_argument("--graph", action="append", default=[], dest="graphs")
        from_iter.add_argument("--contributor", action="append", default=[], dest="contributors")
        from_iter.add_argument("--licence", default="")
        from_iter.add_argument("--skill", action="append", default=[], dest="skills")
        from_iter.add_argument("--mcp", action="append", default=[], dest="mcps")
        from_iter.add_argument("--embed", action="append", default=[], dest="embeds")
        from_iter.add_argument(
            "--runtime",
            choices=["umrs", "local", "hybrid"],
            default=None,
            help="Research runtime to read the loop from (default: umrs)",
        )
        from_iter.add_argument("--change-note", default="", dest="change_note")
        from_iter.add_argument(
            "--redact",
            action="append",
            metavar="FIELD:ACTION",
            help="Export redaction rule (D-46), e.g. contributors:drop, provenance:hash",
        )
        from_iter.add_argument("--json", "-j", action="store_true", dest="as_json")

        candidate = sub.add_parser(
            "candidate",
            help="Preview a staged loop candidate without creating a catalog or pin",
        )
        candidate.add_argument("loop_id", help="Research loop id")
        candidate.add_argument("iteration", type=int, help="Iteration number")
        candidate.add_argument(
            "--runtime",
            choices=["umrs", "local", "hybrid"],
            default=None,
            help="Research runtime to read the loop from (default: umrs)",
        )
        candidate.add_argument("--json", "-j", action="store_true", dest="as_json")

        from_workflow = sub.add_parser(
            "from-workflow",
            help="Create a catalog version pinned to a registered workflow version",
        )
        from_workflow.add_argument("workflow_name", help="Registered workflow NAME or NAME@VERSION")
        from_workflow.add_argument("name", help="Catalog name")
        from_workflow.add_argument("--project", required=True, help="Owning project id")
        from_workflow.add_argument("--version", default="0.1.0", help="Catalog version")
        from_workflow.add_argument("--description", default="")
        from_workflow.add_argument("--ontology", default="")
        from_workflow.add_argument("--graph", action="append", default=[], dest="graphs")
        from_workflow.add_argument("--skill", action="append", default=[], dest="skills")
        from_workflow.add_argument("--mcp", action="append", default=[], dest="mcps")
        from_workflow.add_argument("--embed", action="append", default=[], dest="embeds")
        from_workflow.add_argument(
            "--contributor", action="append", default=[], dest="contributors"
        )
        from_workflow.add_argument("--licence", default="")
        from_workflow.add_argument("--change-note", default="", dest="change_note")
        from_workflow.add_argument(
            "--redact",
            action="append",
            metavar="FIELD:ACTION",
            help="Export redaction rule (D-46), e.g. contributors:drop, provenance:hash",
        )
        from_workflow.add_argument("--json", "-j", action="store_true", dest="as_json")

        list_cmd = sub.add_parser("list", help="List active catalogs")
        list_cmd.add_argument("--project", default=None, help="Project id filter")
        list_cmd.add_argument("--status", default=None, help="Filter by catalog status")
        list_cmd.add_argument(
            "--name",
            dest="name_filter",
            default=None,
            help="Filter by a case-insensitive name substring",
        )
        list_cmd.add_argument(
            "--sort",
            choices=("name", "version"),
            default=None,
            help="Sort by name or version before pagination",
        )
        list_cmd.add_argument("--offset", type=_non_negative_int, default=0, help="Rows to skip")
        list_cmd.add_argument(
            "--limit", type=_non_negative_int, default=None, help="Maximum rows to show"
        )
        list_cmd.add_argument("--json", "-j", action="store_true", dest="as_json")

        show = sub.add_parser("show", help="One catalog row")
        show.add_argument("catalog_id")
        show.add_argument("--json", "-j", action="store_true", dest="as_json")

        restore = sub.add_parser(
            "restore", help="Restore a catalog version as a new immutable version"
        )
        restore.add_argument("catalog_id")
        restore.add_argument("--version", required=True)
        restore.add_argument("--change-note", default="")
        restore.add_argument("--json", "-j", action="store_true", dest="as_json")

        diff = sub.add_parser("diff", help="Compare two catalog versions (read-only)")
        diff.add_argument("catalog_id_a", help="Catalog ID A (baseline)")
        diff.add_argument("catalog_id_b", help="Catalog ID B (comparison)")
        diff.add_argument("--json", "-j", action="store_true", dest="as_json")

        export = sub.add_parser("export", help="Export a deterministic metadata bundle")
        export.add_argument("catalog_id")
        export.add_argument(
            "--out", metavar="FILE", help="Write the bundle to FILE (default: stdout)"
        )

        import_cmd = sub.add_parser("import", help="Restore an exported metadata bundle")
        import_cmd.add_argument("bundle", type=Path, help="Path to an exported JSON bundle")
        import_cmd.add_argument("--project", default=None, help="Override the owning project")
        import_cmd.add_argument("--json", "-j", action="store_true", dest="as_json")
        validate = sub.add_parser(
            "validate",
            help="Validate a catalog bundle locally without contacting the gateway",
        )
        validate.add_argument("bundle", type=Path, help="Path to an exported JSON bundle")
        validate.add_argument("--json", "-j", action="store_true", dest="as_json")

        patch = sub.add_parser("patch", help="Metadata-only update")
        patch.add_argument("catalog_id")
        patch.add_argument("--description", default=None)
        patch.add_argument("--ontology", default=None)
        patch.add_argument("--licence", default=None)
        patch.add_argument("--contributor", action="append", default=None, dest="contributors")
        patch.add_argument(
            "--provenance",
            default=None,
            metavar="JSON",
            help="Catalog provenance as a JSON object",
        )
        patch.add_argument(
            "--redact",
            action="append",
            default=None,
            dest="redact",
            metavar="FIELD:ACTION",
            help="Replace redaction rules (D-46), e.g. contributors:drop",
        )
        patch.add_argument("--json", "-j", action="store_true", dest="as_json")

        retire = sub.add_parser("retire", help="Tombstone a catalog version")
        retire.add_argument("catalog_id")
        retire.add_argument("--json", "-j", action="store_true", dest="as_json")

        versions = sub.add_parser("versions", help="Version chain (changelog view)")
        versions.add_argument("name")
        versions.add_argument("--project", required=True)
        versions.add_argument("--json", "-j", action="store_true", dest="as_json")

        pin = sub.add_parser("pin", help="Pin a job/result/finding ref to a version")
        pin.add_argument("catalog_id")
        pin.add_argument("kind", help="job | result | finding | paper")
        pin.add_argument("ref", help="job id / artifact id / doi / url")
        pin.add_argument("--note", default="")
        pin.add_argument("--json", "-j", action="store_true", dest="as_json")
        pb = sub.add_parser("pinned-by", help="Which catalog versions pinned this ref (D-45 join)")
        pb.add_argument("ref", help="job id / artifact id / publication id / doi / url")
        pb.add_argument("--project-id", default=None, help="scope to one project")
        pb.add_argument("--json", "-j", action="store_true", dest="as_json")

        access = sub.add_parser(
            "access",
            help="Show or set who may read a catalog (user/project/group/system)",
        )
        access.add_argument("catalog_id")
        access.add_argument(
            "--set",
            dest="access_set",
            action="append",
            metavar="SCOPE",
            help="Replace list (repeatable): user:<id>, project:<id>, circle:<proj>/<id>, system",
        )
        access.add_argument(
            "--private",
            action="store_true",
            help="Clear the list: only the owning project may read the catalog",
        )
        access.add_argument("--json", dest="as_json", action="store_true")
        return p

    def handle(self, args: Namespace) -> int:
        if getattr(args, "catalog_command", None) == "validate":
            return cmd_catalog(args)
        from ._helpers import _preflight_check

        _preflight_check(action="catalog")
        return cmd_catalog(args)


def _emit(payload: dict, as_json: bool, human: str) -> None:
    if as_json:
        print(json.dumps(payload, indent=2))
    else:
        print(human)


def _loop_error(args: Namespace, message: str, **details: Any) -> None:
    """Emit loop catalog failures as JSON when requested, else preserve human output."""
    if getattr(args, "as_json", False):
        print(json.dumps({"status": "error", "error": message, **details}, indent=2))
    else:
        print(message)


def cmd_catalog(args: Namespace) -> int:
    verb = getattr(args, "catalog_command", None) or ""
    if verb == "validate":
        return _validate(args)

    from ..client import Client

    if verb == "import":
        # Finish local bundle preflight before constructing a client.
        return _import(Client, args)

    client = Client()
    handler = _VERBS.get(verb)
    if handler is None:
        print(
            "Usage: r4 catalog "
            "<create|candidate|from-iteration|from-workflow|list|show|restore|diff|export|import|validate|patch|retire|versions|pin|pinned-by|access>"
        )
        return 1
    return handler(client, args)


def _redact_rules(raw: list | None) -> list:
    """FIELD:ACTION spellings → rule dicts; bad spellings are named, not silent."""
    rules = []
    for item in raw or []:
        field, _, action = item.partition(":")
        field = field.strip()
        if field not in _REDACT_TARGETS:
            accepted = ", ".join(_REDACT_TARGETS)
            raise ValueError(
                f"bad --redact spelling {item!r} "
                f"(expected FIELD:drop|FIELD:hash; accepted fields: {accepted})"
            )
        if action not in ("drop", "hash"):
            raise ValueError(f"bad --redact spelling {item!r} (expected FIELD:drop|FIELD:hash)")
        rules.append({"target": field, "action": action})
    return rules


def _creation_redaction_rules(raw: list[str] | None) -> list[dict[str, str]] | None:
    """Translate CLI redaction spellings to the catalog creation payload."""
    return _redact_rules(raw) or None


def _provenance(raw: str | None) -> dict[str, Any] | None:
    """Decode an optional provenance JSON object for a catalog request."""
    if raw is None:
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError(f"--provenance must be valid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise ValueError("--provenance must be a JSON object")
    return value


def _create(client, args) -> int:
    redact = getattr(args, "redact", None)
    redaction_rules = None
    if redact:
        redaction_rules = [
            {"field": rule["target"], "action": rule["action"]} for rule in _redact_rules(redact)
        ]
    row = client.create_scientific_catalog(
        project_id=args.project,
        name=args.name,
        version=args.version,
        description=args.description,
        ontology=args.ontology,
        member_graph_ids=args.graphs,
        skill_ids=args.skills,
        mcp_server_ids=args.mcps,
        embedding_model_ids=args.embeds,
        contributors=args.contributors,
        licence=args.licence,
        provenance=_provenance(getattr(args, "provenance", None)),
        change_note=args.change_note,
        redaction_rules=redaction_rules,
    )
    _emit(
        row,
        args.as_json,
        f"Catalog {row.get('catalog_id')} ({row.get('name')} v{row.get('version')}) ready.",
    )
    return 0


def _resolve_loop(runtime: Any, loop_id: str) -> Any:
    """The loop state, or None when this runtime has no such loop."""
    from ..errors import APIError

    try:
        return runtime.get_loop(loop_id)
    except LookupError:
        return None
    except APIError as exc:
        if exc.status_code == 404:
            return None
        raise


def _iteration_of(iterations: Any, wanted: int) -> Any:
    """The one iteration whose number is ``wanted``; None when absent."""
    for state in iterations or []:
        if int(getattr(state, "iteration_number", 0) or 0) == wanted:
            return state
    return None


def _candidate_of(state: Any) -> dict[str, Any]:
    """The iteration's staged ``catalog_candidate`` mapping; {} when none."""
    summary = getattr(state, "summary", None)
    if not isinstance(summary, dict):
        return {}
    candidate = summary.get("catalog_candidate")
    return dict(candidate) if isinstance(candidate, dict) else {}


def _registry_member_ids(args: Namespace) -> dict[str, list[str]]:
    """Map supplied member options to creation kwargs; omit empty lists."""
    return {
        key: values
        for attr, key in (
            ("skills", "skill_ids"),
            ("mcps", "mcp_server_ids"),
            ("embeds", "embedding_model_ids"),
        )
        if (values := getattr(args, attr, None))
    }


def _catalog_metadata(args: Namespace) -> dict[str, Any]:
    """Map supplied descriptive metadata to creation kwargs; omit empty values."""
    return {
        key: value
        for attr, key in (
            ("description", "description"),
            ("ontology", "ontology"),
            ("contributors", "contributors"),
            ("licence", "licence"),
        )
        if (value := getattr(args, attr, None))
    }


def _pin_promoted_catalog(
    client: Any, row: dict[str, Any], candidate: dict[str, Any], args: Namespace
) -> int:
    """Attempt every loop pin, reporting each failure before returning its status."""
    errors = []
    for kind, ref in (
        ("finding", candidate.get("finding_id")),
        ("job", candidate.get("run_id")),
        ("paper", candidate.get("publication_id")),
    ):
        if not ref:
            continue
        try:
            client.add_catalog_pin(
                row["catalog_id"],
                kind=kind,
                ref=ref,
                note=f"Promoted from research loop {args.loop_id}, iteration {args.iteration}",
            )
        except Exception as exc:  # noqa: BLE001 - report the partial promotion failure
            errors.append(
                f"Error: catalog {row['catalog_id']} was created, but its {kind} pin failed: {exc}"
            )
    if errors:
        _loop_error(args, "\n".join(errors), catalog_id=row["catalog_id"])
    return int(bool(errors))


def _staged_iteration_candidate(client: Any, args: Namespace) -> tuple[Any, Any, Any]:
    """Resolve the loop, selected iteration and staged candidate through the runtime."""
    from ..runtime import get_runtime

    runtime = get_runtime(mode=getattr(args, "runtime", None), client=client)
    loop = _resolve_loop(runtime, args.loop_id)
    if loop is None:
        return None, None, None
    state = _iteration_of(runtime.list_iterations(args.loop_id), args.iteration)
    if state is None:
        return loop, None, None
    return loop, state, _candidate_of(state)


def _candidate_provenance_details(candidate: dict[str, Any]) -> str:
    """Render the candidate's provenance identifiers without inventing values."""
    fields = (
        ("graph", "graph_id"),
        ("finding", "finding_id"),
        ("run", "run_id"),
        ("publication", "publication_id"),
        ("proposal", "proposal_id"),
    )
    lines = [f"  {label}: {candidate[key]}" for label, key in fields if candidate.get(key)]
    if candidate.get("evidence_refs"):
        refs = ", ".join(str(ref) for ref in candidate["evidence_refs"])
        lines.append(f"  evidence: {refs}")
    return "\n".join(lines)


def _preview_candidate(client: Any, args: Namespace) -> int:
    """Print one saved iteration's candidate without creating a catalog or pin."""
    loop, state, candidate = _staged_iteration_candidate(client, args)
    if loop is None:
        _loop_error(
            args,
            f"✗ No research loop {args.loop_id!r} on this runtime (see: r4 project loop list).",
        )
        return 1
    if state is None:
        _loop_error(
            args,
            f"✗ Loop {args.loop_id} has no iteration {args.iteration} "
            f"(see: r4 project loop iterations {args.loop_id}).",
        )
        return 1
    if not candidate:
        _loop_error(
            args,
            f"✗ Iteration {args.iteration} of loop {args.loop_id} staged no catalog "
            "candidate (no published pick); nothing was created.",
        )
        return 1
    payload = {"loop_id": args.loop_id, "iteration": args.iteration, "candidate": candidate}
    human = (
        f"Staged catalog candidate for loop {args.loop_id}, iteration {args.iteration} "
        "(not promoted)\n"
        f"{_membership_details(candidate).lstrip()}\n"
        "Provenance identifiers:\n"
        f"{_candidate_provenance_details(candidate)}\n"
        f"  provenance: {json.dumps(candidate.get('provenance') or {}, sort_keys=True)}\n"
        "Read-only preview; no catalog or pin was created."
    )
    _emit(payload, args.as_json, human)
    return 0


def _from_iteration(client: Any, args: Namespace) -> int:
    """Promote one staged loop candidate into a catalog version (D-39).

    The loop and its iteration are read through the resolved runtime
    (never a second storage path); the version is written through the
    same ``create_scientific_catalog`` route as ``create``. A missing
    loop, iteration or candidate is named and creates nothing.
    """
    redaction_rules = _creation_redaction_rules(getattr(args, "redact", None))

    loop_id = args.loop_id
    loop, state, candidate = _staged_iteration_candidate(client, args)
    if loop is None:
        _loop_error(
            args,
            f"✗ No research loop {loop_id!r} on this runtime (see: r4 project loop list).",
        )
        return 1
    if state is None:
        _loop_error(
            args,
            f"✗ Loop {loop_id} has no iteration {args.iteration} "
            f"(see: r4 project loop iterations {loop_id}).",
        )
        return 1
    graph_id = str(candidate.get("graph_id") or "")
    if not graph_id:
        _loop_error(
            args,
            f"✗ Iteration {args.iteration} of loop {loop_id} staged no catalog "
            "candidate (no published pick); nothing was created.",
        )
        return 1
    try:
        row = client.create_scientific_catalog(
            project_id=loop.project_id,
            name=args.name,
            version=args.version,
            member_graph_ids=list(dict.fromkeys([graph_id, *getattr(args, "graphs", [])])),
            **_catalog_metadata(args),
            **_registry_member_ids(args),
            provenance={
                "research_loop": {
                    **candidate,
                    "loop_id": args.loop_id,
                    "iteration": args.iteration,
                }
            },
            change_note=getattr(args, "change_note", "") or "",
            redaction_rules=redaction_rules,
        )
    except Exception as exc:  # noqa: BLE001
        _loop_error(
            args,
            f"could not create catalog from loop {args.loop_id!r}, "
            f"iteration {args.iteration}: {exc}",
        )
        return 1
    if _pin_promoted_catalog(client, row, candidate, args):
        return 1
    _emit(
        row,
        args.as_json,
        f"Catalog {row.get('catalog_id')} ({row.get('name')} v{row.get('version')}) ready.",
    )
    return 0


def _workflow_error(args: Namespace, message: str, **details: Any) -> None:
    """Keep JSON failures machine-readable and human failures on stderr."""
    if getattr(args, "as_json", False):
        print(json.dumps({"status": "error", "error": message, **details}, indent=2))
    else:
        print(f"Error: {message}", file=sys.stderr)


def _describe_workflow_version(client: Any, args: Namespace) -> dict[str, Any] | None:
    """Resolve NAME[@VERSION] and return the server's canonical identity."""
    try:
        name, version = resolve_workflow_ref(args.workflow_name, None)
        description = client.workflows.describe(name, version=version)
    except Exception as exc:  # noqa: BLE001
        _workflow_error(args, f"could not describe workflow {args.workflow_name!r}: {exc}")
        return None
    if not isinstance(description, dict):
        _workflow_error(args, f"workflow describe for {args.workflow_name!r} returned no object")
        return None
    canonical_name = str(description.get("workflow_name") or name)
    canonical_version = str(description.get("version") or "")
    if not canonical_version:
        _workflow_error(
            args, f"workflow describe for {canonical_name!r} returned no resolved version"
        )
        return None
    return {
        "name": canonical_name,
        "version": canonical_version,
        "ref": workflow_ref_label(canonical_name, canonical_version),
        "source_sha256": str(description.get("source_sha256") or ""),
    }


def _workflow_pin_result(
    client: Any, row: dict[str, Any], workflow: dict[str, str], args: Namespace
) -> tuple[dict[str, Any], bool]:
    """Append the workflow pin, retaining the created id when that write fails."""
    catalog_id = str(row.get("catalog_id") or "")
    note = getattr(args, "change_note", "") or f"Promoted from workflow {workflow['ref']}"
    try:
        pinned = client.add_catalog_pin(catalog_id, kind="workflow", ref=workflow["ref"], note=note)
    except Exception as exc:  # noqa: BLE001
        message = f"catalog {catalog_id} was created, but its workflow pin failed: {exc}"
        return {
            **row,
            "catalog_id": catalog_id,
            "workflow": workflow,
            "pin": {"kind": "workflow", "ref": workflow["ref"], "status": "failed"},
            "error": message,
        }, True
    return {
        **row,
        **pinned,
        "catalog_id": catalog_id,
        "workflow": workflow,
        "pin": {"kind": "workflow", "ref": workflow["ref"], "status": "pinned"},
    }, False


def _from_workflow(client: Any, args: Namespace) -> int:
    """Promote a server-owned workflow version without copying source bytes."""
    workflow = _describe_workflow_version(client, args)
    if workflow is None:
        return 1
    return _create_workflow_catalog(client, args, workflow)


def _workflow_provenance(workflow: dict[str, str]) -> dict[str, Any]:
    """Keep only the server-returned workflow identity in provenance."""
    provenance: dict[str, Any] = {
        "workflow": {"name": workflow["name"], "version": workflow["version"]}
    }
    if workflow["source_sha256"]:
        provenance["workflow"]["source_sha256"] = workflow["source_sha256"]
    return provenance


def _create_workflow_catalog(client: Any, args: Namespace, workflow: dict[str, str]) -> int:
    """Create the catalog, then require its workflow pin before reporting success."""
    try:
        row = client.create_scientific_catalog(
            project_id=args.project,
            name=args.name,
            version=args.version,
            member_graph_ids=getattr(args, "graphs", []) or [],
            **_catalog_metadata(args),
            **_registry_member_ids(args),
            provenance=_workflow_provenance(workflow),
            change_note=getattr(args, "change_note", "") or "",
            redaction_rules=_creation_redaction_rules(getattr(args, "redact", None)),
        )
    except Exception as exc:  # noqa: BLE001
        _workflow_error(args, f"could not create catalog from {workflow['ref']}: {exc}")
        return 1
    result, pin_failed = _workflow_pin_result(client, row, workflow, args)
    if pin_failed:
        _workflow_error(
            args,
            result["error"],
            catalog_id=result["catalog_id"],
            workflow=workflow,
            pin=result["pin"],
        )
        return 1
    _emit(
        result,
        args.as_json,
        f"Catalog {result['catalog_id']} ({row.get('name')} v{row.get('version')}) ready; "
        f"workflow pin {workflow['ref']} pinned.",
    )
    return 0


def _list(client, args) -> int:
    result = client.list_scientific_catalogs(project_id=args.project)
    catalogs = _select_catalogs(result.get("catalogs") or [], args)
    if args.as_json:
        print(json.dumps({**result, "catalogs": catalogs}, indent=2))
        return 0
    if not catalogs:
        print("No scientific catalogs.")
        return 0
    for row in catalogs:
        members = (
            f"graphs={len(row.get('member_graph_ids', []))} "
            f"skills={len(row.get('skill_ids', []))} "
            f"mcp={len(row.get('mcp_server_ids', []))} "
            f"embeddings={len(row.get('embedding_model_ids', []))}"
        )
        status = row.get("status")
        status_label = f"  status={status}" if status else ""
        print(
            f"{row.get('catalog_id')}  {row.get('project_id')}/"
            f"{row.get('name')} v{row.get('version')}{status_label}  {members}  "
            f"licence={row.get('licence') or '—'}"
        )
    return 0


def _select_catalogs(catalogs: list[dict[str, Any]], args: Namespace) -> list[dict[str, Any]]:
    """Filter, sort, and page catalog rows without changing their representation."""
    rows = _filter_catalogs(catalogs, args)
    sort = getattr(args, "sort", None)
    if sort:
        rows.sort(key=lambda row: _catalog_list_sort_key(row, sort))
    return _paginate_catalogs(rows, args)


def _filter_catalogs(catalogs: list[dict[str, Any]], args: Namespace) -> list[dict[str, Any]]:
    """Apply only filters represented by fields in the returned rows."""
    status = getattr(args, "status", None)
    name = getattr(args, "name_filter", None)
    needle = str(name).casefold() if name else ""
    return [
        row
        for row in catalogs
        if (status is None or row.get("status") == status)
        and (not needle or needle in str(row.get("name") or "").casefold())
    ]


def _paginate_catalogs(rows: list[dict[str, Any]], args: Namespace) -> list[dict[str, Any]]:
    """Apply offset and limit after filtering and sorting."""
    offset = getattr(args, "offset", 0) or 0
    limit = getattr(args, "limit", None)
    if offset < 0:
        raise ValueError("offset must be a non-negative integer")
    if limit is not None and limit < 0:
        raise ValueError("limit must be a non-negative integer")
    if limit is None:
        return rows[offset:]
    return rows[offset : offset + limit]


def _catalog_list_sort_key(row: dict[str, Any], sort: str) -> tuple[Any, ...]:
    """Sort versions numerically and use catalog id to break ties."""
    value = str(row.get(sort) or "")
    catalog_id = str(row.get("catalog_id") or "")
    if sort == "version":
        return tuple(_version_key(value)), catalog_id
    return value, catalog_id


def _origin_label(row: dict[str, object]) -> str:
    """DEC-D39 (S-D39a): where an imported catalog came from, for ``show``.

    ``row`` is the catalog row the server returned. Returns:

    - ``""`` when ``row.get("origin_catalog_id")`` is missing, None or ""
      (the catalog was made on this installation);
    - ``"origin=<origin_catalog_id>"`` when the fingerprint is missing,
      None or "";
    - ``"origin=<origin_catalog_id> from <origin_fingerprint>"`` otherwise.

    Values are printed as given (``str(value)``), never looked up.
    """
    origin = row.get("origin_catalog_id")
    if not origin:
        return ""
    fingerprint = row.get("origin_fingerprint")
    if not fingerprint:
        return f"origin={origin}"
    return f"origin={origin} from {fingerprint}"


def _membership_label(row: dict[str, Any]) -> str:
    """Summarize member lists without changing the catalog response."""
    members = row.get("members")
    if not isinstance(members, dict) and not any(
        key in row
        for key in ("member_graph_ids", "skill_ids", "mcp_server_ids", "embedding_model_ids")
    ):
        return ""
    source: dict[str, Any] = members if isinstance(members, dict) else row
    fields = (
        ("graphs", "graphs", "member_graph_ids"),
        ("skills", "skills", "skill_ids"),
        ("mcp", "mcps", "mcp_server_ids"),
        ("embeddings", "embeds", "embedding_model_ids"),
    )
    counts = []
    for label, key, flat_key in fields:
        values = source.get(key) or source.get(flat_key) or []
        counts.append(f"{label}={len(values)}")
    return "  " + " ".join(counts)


def _membership_details(row: dict[str, Any]) -> str:
    """Format exact member identifiers for human catalog detail output."""
    members = row.get("members")
    source: dict[str, Any] = members if isinstance(members, dict) else row
    fields = (
        ("graphs", "graphs", "member_graph_ids"),
        ("skills", "skills", "skill_ids"),
        ("mcp", "mcps", "mcp_server_ids"),
        ("embeddings", "embeds", "embedding_model_ids"),
    )
    lines = []
    for label, key, flat_key in fields:
        values = source.get(key) or source.get(flat_key) or []
        if values:
            lines.append(f"  {label}: {', '.join(str(value) for value in values)}")
    return "\n" + "\n".join(lines) if lines else ""


def _show(client, args) -> int:
    row = client.get_scientific_catalog(args.catalog_id)
    human = (
        f"{row.get('catalog_id')}  {row.get('project_id')}/{row.get('name')} "
        f"v{row.get('version')}  status={row.get('status')}"
    )
    label = _origin_label(row)
    if label:
        human = f"{human}  {label}"
    human = f"{human}{_membership_label(row)}{_membership_details(row)}"
    redaction_rules = row.get("redaction_rules") or []
    if redaction_rules and not args.as_json:
        human += "\n  redaction rules:"
        for rule in redaction_rules:
            target = rule.get("target") or rule.get("field")
            human += f"\n    {target}: {rule.get('action')}"
    if not args.as_json:
        human += _provenance_pins_label(row)
    _emit(
        row,
        args.as_json,
        human,
    )
    return 0


def _restore(client: Any, args: Namespace) -> int:
    row = client.restore_scientific_catalog(
        args.catalog_id,
        version=args.version,
        change_note=args.change_note,
    )
    human = f"Restored catalog {row.get('catalog_id')} as version {row.get('version')}"
    _emit(row, args.as_json, human)
    return 0


def _provenance_pins_label(row: dict[str, Any]) -> str:
    """Render the pins already present on a catalog row, without member reads."""
    provenance = row.get("provenance")
    pins = provenance.get("pins") if isinstance(provenance, dict) else []
    pins = pins or []
    lines = ["\nProvenance pins:"]
    if not pins:
        lines.append("  No provenance pins.")
    for pin in pins:
        lines.append(
            f"  - kind={pin.get('kind') or '—'}  ref={pin.get('ref') or '—'}"
            f"  note={pin.get('note') or '—'}"
        )
    return "\n".join(lines)


def _catalog_member_values(row: dict[str, Any], key: str, flat_key: str) -> list[Any]:
    """Read member IDs from either the nested or legacy flat representation."""
    members = row.get("members")
    source = members if isinstance(members, dict) else row
    values = source.get(key)
    if values is None:
        values = source.get(flat_key)
    return list(values or [])


def _catalog_diff(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """Compare catalog membership and metadata without reading member payloads."""
    membership: dict[str, dict[str, list[str]]] = {}
    for key, flat_key in _CATALOG_MEMBER_FIELDS:
        old_values = _catalog_member_values(before, key, flat_key)
        new_values = _catalog_member_values(after, key, flat_key)
        old_ids = {str(value) for value in old_values}
        new_ids = {str(value) for value in new_values}
        added = sorted(new_ids - old_ids)
        removed = sorted(old_ids - new_ids)
        if added or removed:
            membership[key] = {"added": added, "removed": removed}

    metadata: dict[str, dict[str, Any]] = {}
    for field in _CATALOG_METADATA_FIELDS:
        old_value = before.get(field)
        new_value = after.get(field)
        if old_value != new_value:
            metadata[field] = {"from": old_value, "to": new_value}

    return {
        "from": {
            "catalog_id": before.get("catalog_id"),
            "version": before.get("version"),
        },
        "to": {
            "catalog_id": after.get("catalog_id"),
            "version": after.get("version"),
        },
        "members": membership,
        "metadata": metadata,
    }


def _catalog_version_label(identity: dict[str, Any]) -> str:
    """Identify a compared record without depending on optional display fields."""
    catalog_id = identity.get("catalog_id") or "?"
    version = identity.get("version")
    return f"{catalog_id} (v{version})" if version is not None else catalog_id


def _catalog_diff_human(diff: dict[str, Any]) -> str:
    """Render a stable, concise human view of a catalog diff."""
    lines = [
        f"Catalog diff: {_catalog_version_label(diff['from'])}"
        f" -> {_catalog_version_label(diff['to'])}",
    ]
    if not diff["members"] and not diff["metadata"]:
        lines.append("No differences found.")
        return "\n".join(lines)

    for key, _flat_key in _CATALOG_MEMBER_FIELDS:
        change = diff["members"].get(key)
        if change:
            lines.append(f"  {key}:")
            lines.extend(f"    + {value}" for value in change["added"])
            lines.extend(f"    - {value}" for value in change["removed"])
    for field in _CATALOG_METADATA_FIELDS:
        if field in diff["metadata"]:
            change = diff["metadata"][field]
            lines.append(
                f"  {field}: {json.dumps(change['from'], sort_keys=True)}"
                f" -> {json.dumps(change['to'], sort_keys=True)}"
            )
    return "\n".join(lines)


def _diff(client: Any, args: Namespace) -> int:
    """Read two immutable records and report their membership/metadata changes."""
    try:
        before = client.get_scientific_catalog(args.catalog_id_a)
        after = client.get_scientific_catalog(args.catalog_id_b)
    except Exception as exc:  # noqa: BLE001 - CLI boundary
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    diff = _catalog_diff(before, after)
    if getattr(args, "as_json", False):
        print(json.dumps(diff, indent=2, sort_keys=True))
    else:
        print(_catalog_diff_human(diff))
    return int(bool(diff["members"] or diff["metadata"]))


def _patch(client, args) -> int:
    redact = getattr(args, "redact", None)
    patch = {
        k: v
        for k, v in {
            "description": args.description,
            "ontology": args.ontology,
            "licence": args.licence,
            "contributors": args.contributors,
            "provenance": _provenance(getattr(args, "provenance", None)),
            "redaction_rules": _redact_rules(redact) if redact is not None else None,
        }.items()
        if v is not None
    }
    if not patch:
        print(
            "Nothing to patch (pass "
            "--description/--ontology/--licence/--provenance/--contributor/--redact)."
        )
        return 1
    # Older embedders may omit `redact` from their Namespace; omission already
    # preserves the server-side policy for that legacy calling convention.
    if redact is None and hasattr(args, "redact"):
        current = client.get_scientific_catalog(args.catalog_id)
        patch["redaction_rules"] = current.get("redaction_rules", [])
    row = client.patch_scientific_catalog(args.catalog_id, patch=patch)
    _emit(row, args.as_json, f"Catalog {row.get('catalog_id')} updated.")
    return 0


def _retire(client, args) -> int:
    row = client.retire_scientific_catalog(args.catalog_id)
    _emit(row, args.as_json, f"Catalog {row.get('catalog_id')} retired (tombstoned).")
    return 0


def _versions(client, args) -> int:
    result = client.list_catalog_versions(project_id=args.project, name=args.name)
    versions = result.get("versions", [])
    if args.as_json:
        print(json.dumps(result, indent=2))
        return 0
    if not versions:
        print(f"No versions of {args.name!r} in {args.project}.")
        return 0
    for row in versions:
        pins = len((row.get("provenance") or {}).get("pins", []))
        note = row.get("change_note") or "—"
        print(
            f"{row.get('catalog_id')}  v{row.get('version')}  "
            f"status={row.get('status')}  pins={pins}  note={note}"
        )
    return 0


_EXPORT_REDACT_FIELDS = frozenset(
    ("description", "licence", "ontology", "provenance", "contributors")
)


def _export_redact_value(value: Any, action: str) -> Any:
    """Apply the server's string/list hash semantics to one exported value."""
    if action != "hash":
        return value
    if isinstance(value, str):
        return f"sha256:{hashlib.sha256(value.encode('utf-8')).hexdigest()[:12]}"
    if isinstance(value, list):
        return [
            _export_redact_value(item, action) if isinstance(item, str) else item for item in value
        ]
    return value


def _export_redact_provenance(value: Any) -> Any:
    """Hash string values recursively while preserving provenance JSON structure."""
    if isinstance(value, str):
        return _export_redact_value(value, "hash")
    if isinstance(value, dict):
        return {key: _export_redact_provenance(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_export_redact_provenance(item) for item in value]
    return value


def _export_redact_field(field: str, value: Any, action: str) -> Any:
    """Apply provenance-specific hashing without changing generic metadata handling."""
    if field == "provenance":
        return _export_redact_provenance(value)
    return _export_redact_value(value, action)


def _export_rule(
    exported: dict[str, Any],
    rule: Any,
    seen: set[tuple[str, str]],
    applied: set[str] | None,
) -> None:
    """Apply one valid rule once to a copied record."""
    if not isinstance(rule, dict):
        return
    field = rule.get("target") or rule.get("field")
    action = rule.get("action")
    if field not in _EXPORT_REDACT_FIELDS or action not in ("drop", "hash"):
        return
    key = (field, action)
    if key in seen:
        return
    seen.add(key)
    if applied is not None:
        applied.add(f"{field}:{action}")
    if action == "drop":
        exported.pop(field, None)
    elif field in exported:
        exported[field] = _export_redact_field(field, exported[field], action)


def _export_record(
    row: dict[str, Any],
    inherited_rules: list[dict[str, Any]] | None = None,
    applied: set[str] | None = None,
) -> dict[str, Any]:
    """Copy an export record and apply its metadata redaction rules."""
    exported = dict(row)
    seen: set[tuple[str, str]] = set()
    rules = [*(inherited_rules or []), *(row.get("redaction_rules") or [])]
    for rule in rules:
        _export_rule(exported, rule, seen, applied)
    return exported


def _write_export(destination: Path, payload: str) -> int:
    """Create destination parents, stage beside it, then replace it."""
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(
            dir=str(destination.parent), prefix=f".{destination.name}-", suffix=".tmp"
        )
    except OSError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(payload)
        os.replace(temporary, destination)
    except OSError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    finally:
        temporary.unlink(missing_ok=True)
    return 0


def _export(client: Any, args: Namespace) -> int:
    """Write one catalog's portable metadata, never graph or vector payloads."""
    record = client.get_scientific_catalog(args.catalog_id)
    data = client.list_catalog_versions(project_id=record["project_id"], name=record["name"])
    versions = sorted(
        data.get("versions") or [],
        key=lambda row: (
            _version_key(str(row.get("version") or "")),
            str(row.get("catalog_id") or ""),
        ),
    )
    access = client.get_catalog_access(args.catalog_id).get("access") or []
    redacted: set[str] = set()
    catalog = _export_record(record, applied=redacted)
    bundle = {
        "format": _CATALOG_BUNDLE_FORMAT,
        "format_version": _CATALOG_BUNDLE_FORMAT_VERSION,
        "catalog": catalog,
        "versions": [
            _export_record(row, record.get("redaction_rules"), redacted) for row in versions
        ],
        "access": sorted(access),
        "pins": (catalog.get("provenance") or {}).get("pins") or [],
        "redacted": sorted(redacted),
    }
    payload = json.dumps(bundle, indent=2, sort_keys=True) + "\n"
    output = getattr(args, "out", None)
    if output:
        return _write_export(Path(output), payload)
    print(payload, end="")
    return 0


_MEMBER_FIELDS = ("member_graph_ids", "skill_ids", "mcp_server_ids", "embedding_model_ids")


def _version_key(version: str) -> list[Any]:
    """Order digit runs as numbers, so 0.9.0 sorts before 0.10.0."""
    return [int(part) if part.isdecimal() else part for part in re.split(r"(\d+)", version)]


def _import_payload(record: dict[str, Any], project_id: str, name: str) -> dict[str, Any]:
    """Translate one exported version record to the catalog creation payload."""
    members = record.get("members") or {}
    return {
        "project_id": project_id,
        "name": name,
        "version": record["version"],
        "description": record.get("description", ""),
        "ontology": record.get("ontology", ""),
        "member_graph_ids": record.get("member_graph_ids", members.get("graphs", [])),
        "skill_ids": record.get("skill_ids", members.get("skills", [])),
        "mcp_server_ids": record.get("mcp_server_ids", members.get("mcps", [])),
        "embedding_model_ids": record.get("embedding_model_ids", members.get("embeds", [])),
        "contributors": record.get("contributors", []),
        "licence": record.get("licence", ""),
        "provenance": record.get("provenance"),
        "change_note": record.get("change_note", ""),
        "redaction_rules": record.get("redaction_rules"),
    }


def _import_version(
    client: Any, payload: dict[str, Any], *, retired: bool, imported: dict[str, str]
) -> dict[str, Any]:
    """Create one version, record its id in ``imported`` and keep a retired one retired.

    The create route returns an existing project/name/version row unchanged, so
    a row whose immutable fields differ is another catalog, not this import.
    """
    row: dict[str, Any] = client.create_scientific_catalog(**payload)
    for field in _IMPORT_METADATA_FIELDS:
        if not _import_field_matches(payload, row, field):
            raise ValueError(
                f"{payload['name']} v{payload['version']} already exists in "
                f"{payload['project_id']} as {row['catalog_id']} with a different {field}"
            )
    imported[payload["version"]] = row["catalog_id"]
    if retired:
        row = client.retire_scientific_catalog(row["catalog_id"])
    return row


_IMPORT_METADATA_FIELDS = (
    *_MEMBER_FIELDS,
    "description",
    "ontology",
    "contributors",
    "licence",
    "provenance",
    "redaction_rules",
    "change_note",
)
_IMPORT_LIST_FIELDS = frozenset((*_MEMBER_FIELDS, "contributors", "redaction_rules"))
_EMBEDDING_PIN_FIELDS = frozenset(("id", "registry_resolved", "registry_unreachable"))


def _import_field_matches(payload: dict[str, Any], row: dict[str, Any], field: str) -> bool:
    # Some legacy clients return only the identity of a newly created row.
    if field not in row:
        return True
    if field == "provenance":
        return _import_provenance_matches(payload, row)
    default = [] if field in _IMPORT_LIST_FIELDS else ""
    return (row.get(field) or default) == (payload.get(field) or default)


def _import_provenance_matches(payload: dict[str, Any], row: dict[str, Any]) -> bool:
    """Compare exported provenance without ignoring exported registry results.

    Pins are restored separately, and older exports may predate the server's
    derived embedding-model pins. Only that destination-only, well-formed
    derived value is ignored; an exported value is compared byte-for-byte.
    """
    expected = dict(payload.get("provenance") or {})
    actual = dict(row.get("provenance") or {})
    if "pins" not in expected:
        actual.pop("pins", None)
    if "embedding_models" not in expected and _is_derived_embedding_provenance(payload, actual):
        actual.pop("embedding_models", None)
    return actual == expected


def _is_derived_embedding_provenance(payload: dict[str, Any], provenance: dict[str, Any]) -> bool:
    model_ids = payload.get("embedding_model_ids") or []
    models = provenance.get("embedding_models")
    if not model_ids or not isinstance(models, list) or len(models) != len(model_ids):
        return False
    return all(
        _is_derived_embedding_pin(model, model_id) for model, model_id in zip(models, model_ids)
    )


def _is_derived_embedding_pin(model: Any, model_id: Any) -> bool:
    if not isinstance(model, dict) or model.get("id") != model_id:
        return False
    if not set(model) <= _EMBEDDING_PIN_FIELDS:
        return False
    return all(
        isinstance(model[key], bool)
        for key in ("registry_resolved", "registry_unreachable")
        if key in model
    )


def _import_pins_and_access(client: Any, row: dict[str, Any], bundle: dict[str, Any]) -> None:
    """Restore the selected version's pins (once, also on a repeated import) and access."""
    present = (row.get("provenance") or {}).get("pins") or []
    for pin in bundle.get("pins") or []:
        wanted = {"kind": pin["kind"], "ref": pin["ref"], "note": pin.get("note", "")}
        if wanted not in present:
            client.add_catalog_pin(row["catalog_id"], **wanted)
    client.set_catalog_access(row["catalog_id"], bundle.get("access", []))


def _check_selected_version_identity(selected: dict[str, Any], history: dict[str, Any]) -> None:
    """A same-version history row must identify the selected catalog."""
    conflicts = [
        field for field in ("name", "project_id") if history.get(field) != selected.get(field)
    ]
    if conflicts:
        raise ValueError(
            f"catalog bundle selected version {selected['version']!r} conflicts with "
            f"its versions entry on {', '.join(conflicts)}"
        )


def _exported_records(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    """Every exported version, ascending; only the selected one if none are listed.

    Pins of the selected version are restored through the pin route; the other
    versions keep theirs inside their own provenance.
    """
    record = bundle["catalog"]
    provenance = {k: v for k, v in (record.get("provenance") or {}).items() if k != "pins"}
    records: dict[str, dict[str, Any]] = {}
    for row in bundle.get("versions") or []:
        version = row["version"]
        if version in records:
            raise ValueError(f"catalog bundle contains duplicate version {version!r}")
        if version == record["version"]:
            _check_selected_version_identity(record, row)
        records[version] = row
    records[record["version"]] = {**record, "provenance": provenance}
    return [records[version] for version in sorted(records, key=_version_key)]


def _version_lines(imported: dict[str, str]) -> str:
    return "".join(f"\n  v{version} = {cid}" for version, cid in imported.items())


def _validate(args: Namespace) -> int:
    """Validate an exported bundle locally, without constructing a client."""
    try:
        bundle = json.loads(Path(args.bundle).read_text(encoding="utf-8"))
        _validate_import_envelope(bundle)
        _validate_import_pins(bundle)
        record = bundle["catalog"]
        provenance = record.get("provenance") or {}
        _validate_import_pins({"pins": provenance.get("pins") or []})
        records = _exported_records(bundle)
        for row in records:
            _import_payload(row, record["project_id"], record["name"])
            provenance = row.get("provenance") or {}
            _validate_import_pins({"pins": provenance.get("pins") or []})
        _validate_import_access(bundle)
        data = {
            "catalog_id": record["catalog_id"],
            "project_id": record["project_id"],
            "name": record["name"],
            "version": record["version"],
            "version_count": len(records),
        }
    except Exception as exc:  # noqa: BLE001 - local CLI validation boundary
        print(f"Error: Invalid catalog bundle: {exc}", file=sys.stderr)
        return 1

    _emit(
        data,
        getattr(args, "as_json", False),
        f"Catalog bundle is valid: {record['catalog_id']} "
        f"({record['name']} v{record['version']}); {len(records)} versions.",
    )
    return 0


def _import(client_factory: Any, args: Namespace) -> int:
    """Restore every exported version, then the selected version's pins and access."""
    try:
        bundle = json.loads(Path(args.bundle).read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        message = f"Invalid catalog bundle: {args.bundle}: {exc}"
        if getattr(args, "as_json", False):
            _loop_error(args, message)
        else:
            print(f"Error: {message}", file=sys.stderr)
        return 1
    return _import_bundle(client_factory, args, bundle)


def _import_bundle(client_factory: Any, args: Namespace, bundle: dict[str, Any]) -> int:
    _validate_import_envelope(bundle)
    _validate_import_pins(bundle)
    record = bundle["catalog"]
    project_id = args.project or record["project_id"]
    records = _exported_records(bundle)
    payloads = [_import_payload(row, project_id, record["name"]) for row in records]
    for row in [record, *records]:
        provenance = row.get("provenance") or {}
        _validate_import_pins({"pins": provenance.get("pins") or []})
    _validate_import_access(bundle)
    client = client_factory()
    imported: dict[str, str] = {}
    rows: dict[str, dict[str, Any]] = {}
    try:
        for source, payload in zip(records, payloads):
            rows[source["version"]] = _import_version(
                client, payload, retired=source.get("status") == "retired", imported=imported
            )
        selected = rows[record["version"]]
        _import_pins_and_access(client, selected, bundle)
    except Exception:
        print(
            f"Import of {record['name']} into {project_id} is incomplete. "
            f"Versions already imported:{_version_lines(imported) or ' none'}",
            file=sys.stderr,
        )
        raise
    _emit(
        {**selected, "imported_versions": imported},
        args.as_json,
        f"Catalog {selected['catalog_id']} ({record['name']} v{record['version']}) imported; "
        f"versions restored:{_version_lines(imported)}",
    )
    return 0


def _validate_import_pins(bundle: dict[str, Any]) -> None:
    """Reject malformed or duplicate pins before any catalog version is created."""
    seen: list[dict[str, Any]] = []
    for index, pin in enumerate(bundle.get("pins") or []):
        if not isinstance(pin, dict):
            raise ValueError(f"catalog bundle pins[{index}] must be an object")
        for field in ("kind", "ref"):
            if not pin.get(field):
                raise ValueError(
                    f"catalog bundle pins[{index}] is missing required field {field!r}"
                )
        wanted = {"kind": pin["kind"], "ref": pin["ref"], "note": pin.get("note", "")}
        if wanted in seen:
            raise ValueError(
                f"catalog bundle contains duplicate pin at pins[{index}]: "
                f"kind={wanted['kind']!r} ref={wanted['ref']!r} note={wanted['note']!r}"
            )
        seen.append(wanted)


def _validate_import_access(bundle: dict[str, Any]) -> None:
    """Require portable access to be a list of strings before any catalog write."""
    access = bundle.get("access", [])
    if not isinstance(access, list):
        raise ValueError("catalog bundle access must be a list")
    for index, scope in enumerate(access):
        if not isinstance(scope, str):
            raise ValueError(f"catalog bundle access[{index}] must be a string")


def _validate_import_record_objects(record: dict[str, Any], path: str) -> None:
    """Require nested record containers to be objects when they are present."""
    for field in ("provenance", "members"):
        if field in record and not isinstance(record[field], dict):
            raise ValueError(f"catalog bundle {path}.{field} must be an object")


def _validate_import_version_objects(records: Any) -> None:
    """Check version containers before any other bundle preflight."""
    for index, row in enumerate(records or []):
        if not isinstance(row, dict):
            raise ValueError(f"catalog bundle versions[{index}] must be an object")


def _validate_import_envelope(bundle: dict[str, Any]) -> None:
    """Accept legacy unmarked bundles, but never guess at shapes or marked formats."""
    if not isinstance(bundle, dict):
        raise ValueError("catalog bundle envelope must be an object")
    records = bundle.get("versions") or []
    _validate_import_version_objects(records)
    if "format" in bundle or "format_version" in bundle:
        if bundle.get("format") != _CATALOG_BUNDLE_FORMAT:
            raise ValueError(f"unsupported catalog bundle format: {bundle.get('format')!r}")
        if bundle.get("format_version") != _CATALOG_BUNDLE_FORMAT_VERSION:
            raise ValueError(
                f"unsupported catalog bundle format_version: {bundle.get('format_version')!r}"
            )
    record = bundle.get("catalog")
    if not isinstance(record, dict):
        raise ValueError("catalog bundle catalog must be an object")
    _validate_import_record_objects(record, "catalog")
    for index, row in enumerate(records):
        _validate_import_record_objects(row, f"versions[{index}]")


def _pin(client, args) -> int:
    row = client.add_catalog_pin(args.catalog_id, kind=args.kind, ref=args.ref, note=args.note)
    pins = (row.get("provenance") or {}).get("pins", [])
    _emit(
        row,
        args.as_json,
        f"Pinned {args.kind}:{args.ref} to {args.catalog_id} ({len(pins)} pins total).",
    )
    return 0


def _pinned_by(client, args) -> int:
    """D-45 join: which catalog versions pinned this ref (never invented)."""
    data = client.catalog_pins_by_ref(args.ref, project_id=args.project_id)
    pins = data.get("pins", [])
    if not pins:
        _emit(
            data,
            args.as_json,
            f"No catalog pins {args.ref!r} — the ref joins no provenance graph.",
        )
        return 0
    human = "\n".join(
        f"{p.get('catalog_id')}  project={p.get('project_id') or '?'}  "
        f"kind={p.get('kind')}  note={p.get('note') or '—'}"
        for p in pins
    )
    _emit(data, args.as_json, human)
    return 0


def _access(client, args) -> int:
    """Show or replace a catalog's ADR-080 access list."""
    if args.private or args.access_set:
        row = client.set_catalog_access(args.catalog_id, [] if args.private else args.access_set)
    else:
        row = client.get_catalog_access(args.catalog_id)
    scopes = row.get("access") or []
    owner = row.get("project_id") or "?"
    data = {"catalog_id": args.catalog_id, "project_id": owner, "access": scopes}
    human = f"{args.catalog_id}  owning project: {owner}\n  access: " + (
        ", ".join(scopes) if scopes else "owning project only"
    )
    _emit(data, getattr(args, "as_json", False), human)
    return 0


_VERBS = {
    "create": _create,
    "candidate": _preview_candidate,
    "from-iteration": _from_iteration,
    "from-workflow": _from_workflow,
    "list": _list,
    "show": _show,
    "restore": _restore,
    "diff": _diff,
    "patch": _patch,
    "retire": _retire,
    "versions": _versions,
    "export": _export,
    "import": _import,
    "pin": _pin,
    "pinned-by": _pinned_by,
    "access": _access,
}
