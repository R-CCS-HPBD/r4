"""The ``src/lib/`` helpers ``project()`` reads, for the native ``view_op``
emitter (2026-12-25, port of the next-shell parity wave of 2026-12-24).

One section per TypeScript file of ``packages/r4-console-core/src/lib/``,
with only what the projection calls:

* ``tool-args.ts``      -> :func:`parse_tool_args`
* ``modified-files.ts`` -> :func:`is_write_family_tool`, :func:`embedded_diff_start`
* ``ghost-gate.ts``     -> :func:`is_state_change_tool`, :func:`text_claims_change`,
  :func:`is_canned_reply`
* ``file-chip.ts``      -> :func:`detect_file_chips`, :func:`file_chip_labels`
* ``citation-mark.ts``  -> :data:`RETRIEVED_SUFFIX`, :func:`citation_body`

The readers of a citation block (``citationNotes``, ``isRetrievedSummary``)
belong to the renderer and are not here. The patterns are the JS ones with
their JS meaning spelled out: ``\\s`` is :data:`JS_SPACE_CHARS`, ``\\w`` and
``\\b`` are ASCII (``re.ASCII``), and a multi-line ``^`` or ``$`` also ends
at ``\\r``, U+2028 and U+2029.
"""

from __future__ import annotations

import json
import re

from r4.companion.ui.view_ops_state import JS_SPACE_CHARS, js_one_line, js_trim

_S = f"[{JS_SPACE_CHARS}]"

# -- lib/tool-args.ts ---------------------------------------------------------


def parse_tool_args(raw: object) -> object:
    """The arguments of a call decoded: a JSON string parsed, anything else
    as it is; ``{}`` for a JS-falsy value (``None``, ``False``, ``0``,
    ``""``) and for broken JSON."""
    if not raw and not isinstance(raw, (list, dict)):
        return {}
    if not isinstance(raw, str):
        return raw
    try:
        return json.loads(raw)
    except ValueError:
        return {}


# -- lib/modified-files.ts ----------------------------------------------------

WRITE_FAMILY = frozenset({"file_write", "file_edit", "apply_patch"})
"""Tool names whose result bodies carry an embedded file diff."""

_DIFF_STARTS = ("---", "@@", "diff ")


def is_write_family_tool(name: str) -> bool:
    """Tools whose result tail is an embedded unified diff (name trimmed,
    lower case)."""
    return js_trim(name).lower() in WRITE_FAMILY


def embedded_diff_start(lines: list[str]) -> int:
    """Where the diff a write tool put after its summary line starts (the
    first ``---``, ``@@`` or ``diff `` line); -1 when the result has none."""
    for index, line in enumerate(lines):
        if line.startswith(_DIFF_STARTS):
            return index
    return -1


# -- lib/ghost-gate.ts --------------------------------------------------------

STATE_CHANGE_TOOLS = frozenset(
    {
        "shell_exec",
        "python_exec",
        "nodejs_exec",
        "file_write",
        "file_edit",
        "hpc_submit",
        "workflow_run",
        "workflow_trigger",
        "workflow_cancel",
        "workflow_upload",
        "workflow_approve_gate",
        "job_cancel",
        "job_retry",
        "rag_upload",
        "job_commit",
        "teamup_start",
        "teamup_run",
        "team_plan_run",
        "team_plan_cancel",
        "research_loop_start",
        "research_loop_stop",
        "research_loop_decide",
        "research_session_create",
        "knowledge_ingest",
        "knowledge_build_from_context",
        "knowledge_graph_decide",
        "project_ensure",
        "compile_code",
        "run_code",
        "test_code",
        "start_language_servers",
        "source_add",
        "source_use",
        "source_remove",
        "pool_up",
        "pool_down",
        "demo_prepare",
        "endpoint_upgrade",
        "hpc_use",
        "endpoint_provision",
        "endpoint_stop",
        "mcp_register_server",
        "mcp_unregister_server",
        "apply_patch",
        "worktree_exit",
    }
)
"""Tools whose run is evidence that something changed: the set of
``lib/ghost-gate.ts`` (``r4/tests/test_bridge_view_ops_parity_2026_12_25.py``
holds the two equal)."""

_CLAIM_VERBS = (
    "created|updated|implemented|fixed|applied|changed|modified|wrote|written|"
    "added|edited|deleted|removed|refactored|reorganized|replaced|installed|"
    "deployed|committed|patched|saved|renamed|moved|submitted"
)
_ADVERBS = f"(?:{_S}+(?:just|now|also|already|successfully|then|finally))*"
_LINE_START = r"(?:\A|(?<=[\n\r\u2028\u2029]))"
_LINE_END = r"(?=[\n\r\u2028\u2029]|\Z)"
_JS_I = re.IGNORECASE | re.ASCII

# "I've updated", "we just added", "has been applied", or a bare "Done."
# line. Negations ("I haven't changed") do not match.
_CLAIM_PATTERNS = (
    re.compile(rf"\b(?:i|we)(?:['\u2019]ve|{_S}+have)?{_ADVERBS}{_S}+(?:{_CLAIM_VERBS})\b", _JS_I),
    re.compile(rf"\b(?:has|have){_ADVERBS}{_S}+been{_S}+(?:{_CLAIM_VERBS})\b", _JS_I),
    re.compile(rf"{_LINE_START}{_S}*(?:all{_S}+)?done[.!]*{_S}*{_LINE_END}", _JS_I),
)


def is_state_change_tool(name: str) -> bool:
    """A tool whose run can change state."""
    return js_trim(name).lower() in STATE_CHANGE_TOOLS or is_write_family_tool(name)


def text_claims_change(value: str) -> bool:
    """Does the text claim, in the agent's own voice, that it changed something?"""
    return value != "" and any(pattern.search(value) for pattern in _CLAIM_PATTERNS)


def is_canned_reply(value: str) -> bool:
    """The canned refusal texts of the classic adapter are not an answer."""
    return value.startswith(("[Offline]", "[Chat unavailable]"))


# -- lib/file-chip.ts ---------------------------------------------------------

_FILE_TOKEN = re.compile(
    rf"""(\A|[{JS_SPACE_CHARS}@"'(\[{{])"""
    r"([\w~.\-/\\]+\.(?:png|jpe?g|gif|bmp|webp|svg|pdf))"
    rf"""(?=\Z|[{JS_SPACE_CHARS}"'()\]}}>,.;:?])""",
    _JS_I,
)
_EXTENSION = re.compile(r"\.([a-z0-9]+)\Z")
_KIND_BY_EXT = {
    "png": "Image",
    "jpg": "Image",
    "jpeg": "Image",
    "gif": "Image",
    "bmp": "Image",
    "webp": "Image",
    "svg": "SVG",
    "pdf": "PDF",
}


def _kind_of(path: str) -> str:
    found = _EXTENSION.search(path.lower())
    return _KIND_BY_EXT.get(found.group(1), "File") if found else "File"


def detect_file_chips(value: str) -> list[tuple[str, str]]:
    """The image and PDF paths a text names as ``(path, kind)``, each once,
    in order."""
    seen: dict[str, str] = {}
    for found in _FILE_TOKEN.finditer(value):
        path = found.group(2)
        seen.setdefault(path, _kind_of(path))
    return list(seen.items())


def file_chip_labels(value: str) -> list[str]:
    """``Image 1``, ``Image 2``, ``PDF 1``: one label per chip, numbered by kind."""
    counts: dict[str, int] = {}
    labels: list[str] = []
    for _path, kind in detect_file_chips(value):
        counts[kind] = counts.get(kind, 0) + 1
        labels.append(f"{kind} {counts[kind]}")
    return labels


# -- lib/citation-mark.ts -----------------------------------------------------

RETRIEVED_SUFFIX = " (retrieved, not cited)"
"""What a citation row's summary ends with when the answer did not cite it."""


def citation_body(preview: str, source_id: str, project_id: str) -> str:
    """The body of a citation block: the preview on one line, then
    ``source: <source_id>`` and ``project: <project_id>``; a part the wire
    did not give is left out."""
    handles = [
        f"source: {source_id}" if source_id else "",
        f"project: {project_id}" if project_id else "",
    ]
    return "\n".join(part for part in [js_one_line(preview), *handles] if part != "")
