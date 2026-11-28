"""Shaped list reads for agents (ADR-105 D-6, slice S6a).

UMRS answers ``fields=`` projection, an opaque ``cursor`` and
``summary=true`` aggregates on ``GET /umrs/jobs`` (``job_list``) and
``GET /umrs/workflows/executions`` (``workflow_executions``). This module
holds the agent-facing half: the shared parameter schema, the query a
tool call sends, and the ``workflow_executions`` tool. ``job_list`` itself
stays in ``companion/tools.py`` and calls ``shaped_job_list`` only when a
shaping input is given, so its plain answer is unchanged.

Scope is the server's: the cursor carries a position only and UMRS binds
it to the caller and the filters, so nothing here can widen a read.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from ..errors import R4Error
from .workflow_tools import _SITE_PARAM, _policy_guard, _site_target, _structured_error, _tool

if TYPE_CHECKING:
    from ..client import Client

#: The read-shaping inputs both list tools take (merged into their schema).
SHAPING_PROPERTIES: dict[str, dict[str, Any]] = {
    "cursor": {
        "type": "string",
        "description": "next_cursor of the previous page; send the same filters again",
    },
    "fields": {
        "type": "string",
        "description": "Comma-separated keys to return (the row id is always kept)",
    },
    "summary": {
        "type": "boolean",
        "description": "Counts by status and type instead of rows",
        "default": False,
    },
}

_EXECUTIONS_HELP = (
    "List your workflow executions since the UMRS started, newest first "
    "(ADR-105 D-6). Use fields= for only the keys you need, summary=true for "
    "counts by status and workflow, and pass next_cursor back as cursor= for "
    "the next page."
)


def wants_shaping(cursor: str | None, fields: str | None, summary: bool) -> bool:
    """Whether a list call asked for any read shaping."""
    return bool(cursor or fields or summary)


def shaping_query(
    *,
    status: str | None,
    limit: int,
    cursor: str | None = None,
    fields: str | None = None,
    summary: bool = False,
) -> dict[str, Any]:
    """The query parameters of one shaped list read (unset inputs left out)."""
    params: dict[str, Any] = {"limit": limit}
    for key, value in (("status", status), ("cursor", cursor), ("fields", fields)):
        if value:
            params[key] = value
    if summary:
        params["summary"] = "true"
    return params


#: Refusal code when the UMRS answering predates S6a read shaping.
UNSUPPORTED = "read_shaping_unsupported"


def shaped_answer(data: dict[str, Any], rows_key: str, site: str) -> str:
    """The tool answer: rows (projected ``items`` win), cursor, summary, site.

    A shaping-aware UMRS always answers the ``next_cursor`` key (null on the
    last page). Without it the server predates S6a and dropped ``cursor``,
    ``fields`` and ``summary``: refuse by name instead of passing its plain
    first page off as the shaped read (2026-11-27 review).
    """
    if "next_cursor" not in data:
        return _structured_error(
            UNSUPPORTED,
            f"the UMRS on {site} does not support cursor/fields/summary yet; "
            "call again without them",
        )
    rows = data.get("items")
    if rows is None:
        rows = data.get(rows_key) or []
    answer: dict[str, Any] = {"site": site, rows_key: rows}
    if data.get("next_cursor"):
        answer["next_cursor"] = data["next_cursor"]
    if data.get("summary") is not None:
        answer["summary"] = data["summary"]
    return json.dumps(answer, indent=2, default=str)


def shaped_job_list(target: Any, params: dict[str, Any]) -> str:
    """``job_list`` with read shaping on ``target`` (a ``SiteTarget``)."""
    data = target.client.jobs.list_shaped(params)
    return shaped_answer(data, "jobs", target.site)


def build_read_shaping_tools(client: Client) -> list[dict[str, Any]]:
    """The ``workflow_executions`` tool (a safe read; takes ``site``)."""

    def _workflow_executions(
        status: str | None = None,
        limit: int = 20,
        cursor: str | None = None,
        fields: str | None = None,
        summary: bool = False,
        site: str | None = None,
    ) -> str:
        target, refused = _site_target(client, site)
        if target is None:
            return refused
        denied = _policy_guard(target.client, "status")
        if denied:
            return denied
        params = shaping_query(
            status=status, limit=limit, cursor=cursor, fields=fields, summary=summary
        )
        try:
            data = target.client.workflows.list_executions(params)
        except R4Error as exc:
            return _structured_error("workflow_executions_failed", str(exc))
        return shaped_answer(data, "executions", target.site)

    schema = {
        "type": "object",
        "properties": {
            "status": {
                "type": "string",
                "description": "submitted|running|succeeded|failed|cancelled",
            },
            "limit": {"type": "integer", "description": "Max rows", "default": 20},
            **SHAPING_PROPERTIES,
            "site": _SITE_PARAM,
        },
    }
    return [_tool("workflow_executions", _EXECUTIONS_HELP, schema, _workflow_executions)]
