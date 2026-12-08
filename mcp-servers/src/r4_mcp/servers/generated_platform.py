"""R4 compatibility adapter for the stdlib-only UMRS manifest projection.

Protocol code builds operation schemas and request locations. This module keeps
R4's descriptions, workflow policy order, HTTP result shape and ToolDefinition
integration; it does not adopt the UMRS-native adapter's transport personality.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from importlib import resources
from typing import Any, Awaitable, Callable, Optional

from r4_contracts.workflows import WORKFLOW_TOOL_HELP
from umrs_protocol.agent_tools import AgentOperation as SharedOperation
from umrs_protocol.agent_tools import _inline, basic_argument_problem
from umrs_protocol.agent_tools import build_operation as build_shared_operation
from umrs_protocol.agent_tools import build_operations as build_shared_operations

from ..base import ToolDefinition, ToolResult

logger = logging.getLogger(__name__)

__all__ = [
    "GeneratedOperation",
    "_inline",
    "argument_problem",
    "build_operation",
    "build_operations",
    "generated_tools",
    "load_contract",
    "make_handler",
]

MANIFEST_NAME = "agent-tools.json"
OPENAPI_NAME = "agent-openapi.json"

# Workflow tool → ``r4_contracts.workflows`` operation for the local policy
# guard. ``workflow_plan`` writes nothing (ADR-105 D-4): a describe-level read.
WORKFLOW_POLICY_OPERATIONS = {
    "workflow_list": "list",
    "workflow_describe": "describe",
    "workflow_run": "run",
    "workflow_status": "status",
    "workflow_executions": "status",
    "workflow_results": "results",
    "workflow_cancel": "cancel",
    "workflow_plan": "describe",
}


@dataclass(frozen=True)
class GeneratedOperation:
    """One shared operation plus R4's workflow policy operation."""

    name: str
    method: str
    path: str
    description: str
    input_schema: dict[str, Any]
    risk: str
    locations: dict[str, str] = field(default_factory=dict)
    has_body: bool = False
    policy_operation: Optional[str] = None

    @property
    def required(self) -> list[str]:
        """Names required by the generated schema."""
        return list(self.input_schema.get("required", []))

    def split(self, arguments: dict[str, Any]) -> tuple[str, dict[str, Any], Any]:
        """Reuse the protocol's validated path/query/body decomposition."""
        return SharedOperation(
            name=self.name,
            method=self.method,
            path=self.path,
            description=self.description,
            input_schema=self.input_schema,
            risk=self.risk,
            locations=self.locations,
            has_body=self.has_body,
        ).split(arguments)


def load_contract() -> tuple[dict[str, Any], dict[str, Any]]:
    """(manifest, OpenAPI subset) from the R4 package copy."""
    root = resources.files("r4_mcp").joinpath("contracts")
    manifest = json.loads(root.joinpath(MANIFEST_NAME).read_text(encoding="utf-8"))
    openapi = json.loads(root.joinpath(OPENAPI_NAME).read_text(encoding="utf-8"))
    return manifest, openapi


def _first_paragraph(text: str) -> str:
    lines = (text or "").strip().split("\n\n")[0].splitlines()
    return " ".join(line.strip() for line in lines if not line.strip().startswith("# auth"))


def _description(row: dict[str, Any], op: dict[str, Any]) -> str:
    contract_op = row["operation_id"].removeprefix("workflow_")
    is_contract = row["operation_id"].startswith("workflow_") and contract_op in WORKFLOW_TOOL_HELP
    lead = WORKFLOW_TOOL_HELP[contract_op] if is_contract else (op.get("summary") or row["tool"])
    parts = [lead]
    detail = _first_paragraph(op.get("description", ""))
    if detail and detail != lead:
        parts.append(detail)
    parts.append(
        f"[UMRS {row['method']} {row['path']} ({row['operation_id']}); "
        f"risk: {row['risk']}; taint: {row['taint']}]"
    )
    return "\n\n".join(parts)


def _policy_operation(row: dict[str, Any]) -> Optional[str]:
    name = row["operation_id"]
    if not (name.startswith("workflow_") or row["tool"].startswith("workflow_")):
        return None
    return WORKFLOW_POLICY_OPERATIONS.get(name, name)


def build_operation(
    row: dict[str, Any], op: dict[str, Any], schemas: dict[str, Any]
) -> GeneratedOperation:
    """Build the shared operation, then restore R4-specific metadata."""
    shared = build_shared_operation(row, op, schemas)
    return GeneratedOperation(
        name=shared.name,
        method=shared.method,
        path=shared.path,
        description=_description(row, op),
        input_schema=shared.input_schema,
        risk=shared.risk,
        locations=shared.locations,
        has_body=shared.has_body,
        policy_operation=_policy_operation(row),
    )


def build_operations(
    manifest: dict[str, Any], openapi: dict[str, Any]
) -> tuple[list[GeneratedOperation], dict[str, str]]:
    """Build every R4-eligible row using R4's legacy unfiltered projection."""
    shared, skipped = build_shared_operations(manifest, openapi, max_risk=None)
    rows = {row["operation_id"]: row for row in manifest.get("operations", [])}
    schemas = openapi.get("components", {}).get("schemas", {})
    operations = [
        build_operation(
            rows[operation.name],
            openapi["paths"][rows[operation.name]["path"]][rows[operation.name]["method"].lower()],
            schemas,
        )
        for operation in shared
    ]
    for name, reason in skipped.items():
        logger.info("MCP platform: %s not generated: %s", name, reason)
    return operations, skipped


def argument_problem(op: GeneratedOperation, arguments: dict[str, Any]) -> Optional[str]:
    """Keep R4's legacy preflight behavior; UMRS-native MCP adds JSON Schema checks."""
    return basic_argument_problem(op, arguments)


def make_handler(op: GeneratedOperation, server: Any) -> Callable[..., Awaitable[ToolResult]]:
    """Call the gateway through R4's existing policy and result behavior."""

    async def handler(**arguments: Any) -> ToolResult:
        if op.policy_operation is not None:
            denied = server._workflow_policy_guard(op.policy_operation)
            if denied is not None:
                return denied
        problem = argument_problem(op, arguments)
        if problem:
            return ToolResult.error(problem)
        try:
            path, query, body = op.split(arguments)
        except ValueError as exc:
            return ToolResult.error(str(exc))
        result = await server._request(op.method, path, params=query or None, json_body=body)
        return server._format(result)

    handler.__name__ = op.name
    return handler


def generated_tools(
    server: Any, contract: Optional[tuple[dict, dict]] = None
) -> tuple[list[ToolDefinition], dict[str, str]]:
    """Create R4 ToolDefinitions wired to its own PlatformServer contract."""
    operations, skipped = build_operations(*(contract or load_contract()))
    tools = [
        ToolDefinition(
            name=op.name,
            description=op.description,
            handler=make_handler(op, server),
            input_schema=op.input_schema,
        )
        for op in operations
    ]
    return tools, skipped
