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
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Callable, NamedTuple, cast

from r4_contracts.context_pack import estimate_tokens, sanitize_text
from r4_contracts.models import RETRIEVAL_PROFILES, RetrievalProfile

from .._cli.knowledge_ontology import _schema_kgl
from ..errors import APIError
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
        _lineage_value(row, ("artifact_type", "type", "kind", "class")),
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


def _graph_lineage_row(entry: Mapping[str, Any], graph_id: Any) -> str:
    node = entry.get("node")
    if not isinstance(node, Mapping):
        node = {}
    direction = str(entry.get("direction") or "root")
    depth = entry.get("depth", 0)
    indent = "  " * depth if isinstance(depth, int) and depth >= 0 else ""
    edge = entry.get("rel") or entry.get("edge_id") or ""
    return indent + _kgl_lineage_row(direction, {**node, "edge": edge}, graph_id)


def _graph_lineage_kgl(payload: Mapping[str, Any]) -> str:
    graph_id = payload.get("graph_id", "")
    node_id = payload.get("node_id", "")
    lines = [
        (
            f"#kg_lineage graph={_kgl_cell(graph_id)} node={_kgl_cell(node_id)} "
            f"depth={_kgl_cell(payload.get('depth', 0))} "
            f"max_depth={_kgl_cell(payload.get('max_depth', 0))} "
            f"shown={_kgl_cell(payload.get('shown', 0))} "
            f"omitted={_kgl_cell(payload.get('omitted', 0))} "
            f"depth_limit_reached={str(bool(payload.get('depth_limit_reached'))).lower()} "
            f"truncated={str(bool(payload.get('truncated'))).lower()} "
            f"cap_bytes={_kgl_cell(payload.get('cap_bytes', KG_LINEAGE_CAP_BYTES))}"
        ),
        KG_LINEAGE_COLUMNS,
    ]
    for entry in _lineage_items(payload, "tree"):
        if isinstance(entry, Mapping):
            lines.append(_graph_lineage_row(entry, graph_id))
    return "\n".join(lines)


def _bounded_graph_lineage_kgl(payload: Mapping[str, Any]) -> str:
    text = _graph_lineage_kgl(payload)
    if len(text.encode("utf-8")) <= KG_LINEAGE_CAP_BYTES:
        return text
    reduced = dict(payload)
    reduced["graph_id"] = _clip_utf8(str(payload.get("graph_id", "")), 128)
    reduced["node_id"] = _clip_utf8(str(payload.get("node_id", "")), 256)
    text = _graph_lineage_kgl(reduced)
    if len(text.encode("utf-8")) <= KG_LINEAGE_CAP_BYTES:
        return text
    return _clip_utf8(text, KG_LINEAGE_CAP_BYTES - 16) + "\n# [truncated]"


def _bounded_graph_lineage_json(payload: Mapping[str, Any]) -> str:
    def dump(value: Mapping[str, Any]) -> str:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)

    text = dump(payload)
    if len(text.encode("utf-8")) <= KG_LINEAGE_CAP_BYTES:
        return text
    reduced = dict(payload)
    reduced["graph_id"] = _clip_utf8(str(payload.get("graph_id", "")), 128)
    reduced["node_id"] = _clip_utf8(str(payload.get("node_id", "")), 256)
    tree = payload.get("tree")
    entries = tree if isinstance(tree, (list, tuple)) else []
    kept: list[Any] = []
    for entry in entries:
        candidate = dict(reduced)
        candidate["tree"] = [*kept, entry]
        candidate["output_truncated"] = True
        if len(dump(candidate).encode("utf-8")) > KG_LINEAGE_CAP_BYTES:
            break
        kept.append(entry)
    reduced["tree"] = kept
    reduced["output_truncated"] = True
    text = dump(reduced)
    if len(text.encode("utf-8")) <= KG_LINEAGE_CAP_BYTES:
        return text
    reduced["tree"] = []
    return dump(reduced)


def _graph_lineage_result(payload: Mapping[str, Any], format: str) -> str:
    if format == "json":
        return _bounded_graph_lineage_json(payload)
    return _bounded_graph_lineage_kgl(payload)


def _kg_lineage_input_error(artifact_id: Any, depth: Any, format: Any) -> str | None:
    if not isinstance(format, str) or format not in {"kgl", "json"}:
        return "format must be 'kgl' or 'json'."
    if not isinstance(artifact_id, str) or not artifact_id.strip():
        return "artifact_id is required."
    if isinstance(depth, bool) or not isinstance(depth, int) or not 1 <= depth <= 4:
        return "depth must be an integer between 1 and 4."
    return None


def _graph_kg_lineage(
    client: "Client", graph_id: Any, artifact_id: str, depth: int, format: str
) -> str:
    if not isinstance(graph_id, str) or not graph_id.strip():
        return _structured_error("kg_lineage_input_invalid", "graph_id must be a non-empty string.")
    try:
        payload = client.knowledge.graph_lineage(graph_id, artifact_id, depth=depth)
        if not isinstance(payload, Mapping):
            return _structured_error("kg_lineage_invalid_response", "lineage returned no object.")
        return _graph_lineage_result(payload, format)
    except Exception as exc:  # noqa: BLE001
        return _structured_error("kg_lineage_failed", str(exc))


def _build_kg_lineage(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "artifact_id": {"type": "string", "description": "Root knowledge artifact id"},
            "graph_id": {
                "type": "string",
                "description": "Optional graph id; reads graph-node lineage when supplied",
            },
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
        graph_id: str | None = None,
    ) -> str:
        input_error = _kg_lineage_input_error(artifact_id, depth, format)
        if input_error:
            code = (
                "kg_lineage_format_invalid"
                if "format" in input_error
                else "kg_lineage_input_invalid"
            )
            return _structured_error(code, input_error)
        if graph_id is not None:
            return _graph_kg_lineage(client, graph_id, artifact_id, depth, format)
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
        "Read graph-node lineage when graph_id is supplied, or legacy artifact lineage otherwise. "
        "KGL is the bounded default; format=json preserves the bounded response.",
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


KG_CONTENT_DEFAULT_NODE_LIMIT = 200
KG_CONTENT_DEFAULT_EDGE_LIMIT = 400
KG_CONTENT_MAX_NODE_LIMIT = 1000
KG_CONTENT_MAX_EDGE_LIMIT = 2000


def _kg_content_limit_error(value: Any, name: str, maximum: int) -> str | None:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= maximum:
        return f"{name} must be an integer from 1 to {maximum}."
    return None


def _build_kg_content(client: "Client") -> dict[str, Any]:
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "node_limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": KG_CONTENT_MAX_NODE_LIMIT,
                "default": KG_CONTENT_DEFAULT_NODE_LIMIT,
                "description": "Maximum number of nodes to read",
            },
            "edge_limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": KG_CONTENT_MAX_EDGE_LIMIT,
                "default": KG_CONTENT_DEFAULT_EDGE_LIMIT,
                "description": "Maximum number of edges to read",
            },
        },
        "required": ["graph_id"],
    }

    def _content(
        graph_id: Any = None,
        node_limit: int = KG_CONTENT_DEFAULT_NODE_LIMIT,
        edge_limit: int = KG_CONTENT_DEFAULT_EDGE_LIMIT,
    ) -> str:
        if not isinstance(graph_id, str) or not graph_id.strip():
            return _structured_error(
                "kg_content_input_invalid", "graph_id must be a non-empty string."
            )
        graph_id = graph_id.strip()
        for value, name, maximum in (
            (node_limit, "node_limit", KG_CONTENT_MAX_NODE_LIMIT),
            (edge_limit, "edge_limit", KG_CONTENT_MAX_EDGE_LIMIT),
        ):
            input_error = _kg_content_limit_error(value, name, maximum)
            if input_error:
                return _structured_error("kg_content_input_invalid", input_error)
        try:
            response = client.knowledge.graph_content(
                graph_id, node_limit=node_limit, edge_limit=edge_limit
            )
        except ValueError as exc:
            return _structured_error("kg_content_invalid_response", str(exc))
        except Exception as exc:  # noqa: BLE001
            return _structured_error("kg_content_read_failed", str(exc), graph_id=graph_id)
        if not isinstance(response, Mapping):
            return _structured_error(
                "kg_content_invalid_response", "graph content response was not an object."
            )
        payload = dict(response)
        payload.setdefault("graph_id", graph_id)
        payload.setdefault("nodes", [])
        payload.setdefault("edges", [])
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)

    tool = _tool(
        "kg_content",
        "Read one knowledge graph's bounded nodes and edges together as JSON. "
        "node_limit defaults to 200 (maximum 1000); edge_limit defaults to 400 "
        "(maximum 2000).",
        parameters,
        _content,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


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


def _kg_node_view(node: Mapping[str, Any]) -> dict[str, Any]:
    """Project the server node onto the mapping consumed by the renderers."""
    attrs = node.get("attrs")
    return {
        "id": node.get("id"),
        "class": node.get("class"),
        "node_type": node.get("node_type"),
        "tier": node.get("tier"),
        "label": node.get("label"),
        "attributes": attrs if isinstance(attrs, Mapping) else {},
    }


def _kg_node_relation_row(item: Mapping[str, Any]) -> dict[str, Any]:
    edge_id = str(item.get("edge_id") or "")
    return {
        "id": edge_id,
        "edge_id": edge_id,
        "node_id": str(item.get("id") or ""),
        "class": _node_class(item),
        "label": _node_label(item),
    }


def _kg_node_relation_groups(edges: Mapping[str, Any]) -> dict[str, Any]:
    """Drop server counts and translate each grouped edge to a tool row."""
    grouped: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for relation, group in edges.items():
        if not isinstance(group, Mapping):
            continue
        directions: dict[str, list[dict[str, Any]]] = {"outgoing": [], "incoming": []}
        for direction in directions:
            rows = group.get(direction)
            if not isinstance(rows, (list, tuple)):
                continue
            directions[direction] = [
                _kg_node_relation_row(item) for item in rows if isinstance(item, Mapping)
            ]
        grouped[str(relation)] = directions
    return cast(dict[str, Any], _json_safe(grouped))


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


def _kg_node_server_read(
    client: "Client",
    graph_id: str,
    node_id: str,
    rels: list[str],
    error: Callable[..., str],
) -> Mapping[str, Any] | str:
    try:
        answer = client.knowledge.graph_node(graph_id, node_id, rels=rels or None)
    except APIError as exc:
        code = "kg_node_not_found" if exc.status_code == 404 else "kg_node_read_failed"
        return error(code, str(exc), graph_id=graph_id, node_id=node_id)
    except Exception as exc:  # noqa: BLE001
        return error("kg_node_read_failed", str(exc), graph_id=graph_id, node_id=node_id)
    if not isinstance(answer, Mapping) or not isinstance(answer.get("node"), Mapping):
        return error(
            "kg_node_read_failed",
            "graph node answer did not contain a node object.",
            graph_id=graph_id,
            node_id=node_id,
        )
    return answer


def _kg_node_render(answer: Mapping[str, Any], graph_id: str, node_id: str, format: str) -> str:
    node = _kg_node_view(answer["node"])
    edges = answer.get("edges")
    grouped = _kg_node_relation_groups(edges if isinstance(edges, Mapping) else {})
    evidence = _node_evidence({"evidence": answer.get("evidence")})
    if format == "json":
        return _bounded_node_json(_kg_node_payload(graph_id, node_id, node, grouped, evidence))
    return _kgl_node_result(graph_id, node_id, node, grouped, evidence)


def _build_kg_node(
    client: "Client",
    error: Callable[..., str] = _structured_error,
) -> dict[str, Any]:
    """Read one exact node through the server's bounded node GET."""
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
            selected = _normalize_string_list(selection)
        except ValueError as exc:
            return error("kg_node_relations_invalid", str(exc))
        if len(selected) > 8:
            return error("kg_node_relations_invalid", "At most 8 relation names are allowed.")
        answer = _kg_node_server_read(client, graph_id, node_id, selected, error)
        if isinstance(answer, str):
            return answer
        return _kg_node_render(answer, graph_id, node_id, format)

    return _tool(
        "kg_node",
        "Read one exact knowledge-graph node with its class, tier, attributes, "
        "grouped incident relations and at most three evidence fragments. "
        "Uses one bounded graph-node read; KGL is the default.",
        parameters,
        _node,
    )


KG_NEIGHBORS_CAP_BYTES = 2_500
KG_NEIGHBORS_CELL_BYTES = 180
KG_NEIGHBORS_PAGE_SIZE = 20
KG_NEIGHBORS_COLUMNS = "h\tid\trelation\tdirection"
KG_NEIGHBORS_SERVER_PAGE_SIZE = 100
KG_NEIGHBORS_SERVER_PAGE_COUNT = KG_NODE_EDGE_LIMIT // KG_NEIGHBORS_SERVER_PAGE_SIZE
KG_NEIGHBORS_FIND_PAGE_SIZE = 50
KG_NEIGHBORS_FIND_PAGE_COUNT = (
    KG_NODE_NODE_LIMIT + KG_NEIGHBORS_FIND_PAGE_SIZE - 1
) // KG_NEIGHBORS_FIND_PAGE_SIZE
KG_NEIGHBORS_RELATED_LIMIT = KG_NODE_NODE_LIMIT


def _kg_neighbors_cursor_error(cursor: Any) -> str | None:
    if cursor is None or cursor == "":
        return None
    if not isinstance(cursor, str):
        return "cursor must be a string returned as next_cursor."
    if len(cursor) > 32 or not cursor.isascii() or not cursor.isdigit():
        return "cursor must be a non-negative decimal offset returned as next_cursor."
    return None


def _kg_neighbors_input_error(
    graph_id: Any,
    node_id: Any,
    rel: Any,
    cursor: Any,
    format: Any,
    node_type: Any = None,
    where: Any = None,
) -> str | None:
    if format not in ("kgl", "json"):
        return "format must be 'kgl' or 'json'."
    for value, name in ((graph_id, "graph_id"), (node_id, "node_id")):
        if not isinstance(value, str) or not value.strip():
            return f"{name} is required."
    if rel is not None and not isinstance(rel, str):
        return "rel must be a string when supplied."
    return _kg_neighbors_cursor_error(cursor) or _kg_neighbors_typed_input_error(node_type, where)


def _kg_neighbors_typed_input_error(node_type: Any, where: Any) -> str | None:
    if node_type is not None:
        error = _kg_find_text_error(node_type, "node_type")
        if error:
            return error
    return _kg_find_where_error(where)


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


def _kg_neighbor_matches(
    node: Mapping[str, Any] | None,
    node_type: str | None,
    where: Sequence[Mapping[str, Any]],
) -> bool:
    if node_type is None and not where:
        return True
    if node is None:
        return False
    if node_type is not None and _node_class(node) != node_type:
        return False
    attributes = _kg_find_attributes(node)
    return all(
        predicate["attribute"].strip() in attributes
        and attributes[predicate["attribute"].strip()] == predicate["value"]
        for predicate in where
    )


def _kg_neighbors_related_match(
    neighbor_id: str,
    related_ids: set[str],
    node_type: str | None,
    by_id: Mapping[str, Mapping[str, Any]],
) -> bool:
    if neighbor_id not in related_ids:
        return False
    neighbor = by_id.get(neighbor_id)
    if neighbor is None:
        return False
    if node_type is not None and neighbor.get("node_type") is not None:
        return str(neighbor["node_type"]) == node_type
    return _kg_neighbor_matches(neighbor, node_type, ())


def _kg_neighbors_rows(
    node_id: str,
    edges: Any,
    by_id: Mapping[str, Mapping[str, Any]],
    rel: str | None,
    node_type: str | None = None,
    where: Sequence[Mapping[str, Any]] | None = None,
    related_ids: set[str] | None = None,
) -> list[dict[str, str]]:
    """Project and deduplicate incident edges without repeating a self-loop."""
    if not isinstance(edges, (list, tuple)):
        return []
    selected = _selected_relation_rows(node_id, edges, by_id, {rel} if rel else set())
    pairs: dict[str, set[tuple[str, str]]] = {}
    predicates = where or ()
    for relation, direction, summary in selected:
        neighbor_id = summary.get("node_id", "")
        if not neighbor_id:
            continue
        if related_ids is not None:
            matches = _kg_neighbors_related_match(neighbor_id, related_ids, node_type, by_id)
        else:
            matches = _kg_neighbor_matches(by_id.get(neighbor_id), node_type, predicates)
        if not matches:
            continue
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


def _kg_neighbors_server_entry(
    entry: Any,
    node_id: str,
) -> tuple[Mapping[str, Any], Mapping[str, Any]] | None:
    if not isinstance(entry, Mapping):
        return None
    edge = entry.get("edge")
    neighbor = entry.get("neighbor")
    if not isinstance(edge, Mapping) or not isinstance(neighbor, Mapping):
        return None
    source = _edge_endpoint(edge, "source_id", "source_node_id", "from", "source")
    target = _edge_endpoint(edge, "target_id", "target_node_id", "to", "target")
    neighbor_id = _node_id(neighbor)
    if not all((source, target, neighbor_id)):
        return None
    if node_id not in {source, target}:
        return None
    other_id = target if source == node_id else source
    if neighbor_id != other_id:
        return None
    return edge, neighbor


def _kg_neighbors_server_content(
    answer: Any,
    node_id: str,
) -> tuple[list[Mapping[str, Any]], dict[str, Mapping[str, Any]]] | str:
    if not isinstance(answer, Mapping):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph neighbors must be an object."
        )
    entries = answer.get("neighbors")
    if not isinstance(entries, (list, tuple)):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph neighbors entries must be a list."
        )
    edges: list[Mapping[str, Any]] = []
    by_id: dict[str, Mapping[str, Any]] = {}
    for entry in entries:
        pair = _kg_neighbors_server_entry(entry, node_id)
        if pair is None:
            return _kg_neighbors_error(
                "kg_neighbors_invalid_response",
                "graph neighbors entries must contain edge and neighbor objects.",
            )
        edge, neighbor = pair
        edges.append(edge)
        by_id[_node_id(neighbor)] = neighbor
    return edges, by_id


def _kg_neighbors_empty_read(client: "Client", graph_id: str, node_id: str) -> str | None:
    try:
        answer = client.knowledge.graph_node(graph_id, node_id)
    except APIError as exc:
        if exc.status_code == 404:
            return _kg_neighbors_error(
                "kg_neighbors_not_found",
                f"Node {node_id!r} was not found in graph {graph_id!r}.",
                graph_id=graph_id,
                node_id=node_id,
            )
        return _kg_neighbors_error("kg_neighbors_read_failed", str(exc))
    except Exception as exc:  # noqa: BLE001
        return _kg_neighbors_error("kg_neighbors_read_failed", str(exc))
    if not isinstance(answer, Mapping) or not isinstance(answer.get("node"), Mapping):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph node answer did not contain a node object."
        )
    return None


def _kg_neighbors_server_read(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
) -> tuple[list[Mapping[str, Any]], dict[str, Mapping[str, Any]]] | str:
    edges: list[Mapping[str, Any]] = []
    by_id: dict[str, Mapping[str, Any]] = {}
    offset = 0
    for _ in range(KG_NEIGHBORS_SERVER_PAGE_COUNT):
        answer = _kg_neighbors_server_page(client, graph_id, node_id, rel, node_type, offset)
        if isinstance(answer, str):
            return answer
        content = _kg_neighbors_server_content(answer, node_id)
        page_error = _kg_neighbors_server_page_error(answer, content)
        if page_error is not None:
            return page_error
        if isinstance(content, str):
            return content
        page_edges, page_nodes = content
        page_size = len(page_edges)
        more = answer.get("more", True)
        edges.extend(page_edges)
        by_id.update(page_nodes)
        offset += page_size
        if page_size < KG_NEIGHBORS_SERVER_PAGE_SIZE or not more:
            break
    if not edges:
        empty_error = _kg_neighbors_empty_read(client, graph_id, node_id)
        if empty_error is not None:
            return empty_error
    return edges, by_id


def _kg_neighbors_server_page(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
    offset: int,
) -> Mapping[str, Any] | str:
    try:
        answer = client.knowledge.graph_neighbors(
            graph_id,
            node_id,
            rel=rel,
            direction="both",
            node_type=node_type,
            collapse="edge",
            offset=offset,
            limit=KG_NEIGHBORS_SERVER_PAGE_SIZE,
        )
    except Exception as exc:  # noqa: BLE001
        return _kg_neighbors_error("kg_neighbors_read_failed", str(exc))
    if not isinstance(answer, Mapping):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph neighbors must be an object."
        )
    return answer


def _kg_neighbors_server_page_error(
    answer: Mapping[str, Any],
    content: tuple[list[Mapping[str, Any]], dict[str, Mapping[str, Any]]] | str,
) -> str | None:
    if isinstance(content, str):
        return content
    page_edges, _ = content
    if len(page_edges) > KG_NEIGHBORS_SERVER_PAGE_SIZE:
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph neighbors page exceeded the requested limit."
        )
    more = answer.get("more", True)
    if not isinstance(more, bool):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph neighbors page had an invalid more flag."
        )
    return None


def _kg_neighbors_find_cursor_error(answer: Mapping[str, Any]) -> str | None:
    next_cursor = answer.get("next_cursor")
    more = answer.get("more", next_cursor is not None)
    if not isinstance(more, bool):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph find more must be a boolean."
        )
    if next_cursor is not None and (not isinstance(next_cursor, str) or not next_cursor):
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph find next_cursor must be a string or null."
        )
    if not more and next_cursor is not None:
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph find next_cursor requires more=true."
        )
    return None


def _kg_neighbors_find_page_error(answer: Any) -> str | None:
    if not isinstance(answer, Mapping):
        return _kg_neighbors_error("kg_neighbors_invalid_response", "graph find must be an object.")
    rows = answer.get("rows")
    if not isinstance(rows, list) or len(rows) > KG_NEIGHBORS_FIND_PAGE_SIZE:
        return _kg_neighbors_error(
            "kg_neighbors_invalid_response", "graph find rows must be a bounded list."
        )
    return _kg_neighbors_find_cursor_error(answer)


def _kg_neighbors_find_page(answer: Any) -> tuple[list[str], str | None] | str:
    """Validate and normalize the find fields used by related-neighbor reads."""
    error = _kg_neighbors_find_page_error(answer)
    if error is not None:
        return error
    identifiers: list[str] = []
    for row in answer["rows"]:
        if not isinstance(row, Mapping) or not isinstance(row.get("id"), str):
            return _kg_neighbors_error(
                "kg_neighbors_invalid_response", "graph find rows must contain string ids."
            )
        identifier, _, _, _ = _kg_find_server_row(row)
        if not identifier:
            return _kg_neighbors_error(
                "kg_neighbors_invalid_response", "graph find rows must contain string ids."
            )
        identifiers.append(identifier)
    return identifiers, answer.get("next_cursor")


def _kg_neighbors_related_page(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
    where: Sequence[Mapping[str, Any]],
    cursor: str | None,
) -> tuple[list[str], str | None] | str:
    related = {"node": node_id, "direction": "both"}
    if rel is not None:
        related["rel"] = rel
    request: dict[str, Any] = {
        "node_type": node_type,
        "where": where,
        "related": related,
        "limit": KG_NEIGHBORS_FIND_PAGE_SIZE,
        "cursor": cursor,
    }
    try:
        answer = client.knowledge.graph_find(graph_id, **request)
    except Exception as exc:  # noqa: BLE001
        return _kg_neighbors_error("kg_neighbors_read_failed", str(exc))
    return _kg_neighbors_find_page(answer)


def _kg_neighbors_merge_ids(matched: dict[str, None], identifiers: list[str]) -> None:
    for identifier in identifiers:
        if len(matched) >= KG_NEIGHBORS_RELATED_LIMIT:
            break
        matched.setdefault(identifier, None)


def _kg_neighbors_related_ids(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
    where: Sequence[Mapping[str, Any]],
) -> set[str] | str:
    """Collect a bounded set of server-filtered neighbor ids, following find cursors."""
    matched: dict[str, None] = {}
    seen_cursors: set[str] = set()
    cursor: str | None = None
    for _ in range(KG_NEIGHBORS_FIND_PAGE_COUNT):
        page = _kg_neighbors_related_page(client, graph_id, node_id, rel, node_type, where, cursor)
        if isinstance(page, str):
            return page
        identifiers, next_cursor = page
        _kg_neighbors_merge_ids(matched, identifiers)
        if len(matched) >= KG_NEIGHBORS_RELATED_LIMIT or next_cursor is None:
            break
        if next_cursor == cursor or next_cursor in seen_cursors:
            return _kg_neighbors_error(
                "kg_neighbors_invalid_response", "graph find returned a repeated next_cursor."
            )
        seen_cursors.add(next_cursor)
        cursor = next_cursor
    return set(matched)


def _kg_neighbors_related_read(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
    where: Sequence[Mapping[str, Any]],
) -> tuple[list[Mapping[str, Any]], dict[str, Mapping[str, Any]], set[str]] | str:
    related_ids = _kg_neighbors_related_ids(client, graph_id, node_id, rel, node_type, where)
    if isinstance(related_ids, str):
        return related_ids
    read = _kg_neighbors_server_read(client, graph_id, node_id, rel, node_type)
    if isinstance(read, str):
        return read
    edges, by_id = read
    return edges, by_id, related_ids


def _kg_neighbors_read(
    client: "Client",
    graph_id: str,
    node_id: str,
    rel: str | None,
    node_type: str | None,
    where: Sequence[Mapping[str, Any]] | None,
) -> tuple[Any, Mapping[str, Mapping[str, Any]], set[str] | None] | str:
    if where:
        return _kg_neighbors_related_read(client, graph_id, node_id, rel, node_type, where)
    read = _kg_neighbors_server_read(client, graph_id, node_id, rel, node_type)
    if isinstance(read, str):
        return read
    edges, by_id = read
    return edges, by_id, None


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
            "node_type": {"type": "string", "description": "Optional exact node type"},
            "where": {
                "type": "array",
                "description": (
                    "Exact-match predicates; every predicate must match the same neighbor node. "
                    "attribute is the attribute key and name must be 'eq'."
                ),
                "maxItems": KG_FIND_MAX_PREDICATES,
                "items": {
                    "type": "object",
                    "properties": {
                        "attribute": {"type": "string"},
                        "name": {"type": "string", "enum": ["eq"]},
                        "value": {"type": ["string", "number", "integer", "boolean"]},
                    },
                    "required": ["attribute", "name", "value"],
                    "additionalProperties": False,
                },
            },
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
        node_type: str | None = None,
        where: Sequence[Mapping[str, Any]] | None = None,
    ) -> str:
        input_error = _kg_neighbors_input_error(
            graph_id, node_id, rel, cursor, format, node_type, where
        )
        if input_error:
            return _kg_neighbors_input_failure(format, input_error)
        graph_id = graph_id.strip()
        node_id = node_id.strip()
        rel = rel.strip() if rel and rel.strip() else None
        normalized_type = node_type.strip() if node_type is not None else None
        offset = int(cursor) if cursor else 0
        read = _kg_neighbors_read(client, graph_id, node_id, rel, normalized_type, where)
        if isinstance(read, str):
            return read
        edges, by_id, related_ids = read
        rows = _kg_neighbors_rows(node_id, edges, by_id, rel, normalized_type, where, related_ids)
        if format == "json":
            return _bounded_neighbors_json(graph_id, node_id, rows, offset)
        return _bounded_neighbors_kgl(graph_id, node_id, rows, offset)

    tool = _tool(
        "kg_neighbors",
        "Read deterministic one-hop knowledge-graph neighbors with relation and direction. "
        "Parallel edges and self-loops are collapsed; cursor pages are bounded "
        "to 2500 UTF-8 bytes. Optionally filter by exact relation type, neighbor node type "
        "and typed attributes; KGL is the default and JSON is available.",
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


def _kg_evidence_read(client: "Client", graph_id: str, node_id: str) -> Mapping[str, Any] | str:
    try:
        answer = client.knowledge.graph_node(graph_id, node_id)
    except APIError as exc:
        code = "kg_evidence_not_found" if exc.status_code == 404 else "kg_evidence_read_failed"
        return _kg_node_error(code, str(exc), graph_id=graph_id, node_id=node_id)
    except Exception as exc:  # noqa: BLE001
        return _kg_node_error(
            "kg_evidence_read_failed", str(exc), graph_id=graph_id, node_id=node_id
        )
    if not isinstance(answer, Mapping) or not isinstance(answer.get("node"), Mapping):
        return _kg_node_error(
            "kg_evidence_read_failed",
            "graph node answer did not contain a node object.",
            graph_id=graph_id,
            node_id=node_id,
        )
    return answer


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
        answer = _kg_evidence_read(client, graph_id, node_id)
        if isinstance(answer, str):
            return answer
        records = [
            _evidence_record(value)
            for value in _node_evidence({"evidence": answer.get("evidence")})[
                :KG_EVIDENCE_MAX_RECORDS
            ]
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
KG_FIND_MAX_LIMIT = 50
KG_FIND_MAX_PREDICATES = 20
KG_FIND_COLUMNS = "h\tid\tlabel\ttype\tattributes"


def _kg_find_error(code: str, message: str) -> str:
    return _structured_error(code, _clip_utf8(sanitize_text(str(message)), 512))


def _kg_find_text_error(value: Any, name: str) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return f"{name} is required."
    if len(value.encode("utf-8")) > KG_FIND_INPUT_CAP_BYTES:
        return f"{name} must be at most {KG_FIND_INPUT_CAP_BYTES} UTF-8 bytes."
    return None


def _kg_find_predicate_error(predicate: Any) -> str | None:
    if not isinstance(predicate, Mapping) or set(predicate) != {"attribute", "name", "value"}:
        return "each where predicate must contain exactly attribute, name and value."
    error = _kg_find_text_error(predicate["attribute"], "where attribute")
    if error:
        return error
    if predicate["name"] != "eq":
        return 'where name must be "eq" for an exact match.'
    value = predicate["value"]
    if isinstance(value, (Mapping, list, tuple, set)) or value is None:
        return "where value must be a scalar."
    if len(str(value).encode("utf-8")) > KG_FIND_INPUT_CAP_BYTES:
        return f"where value must be at most {KG_FIND_INPUT_CAP_BYTES} UTF-8 bytes."
    return None


def _kg_find_where_error(where: Any) -> str | None:
    if where is None:
        return None
    if not isinstance(where, (list, tuple)):
        return "where must be a collection of attribute/name/value predicates."
    if len(where) > KG_FIND_MAX_PREDICATES:
        return f"where must contain at most {KG_FIND_MAX_PREDICATES} predicates."
    for predicate in where:
        error = _kg_find_predicate_error(predicate)
        if error:
            return error
    return None


def _kg_find_limit_error(limit: Any) -> str | None:
    if isinstance(limit, bool) or not isinstance(limit, int):
        return "limit must be an integer."
    if not 1 <= limit <= KG_FIND_MAX_LIMIT:
        return f"limit must be between 1 and {KG_FIND_MAX_LIMIT}."
    return None


def _kg_find_input_error(
    graph_id: Any,
    label: Any,
    node_type: Any,
    where: Any = None,
    limit: Any = KG_FIND_NODE_LIMIT,
) -> str | None:
    error = _kg_find_text_error(graph_id, "graph_id")
    if error:
        return error
    error = _kg_find_text_error(label, "label")
    if error:
        return error
    if node_type is not None:
        error = _kg_find_text_error(node_type, "node_type")
        if error:
            return error
    return _kg_find_where_error(where) or _kg_find_limit_error(limit)


def _kg_find_attributes(node: Mapping[str, Any]) -> dict[str, Any]:
    """Project attributes without serializing incident edge collections."""
    attributes = _node_attributes(node)
    for key in ("edge", "edges", "relations"):
        attributes.pop(key, None)
    return attributes


def _kg_find_server_row(row: Mapping[str, Any]) -> tuple[str, str, str, dict[str, Any]]:
    """Project one server row without re-filtering or reordering it."""
    attributes = row.get("attrs")
    return (
        str(row.get("id", "")),
        str(row.get("label", "")),
        str(row.get("node_type", "")),
        dict(attributes) if isinstance(attributes, Mapping) else {},
    )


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
    limit: int = KG_FIND_NODE_LIMIT,
    total: int | None = None,
) -> str:
    total = len(rows) if total is None else total
    rendered: list[str] = []
    for node_id, node_label, node_type_value, attributes in rows[:limit]:
        attributes_text = json.dumps(
            attributes, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
        )
        line = "\t".join(
            (
                "n",
                _kgl_node_cell(node_id),
                _kgl_node_cell(node_label),
                _kgl_node_cell(node_type_value),
                _kgl_node_cell(attributes_text),
            )
        )
        candidate = [*rendered, line]
        page = "\n".join(
            (
                _kg_find_header(graph_id, label, node_type, len(candidate), total),
                KG_FIND_COLUMNS,
                *candidate,
            )
        )
        if len(page.encode("utf-8")) > KG_FIND_CAP_BYTES:
            break
        rendered = candidate
    return "\n".join(
        (
            _kg_find_header(graph_id, label, node_type, len(rendered), total),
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
            "where": {
                "type": "array",
                "description": (
                    "Exact-match predicates; every predicate must match the same node. "
                    "attribute is the attribute key and name must be 'eq'."
                ),
                "maxItems": KG_FIND_MAX_PREDICATES,
                "items": {
                    "type": "object",
                    "properties": {
                        "attribute": {"type": "string"},
                        "name": {"type": "string", "enum": ["eq"]},
                        "value": {"type": ["string", "number", "integer", "boolean"]},
                    },
                    "required": ["attribute", "name", "value"],
                    "additionalProperties": False,
                },
            },
            "limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": KG_FIND_MAX_LIMIT,
                "default": KG_FIND_NODE_LIMIT,
            },
        },
        "required": ["graph_id", "label"],
    }

    def _find(
        graph_id: str,
        label: str,
        node_type: str | None = None,
        where: list[dict[str, Any]] | None = None,
        limit: int = KG_FIND_NODE_LIMIT,
    ) -> str:
        input_error = _kg_find_input_error(graph_id, label, node_type, where, limit)
        if input_error:
            return _kg_find_error("kg_find_input_invalid", input_error)
        normalized_label = label.strip()
        normalized_type = node_type.strip() if isinstance(node_type, str) else None
        try:
            content = client.knowledge.graph_find(
                graph_id,
                q=normalized_label,
                node_type=normalized_type,
                where=where,
                limit=limit,
            )
            if not isinstance(content, Mapping):
                return _kg_find_error("kg_find_invalid_response", "graph find must be an object.")
            server_rows = content.get("rows")
            if not isinstance(server_rows, list):
                return _kg_find_error("kg_find_invalid_response", "graph find rows must be a list.")
            rows = [_kg_find_server_row(row) for row in server_rows if isinstance(row, Mapping)]
            total = content.get("total", len(server_rows))
            return _kgl_find_result(
                graph_id, normalized_label, normalized_type, rows, limit, total=total
            )
        except Exception as exc:  # noqa: BLE001
            return _kg_find_error("kg_find_failed", str(exc))

    return _tool(
        "kg_find",
        "Find knowledge-graph nodes by a case-insensitive label substring, optionally "
        "restricted to one exact node type and exact attribute/name/value predicates. "
        "Returns a caller-selected 1-50 deterministic bounded KGL rows with ids, labels, "
        "types and attributes; never edges or evidence.",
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


def _kg_path_nodes(raw_nodes: Any) -> list[str]:
    if not isinstance(raw_nodes, list):
        raise ValueError("graph path nodes must be an array.")
    nodes = [_node_id(node) for node in raw_nodes if isinstance(node, Mapping)]
    if len(nodes) != len(raw_nodes) or any(not node for node in nodes):
        raise ValueError("graph path nodes must have ids.")
    return nodes


def _kg_path_edges(raw_edges: Any, nodes: list[str]) -> list[dict[str, str]]:
    if not isinstance(raw_edges, list):
        raise ValueError("graph path edges must be an array.")
    if len(raw_edges) != max(0, len(nodes) - 1):
        raise ValueError("graph path nodes and edges are not aligned.")
    return [
        _kg_path_edge(edge, nodes[index], nodes[index + 1]) for index, edge in enumerate(raw_edges)
    ]


def _kg_path_edge(edge: Any, left: str, right: str) -> dict[str, str]:
    if not isinstance(edge, Mapping):
        raise ValueError("graph path edges must be objects.")
    direction = edge.get("direction", "outgoing")
    if direction not in {"outgoing", "incoming"}:
        raise ValueError("graph path edge direction was invalid.")
    return {
        "from": left,
        "to": right,
        "relation": _kg_path_relation(edge),
        "direction": direction,
        "id": _kg_path_edge_id(edge),
    }


def _kg_path_payload(
    graph_id: str,
    source: str,
    target: str,
    response: Mapping[str, Any],
    path: Mapping[str, Any] | None,
) -> dict[str, Any]:
    truncated = bool(response.get("truncated"))
    depth_limit_reached = bool(response.get("depth_limit_reached"))
    nodes = [source] if path is None else _kg_path_nodes(path.get("nodes"))
    edges = [] if path is None else _kg_path_edges(path.get("edges"), nodes)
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
        code = response.get("code")
        if code:
            payload["code"] = (
                "kg_path_not_found_in_bounded_graph"
                if code == "kg_path_not_found_in_bounded_search"
                else str(code)
            )
        elif depth_limit_reached:
            payload["code"] = "kg_path_depth_exceeded"
        elif truncated:
            payload["code"] = "kg_path_not_found_in_bounded_graph"
        else:
            payload["code"] = "kg_path_not_found"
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


def _kg_path_response_path(response: Mapping[str, Any]) -> Mapping[str, Any] | None:
    paths = response.get("paths", [])
    if not isinstance(paths, list):
        raise ValueError("graph path response paths was not an array.")
    if not paths:
        return None
    path = paths[0]
    if not isinstance(path, Mapping):
        raise ValueError("graph path response path was not an object.")
    return path


def _build_kg_path(client: "Client") -> dict[str, Any]:
    """Find one deterministic shortest path through the bounded server query."""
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
        rels_param = ",".join(sorted(selected)) if selected else None
        try:
            response = client.knowledge.graph_path(
                graph_id,
                source,
                target,
                rels=rels_param,
                direction=direction,
                max_depth=max_depth,
            )
        except Exception as exc:  # noqa: BLE001
            return _kg_path_error(
                "kg_path_read_failed", str(exc), graph_id=graph_id, source=source, target=target
            )
        if not isinstance(response, Mapping):
            return _kg_path_error("kg_path_read_failed", "graph path response was not an object.")
        try:
            path = _kg_path_response_path(response)
            payload = _kg_path_payload(graph_id, source, target, response, path)
        except (TypeError, ValueError) as exc:
            return _kg_path_error("kg_path_read_failed", str(exc))
        if format == "json":
            return _bounded_path_json(payload)
        return _bounded_path_kgl(payload)

    return _tool(
        "kg_path",
        "Find one deterministic shortest path between exact knowledge-graph node ids. "
        "Relation, direction and depth controls constrain the bounded server path query; "
        "no-path and truncated-search outcomes are explicit. KGL is the default.",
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
                limit=limit + 1,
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
KG_RUNS_MAX_LIMIT = 50
KG_RUNS_RUN_KEY_MAX = 500
KG_RUNS_CURSOR_MAX = 200
KG_RUNS_COLUMNS = "h\tid\trun_key"


def _kg_runs_text_error(value: Any, name: str, maximum: int | None = None) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return f"{name} is required."
    if maximum is not None and len(value) > maximum:
        return f"{name} must be at most {maximum} characters."
    return None


def _kg_runs_page_input_error(limit: Any, cursor: Any) -> str | None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= KG_RUNS_MAX_LIMIT:
        return f"limit must be an integer between 1 and {KG_RUNS_MAX_LIMIT}."
    if cursor is not None and (
        not isinstance(cursor, str) or not cursor or len(cursor) > KG_RUNS_CURSOR_MAX
    ):
        return "cursor must be a non-empty string returned as next_cursor."
    return None


def _kg_runs_input_error(
    graph_id: Any, run_key: Any, limit: Any, cursor: Any, format: Any
) -> str | None:
    if format not in ("kgl", "json"):
        return "format must be 'kgl' or 'json'."
    for value, name, maximum in (
        (graph_id, "graph_id", None),
        (run_key, "run_key", KG_RUNS_RUN_KEY_MAX),
    ):
        error = _kg_runs_text_error(value, name, maximum)
        if error:
            return error
    return _kg_runs_page_input_error(limit, cursor)


def _kg_runs_cell(value: Any) -> str:
    """Keep run identities intact while making them safe flat TSV cells."""
    if value is None:
        return ""
    return " ".join(sanitize_text(str(value)).split())


def _kg_runs_key_cell(value: Any) -> str:
    """Bound the echoed key by UTF-8 bytes, without splitting a code point."""
    return _clip_utf8(_kg_runs_cell(value), KG_RUNS_RUN_KEY_MAX)


def _kg_runs_row(row: Mapping[str, Any], run_key: str) -> str:
    """Render the stable id and the requested exact key, even if attrs were clipped."""
    run_id = _kg_runs_cell(row.get("id", ""))
    return "\t".join((run_id, run_id, _kg_runs_key_cell(run_key)))


def _kg_runs_header(payload: Mapping[str, Any], run_key: str, shown: int) -> str:
    hidden = payload.get("hidden")
    invalidated = hidden.get("invalidated", 0) if isinstance(hidden, Mapping) else 0
    return (
        f"#kg_runs graph={_kgl_node_cell(payload.get('graph_id', ''))} "
        f"run_key={_kg_runs_key_cell(run_key)} → {shown} of "
        f"{_kgl_node_cell(payload.get('total', 0))} hidden={_kgl_node_cell(invalidated)}"
    )


def _kg_runs_kgl(payload: Mapping[str, Any], run_key: str) -> str:
    rows = payload["rows"]
    lines = [_kg_runs_header(payload, run_key, 0), KG_RUNS_COLUMNS]
    output_truncated = False
    for row in rows:
        line = _kg_runs_row(row, run_key)
        if len("\n".join([*lines, line]).encode("utf-8")) > KG_RUNS_CAP_BYTES:
            output_truncated = True
            break
        lines.append(line)
    shown = len(lines) - 2
    lines[0] = _kg_runs_header(payload, run_key, shown)
    if not rows:
        lines.append("# no exact run_key matches")
    marker = _kg_runs_kgl_marker(payload, output_truncated)
    if marker:
        while len("\n".join([*lines, marker]).encode("utf-8")) > KG_RUNS_CAP_BYTES and shown:
            lines.pop()
            shown -= 1
            output_truncated = True
            marker = _kg_runs_kgl_marker(payload, output_truncated)
        while (
            len("\n".join([*lines, marker]).encode("utf-8")) > KG_RUNS_CAP_BYTES and len(lines) > 2
        ):
            lines.pop()
            output_truncated = True
            marker = _kg_runs_kgl_marker(payload, output_truncated)
        lines[0] = _kg_runs_header(payload, run_key, shown)
        lines.append(marker)
    return "\n".join(lines)


def _kg_runs_kgl_marker(payload: Mapping[str, Any], output_truncated: bool) -> str:
    if output_truncated:
        return "# [truncated] output cap reached; request a smaller limit"
    cursor = payload.get("next_cursor")
    if payload.get("more") and isinstance(cursor, str) and cursor:
        return f"# [truncated] next_cursor={_kgl_cell(cursor)}"
    return ""


def _kg_runs_error(code: str, message: Any) -> str:
    return _structured_error(code, _clip_utf8(sanitize_text(str(message)), 512))


def _kg_runs_json_dump(payload: Mapping[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)


def _kg_runs_json(payload: Mapping[str, Any]) -> str:
    page = dict(payload)
    text = _kg_runs_json_dump(page)
    if len(text.encode("utf-8")) <= KG_RUNS_CAP_BYTES:
        return text
    rows = list(page["rows"])
    page["output_truncated"] = True
    page["next_cursor"] = None
    page["retry"] = "request a smaller limit"
    while rows:
        rows.pop()
        page["rows"] = rows
        page["shown"] = len(rows)
        text = _kg_runs_json_dump(page)
        if len(text.encode("utf-8")) <= KG_RUNS_CAP_BYTES:
            return text
    page["rows"] = []
    page["shown"] = 0
    page["output_truncated"] = True
    page["graph_id"] = _clip_utf8(str(page.get("graph_id", "")), 180)
    page["class"] = _clip_utf8(str(page.get("class", "")), 180)
    text = _kg_runs_json_dump(page)
    if len(text.encode("utf-8")) <= KG_RUNS_CAP_BYTES:
        return text
    return _kg_runs_error(
        "kg_runs_output_too_large",
        "Run page metadata exceeds the output cap; request a smaller limit.",
    )


def _kg_runs_read(
    client: "Client", graph_id: str, run_key: str, limit: int, cursor: str | None
) -> Mapping[str, Any] | str:
    try:
        payload = client.knowledge.graph_runs(graph_id, run_key, limit=limit, cursor=cursor)
    except Exception as exc:  # noqa: BLE001
        return _kg_runs_error("kg_runs_failed", exc)
    rows = payload.get("rows") if isinstance(payload, Mapping) else None
    if not isinstance(rows, (list, tuple)) or any(not isinstance(row, Mapping) for row in rows):
        return _kg_runs_error("kg_runs_invalid_response", "runs returned no row list.")
    page = dict(payload)
    page["rows"] = [dict(row) for row in rows]
    return page


def _build_kg_runs(client: "Client") -> dict[str, Any]:
    """Read exact-run-key graph rows through the bounded UMRS route."""
    parameters = {
        "type": "object",
        "properties": {
            "graph_id": {"type": "string", "description": "Knowledge graph id"},
            "run_key": {
                "type": "string",
                "minLength": 1,
                "maxLength": KG_RUNS_RUN_KEY_MAX,
                "description": "Exact r4:runKey value; near matches are not returned",
            },
            "limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": KG_RUNS_MAX_LIMIT,
                "default": KG_RUNS_LIMIT,
            },
            "cursor": {
                "type": "string",
                "minLength": 1,
                "maxLength": KG_RUNS_CURSOR_MAX,
                "description": "Opaque page cursor returned as next_cursor",
            },
            "format": {
                "type": "string",
                "enum": ["kgl", "json"],
                "default": "kgl",
                "description": "Compact KGL (default) or structured JSON",
            },
        },
        "required": ["graph_id", "run_key"],
    }

    def _runs(
        graph_id: str = "",
        run_key: str = "",
        limit: int = KG_RUNS_LIMIT,
        cursor: str | None = None,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_runs_input_error(graph_id, run_key, limit, cursor, format)
        if input_error:
            code = (
                "kg_runs_format_invalid"
                if format not in ("kgl", "json")
                else "kg_runs_input_invalid"
            )
            return _kg_runs_error(code, input_error)
        page = _kg_runs_read(client, graph_id, run_key, limit, cursor)
        if isinstance(page, str):
            return page
        if format == "json":
            return _kg_runs_json(page)
        return _kg_runs_kgl(page, run_key)

    tool = _tool(
        "kg_runs",
        "Read knowledge-graph runs whose r4:runKey exactly equals run_key. Returns bounded "
        "server rows, counts, hidden.invalidated and an optional next_cursor as KGL or JSON. "
        "Use research_loop_list for research-loop status.",
        parameters,
        _runs,
    )
    tool["requires_platform"] = True
    tool["concurrency_safe"] = True
    return tool


KG_PROPOSALS_CAP_BYTES = 2_000
KG_PROPOSALS_MAX_LIMIT = 100
KG_PROPOSALS_COLUMNS = "proposal_id\tstatus\treason\tproposed_operations"
_KG_PROPOSALS_STATUSES = frozenset({"pending", "approved", "declined", "executed"})


def _kg_proposals_error(code: str, message: Any) -> str:
    return json.dumps(
        {
            "type": "knowledge_error",
            "code": code,
            "message": _clip_utf8(sanitize_text(str(message)), 512),
            "details": {},
        },
        ensure_ascii=False,
    )


def _kg_proposals_status_error(status: Any) -> tuple[str, str] | None:
    if status is None:
        return None
    if not isinstance(status, str) or status.strip().casefold() not in _KG_PROPOSALS_STATUSES:
        return (
            "kg_proposals_input_invalid",
            "status must be pending, approved, declined, or executed.",
        )
    return None


def _kg_proposals_limit_error(limit: Any) -> tuple[str, str] | None:
    if (
        isinstance(limit, bool)
        or not isinstance(limit, int)
        or not 1 <= limit <= KG_PROPOSALS_MAX_LIMIT
    ):
        return (
            "kg_proposals_input_invalid",
            f"limit must be an integer between 1 and {KG_PROPOSALS_MAX_LIMIT}.",
        )
    return None


def _kg_proposals_input_error(
    graph_id: Any, status: Any, limit: Any, format: Any
) -> tuple[str, str] | None:
    if not isinstance(graph_id, str) or not graph_id.strip():
        return "kg_proposals_input_invalid", "graph_id must be a non-empty string."
    error = _kg_proposals_status_error(status) or _kg_proposals_limit_error(limit)
    if error is not None:
        return error
    if format not in ("kgl", "json"):
        return "kg_proposals_format_invalid", "format must be 'kgl' or 'json'."
    return None


def _kg_proposals_shape_error(proposals: list[Mapping[str, Any]]) -> str | None:
    if any(
        "proposed_operations" in proposal
        and not isinstance(proposal.get("proposed_operations"), list)
        for proposal in proposals
    ):
        return "proposed_operations must be a list."
    if any(
        not isinstance(operation, (Mapping, str))
        for proposal in proposals
        for operation in proposal.get("proposed_operations", [])
    ):
        return "each proposed operation must be an object or string."
    return None


def _kg_proposals_read(
    client: "Client", graph_id: str, status: str | None, limit: int
) -> list[Mapping[str, Any]] | str:
    try:
        proposals = client.knowledge.graph_proposals(graph_id, status=status, limit=limit)
    except Exception as exc:  # noqa: BLE001
        return _kg_proposals_error("kg_proposals_failed", exc)
    if not isinstance(proposals, list) or any(
        not isinstance(proposal, Mapping) for proposal in proposals
    ):
        return _kg_proposals_error(
            "kg_proposals_invalid_response", "proposals returned no object row list."
        )
    shape_error = _kg_proposals_shape_error(proposals)
    if shape_error is not None:
        return _kg_proposals_error("kg_proposals_invalid_response", shape_error)
    return proposals


def _kg_proposals_rows(
    proposals: list[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    rows = []
    truncated = False
    for proposal in proposals:
        raw = {
            "proposal_id": proposal.get("proposal_id") or proposal.get("id") or "",
            "status": proposal.get("status") or "",
            "reason": proposal.get("reason") or "",
            "proposed_operations": proposal.get("proposed_operations") or [],
        }
        row = cast(dict[str, Any], _json_safe(raw))
        truncated = truncated or row != raw
        rows.append(row)
    return rows, truncated


def _kg_proposals_kgl_cell(value: Any) -> tuple[str, bool]:
    cell = _kgl_cell(value)
    if value is None:
        return cell, False
    text = " ".join(sanitize_text(str(value)).split())
    return cell, cell != text


def _kg_proposals_kgl_row(proposal: Mapping[str, Any]) -> tuple[str, bool]:
    operations = json.dumps(
        proposal["proposed_operations"],
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )
    values = (
        proposal["proposal_id"],
        proposal["status"],
        proposal["reason"],
        operations,
    )
    cells = [_kg_proposals_kgl_cell(value) for value in values]
    return "\t".join(cell for cell, _ in cells), any(clipped for _, clipped in cells)


def _kg_proposals_kgl(
    graph_id: str,
    status: str | None,
    total: int,
    rows: list[dict[str, Any]],
    truncated: bool,
) -> str:
    graph = _kgl_cell(graph_id)
    status_cell = _kgl_cell(status)
    clipped_graph = _clip_utf8(graph, 128)
    clipped_status = _clip_utf8(status_cell, 32)
    truncated = truncated or graph != clipped_graph or status_cell != clipped_status
    lines = [
        f"#kg_proposals graph={clipped_graph} status={clipped_status} → 0 of {total}",
        KG_PROPOSALS_COLUMNS,
    ]
    shown = 0
    for proposal in rows:
        row, row_truncated = _kg_proposals_kgl_row(proposal)
        truncated |= row_truncated
        if len("\n".join([*lines, row]).encode("utf-8")) > KG_PROPOSALS_CAP_BYTES:
            truncated = True
            break
        lines.append(row)
        shown += 1
    omitted = total - shown
    truncated = truncated or omitted > 0
    if truncated:
        marker = f"# [truncated] omitted={omitted} cap_bytes={KG_PROPOSALS_CAP_BYTES}"
        while len("\n".join([*lines, marker]).encode("utf-8")) > KG_PROPOSALS_CAP_BYTES and shown:
            lines.pop()
            shown -= 1
            omitted = total - shown
            marker = f"# [truncated] omitted={omitted} cap_bytes={KG_PROPOSALS_CAP_BYTES}"
        lines.append(marker)
    lines[0] = f"#kg_proposals graph={clipped_graph} status={clipped_status} → {shown} of {total}"
    return "\n".join(lines)


def _kg_proposals_json_dump(
    graph_id: str,
    status: str | None,
    limit: int,
    total: int,
    rows: list[dict[str, Any]],
    truncated: bool,
) -> str:
    graph = _clip_utf8(sanitize_text(str(graph_id)), 128)
    truncated = truncated or graph != graph_id
    return json.dumps(
        {
            "type": "kg_proposals",
            "graph_id": graph,
            "status": status,
            "limit": limit,
            "total": total,
            "shown": len(rows),
            "proposals": rows,
            "truncated": truncated,
            "omitted": total - len(rows),
            "cap_bytes": KG_PROPOSALS_CAP_BYTES,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )


def _kg_proposals_json(
    graph_id: str,
    status: str | None,
    limit: int,
    rows: list[dict[str, Any]],
    total: int,
    truncated: bool,
) -> str:
    selected = list(rows)
    truncated = truncated or len(selected) < total
    candidate = _kg_proposals_json_dump(graph_id, status, limit, total, selected, truncated)
    while len(candidate.encode("utf-8")) > KG_PROPOSALS_CAP_BYTES and selected:
        selected.pop()
        candidate = _kg_proposals_json_dump(graph_id, status, limit, total, selected, True)
    if len(candidate.encode("utf-8")) <= KG_PROPOSALS_CAP_BYTES:
        return candidate
    return _kg_proposals_error(
        "kg_proposals_output_too_large", "proposal output exceeded the byte cap."
    )


def _build_kg_proposals(client: "Client") -> dict[str, Any]:
    def execute(
        graph_id: str = "",
        status: str | None = None,
        limit: int = KG_PROPOSALS_MAX_LIMIT,
        format: str = "kgl",
    ) -> str:
        input_error = _kg_proposals_input_error(graph_id, status, limit, format)
        if input_error is not None:
            code, message = input_error
            return _kg_proposals_error(code, message)
        graph_id = graph_id.strip()
        status = status.strip().casefold() if status is not None else None
        proposals = _kg_proposals_read(client, graph_id, status, limit)
        if isinstance(proposals, str):
            return proposals
        total = len(proposals)
        rows, truncated = _kg_proposals_rows(proposals[:limit])
        if format == "json":
            return _kg_proposals_json(graph_id, status, limit, rows, total, truncated)
        return _kg_proposals_kgl(graph_id, status, total, rows, truncated)

    tool = _tool(
        "kg_proposals",
        "List a bounded page of graph-extension proposals, optionally filtered by "
        "status. Proposal ids, reasons and proposed operations are read-only; a "
        "person must use the existing decision path. KGL is the default.",
        {
            "type": "object",
            "properties": {
                "graph_id": {"type": "string", "description": "Exact graph id"},
                "status": {
                    "type": "string",
                    "enum": ["pending", "approved", "declined", "executed"],
                    "description": "Optional proposal status filter",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": KG_PROPOSALS_MAX_LIMIT,
                    "default": KG_PROPOSALS_MAX_LIMIT,
                },
                "format": {
                    "type": "string",
                    "enum": ["kgl", "json"],
                    "default": "kgl",
                },
            },
            "required": ["graph_id"],
        },
        execute,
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
        _build_kg_content(client),
        _build_kg_find(client),
        _build_kg_node(client, _kg_node_error),
        _build_kg_neighbors(client),
        _build_kg_evidence(client),
        _build_kg_claims(client),
        _build_kg_path(client),
        _build_kg_lineage(client),
        _build_kg_runs(client),
        _build_kg_proposals(client),
        _build_graph_propose(client),
        _build_graph_decide(client),
    ]
