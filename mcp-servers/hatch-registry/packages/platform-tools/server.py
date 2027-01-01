"""platform-tools — default Hatch! MCP server for R4 Platform resources.

Read-only queries against the Platform Gateway: models, endpoints, jobs.
Stdlib-only; credentials resolve from R4_GATEWAY_URL/R4_GATEWAY_TOKEN env
vars or the active source in ~/.config/r4/sources.json.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def _r4_config_dir() -> Path:
    """r4's config dir, resolved the way r4 resolves it (r4/config.py)."""
    xdg = os.environ.get("XDG_CONFIG_HOME", "").strip()
    return (Path(xdg) if xdg else Path.home() / ".config") / "r4"


def _keyed_sources(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Sources that carry both a URL and a key (list or name->record mapping)."""
    sources = data.get("sources", [])
    if isinstance(sources, dict):
        sources = [{"name": k, **v} for k, v in sources.items() if isinstance(v, dict)]
    return [s for s in sources if s.get("url") and s.get("api_key")]


def _gateway_from_sources() -> tuple[str, str]:
    """Read (url, api_key) for r4's ACTIVE source in sources.json.

    Same selection r4 makes (r4/source.py): R4_SOURCE, then the stored
    ``"active"`` key. This used to read ``"current"`` — a key r4 never writes —
    and so silently used the FIRST keyed source, sending a scientist's tool
    calls to a different deployment than the one they selected. It also
    ignored XDG_CONFIG_HOME. With no active source, a single keyed source is
    used; with several, none is guessed.
    """
    sources_path = _r4_config_dir() / "sources.json"
    if not sources_path.is_file():
        return "", ""
    data = json.loads(sources_path.read_text(encoding="utf-8"))
    active = os.environ.get("R4_SOURCE") or data.get("active") or data.get("current")
    keyed = _keyed_sources(data)
    if active:
        keyed = [s for s in keyed if s.get("name") == active]
    if len(keyed) != 1:
        return "", ""
    return keyed[0]["url"].rstrip("/"), keyed[0]["api_key"]


def _resolve_gateway() -> tuple[str, str]:
    """Resolve (gateway_url, token) from env or r4 sources.json.

    A source's key goes only to that source's own URL, never to another
    ``R4_GATEWAY_URL`` (ADR-137).
    """
    url = os.environ.get("R4_GATEWAY_URL", "").rstrip("/")
    token = os.environ.get("R4_GATEWAY_TOKEN", "")
    if not (url and token):
        src_url, src_key = _gateway_from_sources()
        if not url or url == src_url:
            url, token = src_url, token or src_key
    if not url:
        raise RuntimeError(
            "No Gateway configured: set R4_GATEWAY_URL/R4_GATEWAY_TOKEN or run 'r4 auth login'"
        )
    return url, token


def _gateway_get(path: str, params: dict[str, Any] | None = None) -> Any:
    """GET a Gateway path and return parsed JSON."""
    base, token = _resolve_gateway()
    query = f"?{urllib.parse.urlencode(params)}" if params else ""
    req = urllib.request.Request(
        f"{base}{path}{query}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        return {"error": f"HTTP {exc.code}", "detail": detail}


#: The models the platform serves (the LLM proxy's OpenAI-style list), as
#: r4 itself lists them (r4 ``Client.model_entries``: ``<gateway>/gw/llm``).
_SERVED_MODELS_PATH = "/gw/llm/v1/models"


def _registry_models(data: Any) -> list[Any]:
    """The rows of a ``/gw/models`` answer ([] for an error or an empty registry)."""
    if not isinstance(data, dict) or data.get("error"):
        return []
    models = data.get("models")
    return models if isinstance(models, list) else []


def _served_models() -> dict[str, Any]:
    """The served models as ``{"models": [...], "total": n, "source": ...}``."""
    data = _gateway_get(_SERVED_MODELS_PATH)
    entries = data.get("data") if isinstance(data, dict) else None
    models = [
        {"id": str(entry.get("id")), "served": True}
        for entry in entries or []
        if isinstance(entry, dict) and entry.get("id")
    ]
    return {"models": models, "total": len(models), "source": f"served ({_SERVED_MODELS_PATH})"}


def list_models() -> Any:
    """The model registry, else the models the platform serves.

    A stand-alone stack has an empty registry (``/gw/models``) while its
    chat model is served through the LLM proxy, so list_models answered []
    and the agent said no models exist (tutorial dry run 2026-11-23)."""
    registry = _gateway_get("/gw/models")
    if _registry_models(registry):
        return registry
    served = _served_models()
    return served if served["models"] else registry


class PlatformToolsServer:
    """Read-only platform resource queries via the Gateway."""

    def list_tools(self) -> list[dict[str, Any]]:
        return [
            {
                "name": "list_models",
                "description": (
                    "List models available on the platform: the model registry, "
                    "else the models the platform serves for chat"
                ),
                "parameters": {"type": "object", "properties": {}},
            },
            {
                "name": "list_endpoints",
                "description": "List LLM inference endpoints and their status",
                "parameters": {"type": "object", "properties": {}},
            },
            {
                "name": "list_jobs",
                "description": "List recent platform jobs",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "limit": {
                            "type": "integer",
                            "description": "Maximum jobs to return",
                            "default": 20,
                        }
                    },
                },
            },
            {
                "name": "endpoint_health",
                "description": "Check health of provisioned inference endpoints",
                "parameters": {"type": "object", "properties": {}},
            },
        ]

    def invoke(self, tool_name: str, args: dict[str, Any]) -> Any:
        if tool_name == "list_models":
            return list_models()
        if tool_name == "list_endpoints":
            return _gateway_get("/gw/endpoints")
        if tool_name == "list_jobs":
            return _gateway_get("/gw/jobs", {"limit": int(args.get("limit", 20))})
        if tool_name == "endpoint_health":
            return _gateway_get("/gw/endpoints/health")
        raise ValueError(f"Unknown tool: {tool_name}")


def create_server() -> PlatformToolsServer:
    """Entry point required by the Hatch runtime."""
    return PlatformToolsServer()
