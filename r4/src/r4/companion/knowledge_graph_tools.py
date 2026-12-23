"""Companion tools for multi-graph discovery, selection, and extension.

Multi-graph agent loop (identified as missing by the 2026-08-14 audit):

  1. ``knowledge_graph_list`` — discover available graphs (metadata)
  2. ``knowledge_query`` — select graphs via the precedence policy
     (explicit exclude > only > include > discovery > default) and query
     only those; results carry per-hit graph provenance
  3. ``knowledge_graph_propose`` — when knowledge is insufficient, stage a
     graph-extension proposal (NO mutation happens at this step)
  4. ``knowledge_graph_decide`` — record the user's explicit decision;
     only an approved proposal authorizes ``knowledge_ingest`` /
     understand mutations for agent actors (server-enforced, 0069)

The actor header is set here: every Companion-driven mutation is marked
``x-r4-actor: agent`` so the server-side guard applies regardless of the
client-side permission mode (TRUST/autopilot cannot bypass it).
"""

from __future__ import annotations

import json
import math
from collections import deque
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Callable, NamedTuple, cast

from r4_contracts.context_pack import estimate_tokens, sanitize_text
from r4_contracts.models import RETRIEVAL_PROFILES, RetrievalProfile

from .._cli.knowledge_ontology import _schema_kgl
from ..knowledge_selection import resolve_graph_selection
from .knowledge_tools import (
    _normalize_string_list,
    _project_id_for,
    _structured_error,
    _tool,
)
from .knowledge_write_gate import check_propose

if TYPE_CHECKING:
    from r4.client import Client

# Companion = agent actor for every knowledge mutation (0069 guard).
AGENT_ACTOR = "agent"

#: K3 hits ``knowledge_query`` asks for when no reader sizes it: the fixed
#: limit before ADR-093 D-14 (the large profile's ``k_max`` too until MD-14,
#: 2026-10-13; it is not read from that profile and stays 10).
UNSIZED_LIMIT = 10
#: Characters of one hit's content ``knowledge_query`` shows when no reader
#: sizes it: the fixed snippet before C23b, kept as that character count and
#: cut exactly there (no word boundary, no ``content_clipped``).
UNSIZED_CHARS = 200
#: The most characters one token holds in the pack's own estimator (ADR-085
#: D-2, ``r4_contracts.context_pack.estimate_tokens``: 4 ASCII characters; a
#: non-ASCII one is a token by itself): a budget of n tokens fits at most
#: n times this many characters.
CHARS_PER_TOKEN = 1_000 // estimate_tokens("x" * 1_000)
#: What ``UNSIZED_CHARS`` come to in ASCII text by that estimator (50): the
#: floor of a sized hit's token share, and the figure an unsized query
#: records for its 200 characters (the eval harness's ``tool_sizing``).
UNSIZED_TOKENS = estimate_tokens("x" * UNSIZED_CHARS)


class QuerySizing(NamedTuple):
    """What the reader's profile sizes in ``knowledge_query`` (ADR-093 D-14).

    A sized query counts each hit's content in the pack's estimated tokens,
    as the router's pack is counted, so a Japanese passage (a token a
    character) gets the share an English one does. An unsized one keeps the
    pre-C23b answer byte for byte: the first ``chars`` characters whatever
    the script, and ``\\uXXXX`` escapes; its ``tokens`` is what those
    characters come to in ASCII text. Byte for byte wherever K3's strings
    are data already: since the C23b review every string is read through
    the pack's ``sanitize_text`` (:func:`_as_data`), so a hit holding an
    invisible character, a ``[n]``/``[Sn]`` label look-alike or a
    ``<passages>``/``<instruction>`` tag is shown neutralised, not as sent."""

    limit: int  # K3 hits asked for, and at most this many shown
    tokens: int  # the most estimated tokens of one hit's content shown
    chars: int | None = None  # unsized: the most characters shown instead

    @property
    def sized(self) -> bool:
        """Sized by a reader's profile: content counted in tokens, a cut
        ended at a word and flagged, non-ASCII text shown as itself."""
        return self.chars is None


UNSIZED = QuerySizing(UNSIZED_LIMIT, UNSIZED_TOKENS, UNSIZED_CHARS)


@contextmanager
def agent_mutation(client: "Client") -> Iterator[None]:
    """Mark ONE mutation on the shared client as agent-originated.

    Used at MUTATION time (knowledge_ingest in knowledge_tools), never at
    build time: the same client also serves human-initiated surfaces (Studio
    buttons, the CLI review), and leaked agent identity would gate them. The
    prior actor comes back when the call returns or raises: the flag was
    sticky until K1.5 (knowledge plan 2026-10-24), so after one agent ingest
    every later human mutation in the session went out marked ``agent``.
    The mark lives in the current thread/task only
    (:meth:`r4.knowledge.KnowledgeClient.agent_scope`): a save/restore on the
    shared client let a team run's thread send its next upload unmarked when
    the lead agent's call finished first (review of K1 part A).
    """
    knowledge = client.knowledge
    scope = getattr(knowledge, "agent_scope", None)
    if scope is not None:
        with scope():
            yield
        return
    prior = knowledge.actor  # a stand-in knowledge layer (tests, plugins)
    knowledge.actor = AGENT_ACTOR
    try:
        yield
    finally:
        knowledge.actor = prior


def _graph_brief(graph: dict[str, Any]) -> dict[str, Any]:
    return {
        "graph_id": graph.get("graph_id"),
        "name": graph.get("name"),
        "kind": graph.get("kind"),
        "project_id": graph.get("project_id"),
        "status": graph.get("status"),
        "description": (graph.get("description") or "")[:160],
    }


def _available_graphs(client: "Client", project_id: str | None) -> list[dict[str, Any]]:
    """All active graphs; materializes the project default graph first."""
    if project_id:
        client.knowledge.graphs(project_id=project_id)
    return client.knowledge.graphs(status="active")


def _default_graph_for(client: "Client", project_id: str | None) -> dict[str, Any] | None:
    if not project_id:
        return None
    for graph in client.knowledge.graphs(project_id=project_id):
        if graph.get("project_id") == project_id:
            return graph
    return None


def _build_graph_list(client: "Client") -> dict[str, Any]:
    def _list(query: str | None = None, project_id: str | None = None) -> str:
        target = _project_id_for(client, project_id)
        try:
            graphs = _available_graphs(client, target)
            if query:
                lowered = query.lower()
                graphs = [
                    g
                    for g in graphs
                    if lowered in (g.get("name") or "").lower()
                    or lowered in (g.get("description") or "").lower()
                ]
            return json.dumps(
                {
                    "type": "knowledge_graphs",
                    "count": len(graphs),
                    "graphs": [_graph_brief(g) for g in graphs],
                    "hint": (
                        "Pick the graphs relevant to the task and call "
                        "knowledge_query with graphs=[names]. Do NOT query "
                        "every graph — select by relevance."
                    ),
                },
                indent=2,
                default=str,
            )
        except Exception as exc:  # noqa: BLE001
            return _structured_error("knowledge_graph_list_failed", str(exc))

    return _tool(
        "knowledge_graph_list",
        "Discover available knowledge graphs (ids, names, kind, project, "
        "description). Call FIRST when a question may need knowledge beyond "
        "the current project — then select only the relevant ones.",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Name/description filter"},
                "project_id": {"type": "string", "description": "Project (default: current)"},
            },
        },
        _list,
    )


def _selection_payload(selection) -> dict[str, Any]:
    return {
        "selected_graphs": [
            {"graph_id": p.graph.get("graph_id"), "name": p.graph.get("name"), "source": p.source}
            for p in selection.picks
        ],
        "excluded": selection.excluded,
        "rejected": selection.rejected,
    }


def _profile_sizing(profile: RetrievalProfile) -> QuerySizing:
    """``k_max`` hits, each with its share of the profile's pack: the pack's
    ``pack_tokens`` over ``k_max``, never under ``UNSIZED_TOKENS``."""
    share = profile.pack_tokens // profile.k_max
    return QuerySizing(profile.k_max, max(UNSIZED_TOKENS, share))


def query_sizing(client: "Client", reader: Any) -> QuerySizing:
    """How many K3 hits ``knowledge_query`` asks for and how much of each it
    shows: the session reader's profile ``k_max`` (ADR-093 D-14; small 4,
    medium 6, large 6 since MD-14, 2026-10-13, 10 before) and that profile's
    pack shared over those hits, in the pack estimator's tokens (small 300,
    medium and large 333, large 800 before MD-14: about 1,200 and 1,332
    characters of English, 300 and 333 of Japanese), so ``k_max`` full hits
    fill the pack as the router's would.

    Resolved once per call exactly as ``search_docs`` resolves its
    ``profile`` (``tools._retrieve_reader``: the model name, or the session's
    model accessor read now, through ``retrieval_router.reader_fields``), so
    a ``/model`` switch resizes the next query, count and content alike. No
    reader, an unresolved profile, or an accessor or detection that fails
    keeps 10 hits of 200 characters (``UNSIZED``), the pre-C23b answer byte
    for byte (2026-10-11, C23b review). Measured 2026-10-10
    (SciFact dev, llama3.2:3b): a fixed 10 pushed 82 of 300 verdicts past
    the small reader's output budget. Measured 2026-10-11 (phase 7, C23b):
    sized to 4 hits but still cut to 200 characters (about 800 characters of
    evidence), the same reader stayed 8.0 points under B0 and gave more
    verdicts on NEI claims (+15.2), where the router's pack gives it whole
    passages within the same profile's budget. The share is counted in
    tokens (2026-10-11, C23b review): a share of 1,200 characters let four
    Japanese hits come to 4,688 estimated tokens against the small pack's
    1,200.

    The reader is whatever the tool builder was given (2026-10-11,
    c23-broker-reader, closed): a team plan agent's catalog is built per
    turn for the model that turn runs on, the agent's own, else the lead
    session's, else the client's configured model
    (``teams.agent_broker.RoleTurnAgentBroker._turn_model``), so a plan
    agent pinned to another size class reads at its own ``k_max``. Teamup
    role agents likewise (2026-10-11, closed): a role's catalog is built
    for its own model, else the team's, else the client's
    (``teamup.role_agent._role_reader``).
    """
    if reader is None:
        return UNSIZED
    from .tools import _retrieve_reader  # lazy: tools registers this family

    try:
        profile = _retrieve_reader(reader, client).get("profile")
    except Exception:  # noqa: BLE001 - sizing never costs the query
        return UNSIZED
    sized = RETRIEVAL_PROFILES.get(profile) if isinstance(profile, str) else None
    return _profile_sizing(sized) if sized else UNSIZED


def query_limit(client: "Client", reader: Any) -> int:
    """K3 hits ``knowledge_query`` asks for: :func:`query_sizing`'s limit."""
    return query_sizing(client, reader).limit


def _query_selected_graphs(
    client: "Client", target: str, query: str, selection, sizing: QuerySizing = UNSIZED
) -> dict[str, Any]:
    """K3 over the selected graphs: ``sizing.limit`` hits asked for and at
    most that many shown (a server may send more), each hit's content within
    its budget (:func:`_hit_entry`)."""
    payload = client.knowledge.query(
        query,
        project_id=target,
        graphs=selection.graph_ids,
        limit=sizing.limit,
    )
    query_result = payload.get("query") or {}
    rows = (query_result.get("results") or [])[: sizing.limit]
    hits = [_hit_entry(hit, sizing) for hit in rows]
    result = {
        "type": "knowledge_query",
        "results": hits,
        "total_results": query_result.get("total_results", len(hits)),
        "selection": _selection_payload(selection),
        "wired_backends": query_result.get("wired_backends", []),
        "unavailable_backends": query_result.get("unavailable_backends", {}),
    }
    if isinstance(query_result.get("sufficiency"), dict):
        result["sufficiency"] = query_result["sufficiency"]
    return result


def _hit_entry(hit: dict[str, Any], sizing: QuerySizing = UNSIZED) -> dict[str, Any]:
    """One K3 hit for the agent: its handle, kind and the lanes that found it
    (KGC-04), besides title, score, graph provenance and its content within
    its sizing (:func:`_clip_content`). A sized hit cut to fit says
    ``content_clipped``: the passage goes on, and its ``source_id`` is the
    handle to it.

    Every string of it is K3's, so untrusted, and read as data
    (:func:`_as_data`), the content before it is cut: an invisible run
    spends no budget. A key with no value (None, or an empty string, list or
    mapping) is left out: it says nothing and costs a small reader context
    (ADR-093 D-14)."""
    meta = hit.get("metadata") or {}
    content, clipped = _clip_content(sanitize_text(str(hit.get("content") or "")), sizing)
    entry = _as_data(
        {
            "title": hit.get("title"),
            "score": hit.get("score"),
            "source_id": hit.get("source_id"),
            "node_type": meta.get("node_type"),
            "lanes": _hit_lanes(hit, meta),
            "graph_id": meta.get("graph_id"),
            "graph_name": meta.get("graph_name"),
        }
    )
    entry.update(content=content, content_clipped=clipped or None)
    return {key: value for key, value in entry.items() if _has_value(value)}


def _clip_content(text: str, sizing: QuerySizing) -> tuple[str, bool]:
    """A hit's content within its sizing, and whether it was cut to fit.
    Unsized, the first ``chars`` characters exactly, never flagged: the
    pre-C23b cut, so an unsized answer is the one it was. Sized, ``tokens``
    estimated tokens ended at a word (:func:`_clip`)."""
    if not sizing.sized:
        return text[: sizing.chars], False
    return _clip(text, sizing.tokens)


def _clip(text: str, budget: int) -> tuple[str, bool]:
    """``text`` within ``budget`` of the pack's estimated tokens, and whether
    it was cut. A cut ends at the last whitespace in the final fifth of the
    characters that fit when there is one (no word is split; trailing
    whitespace dropped), else where the budget runs out (a passage without
    spaces, such as Japanese text)."""
    if estimate_tokens(text) <= budget:
        return text, False
    fits = _fitting_prefix(text, budget)
    floor = fits - fits // 5
    end = next((i for i in range(fits, floor - 1, -1) if text[i].isspace()), fits)
    return text[:end].rstrip(), True


def _fitting_prefix(text: str, budget: int) -> int:
    """The most leading characters of ``text`` whose estimated tokens are
    within ``budget``, ``text`` itself being over it. The estimate grows
    with the prefix and charges a character at least 1/``CHARS_PER_TOKEN``
    of a token, so no more than ``budget * CHARS_PER_TOKEN`` characters can
    fit: the search stops there, whatever the length of the passage."""
    low, high = 0, min(len(text) - 1, budget * CHARS_PER_TOKEN)
    while low < high:
        mid = (low + high + 1) // 2
        if estimate_tokens(text[:mid]) <= budget:
            low = mid
        else:
            high = mid - 1
    return low


def _as_data(value: Any) -> Any:
    """``value`` with every string in it, mapping keys included, run through
    the pack's ``sanitize_text`` as ``search_docs`` runs each passage
    (ADR-093 D-4): control and format characters stripped (newlines and tabs
    kept; Unicode tag runs, bidi overrides, zero-width characters), label
    look-alikes and wrapper tags neutralised. A value JSON has no form for
    is spelled as ``default=str`` spells it, then read alike; numbers,
    booleans and None are kept."""
    if isinstance(value, dict):
        return {_as_key(key): _as_data(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_as_data(item) for item in value]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return sanitize_text(str(value))


def _as_key(key: Any) -> Any:
    """A mapping key as data: a string sanitised; JSON spells the rest."""
    return sanitize_text(key) if isinstance(key, str) else key


def _dumps(payload: dict[str, Any], sizing: QuerySizing) -> str:
    """``knowledge_query``'s answer as JSON, every string in it read as data
    (:func:`_as_data`). K3's hit text, titles and graph names are untrusted:
    an invisible character in them (a run of Unicode tag characters
    spelling an instruction, a bidi override, a zero-width or control
    character) would reach the reader, and the tool's result preview, as
    itself (2026-10-11, C23b review). A sized reader reads non-ASCII text as
    itself, not as ``\\uXXXX`` escapes (six characters, several tokens,
    each); an unsized query keeps the escapes, its pre-C23b answer byte for
    byte."""
    return json.dumps(_as_data(payload), indent=2, default=str, ensure_ascii=not sizing.sized)


def _has_value(value: Any) -> bool:
    """Not None and not an empty string, list or mapping (0 is a value)."""
    if value is None:
        return False
    return not isinstance(value, (str, list, tuple, dict)) or bool(value)


def _hit_lanes(hit: dict[str, Any], meta: dict[str, Any]) -> list[str]:
    """``metadata.lanes`` (list, or lane -> score) after K3 fusion; else the
    single ``metadata.lane`` or the hit's ``result_type``."""
    lanes = meta.get("lanes")
    if isinstance(lanes, (list, tuple, dict)):
        return [str(lane) for lane in lanes]
    single = meta.get("lane") or hit.get("result_type")
    return [str(single)] if single else []


def _knowledge_insufficient(result: dict[str, Any]) -> bool:
    """The server's sufficiency verdict when it judged (ADR-093 D-10); else
    (an older server, or ``unknown`` when no dense or lexical lane ran) no
    results at all."""
    status = (result.get("sufficiency") or {}).get("status")
    if status and status != "unknown":
        return status == "insufficient"
    return result.get("total_results", 0) == 0


def _insufficiency_note() -> dict[str, Any]:
    return {
        "knowledge_insufficient": True,
        "next": (
            "The selected graphs do not answer this. Do NOT ingest or modify "
            "knowledge silently — call knowledge_graph_propose with the graph "
            "to extend, the reason, and the source artifacts. The user must "
            "explicitly approve (knowledge_graph_decide) before any mutation."
        ),
        "requires_user_approval": True,
    }


def _merged_constraints(
    client: "Client",
    graphs: str | list[str] | None,
    exclude_graphs: str | list[str] | None,
    only_graphs: str | list[str] | None,
    discovery: bool | None,
) -> tuple[list[str], list[str], list[str], bool]:
    """Explicit args > session constraints > persisted store > defaults."""
    constraints = getattr(client.knowledge, "graph_constraints", {}) or {}
    if not constraints:
        try:
            from ..graph_constraints_store import load_constraints

            constraints = load_constraints()
        except Exception:  # noqa: BLE001
            constraints = {}
    include_list = _normalize_string_list(graphs) or list(constraints.get("include") or [])
    exclude_list = _normalize_string_list(exclude_graphs) or list(constraints.get("exclude") or [])
    only_list = _normalize_string_list(only_graphs)
    if discovery is None:
        discovery = bool(constraints.get("discovery", True))
    return include_list, exclude_list, only_list, discovery


def _label_hits(evidence: Any, result: dict[str, Any], project_id: str) -> None:
    """Give each hit with content its session label (``sid``, K1.4), so the
    answer's citations of it are checked and shown."""
    from .tool_evidence import label_passages, passage_from_hit

    hits = [hit for hit in result.get("results") or [] if hit.get("content")]
    passages = [passage_from_hit(n, hit) for n, hit in enumerate(hits, start=1)]
    for hit, sid in zip(hits, label_passages(evidence, passages, project_id=project_id)):
        hit["sid"] = sid


def _build_knowledge_query(
    client: "Client", reader: Any = None, evidence: Any = None
) -> dict[str, Any]:
    def _query(
        query: str,
        graphs: str | list[str] | None = None,
        exclude_graphs: str | list[str] | None = None,
        only_graphs: str | list[str] | None = None,
        discovery: bool | None = None,
        project_id: str | None = None,
    ) -> str:
        target = _project_id_for(client, project_id)
        if not target:
            return _structured_error(
                "project_missing",
                "No project selected — pass project_id or set one in the client config.",
            )
        try:
            include, exclude, only, allow_discovery = _merged_constraints(
                client, graphs, exclude_graphs, only_graphs, discovery
            )
            selection = resolve_graph_selection(
                query_text=query,
                include=include,
                exclude=exclude,
                only=only,
                available=_available_graphs(client, target),
                default_graph=_default_graph_for(client, target),
                allow_discovery=allow_discovery,
            )
            sizing = query_sizing(client, reader)
            if not selection.graph_ids:
                return _dumps(
                    {
                        "type": "knowledge_query",
                        "results": [],
                        "selection": _selection_payload(selection),
                        **_insufficiency_note(),
                    },
                    sizing,
                )
            result = _query_selected_graphs(client, target, query, selection, sizing)
            _label_hits(evidence, result, target)
            if _knowledge_insufficient(result):
                result.update(_insufficiency_note())
            return _dumps(result, sizing)
        except Exception as exc:  # noqa: BLE001
            return _structured_error("knowledge_query_failed", str(exc))

    return _tool(
        "knowledge_query",
        "Query knowledge across selected graphs. Selection precedence: "
        "exclude always wins; only_graphs is a hard constraint; graphs are "
        "explicit inclusions that may expand via discovery; otherwise "
        "discovery ranks candidates by relevance and falls back to the "
        "project default graph. Results include per-hit graph provenance. "
        "When nothing answers, the result says knowledge_insufficient — "
        "propose an extension instead of mutating.",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "graphs": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                    "description": "Graph ids/names to include (string or list)",
                },
                "exclude_graphs": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                    "description": "Graph ids/names to exclude (wins over include)",
                },
                "only_graphs": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                    "description": "Hard constraint — query ONLY these graphs",
                },
                "discovery": {
                    "type": "boolean",
                    "description": (
                        "Allow relevance-ranked expansion of the set "
                        "(default: session Studio setting, else true)"
                    ),
                },
                "project_id": {"type": "string", "description": "Project (default: current)"},
            },
            "required": ["query"],
        },
        _query,
    )


KG_SEARCH_CAP_BYTES = 2_500
KG_SEARCH_CELL_CHARS = 140
KG_SEARCH_QUERY_BYTES = 256
KG_SEARCH_COLUMNS = "h\tid\tgraph\tscore\ttitle\tcontent"


def _clip_utf8(text: str, limit: int) -> str:
    """Clip text at a UTF-8 byte boundary without splitting a code point."""
    encoded = text.encode("utf-8")
    if len(encoded) <= limit:
        return text
    return encoded[:limit].decode("utf-8", "ignore")


def _kgl_cell(value: Any) -> str:
    """One untrusted value as a flat, bounded TSV cell."""
    if value is None:
        return ""
    text = " ".join(sanitize_text(str(value)).split())
    return text[:KG_SEARCH_CELL_CHARS]


def _kgl_row(hit: Mapping[str, Any]) -> str:
    """A search hit with its handle first, followed by compact evidence."""
    values = (
        hit.get("source_id") or hit.get("node_id") or "",
        hit.get("node_id") or hit.get("source_id") or "",
        hit.get("graph_id") or hit.get("graph_name") or "",
        hit.get("score"),
        hit.get("title"),
        hit.get("content"),
    )
    return "\t".join(_kgl_cell(value) for value in values)


def _kgl_lines(query: str, total: Any, rows: list[str]) -> list[str]:
    query_cell = _clip_utf8(_kgl_cell(query), KG_SEARCH_QUERY_BYTES)
    header = f"#kg_search q={query_cell} → {len(rows)} of {_kgl_cell(total)}"
    return [header, KG_SEARCH_COLUMNS, *rows]


def _kgl_search_result(query: str, result: dict[str, Any]) -> str:
    """Render a deterministic KGL page, including only rows that fit the cap."""
    hits = result.get("results")
    if not isinstance(hits, list):
        hits = []
    total = result.get("total_results", len(hits))
    rows: list[str] = []
    for hit in hits:
        if not isinstance(hit, Mapping):
            continue
        candidate = rows + [_kgl_row(hit)]
        page = "\n".join(_kgl_lines(query, total, candidate))
        if len(page.encode("utf-8")) > KG_SEARCH_CAP_BYTES:
            break
        rows = candidate
    return "\n".join(_kgl_lines(query, total, rows))


def _build_kg_search(knowledge_query: dict[str, Any]) -> dict[str, Any]:
    """The ADR-085 read spelling, sharing the legacy query's one K3 call."""
    parameters = {
        **knowledge_query["parameters"],
        "properties": {
            **knowledge_query["parameters"]["properties"],
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "KGL (default) or the structured JSON result",
            },
        },
    }

    def _search(
        query: str,
        graphs: str | list[str] | None = None,
        exclude_graphs: str | list[str] | None = None,
        only_graphs: str | list[str] | None = None,
        discovery: bool | None = None,
        project_id: str | None = None,
        format: str = "kgl",
    ) -> str:
        if format not in {"kgl", "json"}:
            return _structured_error("kg_search_format_invalid", "format must be 'kgl' or 'json'.")
        raw: str = knowledge_query["execute"](
            query=query,
            graphs=graphs,
            exclude_graphs=exclude_graphs,
            only_graphs=only_graphs,
            discovery=discovery,
            project_id=project_id,
        )
        if format == "json":
            return raw
        try:
            result = json.loads(raw)
        except (TypeError, ValueError):
            return raw
        if not isinstance(result, dict) or result.get("type") == "knowledge_error":
            return raw
        return _kgl_search_result(query, result)

    return _tool(
        "kg_search",
        "Search selected knowledge graphs through the same single K3 query as "
        "knowledge_query. KGL is the bounded default; format=json preserves "
        "the structured result.",
        parameters,
        _search,
    )


KG_LINEAGE_CAP_BYTES = 2_000
KG_LINEAGE_COLUMNS = "direction\tartifact_id\tgraph\ttype\tedge\ttitle\tcreated_at"


def _lineage_items(payload: Mapping[str, Any], key: str) -> list[Any] | tuple[Any, ...]:
    value = payload.get(key, [])
    return value if isinstance(value, (list, tuple)) else []


def _lineage_graph(row: Mapping[str, Any], default: Any = "") -> Any:
    return row.get("graph_id") or row.get("graph") or row.get("graph_name") or default


def _kgl_lineage_row(direction: str, row: Mapping[str, Any], graph: Any) -> str:
    values = (
        direction,
        _lineage_value(row, ("artifact_id", "id", "node_id")),
        _lineage_graph(row, graph),
        _lineage_value(row, ("artifact_type", "type", "kind")),
        _lineage_value(row, ("edge_kind", "edge", "relation", "predicate")),
        _lineage_value(row, ("title", "label", "name")),
        row.get("created_at") or "",
    )
    return "\t".join(_kgl_cell(value) for value in values)


def _lineage_value(row: Mapping[str, Any], keys: tuple[str, ...]) -> Any:
    return next((row[key] for key in keys if row.get(key)), "")


def _kgl_lineage_rows(payload: Mapping[str, Any]) -> list[str]:
    graph = _lineage_graph(payload)
    root = dict(payload)
    root["artifact_type"] = payload.get("artifact_type") or "knowledge"
    rows = [_kgl_lineage_row("artifact", root, graph)]
    for direction, key in (("ancestor", "ancestors"), ("descendant", "descendants")):
        for row in _lineage_items(payload, key):
            if isinstance(row, Mapping):
                rows.append(_kgl_lineage_row(direction, row, graph))
    return rows


def _kgl_lineage_result(payload: Mapping[str, Any]) -> str:
    """Render the root and its PROV rows without letting cells forge KGL lines."""
    artifact = _clip_utf8(_kgl_cell(payload.get("artifact_id") or ""), 256)
    graph = _kgl_cell(_lineage_graph(payload))
    ancestors = len(_lineage_items(payload, "ancestors"))
    descendants = len(_lineage_items(payload, "descendants"))
    header = (
        f"#kg_lineage artifact={artifact} graph={graph} "
        f"ancestors={ancestors} descendants={descendants}"
    )
    lines = [header, KG_LINEAGE_COLUMNS]
    omitted = 0
    for row in _kgl_lineage_rows(payload):
        candidate = "\n".join([*lines, row])
        if len(candidate.encode("utf-8")) > KG_LINEAGE_CAP_BYTES:
            omitted += 1
        else:
            lines.append(row)
    if omitted:
        marker = f"# truncated: {omitted} rows omitted (2 KB cap)"
        while len("\n".join([*lines, marker]).encode("utf-8")) > KG_LINEAGE_CAP_BYTES:
            if len(lines) <= 2:
                break
            lines.pop()
            omitted += 1
            marker = f"# truncated: {omitted} rows omitted (2 KB cap)"
        if len("\n".join([*lines, marker]).encode("utf-8")) <= KG_LINEAGE_CAP_BYTES:
            lines.append(marker)
    return "\n".join(lines)


def _kg_lineage_input_error(artifact_id: Any, depth: Any, format: Any) -> str | None:
    if not isinstance(format, str) or format not in {"kgl", "json"}:
        return "format must be 'kgl' or 'json'."
    if not isinstance(artifact_id, str) or not artifact_id.strip():
        return "artifact_id is required."
    if isinstance(depth, bool) or not isinstance(depth, int) or not 1 <= depth <= 4:
        return "depth must be an integer between 1 and 4."
    return None


def _build_kg_lineage(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "artifact_id": {"type": "string", "description": "Root knowledge artifact id"},
            "depth": {
                "type": "integer",
                "default": 3,
                "minimum": 1,
                "maximum": 4,
                "description": "Maximum lineage depth (default: 3, maximum: 4)",
            },
            "project_id": {"type": "string", "description": "Project (default: current)"},
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "Bounded KGL (default) or the unmodified JSON response",
            },
        },
        "required": ["artifact_id"],
    }

    def _lineage(
        artifact_id: str,
        depth: int = 3,
        project_id: str | None = None,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_lineage_input_error(artifact_id, depth, format)
        if input_error:
            code = (
                "kg_lineage_format_invalid"
                if "format" in input_error
                else "kg_lineage_input_invalid"
            )
            return _structured_error(code, input_error)
        try:
            result = client.knowledge.lineage(
                artifact_id.strip(), project_id=project_id, depth=depth
            )
            if format == "json":
                return json.dumps(result, ensure_ascii=False, default=str)
            if not isinstance(result, Mapping):
                return _structured_error(
                    "kg_lineage_invalid_response", "lineage returned no object."
                )
            return _kgl_lineage_result(result)
        except Exception as exc:  # noqa: BLE001
            return _structured_error("kg_lineage_failed", str(exc))

    return _tool(
        "kg_lineage",
        "Read an artifact's ancestors and descendants through the existing lineage GET. "
        "KGL is the bounded default; format=json preserves the complete response.",
        parameters,
        _lineage,
    )


def _schema_term_names(value: Any) -> list[str] | None:
    """Normalize graph-schema terms without passing malformed rows to KGL."""
    if not isinstance(value, (list, tuple)):
        return None
    names: list[str] = []
    for item in value:
        name: Any
        if isinstance(item, str):
            name = item
        elif isinstance(item, Mapping):
            name = item.get("name")
        else:
            return None
        if not isinstance(name, str):
            return None
        names.append(name)
    return names


def _schema_ontology(payload: Any) -> dict[str, Any] | None:
    """Adapt the graph-schema response to the CLI renderer's ontology mapping."""
    if not isinstance(payload, Mapping):
        return None
    ontology = payload.get("ontology")
    schema = payload.get("schema")
    if not isinstance(ontology, Mapping) or not isinstance(schema, Mapping):
        return None
    classes = _schema_term_names(schema.get("classes"))
    relations = _schema_term_names(schema.get("relations"))
    if classes is None or relations is None:
        return None
    return {**ontology, "entity_types": classes, "relation_types": relations}


def _kg_schema_error(code: str, message: str) -> str:
    """Keep transport details structured and bounded like the other KG reads."""
    return _structured_error(code, _clip_utf8(sanitize_text(message), 512))


def _build_kg_schema(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
        },
        "required": ["graph_id"],
    }

    def _schema(graph_id: str) -> str:
        if not isinstance(graph_id, str) or not graph_id.strip():
            return _kg_schema_error("kg_schema_input_invalid", "graph_id is required.")
        try:
            payload = client.knowledge.graph_schema(graph_id)
            ontology = _schema_ontology(payload)
            if ontology is None:
                return _kg_schema_error(
                    "kg_schema_invalid_response", "schema returned no valid ontology object."
                )
            return _schema_kgl(ontology)
        except Exception as exc:  # noqa: BLE001
            return _kg_schema_error("kg_schema_failed", str(exc))

    return _tool(
        "kg_schema",
        "Inspect a knowledge graph's ontology before choosing kg_search or kg_node. "
        "Returns the existing byte-capped KGL schema with an explicit truncation marker.",
        parameters,
        _schema,
    )


KG_NODE_CAP_BYTES = 2_500
KG_NODE_CELL_BYTES = 180
KG_NODE_NODE_LIMIT = 1000
KG_NODE_EDGE_LIMIT = 2000
KG_NODE_MAX_EVIDENCE = 3
KG_NODE_COLUMNS = "h\tid\tclass\ttier\tlabel\tattributes"
_KG_NODE_EVIDENCE_KEYS = (
    "evidence",
    "evidence_fragments",
    "fragments",
    "evidence_text",
    "evidence_refs",
)
_KG_NODE_CONTAINER_KEYS = ("content", "metadata", "attributes", "attrs", "properties")
_KG_NODE_RESERVED_KEYS = frozenset(
    {
        "id",
        "node_id",
        "name",
        "label",
        "title",
        "class",
        "node_class",
        "type",
        "node_type",
        "tier",
        "status",
        "graph_id",
        "project_id",
        "created_at",
        "updated_at",
        *_KG_NODE_EVIDENCE_KEYS,
        *_KG_NODE_CONTAINER_KEYS,
    }
)


def _json_safe(value: Any, depth: int = 0) -> Any:
    """Make server data JSON-safe and bound each text/collection value."""
    if depth >= 4:
        return _clip_utf8(sanitize_text(str(value)), 512)
    if isinstance(value, Mapping):
        return _json_safe_mapping(value, depth)
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in value[:40]]
    return _json_safe_scalar(value)


def _json_safe_scalar(value: Any) -> Any:
    if isinstance(value, str):
        return _clip_utf8(sanitize_text(value), 512)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return _clip_utf8(sanitize_text(str(value)), 512)


def _json_safe_mapping(value: Mapping[Any, Any], depth: int) -> dict[str, Any]:
    return {
        _clip_utf8(sanitize_text(str(key)), 128): _json_safe(item, depth + 1)
        for key, item in list(value.items())[:40]
    }


def _node_id(node: Mapping[str, Any]) -> str:
    value = node.get("id")
    if value is None:
        value = node.get("node_id")
    return "" if value is None else str(value)


def _node_content(node: Mapping[str, Any]) -> Mapping[str, Any]:
    content = node.get("content")
    return content if isinstance(content, Mapping) else {}


def _node_class(node: Mapping[str, Any]) -> str:
    for container in (node, *(node.get(key) for key in _KG_NODE_CONTAINER_KEYS)):
        if not isinstance(container, Mapping):
            continue
        value = (
            container.get("class")
            or container.get("node_class")
            or container.get("type")
            or container.get("node_type")
        )
        if value:
            return str(value)
    return "knowledge"


def _node_tier(node: Mapping[str, Any]) -> str:
    for container in (node, *(node.get(key) for key in _KG_NODE_CONTAINER_KEYS)):
        if isinstance(container, Mapping) and container.get("tier"):
            return str(container["tier"])
    return "unknown"


def _node_label(node: Mapping[str, Any]) -> str:
    for container in (node, *(node.get(key) for key in _KG_NODE_CONTAINER_KEYS)):
        if not isinstance(container, Mapping):
            continue
        value = container.get("label") or container.get("name") or container.get("title")
        if value:
            return str(value)
    return _node_id(node)


def _node_attributes(node: Mapping[str, Any]) -> dict[str, Any]:
    """Keep attributes, not the node's identity/evidence bookkeeping."""
    attributes: dict[str, Any] = {}
    for key in _KG_NODE_CONTAINER_KEYS:
        value = node.get(key)
        if isinstance(value, Mapping):
            attributes.update(
                {
                    k: v
                    for k, v in value.items()
                    if k not in _KG_NODE_RESERVED_KEYS and k not in _KG_NODE_EVIDENCE_KEYS
                }
            )
    if isinstance(node.get("content"), str):
        attributes["text"] = node["content"]
    for key, value in node.items():
        if key not in _KG_NODE_RESERVED_KEYS:
            attributes[key] = value
    return cast(dict[str, Any], _json_safe(attributes))


def _evidence_value(node: Mapping[str, Any]) -> Any:
    values: list[Any] = []
    containers = (node, *(node.get(key) for key in _KG_NODE_CONTAINER_KEYS))
    for container in containers:
        if not isinstance(container, Mapping):
            continue
        for key in _KG_NODE_EVIDENCE_KEYS:
            value = container.get(key)
            if isinstance(value, (list, tuple)):
                values.extend(value)
            elif value:
                values.append(value)
    return values


def _node_evidence(node: Mapping[str, Any]) -> list[Any]:
    value = _evidence_value(node)
    if isinstance(value, Mapping):
        value = [value]
    elif isinstance(value, str) or not isinstance(value, (list, tuple)):
        value = [value] if value else []
    return [_json_safe(item) for item in value[:KG_NODE_MAX_EVIDENCE] if item is not None]


def _select_node(content: Mapping[str, Any], node_id: str) -> Mapping[str, Any] | None:
    nodes = content.get("nodes")
    if not isinstance(nodes, (list, tuple)):
        return None
    for node in nodes:
        if isinstance(node, Mapping) and _node_id(node) == node_id:
            return node
    return None


def _edge_endpoint(edge: Mapping[str, Any], *keys: str) -> str:
    for key in keys:
        value = edge.get(key)
        if value is not None:
            if isinstance(value, Mapping):
                return _node_id(value)
            return str(value)
    return ""


def _relation_summary(
    edge: Mapping[str, Any], other_id: str, other: Mapping[str, Any] | None
) -> dict[str, Any]:
    edge_id = str(edge.get("edge_id") or edge.get("id") or "")
    return {
        "id": edge_id,
        "edge_id": edge_id,
        "node_id": other_id,
        "class": _node_class(other) if other is not None else "knowledge",
        "label": _node_label(other) if other is not None else other_id,
    }


def _relation_row(
    node_id: str, edge: Mapping[str, Any], by_id: Mapping[str, Mapping[str, Any]]
) -> tuple[str, str, dict[str, Any]] | None:
    source = _edge_endpoint(edge, "source_id", "source_node_id", "from", "source")
    target = _edge_endpoint(edge, "target_id", "target_node_id", "to", "target")
    if node_id not in {source, target}:
        return None
    relation = str(
        edge.get("relation_type")
        or edge.get("relation")
        or edge.get("predicate")
        or edge.get("type")
        or edge.get("label")
        or "related"
    )
    outgoing = source == node_id
    other_id = target if outgoing else source
    direction = "outgoing" if outgoing else "incoming"
    return relation, direction, _relation_summary(edge, other_id, by_id.get(other_id))


def _group_node_relations(
    node_id: str, nodes: Any, edges: Any, selected: set[str]
) -> dict[str, dict[str, list[dict[str, Any]]]]:
    """Group only incident edges by relation, then by direction."""
    node_rows = nodes if isinstance(nodes, (list, tuple)) else []
    edge_rows = edges if isinstance(edges, (list, tuple)) else []
    by_id = {_node_id(node): node for node in node_rows if isinstance(node, Mapping)}
    rows = _selected_relation_rows(node_id, edge_rows, by_id, selected)
    grouped: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for relation, direction, summary in rows:
        grouped.setdefault(relation, {"outgoing": [], "incoming": []})[direction].append(summary)
    return cast(dict[str, dict[str, list[dict[str, Any]]]], _json_safe(grouped))


def _selected_relation_rows(
    node_id: str,
    edges: list[Any] | tuple[Any, ...],
    by_id: Mapping[str, Mapping[str, Any]],
    selected: set[str],
) -> list[tuple[str, str, dict[str, Any]]]:
    rows = []
    for edge in edges:
        if not isinstance(edge, Mapping):
            continue
        row = _relation_row(node_id, edge, by_id)
        if row is not None and (not selected or row[0] in selected):
            rows.append(row)
    return rows


def _kgl_node_cell(value: Any) -> str:
    if isinstance(value, (Mapping, list, tuple)):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    return _clip_utf8(_kgl_cell(value), KG_NODE_CELL_BYTES)


def _kgl_node_result(
    graph_id: str,
    node_id: str,
    node: Mapping[str, Any],
    relations: Mapping[str, Any],
    evidence: list[Any],
) -> str:
    class_name = _kgl_node_cell(_node_class(node))
    tier = _kgl_node_cell(_node_tier(node))
    label = _kgl_node_cell(_node_label(node))
    attributes = _kgl_node_cell(_node_attributes(node))
    header = f"#kg_node graph={_kgl_node_cell(graph_id)} id={_kgl_node_cell(node_id)} → 1 of 1"
    row = "\t".join(
        (_kgl_node_cell(node_id), _kgl_node_cell(node_id), class_name, tier, label, attributes)
    )
    lines = [header, KG_NODE_COLUMNS, row]
    for relation, directions in relations.items():
        if not isinstance(directions, Mapping):
            continue
        for direction in ("outgoing", "incoming"):
            for edge in directions.get(direction, []):
                line = (
                    f"  > {_kgl_node_cell(relation)} {direction} "
                    f"{_kgl_node_cell(edge.get('node_id'))} {_kgl_node_cell(edge.get('class'))} "
                    f'"{_kgl_node_cell(edge.get("label"))}"'
                )
                candidate = "\n".join([*lines, line])
                if len(candidate.encode("utf-8")) <= KG_NODE_CAP_BYTES:
                    lines.append(line)
    for fragment in evidence:
        line = f"  ! evidence {_kgl_node_cell(fragment)}"
        candidate = "\n".join([*lines, line])
        if len(candidate.encode("utf-8")) <= KG_NODE_CAP_BYTES:
            lines.append(line)
    return "\n".join(lines)


def _bounded_node_json(payload: dict[str, Any]) -> str:
    """Prefer the full node, shedding optional sections before the cap."""

    def dump(value: dict[str, Any]) -> str:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)

    text = dump(payload)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    reduced = dict(payload)
    reduced["node"] = dict(payload["node"])
    reduced["node"]["attributes"] = {}
    text = dump(reduced)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    reduced["relations"] = {}
    text = dump(reduced)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    reduced["evidence"] = []
    text = dump(reduced)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    reduced["node"]["label"] = _clip_utf8(str(reduced["node"].get("label", "")), 256)
    text = dump(reduced)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    node = reduced["node"]
    minimal = {
        "type": "kg_node",
        "graph_id": reduced["graph_id"],
        "node_id": reduced["node_id"],
        "node": {key: node[key] for key in ("id", "node_id", "class", "tier", "label")},
        "relations": {},
        "evidence": [],
    }
    text = dump(minimal)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    # Even an unusually long id must not make the JSON cap return invalid JSON.
    for key in ("label", "class", "tier"):
        minimal["node"][key] = _clip_utf8(str(minimal["node"][key]), 96)
    minimal["graph_id"] = _clip_utf8(str(minimal["graph_id"]), 256)
    minimal["node_id"] = _clip_utf8(str(minimal["node_id"]), 256)
    minimal["node"]["id"] = minimal["node_id"]
    minimal["node"]["node_id"] = minimal["node_id"]
    return _minimal_node_json(minimal, dump)


def _minimal_node_json(minimal: dict[str, Any], dump: Callable[[dict[str, Any]], str]) -> str:
    text = dump(minimal)
    if len(text.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return text
    minimal["graph_id"] = _clip_utf8(str(minimal["graph_id"]), 64)
    minimal["node_id"] = _clip_utf8(str(minimal["node_id"]), 64)
    minimal["node"]["id"] = minimal["node_id"]
    minimal["node"]["node_id"] = minimal["node_id"]
    return dump(minimal)


def _kg_node_input_error(graph_id: Any, node_id: Any, format: Any) -> str | None:
    if not isinstance(format, str) or format not in {"kgl", "json"}:
        return "format must be 'kgl' or 'json'."
    if not isinstance(graph_id, str) or not graph_id.strip():
        return "graph_id is required."
    if not isinstance(node_id, str) or not node_id.strip():
        return "node_id is required."
    return None


def _kg_node_payload(
    graph_id: str,
    node_id: str,
    node: Mapping[str, Any],
    relations: Mapping[str, Any],
    evidence: list[Any],
) -> dict[str, Any]:
    return {
        "type": "kg_node",
        "graph_id": graph_id,
        "node_id": node_id,
        "node": {
            "id": node_id,
            "node_id": node_id,
            "class": _json_safe(_node_class(node)),
            "tier": _json_safe(_node_tier(node)),
            "label": _json_safe(_node_label(node)),
            "attributes": _node_attributes(node),
        },
        "relations": relations,
        "evidence": evidence,
    }


def _kg_node_error(code: str, message: str, **details: Any) -> str:
    """Keep even adversarial error details inside the node read's byte cap."""
    payload = {"type": "knowledge_error", "code": code, "message": message, "details": details}
    raw = json.dumps(payload, ensure_ascii=False, default=str)
    if len(raw.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return raw
    compact = {
        "type": "knowledge_error",
        "code": _clip_utf8(str(code), 96),
        "message": _clip_utf8(sanitize_text(str(message)), 256),
        "details": _json_safe(details),
    }
    raw = json.dumps(compact, ensure_ascii=False, default=str)
    if len(raw.encode("utf-8")) <= KG_NODE_CAP_BYTES:
        return raw
    # The fixed fallback is deliberately tiny and cannot echo an unbounded
    # exception, graph id, or node id into the model context.
    return json.dumps(
        {"type": "knowledge_error", "code": "kg_node_error", "message": "kg_node failed."}
    )


def _kg_node_parameters() -> dict[str, Any]:
    relation_parameter = {
        "type": ["string", "array"],
        "items": {"type": "string"},
        "description": "Optional relation type or types to include",
    }
    return {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "node_id": {"type": "string", "description": "Exact node id"},
            "rels": relation_parameter,
            "relations": relation_parameter,
            "relation": relation_parameter,
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "KGL (default) or bounded structured JSON",
            },
        },
        "required": ["graph_id", "node_id"],
    }


def _kg_node_read(
    client: "Client",
    graph_id: str,
    node_id: str,
    error: Callable[..., str],
) -> Mapping[str, Any] | str:
    try:
        content = client.knowledge.graph_content(
            graph_id,
            node_limit=KG_NODE_NODE_LIMIT,
            edge_limit=KG_NODE_EDGE_LIMIT,
        )
    except Exception as exc:  # noqa: BLE001
        return error("kg_node_read_failed", str(exc), graph_id=graph_id, node_id=node_id)
    if not isinstance(content, Mapping):
        return error("kg_node_read_failed", "graph content was not an object.")
    return content


def _build_kg_node(
    client: "Client",
    error: Callable[..., str] = _structured_error,
) -> dict[str, Any]:
    """Read one exact node through the existing bounded graph-content GET."""
    parameters = _kg_node_parameters()

    def _node(
        graph_id: str,
        node_id: str,
        rels: Any = None,
        relations: Any = None,
        relation: Any = None,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_node_input_error(graph_id, node_id, format)
        if input_error:
            code = "kg_node_format_invalid" if "format" in input_error else "kg_node_input_invalid"
            return error(code, input_error)
        graph_id = graph_id.strip()
        node_id = node_id.strip()
        selection = rels if rels is not None else relations if relations is not None else relation
        try:
            selected = set(_normalize_string_list(selection))
        except ValueError as exc:
            return error("kg_node_relations_invalid", str(exc))
        content = _kg_node_read(client, graph_id, node_id, error)
        if isinstance(content, str):
            return content
        node = _select_node(content, node_id)
        if node is None:
            return error(
                "kg_node_not_found",
                f"Node {node_id!r} was not found in graph {graph_id!r}.",
                graph_id=graph_id,
                node_id=node_id,
            )
        grouped = _group_node_relations(
            node_id, content.get("nodes"), content.get("edges"), selected
        )
        evidence = _node_evidence(node)
        if format == "json":
            return _bounded_node_json(_kg_node_payload(graph_id, node_id, node, grouped, evidence))
        return _kgl_node_result(graph_id, node_id, node, grouped, evidence)

    return _tool(
        "kg_node",
        "Read one exact knowledge-graph node with its class, tier, attributes, "
        "grouped incident relations and at most three evidence fragments. "
        "Uses one bounded graph-content read; KGL is the default.",
        parameters,
        _node,
    )


KG_NEIGHBORS_CAP_BYTES = 2_500
KG_NEIGHBORS_CELL_BYTES = 180
KG_NEIGHBORS_PAGE_SIZE = 20
KG_NEIGHBORS_COLUMNS = "h\tid\trelation\tdirection"


def _kg_neighbors_cursor_error(cursor: Any) -> str | None:
    if cursor is None or cursor == "":
        return None
    if not isinstance(cursor, str):
        return "cursor must be a string returned as next_cursor."
    if len(cursor) > 32 or not cursor.isascii() or not cursor.isdigit():
        return "cursor must be a non-negative decimal offset returned as next_cursor."
    return None


def _kg_neighbors_input_error(
    graph_id: Any, node_id: Any, rel: Any, cursor: Any, format: Any
) -> str | None:
    if format not in ("kgl", "json"):
        return "format must be 'kgl' or 'json'."
    for value, name in ((graph_id, "graph_id"), (node_id, "node_id")):
        if not isinstance(value, str) or not value.strip():
            return f"{name} is required."
    if rel is not None and not isinstance(rel, str):
        return "rel must be a string when supplied."
    return _kg_neighbors_cursor_error(cursor)


def _kg_neighbors_input_failure(format_value: Any, message: str) -> str:
    code = (
        "kg_neighbors_format_invalid"
        if format_value not in ("kgl", "json")
        else "kg_neighbors_input_invalid"
    )
    return _kg_neighbors_error(code, message)


def _kg_neighbors_error(code: str, message: Any, **details: Any) -> str:
    """Return a structured error whose untrusted text is also byte-bounded."""
    text = _clip_utf8(sanitize_text(str(message)), 512)
    payload = {
        "type": "knowledge_error",
        "code": code,
        "message": text,
    }
    if details:
        payload["details"] = _json_safe(details)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(raw.encode("utf-8")) <= KG_NEIGHBORS_CAP_BYTES:
        return raw
    compact = {
        "type": "knowledge_error",
        "code": _clip_utf8(code, 96),
        "message": _clip_utf8(text, 256),
    }
    return json.dumps(compact, ensure_ascii=False, separators=(",", ":"))


def _kg_neighbors_rows(
    node_id: str,
    edges: Any,
    by_id: Mapping[str, Mapping[str, Any]],
    rel: str | None,
) -> list[dict[str, str]]:
    """Project and deduplicate incident edges without repeating a self-loop."""
    if not isinstance(edges, (list, tuple)):
        return []
    selected = _selected_relation_rows(node_id, edges, by_id, {rel} if rel else set())
    pairs: dict[str, set[tuple[str, str]]] = {}
    for relation, direction, summary in selected:
        neighbor_id = summary.get("node_id", "")
        if neighbor_id:
            pairs.setdefault(neighbor_id, set()).add((relation, direction))
    rows = []
    for neighbor_id in sorted(pairs):
        relation, direction = sorted(pairs[neighbor_id])[0]
        rows.append(
            {
                "node_id": _clip_utf8(sanitize_text(neighbor_id), KG_NEIGHBORS_CELL_BYTES),
                "relation": _clip_utf8(sanitize_text(relation), KG_NEIGHBORS_CELL_BYTES),
                "direction": direction,
            }
        )
    return rows


def _kg_neighbors_by_id(content: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    nodes = content.get("nodes")
    if not isinstance(nodes, (list, tuple)):
        return {}
    return {_node_id(node): node for node in nodes if isinstance(node, Mapping)}


def _kg_neighbors_payload(
    graph_id: str,
    node_id: str,
    rows: list[dict[str, str]],
    offset: int,
    total: int,
) -> dict[str, Any]:
    end = offset + len(rows)
    return {
        "type": "kg_neighbors",
        "graph_id": _clip_utf8(graph_id, KG_NEIGHBORS_CELL_BYTES),
        "node_id": _clip_utf8(node_id, KG_NEIGHBORS_CELL_BYTES),
        "total": total,
        "neighbors": rows,
        "next_cursor": str(end) if end < total else None,
    }


def _kg_neighbors_json(
    graph_id: str,
    node_id: str,
    rows: list[dict[str, str]],
    offset: int,
    total: int,
) -> str:
    return json.dumps(
        _kg_neighbors_payload(graph_id, node_id, rows, offset, total),
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )


def _kg_neighbors_kgl(
    graph_id: str,
    node_id: str,
    rows: list[dict[str, str]],
    offset: int,
    total: int,
) -> str:
    end = offset + len(rows)
    header = (
        f"#kg_neighbors graph={_kgl_cell(_clip_utf8(graph_id, KG_NEIGHBORS_CELL_BYTES))} "
        f"id={_kgl_cell(_clip_utf8(node_id, KG_NEIGHBORS_CELL_BYTES))} "
        f"→ {len(rows)} of {total}"
    )
    lines = [header, KG_NEIGHBORS_COLUMNS]
    lines.extend(
        "\t".join(
            (
                "n",
                _kgl_cell(row["node_id"]),
                _kgl_cell(row["relation"]),
                _kgl_cell(row["direction"]),
            )
        )
        for row in rows
    )
    if end < total:
        lines.append(f"#kg_neighbors [truncated] next_cursor={end}")
    return "\n".join(lines)


def _bounded_neighbors_json(
    graph_id: str,
    node_id: str,
    rows: list[dict[str, str]],
    offset: int,
) -> str:
    selected: list[dict[str, str]] = []
    total = len(rows)
    for row in rows[offset : offset + KG_NEIGHBORS_PAGE_SIZE]:
        candidate = [*selected, row]
        text = _kg_neighbors_json(graph_id, node_id, candidate, offset, total)
        if len(text.encode("utf-8")) > KG_NEIGHBORS_CAP_BYTES:
            break
        selected.append(row)
    return _kg_neighbors_json(graph_id, node_id, selected, offset, total)


def _bounded_neighbors_kgl(
    graph_id: str,
    node_id: str,
    rows: list[dict[str, str]],
    offset: int,
) -> str:
    selected: list[dict[str, str]] = []
    total = len(rows)
    for row in rows[offset : offset + KG_NEIGHBORS_PAGE_SIZE]:
        candidate = [*selected, row]
        text = _kg_neighbors_kgl(graph_id, node_id, candidate, offset, total)
        if len(text.encode("utf-8")) > KG_NEIGHBORS_CAP_BYTES:
            break
        selected.append(row)
    return _kg_neighbors_kgl(graph_id, node_id, selected, offset, total)


def _build_kg_neighbors(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "node_id": {"type": "string", "description": "Exact node id"},
            "rel": {"type": "string", "description": "Optional exact relation filter"},
            "cursor": {
                "type": "string",
                "description": "Opaque page cursor returned as next_cursor",
            },
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
            },
        },
        "required": ["graph_id", "node_id"],
    }

    def _neighbors(
        graph_id: Any = None,
        node_id: Any = None,
        rel: str | None = None,
        cursor: str | None = None,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_neighbors_input_error(graph_id, node_id, rel, cursor, format)
        if input_error:
            return _kg_neighbors_input_failure(format, input_error)
        graph_id = graph_id.strip()
        node_id = node_id.strip()
        rel = rel.strip() if rel else None
        offset = int(cursor) if cursor else 0
        try:
            content = client.knowledge.graph_content(
                graph_id, node_limit=KG_NODE_NODE_LIMIT, edge_limit=KG_NODE_EDGE_LIMIT
            )
        except Exception as exc:  # noqa: BLE001
            return _kg_neighbors_error("kg_neighbors_read_failed", str(exc))
        if not isinstance(content, Mapping):
            return _kg_neighbors_error(
                "kg_neighbors_invalid_response", "graph content must be an object."
            )
        if _select_node(content, node_id) is None:
            return _kg_neighbors_error(
                "kg_neighbors_not_found",
                f"Node {node_id!r} was not found in graph {graph_id!r}.",
                graph_id=graph_id,
                node_id=node_id,
            )
        by_id = _kg_neighbors_by_id(content)
        rows = _kg_neighbors_rows(node_id, content.get("edges"), by_id, rel)
        if format == "json":
            return _bounded_neighbors_json(graph_id, node_id, rows, offset)
        return _bounded_neighbors_kgl(graph_id, node_id, rows, offset)

    tool = _tool(
        "kg_neighbors",
        "Read deterministic one-hop knowledge-graph neighbors with relation and direction. "
        "Parallel edges and self-loops are collapsed; cursor pages are bounded "
        "to 2500 UTF-8 bytes. KGL is the default.",
        parameters,
        _neighbors,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


KG_EVIDENCE_CAP_BYTES = 2_000
KG_EVIDENCE_CELL_BYTES = 180
KG_EVIDENCE_MAX_RECORDS = 3
KG_EVIDENCE_COLUMNS = "h\tsource\tspan\tconfidence\tprovenance"


def _evidence_record(value: Any) -> dict[str, Any]:
    """Project one normalized evidence value onto the ADR-085 D-4 fields."""
    if isinstance(value, Mapping):
        return {
            "source": _json_safe(value.get("source", value.get("source_id", ""))),
            "span": _json_safe(value.get("span", "")),
            "confidence": _json_safe(value.get("confidence", "")),
            "provenance": _json_safe(value.get("provenance", "")),
        }
    return {"source": "", "span": "", "confidence": "", "provenance": _json_safe(value)}


def _kg_evidence_cell(value: Any) -> str:
    if isinstance(value, (Mapping, list, tuple)):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    return _clip_utf8(_kgl_cell(value), KG_EVIDENCE_CELL_BYTES)


def _kg_evidence_kgl(graph_id: str, node_id: str, records: list[dict[str, Any]]) -> str:
    header = (
        f"#kg_evidence graph={_kg_evidence_cell(graph_id)} "
        f"id={_kg_evidence_cell(node_id)} → {len(records)} evidence"
    )
    lines = [header, KG_EVIDENCE_COLUMNS]
    truncated = False
    for index, record in enumerate(records):
        row = "\t".join(
            (
                str(index),
                *(
                    _kg_evidence_cell(record[key])
                    for key in ("source", "span", "confidence", "provenance")
                ),
            )
        )
        candidate = "\n".join([*lines, row, "# [truncated]"])
        if len(candidate.encode("utf-8")) > KG_EVIDENCE_CAP_BYTES:
            truncated = True
            break
        lines.append(row)
    if truncated:
        lines.append("# [truncated]")
    return "\n".join(lines)


def _kg_evidence_json(graph_id: str, node_id: str, records: list[dict[str, Any]]) -> str:
    def dump(selected: list[dict[str, Any]], truncated: bool, clip_identity: bool = False) -> str:
        graph = _clip_utf8(str(graph_id), KG_EVIDENCE_CELL_BYTES) if clip_identity else graph_id
        node = _clip_utf8(str(node_id), KG_EVIDENCE_CELL_BYTES) if clip_identity else node_id
        return json.dumps(
            {
                "type": "kg_evidence",
                "graph_id": graph,
                "node_id": node,
                "evidence": selected,
                "count": len(selected),
                "truncated": truncated,
            },
            ensure_ascii=False,
            separators=(",", ":"),
            default=str,
        )

    selected = records
    while selected:
        text = dump(selected, len(selected) < len(records))
        if len(text.encode("utf-8")) <= KG_EVIDENCE_CAP_BYTES:
            return text
        selected = selected[:-1]
    text = dump([], bool(records))
    if len(text.encode("utf-8")) <= KG_EVIDENCE_CAP_BYTES:
        return text
    # The empty-evidence fallback must bound identity fields too: callers can
    # supply arbitrarily long graph/node ids even when no evidence is returned.
    return dump([], True, clip_identity=True)


def _build_kg_evidence(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "node_id": {"type": "string", "description": "Exact node id"},
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "Compact KGL (default) or structured JSON",
            },
        },
        "required": ["graph_id", "node_id"],
    }

    def _evidence(graph_id: str, node_id: str, format: str = "kgl") -> str:
        input_error = _kg_node_input_error(graph_id, node_id, format)
        if input_error:
            code = (
                "kg_evidence_format_invalid"
                if "format" in input_error
                else "kg_evidence_input_invalid"
            )
            return _kg_node_error(code, input_error)
        graph_id = graph_id.strip()
        node_id = node_id.strip()
        content = _kg_node_read(client, graph_id, node_id, _kg_node_error)
        if isinstance(content, str):
            return content.replace('"kg_node_', '"kg_evidence_')
        node = _select_node(content, node_id)
        if node is None:
            return _kg_node_error(
                "kg_evidence_not_found",
                f"Node {node_id!r} was not found in graph {graph_id!r}.",
                graph_id=graph_id,
                node_id=node_id,
            )
        records = [
            _evidence_record(value) for value in _node_evidence(node)[:KG_EVIDENCE_MAX_RECORDS]
        ]
        if format == "json":
            return _kg_evidence_json(graph_id, node_id, records)
        return _kg_evidence_kgl(graph_id, node_id, records)

    tool = _tool(
        "kg_evidence",
        "Inspect the evidence behind one knowledge-graph node. Returns at most three "
        "bounded source, span, confidence and provenance records as KGL or JSON.",
        parameters,
        _evidence,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


KG_FIND_CAP_BYTES = 3_000
KG_FIND_INPUT_CAP_BYTES = 20_000
KG_FIND_NODE_LIMIT = 20
KG_FIND_COLUMNS = "h\tid\tlabel\ttype\tattributes"


def _kg_find_error(code: str, message: str) -> str:
    return _structured_error(code, _clip_utf8(sanitize_text(str(message)), 512))


def _kg_find_text_error(value: Any, name: str) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return f"{name} is required."
    if len(value.encode("utf-8")) > KG_FIND_INPUT_CAP_BYTES:
        return f"{name} must be at most {KG_FIND_INPUT_CAP_BYTES} UTF-8 bytes."
    return None


def _kg_find_input_error(graph_id: Any, label: Any, node_type: Any) -> str | None:
    error = _kg_find_text_error(graph_id, "graph_id")
    if error:
        return error
    error = _kg_find_text_error(label, "label")
    if error:
        return error
    if node_type is not None:
        return _kg_find_text_error(node_type, "node_type")
    return None


def _kg_find_attributes(node: Mapping[str, Any]) -> dict[str, Any]:
    """Project attributes without serializing incident edge collections."""
    attributes = _node_attributes(node)
    for key in ("edge", "edges", "relations"):
        attributes.pop(key, None)
    return attributes


def _kg_find_rows(
    content: Mapping[str, Any], label: str, node_type: str | None
) -> list[tuple[str, str, str, dict[str, Any]]]:
    nodes = content.get("nodes")
    if not isinstance(nodes, (list, tuple)):
        return []
    needle = label.casefold()
    rows: list[tuple[str, str, str, dict[str, Any]]] = []
    for node in nodes:
        if not isinstance(node, Mapping):
            continue
        if needle not in _node_label(node).casefold():
            continue
        if node_type is not None and _node_class(node) != node_type:
            continue
        rows.append(
            (_node_id(node), _node_label(node), _node_class(node), _kg_find_attributes(node))
        )
    rows.sort(
        key=lambda row: (
            row[0],
            row[1].casefold(),
            row[1],
            row[2],
            json.dumps(row[3], ensure_ascii=False, sort_keys=True, default=str),
        )
    )
    return rows


def _kg_find_header(
    graph_id: str, label: str, node_type: str | None, shown: int, total: int
) -> str:
    header = f"#kg_find graph={_kgl_node_cell(graph_id)} q={_kgl_node_cell(label)}"
    if node_type is not None:
        header += f" type={_kgl_node_cell(node_type)}"
    return f"{header} → {shown} of {total}"


def _kgl_find_result(
    graph_id: str,
    label: str,
    node_type: str | None,
    rows: list[tuple[str, str, str, dict[str, Any]]],
) -> str:
    rendered: list[str] = []
    for node_id, node_label, node_type_value, attributes in rows[:KG_FIND_NODE_LIMIT]:
        attributes_text = json.dumps(
            attributes, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
        )
        line = "\t".join(
            (
                _kgl_node_cell(node_id),
                _kgl_node_cell(node_id),
                _kgl_node_cell(node_label),
                _kgl_node_cell(node_type_value),
                _kgl_node_cell(attributes_text),
            )
        )
        candidate = [*rendered, line]
        page = "\n".join(
            (
                _kg_find_header(graph_id, label, node_type, len(candidate), len(rows)),
                KG_FIND_COLUMNS,
                *candidate,
            )
        )
        if len(page.encode("utf-8")) > KG_FIND_CAP_BYTES:
            break
        rendered = candidate
    return "\n".join(
        (
            _kg_find_header(graph_id, label, node_type, len(rendered), len(rows)),
            KG_FIND_COLUMNS,
            *rendered,
        )
    )


def _build_kg_find(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "label": {"type": "string", "description": "Case-insensitive label substring"},
            "node_type": {"type": "string", "description": "Optional exact node type"},
        },
        "required": ["graph_id", "label"],
    }

    def _find(graph_id: str, label: str, node_type: str | None = None) -> str:
        input_error = _kg_find_input_error(graph_id, label, node_type)
        if input_error:
            return _kg_find_error("kg_find_input_invalid", input_error)
        normalized_label = label.strip()
        normalized_type = node_type.strip() if isinstance(node_type, str) else None
        try:
            content = client.knowledge.graph_content(
                graph_id,
                node_limit=KG_NODE_NODE_LIMIT,
                edge_limit=KG_NODE_EDGE_LIMIT,
            )
            if not isinstance(content, Mapping):
                return _kg_find_error(
                    "kg_find_invalid_response", "graph content must be an object."
                )
            rows = _kg_find_rows(content, normalized_label, normalized_type)
            return _kgl_find_result(graph_id, normalized_label, normalized_type, rows)
        except Exception as exc:  # noqa: BLE001
            return _kg_find_error("kg_find_failed", str(exc))

    return _tool(
        "kg_find",
        "Find knowledge-graph nodes by a case-insensitive label substring, optionally "
        "restricted to one exact node type. Returns at most 20 deterministic bounded "
        "KGL rows with ids, labels, types and attributes; never edges or evidence.",
        parameters,
        _find,
    )


KG_PATH_CAP_BYTES = KG_NODE_CAP_BYTES
KG_PATH_MAX_DEPTH = 16
KG_PATH_DEFAULT_DEPTH = 4
KG_PATH_DIRECTIONS = frozenset({"outgoing", "incoming", "both"})


def _kg_path_identifier_error(value: Any, name: str) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return f"{name} is required."
    return None


def _kg_path_depth_error(source: str, target: str, max_depth: Any) -> str | None:
    if isinstance(max_depth, bool) or not isinstance(max_depth, int):
        return "max_depth must be an integer."
    if not 0 <= max_depth <= KG_PATH_MAX_DEPTH:
        return f"max_depth must be between 0 and {KG_PATH_MAX_DEPTH}."
    if max_depth == 0 and source != target:
        return "max_depth=0 is only valid when source and target are the same node."
    return None


def _kg_path_input_error(
    graph_id: Any,
    source: Any,
    target: Any,
    direction: Any,
    max_depth: Any,
    format: Any,
) -> str | None:
    if not isinstance(format, str) or format not in {"kgl", "json"}:
        return "format must be 'kgl' or 'json'."
    for value, name in ((graph_id, "graph_id"), (source, "source"), (target, "target")):
        error = _kg_path_identifier_error(value, name)
        if error:
            return error
    if not isinstance(direction, str) or direction not in KG_PATH_DIRECTIONS:
        return "direction must be 'outgoing', 'incoming' or 'both'."
    return _kg_path_depth_error(source, target, max_depth)


def _kg_path_error(code: str, message: str, **details: Any) -> str:
    """Return a typed, bounded transport or input error."""
    payload = {"type": "knowledge_error", "code": code, "message": message, "details": details}
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(raw.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return raw
    compact = {
        "type": "knowledge_error",
        "code": _clip_utf8(str(code), 96),
        "message": _clip_utf8(sanitize_text(str(message)), 256),
        "details": _json_safe(details),
    }
    raw = json.dumps(compact, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(raw.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return raw
    return json.dumps(
        {"type": "knowledge_error", "code": "kg_path_error", "message": "kg_path failed."}
    )


def _kg_path_relation(edge: Mapping[str, Any]) -> str:
    for key in ("relation", "relation_type", "type", "label"):
        value = edge.get(key)
        if value:
            return str(value)
    return "related"


def _kg_path_edge_id(edge: Mapping[str, Any]) -> str:
    for key in ("edge_id", "id"):
        value = edge.get(key)
        if value:
            return str(value)
    return ""


def _kg_path_edge(
    edge: Mapping[str, Any], direction: str, relations: set[str]
) -> list[tuple[str, str, str, str]]:
    relation = _kg_path_relation(edge)
    source = _edge_endpoint(edge, "source", "source_id", "from")
    target = _edge_endpoint(edge, "target", "target_id", "to")
    if (relations and relation not in relations) or not source or not target:
        return []
    edge_id = _kg_path_edge_id(edge)
    if direction == "incoming":
        return [(source, relation, "incoming", edge_id)]
    forward = (target, relation, "outgoing", edge_id)
    if direction == "outgoing":
        return [forward]
    return [forward, (source, relation, "incoming", edge_id)]


def _kg_path_adjacency(
    content: Mapping[str, Any], direction: str, relations: set[str]
) -> dict[str, list[tuple[str, str, str, str]]]:
    """Index each usable edge once; BFS then visits every node at most once."""
    adjacency: dict[str, list[tuple[str, str, str, str]]] = {}
    edges = content.get("edges")
    if not isinstance(edges, (list, tuple)):
        return adjacency
    for edge in edges:
        if not isinstance(edge, Mapping):
            continue
        source = _edge_endpoint(edge, "source", "source_id", "from")
        target = _edge_endpoint(edge, "target", "target_id", "to")
        for item in _kg_path_edge(edge, direction, relations):
            origin = target if item[2] == "incoming" else source
            adjacency.setdefault(origin, []).append(item)
    for edges in adjacency.values():
        edges.sort(key=lambda item: (item[0], item[1], item[2], item[3]))
    return adjacency


def _kg_shortest_path(
    adjacency: Mapping[str, list[tuple[str, str, str, str]]],
    source: str,
    target: str,
    max_depth: int,
) -> list[tuple[str, str, str, str]] | None:
    """BFS over sorted adjacency: shortest first, then stable node/edge ids."""
    if source == target:
        return []
    queue: deque[tuple[str, list[tuple[str, str, str, str]]]] = deque([(source, [])])
    visited = {source}
    while queue:
        node_id, path = queue.popleft()
        if len(path) >= max_depth:
            continue
        for next_id, relation, direction, edge_id in adjacency.get(node_id, []):
            if next_id in visited:
                continue
            next_path = [*path, (next_id, relation, direction, edge_id)]
            if next_id == target:
                return next_path
            visited.add(next_id)
            queue.append((next_id, next_path))
    return None


def _kg_path_depth_limited(
    adjacency: Mapping[str, list[tuple[str, str, str, str]]],
    source: str,
    max_depth: int,
) -> bool:
    """Distinguish an exhausted depth budget from an exhaustive no-path result."""
    queue = deque([(source, 0)])
    visited = {source}
    while queue:
        node_id, depth = queue.popleft()
        if depth == max_depth and adjacency.get(node_id):
            return True
        if depth >= max_depth:
            continue
        for next_id, _relation, _direction, _edge_id in adjacency.get(node_id, []):
            if next_id not in visited:
                visited.add(next_id)
                queue.append((next_id, depth + 1))
    return False


def _kg_path_payload(
    graph_id: str,
    source: str,
    target: str,
    content: Mapping[str, Any],
    path: list[tuple[str, str, str, str]] | None,
    depth_limit_reached: bool,
) -> dict[str, Any]:
    truncated = bool(content.get("truncated"))
    nodes = [source, *(step[0] for step in path or [])]
    edges = [
        {
            "from": nodes[index],
            "to": step[0],
            "relation": step[1],
            "direction": step[2],
            "id": step[3],
        }
        for index, step in enumerate(path or [])
    ]
    payload = {
        "type": "kg_path",
        "graph_id": graph_id,
        "source": source,
        "target": target,
        "found": path is not None,
        "depth": len(edges),
        "nodes": nodes,
        "edges": edges,
        "path": edges,
        "truncated": truncated,
        "complete": not truncated,
        "depth_limit_reached": depth_limit_reached,
    }
    if path is None:
        payload["code"] = (
            "kg_path_depth_exceeded"
            if depth_limit_reached
            else "kg_path_not_found_in_bounded_graph"
            if truncated
            else "kg_path_not_found"
        )
    return payload


def _kg_path_kgl(payload: Mapping[str, Any]) -> str:
    """Render one hop per line and retain an explicit no-path result."""
    header = (
        f"#kg_path graph={_kgl_node_cell(payload['graph_id'])} "
        f"source={_kgl_node_cell(payload['source'])} "
        f"target={_kgl_node_cell(payload['target'])} "
        f"found={str(payload['found']).lower()} depth={payload['depth']} "
        f"truncated={str(payload['truncated']).lower()}"
    )
    lines = [header]
    if not payload["found"]:
        lines.append(f"# {payload['code']}")
        return "\n".join(lines)
    lines.append("path\tfrom\tto\trelation\tdirection\tedge")
    for edge in payload["edges"]:
        line = "\t".join(
            (
                "path",
                _kgl_node_cell(edge["from"]),
                _kgl_node_cell(edge["to"]),
                _kgl_node_cell(edge["relation"]),
                _kgl_node_cell(edge["direction"]),
                _kgl_node_cell(edge["id"]),
            )
        )
        if len("\n".join([*lines, line]).encode("utf-8")) > KG_PATH_CAP_BYTES:
            lines.append("# [truncated]")
            break
        lines.append(line)
    if not payload["edges"]:
        lines.append("# source and target are the same node")
    return "\n".join(lines)


def _bounded_path_kgl(payload: Mapping[str, Any]) -> str:
    text = _kg_path_kgl(payload)
    if len(text.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return text
    reduced = dict(payload)
    reduced["graph_id"] = _clip_utf8(str(payload["graph_id"]), 128)
    reduced["source"] = _clip_utf8(str(payload["source"]), 256)
    reduced["target"] = _clip_utf8(str(payload["target"]), 256)
    text = _kg_path_kgl(reduced)
    if len(text.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return text
    return _clip_utf8(text, KG_PATH_CAP_BYTES - 16) + "\n# [truncated]"


def _bounded_path_json(payload: dict[str, Any]) -> str:
    """Clip identifiers as a last resort so JSON always stays valid and bounded."""
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(text.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return text
    reduced = dict(payload)
    reduced["graph_id"] = _clip_utf8(str(payload["graph_id"]), 128)
    reduced["source"] = _clip_utf8(str(payload["source"]), 256)
    reduced["target"] = _clip_utf8(str(payload["target"]), 256)
    reduced["nodes"] = [
        reduced["source"],
        *(_clip_utf8(str(node), 256) for node in payload["nodes"][1:]),
    ]
    reduced["edges"] = [
        {
            "from": reduced["nodes"][index],
            "to": reduced["nodes"][index + 1],
            "relation": _clip_utf8(str(edge["relation"]), 96),
            "direction": edge["direction"],
            "id": _clip_utf8(str(edge["id"]), 96),
        }
        for index, edge in enumerate(payload["edges"])
    ]
    reduced["path"] = reduced["edges"]
    text = json.dumps(reduced, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(text.encode("utf-8")) <= KG_PATH_CAP_BYTES:
        return text
    minimal = {
        key: reduced[key]
        for key in (
            "type",
            "graph_id",
            "source",
            "target",
            "found",
            "depth",
            "truncated",
            "complete",
            "depth_limit_reached",
        )
    }
    minimal["nodes"] = []
    minimal["edges"] = []
    minimal["path"] = []
    minimal["output_truncated"] = True
    return json.dumps(minimal, ensure_ascii=False, separators=(",", ":"), default=str)


def _kg_path_parameters() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "source": {"type": "string", "description": "Exact source node id"},
            "target": {"type": "string", "description": "Exact target node id"},
            "relations": {
                "type": ["string", "array"],
                "items": {"type": "string"},
                "description": "Optional relation type or types to traverse",
            },
            "direction": {
                "type": "string",
                "enum": ["outgoing", "incoming", "both"],
                "default": "outgoing",
                "description": "Follow edges forward, backward, or in either direction",
            },
            "max_depth": {
                "type": "integer",
                "minimum": 0,
                "maximum": KG_PATH_MAX_DEPTH,
                "default": KG_PATH_DEFAULT_DEPTH,
                "description": "Maximum number of hops",
            },
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "KGL (default) or bounded structured JSON",
            },
        },
        "required": ["graph_id", "source", "target"],
    }


def _build_kg_path(client: "Client") -> dict[str, Any]:
    """Find one deterministic shortest path in the bounded graph-content read."""
    parameters = _kg_path_parameters()

    def _path(
        graph_id: str,
        source: str,
        target: str,
        relations: Any = None,
        direction: str = "outgoing",
        max_depth: int = KG_PATH_DEFAULT_DEPTH,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_path_input_error(graph_id, source, target, direction, max_depth, format)
        if input_error:
            code = "kg_path_format_invalid" if "format" in input_error else "kg_path_input_invalid"
            return _kg_path_error(code, input_error)
        try:
            selected = set(_normalize_string_list(relations))
        except ValueError as exc:
            return _kg_path_error("kg_path_input_invalid", str(exc))
        graph_id = graph_id.strip()
        source = source.strip()
        target = target.strip()
        try:
            content = client.knowledge.graph_content(
                graph_id,
                node_limit=KG_NODE_NODE_LIMIT,
                edge_limit=KG_NODE_EDGE_LIMIT,
            )
        except Exception as exc:  # noqa: BLE001
            return _kg_path_error(
                "kg_path_read_failed", str(exc), graph_id=graph_id, source=source, target=target
            )
        if not isinstance(content, Mapping):
            return _kg_path_error("kg_path_read_failed", "graph content was not an object.")
        adjacency = _kg_path_adjacency(content, direction, selected)
        path = _kg_shortest_path(adjacency, source, target, max_depth)
        depth_limited = path is None and _kg_path_depth_limited(adjacency, source, max_depth)
        payload = _kg_path_payload(graph_id, source, target, content, path, depth_limited)
        if format == "json":
            return _bounded_path_json(payload)
        return _bounded_path_kgl(payload)

    return _tool(
        "kg_path",
        "Find one deterministic shortest path between exact knowledge-graph node ids. "
        "Relation, direction and depth controls constrain the bounded graph-content read; "
        "no-path and truncated-content outcomes are explicit. KGL is the default.",
        parameters,
        _path,
    )


KG_CLAIMS_CAP_BYTES = 2_000
KG_CLAIMS_CELL_BYTES = 180
KG_CLAIMS_LIMIT = 20
KG_CLAIMS_MAX_LIMIT = 50
KG_CLAIMS_STATUSES = frozenset({"current", "superseded", "candidate", "invalidated"})
KG_CLAIMS_COLUMNS = "h\tid\tstatus\tkind\tvalid\tvalid_from\tvalid_to\tevidence\treason\tstatement"


def _kg_claims_error(code: str, message: Any) -> str:
    """Return a structured error without allowing exception text past the cap."""
    text = _clip_utf8(sanitize_text(str(message)), 512)
    raw = _structured_error(code, text)
    if len(raw.encode("utf-8")) <= KG_CLAIMS_CAP_BYTES:
        return raw
    compact = {
        "type": "knowledge_error",
        "code": _clip_utf8(sanitize_text(str(code)), 96),
        "message": _clip_utf8(text, 256),
        "details": {},
    }
    return json.dumps(compact, ensure_ascii=False, separators=(",", ":"))


def _kg_claims_text_filter_error(value: Any, name: str) -> str | None:
    if value is not None and (not isinstance(value, str) or not value.strip()):
        return f"{name} must be a non-empty string when supplied."
    return None


def _kg_claims_limit_error(limit: Any) -> str | None:
    if isinstance(limit, bool) or not isinstance(limit, int):
        return "limit must be an integer."
    if not 1 <= limit <= KG_CLAIMS_MAX_LIMIT:
        return f"limit must be between 1 and {KG_CLAIMS_MAX_LIMIT}."
    return None


def _kg_claims_filter_error(
    status: Any, kind: Any, valid: Any, limit: Any, subject: Any = None
) -> str | None:
    for value, name in ((status, "status"), (kind, "kind"), (subject, "subject")):
        error = _kg_claims_text_filter_error(value, name)
        if error:
            return error
    if isinstance(status, str) and status.strip().casefold() not in KG_CLAIMS_STATUSES:
        return "status must be one of current, superseded, candidate or invalidated."
    if valid is not None and not isinstance(valid, bool):
        return "valid must be a boolean when supplied."
    return _kg_claims_limit_error(limit)


def _kg_claims_input_error(
    graph_id: Any, status: Any, kind: Any, valid: Any, limit: Any, format: Any, subject: Any = None
) -> str | None:
    if format not in ("kgl", "json"):
        return "format must be 'kgl' or 'json'."
    if not isinstance(graph_id, str) or not graph_id.strip():
        return "graph_id is required."
    return _kg_claims_filter_error(status, kind, valid, limit, subject)


def _kg_claim_value(claim: Mapping[str, Any], keys: tuple[str, ...]) -> Any:
    for key in keys:
        value = claim.get(key)
        if value is not None and value != "":
            return value
    return ""


def _kg_claim_text(value: Any, limit: int = 160) -> Any:
    safe = _json_safe(value)
    return _clip_utf8(safe, limit) if isinstance(safe, str) else safe


def _kg_claim_evidence(value: Any) -> Any:
    """Keep evidence useful in JSON without allowing a nested evidence dump."""
    if isinstance(value, (list, tuple)):
        return [_kg_claim_text(item, 128) for item in value[:3]]
    if isinstance(value, Mapping):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    return _kg_claim_text(value, 256)


def _kg_claim_record(claim: Mapping[str, Any]) -> dict[str, Any]:
    claim_id = _kg_claim_value(claim, ("claim_id", "id", "node_id"))
    valid = claim.get("valid", claim.get("is_valid"))
    evidence = _kg_claim_value(
        claim, ("evidence", "evidence_ids", "evidence_refs", "sources", "source_id", "source")
    )
    return {
        "claim_id": _kg_claim_text(claim_id, 96),
        "status": _kg_claim_text(_kg_claim_value(claim, ("status", "lifecycle")), 64),
        "kind": _kg_claim_text(_kg_claim_value(claim, ("kind", "claim_kind", "type")), 64),
        "valid": _json_safe(valid),
        "valid_from": _kg_claim_text(
            _kg_claim_value(claim, ("valid_from", "valid_from_at", "created_at")), 64
        ),
        "valid_to": _kg_claim_text(
            _kg_claim_value(claim, ("valid_to", "valid_until", "valid_to_at", "invalidated_at")),
            64,
        ),
        "evidence": _kg_claim_evidence(evidence),
        "reason": _kg_claim_text(
            _kg_claim_value(
                claim, ("reason", "status_reason", "invalidation_reason", "supersession_reason")
            ),
            160,
        ),
        "statement": _kg_claim_text(_kg_claim_value(claim, ("statement", "text", "claim")), 320),
    }


def _kg_claims_cell(value: Any) -> str:
    if isinstance(value, (Mapping, list, tuple)):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    return _clip_utf8(_kgl_cell(value), KG_CLAIMS_CELL_BYTES)


def _kg_claims_row(claim: Mapping[str, Any]) -> str:
    values = (
        claim["claim_id"],
        claim["claim_id"],
        claim["status"],
        claim["kind"],
        claim["valid"],
        claim["valid_from"],
        claim["valid_to"],
        claim["evidence"],
        claim["reason"],
        claim["statement"],
    )
    return "\t".join(_kg_claims_cell(value) for value in values)


def _kg_claims_kgl(
    graph_id: str, claims: list[dict[str, Any]], total: int, truncated: bool = False
) -> str:
    graph = _kg_claims_cell(graph_id)
    lines = [f"#kg_claims graph={graph} → 0 of {total}", KG_CLAIMS_COLUMNS]
    shown = 0
    for claim in claims:
        row = _kg_claims_row(claim)
        if len("\n".join([*lines, row]).encode("utf-8")) > KG_CLAIMS_CAP_BYTES:
            truncated = True
            break
        lines.append(row)
        shown += 1
    if shown < len(claims):
        truncated = True
    if truncated:
        marker = "# [truncated]"
        while len("\n".join([*lines, marker]).encode("utf-8")) > KG_CLAIMS_CAP_BYTES:
            if shown == 0:
                break
            lines.pop()
            shown -= 1
        lines.append(marker)
    lines[0] = f"#kg_claims graph={graph} → {shown} of {total}"
    return "\n".join(lines)


def _kg_claims_json_dump(
    graph_id: str, claims: list[dict[str, Any]], total: int, truncated: bool
) -> str:
    return json.dumps(
        {
            "type": "kg_claims",
            "graph_id": _clip_utf8(sanitize_text(str(graph_id)), 128),
            "claims": claims,
            "count": len(claims),
            "total": total,
            "truncated": truncated,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )


def _kg_claims_json(
    graph_id: str, claims: list[dict[str, Any]], total: int, truncated: bool = False
) -> str:
    selected: list[dict[str, Any]] = []
    for claim in claims:
        candidate = _kg_claims_json_dump(graph_id, [*selected, claim], total, truncated)
        if len(candidate.encode("utf-8")) > KG_CLAIMS_CAP_BYTES:
            truncated = True
            break
        selected.append(claim)
    text = _kg_claims_json_dump(graph_id, selected, total, truncated)
    while len(text.encode("utf-8")) > KG_CLAIMS_CAP_BYTES and selected:
        selected.pop()
        truncated = True
        text = _kg_claims_json_dump(graph_id, selected, total, truncated)
    if len(text.encode("utf-8")) <= KG_CLAIMS_CAP_BYTES:
        return text
    return _kg_claims_json_dump(graph_id, [], total, True)


def _build_kg_claims(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "subject": {
                "type": "string",
                "description": "Optional claim subject node id filter",
            },
            "status": {
                "type": "string",
                "enum": sorted(KG_CLAIMS_STATUSES),
                "description": "Optional claim lifecycle status filter",
            },
            "kind": {"type": "string", "description": "Optional claim kind filter"},
            "valid": {"type": "boolean", "description": "Optional claim validity filter"},
            "limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": KG_CLAIMS_MAX_LIMIT,
                "default": KG_CLAIMS_LIMIT,
                "description": "Maximum claims to read (bounded output is always capped)",
            },
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "Bounded KGL (default) or bounded structured JSON",
            },
        },
        "required": ["graph_id"],
    }

    def _read(graph_id: str, status: Any, kind: Any, valid: Any, limit: int, subject: Any) -> Any:
        try:
            return client.knowledge.graph_claims(
                graph_id.strip(),
                status=status.strip().casefold() if status else None,
                kind=kind.strip() if kind else None,
                valid=valid,
                limit=limit,
                **({"subject": subject.strip()} if subject is not None else {}),
            )
        except Exception as exc:  # noqa: BLE001
            return exc

    def _claims(
        graph_id: str,
        subject: str | None = None,
        status: str | None = None,
        kind: str | None = None,
        valid: bool | None = None,
        limit: int = KG_CLAIMS_LIMIT,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_claims_input_error(graph_id, status, kind, valid, limit, format, subject)
        if input_error:
            code = (
                "kg_claims_format_invalid" if "format" in input_error else "kg_claims_input_invalid"
            )
            return _kg_claims_error(code, input_error)
        payload = _read(graph_id, status, kind, valid, limit, subject)
        if isinstance(payload, Exception):
            return _kg_claims_error("kg_claims_failed", payload)
        if not isinstance(payload, (list, tuple)):
            return _kg_claims_error("kg_claims_invalid_response", "claims returned no list.")
        all_records = [_kg_claim_record(claim) for claim in payload if isinstance(claim, Mapping)]
        truncated = len(all_records) > limit
        records = all_records[:limit]
        if format == "json":
            return _kg_claims_json(graph_id, records, len(all_records), truncated)
        return _kg_claims_kgl(graph_id, records, len(all_records), truncated)

    tool = _tool(
        "kg_claims",
        "Inspect governed claims in one knowledge graph through the existing claims read. "
        "Returns bounded KGL by default, or bounded JSON with status, kind, validity, "
        "validity dates, evidence and statement fields.",
        parameters,
        _claims,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


KG_RUNS_CAP_BYTES = 2_000
KG_RUNS_LIMIT = 20
KG_RUNS_COLUMNS = "h\tloop_id\tproject\tphase\titeration\tmax_iterations\tgoal"


def _kg_runs_row(loop: Mapping[str, Any]) -> str:
    """Render the stable loop fields as one flat, handle-first KGL row."""
    loop_id = loop.get("loop_id") or loop.get("id") or ""
    goal = loop.get("research_goal") or loop.get("goal") or ""
    values = (
        loop_id,
        loop_id,
        loop.get("project_id", ""),
        loop.get("phase", ""),
        loop.get("current_iteration", loop.get("iteration", "")),
        loop.get("max_iterations", ""),
        goal,
    )
    return "\t".join(_kgl_cell(value) for value in values)


def _kg_runs_kgl(loops: list[dict[str, Any]], total_running: int) -> str:
    """Render at most 20 rows, reserving bytes for the truncation marker."""
    selected = loops[:KG_RUNS_LIMIT]
    lines = [f"#kg_runs status=running → {len(selected)} of {total_running}", KG_RUNS_COLUMNS]
    truncated = total_running > len(selected)
    for loop in selected:
        row = _kg_runs_row(loop)
        if len("\n".join([*lines, row]).encode("utf-8")) > KG_RUNS_CAP_BYTES:
            truncated = True
            break
        lines.append(row)
    if truncated:
        marker = "# [truncated]"
        while len("\n".join([*lines, marker]).encode("utf-8")) > KG_RUNS_CAP_BYTES:
            if len(lines) <= 2:
                break
            lines.pop()
        lines.append(marker)
    shown = len(lines) - 2 - int(truncated)
    lines[0] = f"#kg_runs status=running → {shown} of {total_running}"
    return "\n".join(lines)


def _kg_runs_error(code: str, message: Any) -> str:
    return _structured_error(code, _clip_utf8(sanitize_text(str(message)), 512))


def _kg_runs_json(loops: list[dict[str, Any]], total_running: int) -> str:
    selected = loops[:KG_RUNS_LIMIT]
    return json.dumps(
        {
            "type": "kg_runs",
            "loops": selected,
            "count": len(selected),
            "total_running": total_running,
            "truncated": total_running > len(selected),
        },
        ensure_ascii=False,
        default=str,
    )


def _build_kg_runs(client: "Client") -> dict[str, Any]:
    """List running research loops through the existing read-only client route."""
    parameters = {
        "type": "object",
        "properties": {
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "Compact KGL (default) or structured JSON",
            }
        },
    }

    def _runs(format: str = "kgl") -> str:
        if format not in {"kgl", "json"}:
            return _kg_runs_error("kg_runs_format_invalid", "format must be 'kgl' or 'json'.")
        try:
            payload = client.list_loops()
        except Exception as exc:  # noqa: BLE001
            return _kg_runs_error("kg_runs_failed", exc)
        if not isinstance(payload, Mapping) or not isinstance(payload.get("loops"), (list, tuple)):
            return _kg_runs_error("kg_runs_invalid_response", "loops returned no list.")
        running = [
            dict(loop)
            for loop in payload["loops"]
            if isinstance(loop, Mapping)
            and str(loop.get("status", "")).strip().lower() == "running"
        ]
        if format == "json":
            return _kg_runs_json(running, len(running))
        return _kg_runs_kgl(running, len(running))

    tool = _tool(
        "kg_runs",
        "List at most 20 running research loops through the existing loops read. "
        "KGL is the bounded default; format=json returns the structured rows.",
        parameters,
        _runs,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


def _build_graph_propose(client: "Client") -> dict[str, Any]:
    def _propose(
        graph_id: str,
        reason: str,
        missing_information: str | list[str] | None = None,
        source_artifacts: str | list[str] | None = None,
        proposed_operations: str | list[str] | None = None,
    ) -> str:
        if not graph_id or not reason:
            return _structured_error("proposal_invalid", "graph_id and reason are required.")
        # Session acquisition mode (write gate) — pinned/disabled refuse
        # before any server call.
        gate_error = check_propose(client, graph_id)
        if gate_error:
            return _structured_error("knowledge_acquisition_blocked", gate_error)
        try:
            proposal = client.knowledge.graph_propose(
                graph_id,
                reason=reason,
                missing_information=_normalize_string_list(missing_information),
                source_artifacts=_normalize_string_list(source_artifacts),
                proposed_operations=_normalize_string_list(proposed_operations),
            )
            return json.dumps(
                {
                    "type": "knowledge_graph_proposal",
                    "proposal": proposal,
                    "next": (
                        "Show this proposal to the user and STOP. Do NOT call "
                        "knowledge_ingest or modify knowledge until the user "
                        "explicitly approves. Then record their decision with "
                        "knowledge_graph_decide."
                    ),
                },
                indent=2,
                default=str,
            )
        except Exception as exc:  # noqa: BLE001
            return _structured_error("knowledge_graph_propose_failed", str(exc))

    return _tool(
        "knowledge_graph_propose",
        "Stage a graph-extension proposal when knowledge is insufficient: "
        "which graph to extend, why, what is missing, and which sources to "
        "use. This does NOT mutate anything — it asks the user for "
        "permission. Use whenever the user asks to build/extend knowledge "
        "you were not explicitly told to create.",
        {
            "type": "object",
            "properties": {
                "graph_id": {"type": "string", "description": "Target graph id or name"},
                "reason": {"type": "string", "description": "Why extension is needed"},
                "missing_information": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                },
                "source_artifacts": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                    "description": "Files/URLs/artifact refs to ingest if approved",
                },
                "proposed_operations": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                },
            },
            "required": ["graph_id", "reason"],
        },
        _propose,
    )


def _build_graph_decide(client: "Client") -> dict[str, Any]:
    def _decide(proposal_id: str, approved: bool) -> str:
        if not proposal_id:
            return _structured_error("decision_invalid", "proposal_id is required.")
        try:
            proposal = client.knowledge.graph_decide(proposal_id, approved=approved)
            status = proposal.get("status", "unknown")
            note = (
                "Approved — you may now execute the proposed operations "
                "(knowledge_ingest with proposal_id); the server records "
                "provenance. This approval prompt is the user's authorization."
                if status == "approved"
                else "Declined — do NOT mutate the graph; answer with existing knowledge."
            )
            return json.dumps(
                {"type": "knowledge_graph_decision", "proposal": proposal, "next": note},
                indent=2,
                default=str,
            )
        except Exception as exc:  # noqa: BLE001
            return _structured_error("knowledge_graph_decide_failed", str(exc))

    return _tool(
        "knowledge_graph_decide",
        "Record the USER's explicit decision on a graph-extension proposal "
        "(after the user answered your proposal). approved=true authorizes "
        "the mutation; approved=false forbids it. Never call this on your "
        "own initiative — only after the user answered.",
        {
            "type": "object",
            "properties": {
                "proposal_id": {"type": "string"},
                "approved": {"type": "boolean"},
            },
            "required": ["proposal_id", "approved"],
        },
        _decide,
    )


def build_knowledge_graph_tools(
    client: "Client", reader: Any = None, evidence: Any = None
) -> list[dict[str, Any]]:
    """Multi-graph tools for Companion (discovery/selection/proposal/decision).

    Actor marking happens per-mutation (agent_mutation), not here — the
    same client also backs human-initiated Studio actions. ``reader`` is the
    session's model (a name or its accessor): ``knowledge_query`` asks K3
    for that reader's profile ``k_max`` and shows each hit within its share
    of the profile's pack (ADR-093 D-14, :func:`query_sizing`); ``evidence``
    (the session's ToolEvidence) labels its hits in the ledger (K1.4).
    """
    knowledge_query = _build_knowledge_query(client, reader, evidence)
    return [
        _build_graph_list(client),
        knowledge_query,
        _build_kg_search(knowledge_query),
        _build_kg_schema(client),
        _build_kg_find(client),
        _build_kg_node(client, _kg_node_error),
        _build_kg_neighbors(client),
        _build_kg_evidence(client),
        _build_kg_claims(client),
        _build_kg_path(client),
        _build_kg_lineage(client),
        _build_kg_runs(client),
        _build_graph_propose(client),
        _build_graph_decide(client),
    ]
