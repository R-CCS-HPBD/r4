"""A plan's reasoning efforts before it runs (ADR-129): the check a run, a dry
run and the approval card share, and the effort a card line shows.

On the server venue the client can judge only a ``model@site``, against the
platform's model list. Any other model is its venue source's: the worker asks
that source when it starts.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ..model_effort import Catalog, configured, is_unset, judge, settle
from ..venue_rail import SITE_SOURCE
from .plan.workspace import EFFORT_ENTRIES_KEY, LEAD_EFFORT_KEY

SERVER_VENUE = "server"
_ENTRY_FIELDS = ("id", "supports_reasoning_effort", "reasoning_effort_levels")


def check_plan(client: Any, spec: Any, venue: str | None = None) -> None:
    """Refuse a profile's effort its model or route does not take, as the run
    itself would: ``EffortRefused``, or the route's ``R4Error``."""
    if venue == SERVER_VENUE:
        site_entries(client, spec)
        return
    catalog = Catalog(lambda model: client.model_entry(model))
    for model, effort in _asked(client, spec):
        settle(client, model, effort, catalog)


def site_entries(client: Any, spec: Any) -> dict[str, dict[str, Any]]:
    """The effort fields of the plan's ``model@site`` models, for the worker,
    whose own site list has none. Checks those models' profile efforts
    (``EffortRefused``). Nothing is looked up for a plan that asks for none."""
    recorded = (spec.context or {}).get(EFFORT_ENTRIES_KEY) or {}
    asked = _asked(client, spec)
    if not asked and is_unset((spec.context or {}).get(LEAD_EFFORT_KEY)):
        return dict(recorded)
    catalog = Catalog(lambda model: client.platform_model_entry(model), recorded)
    _judge_on_site(asked, catalog)
    entries = {model: catalog.entry(model) for model in _site_models(client, spec)}
    return {model: _effort_fields(entry) for model, entry in entries.items() if entry}


def effort_text(row: Mapping[str, Any], lead: str | None, client: Any, venue: str | None) -> str:
    """The effort beside a card line's model, as its agent will send it; "" for
    none. This machine's defaults do not reach the server venue."""
    own, model = row.get("reasoning_effort"), row.get("model")
    if own:
        return f", effort {own}{_later(own, model, venue)}"
    default = "" if venue == SERVER_VENUE else _default_effort(client, model)
    if not lead:
        return f", effort {default} (this model's default)" if default else ""
    if is_unset(lead):
        return f", effort {lead} (the session's)"
    fallback = f"its default {default} if" if default else "left out if"
    return f", effort {lead} (the session's; {fallback} the model does not take it)"


def _later(own: str, model: Any, venue: str | None) -> str:
    """Says that the client could not check ``own``."""
    if venue != SERVER_VENUE or is_unset(own) or _on_site(model):
        return ""
    return " (checked by the worker when it starts)"


def _default_effort(client: Any, model: str | None) -> str:
    from .agent_broker import client_default_model

    return configured(client, model or client_default_model(client))


def _default_model(client: Any, spec: Any) -> str | None:
    from .agent_broker import client_default_model

    return (spec.context or {}).get("default_model") or client_default_model(client)


def _asked(client: Any, spec: Any) -> list[tuple[str, str]]:
    from .agent_broker import plan_efforts

    asked = plan_efforts(spec.plan or {}, _default_model(client, spec))
    return [(model, effort) for model, effort in asked if not is_unset(effort)]


def _judge_on_site(asked: list[tuple[str, str]], catalog: Catalog) -> None:
    for model, effort in asked:
        if _on_site(model):
            judge(model, effort, catalog)


def _site_models(client: Any, spec: Any) -> list[str]:
    from .agent_broker import plan_models

    models = plan_models(spec.plan or {}, default_model=_default_model(client, spec))
    return [model for model in models if _on_site(model)]


def _on_site(model: Any) -> bool:
    return str(model or "").endswith(f"@{SITE_SOURCE}")


def _effort_fields(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {key: entry[key] for key in _ENTRY_FIELDS if key in entry}


__all__ = ["SERVER_VENUE", "check_plan", "effort_text", "site_entries"]
