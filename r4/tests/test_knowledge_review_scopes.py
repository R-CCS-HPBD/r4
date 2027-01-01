"""A person reviews the proposals of every work level; an agent does not.

UMRS hides a proposal of one work level from the others. The inbox lists all
of them with their level, and ``review=1`` opens one by its id.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from r4._cli.knowledge import KnowledgeCommand
from r4.actor import COMPANION_SHELL_ENV
from r4.cli import _build_parser
from r4.errors import APIError, R4Error
from r4.knowledge import KnowledgeClient

PROJECT = "example-project"
GRAPHS = [
    {"graph_id": "g-empty", "project_id": PROJECT},
    {"graph_id": "g-notes", "project_id": PROJECT},
]
CHUNK = "node/chunk-1"
LEVEL = "s-1/loop-7"
FINDING = "f-1"
STATEMENT = "Compound X raises yield by 12 percent"


class _Umrs:
    """The routes of a review; a tagged proposal needs ``review=1``."""

    _api_prefix = "/gw"

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.chunk = True
        self.finding: dict[str, Any] | None = None
        self.summary = STATEMENT
        self.text = "full\x1b[2J text\nline two"

    def get(self, url: str, **kwargs: Any) -> Any:
        params = kwargs.get("params") or {}
        self.calls.append((url, params))
        answers = {
            "/gw/knowledge/graphs": {"graphs": GRAPHS},
            "/gw/knowledge/graphs/g-notes/proposed": {"nodes": [self._row()], "edges": []},
            **(self._opened() if params.get("review") == 1 else {}),
        }
        if params.get("run_id") == "loop-7":
            row = self._row() | {"id": FINDING, "summary": self.summary}
            return {"nodes": [row], "edges": []}
        if url.endswith(("/proposals", "/proposed")):
            return answers.get(url, {"proposals": [], "nodes": [], "edges": []})
        if self.finding and url.endswith("/nodes/f-1"):
            return self.finding
        if url not in answers:
            raise APIError("API error: 404", status_code=404)
        return answers[url]

    def _row(self) -> dict[str, Any]:
        return {
            "kind": "node",
            "id": CHUNK,
            "summary": "a finding",
            "origin": "loop",
            "run_id": "loop-7",
            "scope_path": LEVEL,
        }

    def _opened(self) -> dict[str, Any]:
        node = {"id": CHUNK, "label": "a finding", "tier": "proposed", "scope_path": LEVEL}
        page = {"graph_id": "g-notes", "node": node, "edges": {}, "evidence": ["page 3"]}
        passage = {"/gw/rag/passages/node%2Fchunk-1": {"text": self.text}}
        return {
            "/gw/knowledge/graphs/g-notes/nodes/node%2Fchunk-1": page,
            **(passage if self.chunk else {}),
        }

    def add_finding(self, **changes: Any) -> None:
        """A loop finding as UMRS returns it: its text is in no node field."""
        node = {"id": FINDING, "label": f"finding:{FINDING}", "node_type": "concept"}
        node |= {"tier": "proposed", "scope_path": LEVEL, "attrs": {}, "attrs_more": 0}
        loop = {"id": "loop:loop-7", "label": "loop:loop-7", "edge_id": "e-1"}
        page = {
            "graph_id": "g-notes",
            "node": node | changes.pop("node", {}),
            "edges": {"produced_by": {"outgoing": [loop], "outgoing_total": 1}},
            "evidence": [],
            "evidence_total": 0,
            "truncated": False,
        }
        self.finding = page | changes

    def reviewed(self) -> list[tuple[str, dict[str, Any]]]:
        return [call for call in self.calls if "review" in call[1]]


@pytest.fixture
def umrs(monkeypatch: pytest.MonkeyPatch) -> _Umrs:
    server = _Umrs()
    knowledge = KnowledgeClient(server)  # type: ignore[arg-type]
    monkeypatch.setattr("r4.client.Client", lambda: SimpleNamespace(knowledge=knowledge))
    return server


def _review(*argv: str) -> int:
    args = _build_parser().parse_args(["knowledge", "review", *argv, "-p", PROJECT])
    return KnowledgeCommand().handle(args)


@pytest.mark.parametrize("argv", [(), ("--rows",)], ids=["by-run", "rows"])
def test_the_inbox_names_the_work_level(umrs, capsys, argv) -> None:
    assert _review(*argv) == 0
    assert f"scope={LEVEL}  a finding" in capsys.readouterr().out


def test_show_opens_a_proposal_of_another_level(umrs, capsys) -> None:
    assert _review("show", CHUNK) == 0
    shown = capsys.readouterr().out
    assert f"scope: {LEVEL}" in shown
    assert "status: proposed" in shown
    assert "text: full[2J text\nline two" in shown
    assert "page 3" in shown
    assert umrs.reviewed()[-1][1] == {"review": 1, "project_id": PROJECT}


def test_show_opens_a_node_that_has_no_text(umrs, capsys) -> None:
    umrs.chunk = False
    assert _review("show", CHUNK, "--json") == 0
    page = json.loads(capsys.readouterr().out)
    assert page["passage"] is None
    assert page["node"]["scope_path"] == LEVEL


def test_show_of_an_unknown_id_says_so(umrs, capsys) -> None:
    assert _review("show", "gone") == 1
    assert "No node gone you may review" in capsys.readouterr().err


def test_the_assistants_shell_cannot_open_for_review(umrs, monkeypatch, capsys) -> None:
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    assert _review("show", CHUNK) == 2
    assert umrs.calls == []


def test_an_agents_call_never_asks_for_review(umrs) -> None:
    knowledge = KnowledgeClient(umrs)  # type: ignore[arg-type]
    with knowledge.agent_scope(), pytest.raises(R4Error, match="Only a person"):
        knowledge.review_node("g-notes", CHUNK)
    assert umrs.calls == []


# ── what `show` prints ──────────────────────────────────────────────────────


def _shown(capsys: pytest.CaptureFixture[str], node: str = FINDING) -> str:
    assert _review("show", node) == 0
    return capsys.readouterr().out


def test_show_prints_what_a_loop_finding_states(umrs, capsys) -> None:
    """The text comes from the inbox row, found by the finding's loop."""
    umrs.add_finding()
    shown = _shown(capsys)
    assert f"text: {STATEMENT}\n" in shown
    assert "Note:" not in shown
    assert umrs.calls[-1][1] == {"limit": 1000, "run_id": "loop-7"}


def test_show_prints_the_whole_statement_the_server_sends(umrs, capsys) -> None:
    umrs.add_finding(statement=STATEMENT + " and more" * 40)
    assert f"text: {STATEMENT + ' and more' * 40}\n" in _shown(capsys)
    assert not any(url.endswith("/proposed") for url, _ in umrs.calls)


def test_show_says_that_a_statement_is_cut(umrs, capsys) -> None:
    umrs.add_finding()
    umrs.summary = "x" * 200
    assert "text (the first 200 characters; there may be more): xxx" in _shown(capsys)


def test_show_says_when_it_found_no_text(umrs, capsys) -> None:
    umrs.add_finding(edges={})
    assert "no text of this node was found" in _shown(capsys)


def test_show_says_that_a_passage_is_cut(umrs, capsys) -> None:
    umrs.text = "x" * 4000
    assert "text (the first 4000 characters; there may be more): xxx" in _shown(capsys, CHUNK)


def test_show_counts_what_the_server_left_out(umrs, capsys) -> None:
    links = {"cites": {"incoming": [{"id": "n-1"}], "incoming_total": 7}}
    node = {"attrs": {"a": 1}, "attrs_more": 4}
    umrs.add_finding(node=node, edges=links, evidence=["p1", "p2", "p3"], evidence_total=9)
    shown = _shown(capsys)
    assert "attributes (1 of 5 shown):" in shown
    assert "evidence (3 of 9 shown):" in shown
    assert "links (1 of 7 shown):" in shown


def test_show_says_that_the_page_is_not_complete(umrs, capsys) -> None:
    umrs.add_finding(evidence_total=2, truncated=True)
    shown = _shown(capsys)
    assert "evidence (0 of 2 shown): none" in shown
    assert "this page is not complete" in shown


def test_show_prints_japanese_evidence_as_text(umrs, capsys) -> None:
    umrs.add_finding(evidence=["根拠 0\x9b2J"], evidence_total=1)
    assert '"根拠 02J"' in _shown(capsys)
