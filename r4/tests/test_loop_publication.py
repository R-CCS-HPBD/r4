"""D-32 / D-45: a plan-run loop's ``publish`` builds a Publication, and the
loop's stop / ask rules hold on the local runtime.

Three groups:

- the pure pieces (``round_evidence.claim_evidence``,
  ``round_claims.round_claims``, ``round_publication.build_round_publication``):
  tests named ``test_evidence_*``, ``test_claims_*``, ``test_publication_*``;
- the loop on ``LocalRuntime`` with the real ``PlanIterationExecutor``
  (scripted agent turns, ``test_loop_plan_executor``'s world): a published
  round stores a Publication whose claim links to evidence; a pick with zero
  evidence does not publish (``test_loop_*``);
- stop / ask correctness on the same runtime: the plan run is a ``cost``
  action asked before it runs, a human's no runs nothing, and a spent wall
  clock (at the boundary, or while a human decided) runs no plan
  (``test_stop_*`` / ``test_ask_*``).
"""

from __future__ import annotations

import math
import time
from datetime import datetime
from typing import Any, Dict

import pytest
from test_loop_plan_executor import (
    DESIGN,
    UNDECIDED,
    _pending,
    _start,
    _summary,
    _terminal,
    make_world,
)

from r4.research_loop.publish import NO_EVIDENCE_REASON
from r4.research_loop.round_claims import MAX_CLAIM_TEXT, evidence_linked, round_claims
from r4.research_loop.round_evidence import EVIDENCE_REVIEW_SCORE, claim_evidence
from r4.research_loop.round_publication import build_round_publication
from r4.runtime import plan_executor as pe


@pytest.fixture
def world(monkeypatch, tmp_path):
    """``test_loop_plan_executor``'s world: scripted turns, the real gate lane."""
    return make_world(monkeypatch, tmp_path)


PICK = {
    "status": "picked",
    "winner_index": 1,
    "winner": dict(DESIGN),
    "ranking": [{"index": 1, "score": 8.5}, {"index": 0, "score": 3}],
}
DOC = {"run_id": "run-7", "result_path": "/runs/run-7/result.json"}


def _item(score: float = 8.5, design: int = 1, run_id: str = "run-7") -> Dict[str, Any]:
    return {
        "kind": EVIDENCE_REVIEW_SCORE,
        "ref": f"team_run:{run_id}#review/design-{design}",
        "run_id": run_id,
        "design": design,
        "score": score,
        "result_path": "/runs/run-7/result.json",
    }


# ── s-d32-01: the evidence of a pick ────────────────────────────────────────


def test_evidence_of_a_scored_pick_is_its_judgement_linked_to_the_run():
    assert claim_evidence(DOC, PICK) == [_item()]


def test_evidence_score_is_a_float_and_result_path_may_be_empty():
    review = {"winner_index": 0, "ranking": [{"index": 0, "score": 9}]}
    (item,) = claim_evidence({"run_id": " r1 "}, review)
    assert item == {
        "kind": "review_score",
        "ref": "team_run:r1#review/design-0",
        "run_id": "r1",
        "design": 0,
        "score": 9.0,
        "result_path": "",
    }
    assert isinstance(item["score"], float)


@pytest.mark.parametrize("doc", [{}, {"run_id": ""}, {"run_id": "   "}, {"run_id": None}])
def test_evidence_needs_a_recorded_run(doc):
    assert claim_evidence(doc, PICK) == []


@pytest.mark.parametrize("index", [None, True, "1", 1.0])
def test_evidence_needs_an_integer_winner_index(index):
    assert claim_evidence(DOC, {**PICK, "winner_index": index}) == []


@pytest.mark.parametrize(
    "ranking",
    [
        [],
        None,
        ["not a mapping", {"index": 0, "score": 9}],
        [{"index": True, "score": 9}],  # bool is not the winner index 1
        [{"index": "1", "score": 9}],
        [{"index": 1, "score": True}],
        [{"index": 1, "score": "9"}],
        [{"index": 1, "score": None}],
        [{"index": 1, "score": math.nan}],
        [{"index": 1, "score": math.inf}],
        [{"index": 1}],
    ],
)
def test_evidence_skips_what_is_not_a_scored_judgement_of_the_winner(ranking):
    assert claim_evidence(DOC, {**PICK, "ranking": ranking}) == []


def test_evidence_keeps_every_scored_entry_of_the_winner_in_order():
    ranking = [{"index": 1, "score": 7}, {"index": 0, "score": 9}, {"index": 1, "score": 6.5}]
    out = claim_evidence(DOC, {**PICK, "ranking": ranking})
    assert [i["score"] for i in out] == [7.0, 6.5]


@pytest.mark.parametrize(("doc", "review"), [(None, PICK), (DOC, None), ("x", PICK), (DOC, [1])])
def test_evidence_of_non_mappings_is_empty(doc, review):
    assert claim_evidence(doc, review) == []


def test_evidence_never_mutates_its_inputs():
    doc, review = dict(DOC), {**PICK, "ranking": [dict(r) for r in PICK["ranking"]]}
    claim_evidence(doc, review)
    assert doc == DOC and review == PICK


# ── s-d32-03: the round's claim ─────────────────────────────────────────────


def test_claims_one_claim_carries_the_winner_and_its_evidence():
    evidence = [_item()]
    assert round_claims(loop_id="L", iteration=2, winner=DESIGN, evidence=evidence) == [
        {
            "id": "claim-L-it2-1",
            "statement": DESIGN["hypothesis"],
            "refuting_outcome": DESIGN["refuting_outcome"],
            "evidence": [_item()],
            "untrusted": True,
        }
    ]


def test_claims_copy_the_evidence():
    evidence = [_item()]
    (claim,) = round_claims(loop_id="L", iteration=1, winner=DESIGN, evidence=evidence)
    claim["evidence"][0]["score"] = 0.0
    assert evidence == [_item()] and claim["evidence"] is not evidence


@pytest.mark.parametrize(
    ("winner", "evidence"),
    [
        (DESIGN, []),
        ({"hypothesis": ""}, [_item()]),
        ({"hypothesis": "   "}, [_item()]),
        ({"protocol": "p"}, [_item()]),
        (None, [_item()]),
        ("a hypothesis", [_item()]),
    ],
)
def test_claims_none_without_a_statement_or_evidence(winner, evidence):
    assert round_claims(loop_id="L", iteration=1, winner=winner, evidence=evidence) == []


def test_claims_strip_and_cut_the_agent_text():
    winner = {"hypothesis": "  " + "h" * 3000 + "  ", "refuting_outcome": " " + "o" * 2500}
    (claim,) = round_claims(loop_id="L", iteration=1, winner=winner, evidence=[_item()])
    assert claim["statement"] == "h" * MAX_CLAIM_TEXT
    assert claim["refuting_outcome"] == "o" * MAX_CLAIM_TEXT
    (bare,) = round_claims(loop_id="L", iteration=1, winner={"hypothesis": "h"}, evidence=[_item()])
    assert bare["refuting_outcome"] == ""


def test_claims_evidence_linked_needs_one_claim_with_evidence():
    assert evidence_linked([{"evidence": [_item()]}]) is True
    assert evidence_linked([{"evidence": []}, {}]) is False
    assert evidence_linked([]) is False


# ── s-d32-02: the Publication record ────────────────────────────────────────


def _claim(cid: str = "claim-L-it2-1", evidence: Any = None) -> Dict[str, Any]:
    return {
        "id": cid,
        "statement": DESIGN["hypothesis"],
        "refuting_outcome": DESIGN["refuting_outcome"],
        "evidence": [_item()] if evidence is None else evidence,
        "untrusted": True,
    }


def _build(**overrides: Any) -> Dict[str, Any]:
    kwargs: Dict[str, Any] = {
        "loop_id": "L",
        "project_id": "proj",
        "iteration": 2,
        "goal": "  capture CO2 with MOF-5 ",
        "run_id": "run-7",
        "claims": [_claim()],
        "finding": {"status": "proposed", "graph_id": "g", "proposal_id": "prop-1"},
    }
    kwargs.update(overrides)
    return build_round_publication(**kwargs)


def test_publication_record_fields():
    pub = _build()
    stamps = (pub.pop("created_at"), pub.pop("updated_at"))
    provenance = pub.pop("provenance")
    assert pub == {
        "id": "pub-L-it2",
        "project_id": "proj",
        "title": "capture CO2 with MOF-5",
        "status": "draft",
        "abstract": (
            "Research loop L, iteration 2: the reviewers picked a design for the goal "
            "'capture CO2 with MOF-5'. Automated draft; every claim links to its "
            "evidence; a person reviews it."
        ),
        "authors": [],
        "experiment_ids": ["team_run:run-7"],
        "dataset_ids": [],
        "hypothesis_ids": ["claim-L-it2-1"],
        "catalog_ids": [],
        "content_uri": "",
        "doi": None,
        "claims": [_claim()],
        "loop_id": "L",
        "iteration": 2,
        "untrusted": True,
    }
    assert stamps[0] == stamps[1] and datetime.fromisoformat(stamps[0]).tzinfo is not None
    assert provenance == {
        "nodes": [
            {
                "primitive_id": "team_run:run-7",
                "primitive_kind": "experiment",
                "relation": "derived_from",
                "label": "team plan run",
            },
            {
                "primitive_id": "claim-L-it2-1",
                "primitive_kind": "hypothesis",
                "relation": "cites",
                "label": "claim",
            },
            {
                "primitive_id": "knowledge_proposal:prop-1",
                "primitive_kind": "knowledge",
                "relation": "proposed_in",
                "label": "pending knowledge proposal",
            },
        ]
    }


@pytest.mark.parametrize("finding", [{"status": "not_proposed", "reason": "x"}, {}])
def test_publication_without_a_proposal_links_none(finding):
    nodes = _build(finding=finding)["provenance"]["nodes"]
    assert [n["primitive_kind"] for n in nodes] == ["experiment", "hypothesis"]


def test_publication_lists_every_claim():
    pub = _build(claims=[_claim("c1"), _claim("c2")])
    assert pub["hypothesis_ids"] == ["c1", "c2"]
    assert [n["primitive_id"] for n in pub["provenance"]["nodes"]][1:3] == ["c1", "c2"]


@pytest.mark.parametrize(("goal", "title"), [("g" * 80, "g" * 80), ("g" * 81, "g" * 77 + "...")])
def test_publication_title_is_the_goal_cut_to_80(goal, title):
    assert _build(goal=goal)["title"] == title


@pytest.mark.parametrize("claims", [[], [_claim(evidence=[])], [_claim(), _claim(evidence=[])]])
def test_publication_refuses_a_claim_without_evidence(claims):
    with pytest.raises(ValueError, match="no evidence-linked claim"):
        _build(claims=claims)


@pytest.mark.parametrize("claims", [[{"id": "c1"}], [_claim(), "not a claim"]])
def test_publication_refuses_a_malformed_claim_with_the_named_error(claims):
    # A claim missing its evidence key, or not a Mapping, is the same refusal,
    # never a KeyError / TypeError out of the publish branch.
    with pytest.raises(ValueError, match="no evidence-linked claim"):
        _build(claims=claims)


def test_publication_copies_the_claims():
    claims = [_claim()]
    pub = _build(claims=claims)
    pub["claims"][0]["evidence"][0]["score"] = 0.0
    pub["claims"][0]["statement"] = "changed"
    assert claims == [_claim()]


# ── the loop on LocalRuntime: publish builds a Publication ──────────────────


def test_loop_a_published_round_stores_a_publication_with_evidence(world):
    state, _executor = _start(world, mode="auto")
    final = _terminal(world, state.loop_id)
    summary = _summary(world, state.loop_id)
    pub = summary["publication"]
    run_id = summary["plan"]["run_id"]
    (claim,) = pub["claims"]
    (evidence,) = claim["evidence"]
    assert {
        "status": (final.status, final.metadata["state_reason"]),
        "record": (pub["status"], pub["project_id"], pub["experiment_ids"]),
        "claim": claim["statement"],
        "evidence": (evidence["ref"], evidence["score"]),
        "linked": [n["primitive_id"] for n in pub["provenance"]["nodes"]][-1],
    } == {
        "status": ("completed", "published:the reviewers picked a design"),
        "record": ("draft", "proj", [f"team_run:{run_id}"]),
        "claim": DESIGN["hypothesis"],
        "evidence": (f"team_run:{run_id}#review/design-0", 9.0),
        "linked": "knowledge_proposal:prop-1",
    }


def _zero_evidence_drive(monkeypatch) -> None:
    """The round's run reports a pick no scored judgement backs."""

    async def _drive(self, spec, ctx):
        review = {"status": "picked", "winner": dict(DESIGN), "winner_index": 0, "ranking": []}
        return {
            "status": "success",
            "run_id": f"run-{ctx.iteration_number}",
            "output": {"decision": review},
        }

    monkeypatch.setattr(pe.PlanIterationExecutor, "_drive", _drive)


def test_loop_a_pick_with_zero_evidence_does_not_publish(world, monkeypatch):
    _zero_evidence_drive(monkeypatch)
    state, _executor = _start(world, mode="auto", max_iterations=2)
    final = _terminal(world, state.loop_id)
    first = _summary(world, state.loop_id, 1)
    assert {
        "status": (final.status, final.current_iteration),
        "reason": final.metadata.get("state_reason"),
        "decision": first["loop_decision"],
        "staged": sorted({"publication", "finding", "catalog_candidate"} & set(first)),
        "proposals": world["client"].knowledge.proposals,
    } == {
        "status": ("completed", 2),
        "reason": None,
        "decision": {"decision": "continue", "reason": NO_EVIDENCE_REASON},
        "staged": [],
        "proposals": [],
    }


def _padded_run_id_drive(monkeypatch) -> None:
    """The round's run reports a scored pick under a run id with padding."""

    async def _drive(self, spec, ctx):
        return {"status": "success", "run_id": " run-9 ", "output": {"decision": PICK}}

    monkeypatch.setattr(pe.PlanIterationExecutor, "_drive", _drive)


def test_loop_publication_links_the_same_run_as_its_evidence(world, monkeypatch):
    """Fail-before: the Publication took the raw run id while its claims'
    evidence took the stripped one, so the two named different runs."""
    _padded_run_id_drive(monkeypatch)
    state, _executor = _start(world, mode="auto", max_iterations=1)
    _terminal(world, state.loop_id)
    pub = _summary(world, state.loop_id)["publication"]
    (evidence,) = pub["claims"][0]["evidence"]
    assert (pub["experiment_ids"], pub["provenance"]["nodes"][0]["primitive_id"]) == (
        [f"team_run:{evidence['run_id']}"],
        "team_run:run-9",
    )


# ── stop / ask correctness on LocalRuntime (the real plan executor) ─────────


def test_ask_the_plan_run_is_a_cost_action_asked_before_it_runs(world):
    from r4.runtime.local_policy import ACTION_CLASSES

    world["script"] = UNDECIDED
    state, _executor = _start(world, mode="ask", max_iterations=1)
    approval = _pending(world, state.loop_id, "plan_run")
    time.sleep(0.1)
    assert ACTION_CLASSES[approval["action"]["kind"]] == frozenset({"cost"})
    assert world["brokers"] == []  # nothing was submitted before the answer
    world["runtime"].decide_approval(approval["id"], "once")
    assert _terminal(world, state.loop_id).status == "completed"
    assert len(world["brokers"]) == 1


def test_ask_a_human_no_runs_no_plan_and_publishes_nothing(world):
    state, _executor = _start(world, mode="ask", max_iterations=2)
    world["runtime"].decide_approval(_pending(world, state.loop_id, "plan_run")["id"], "no")
    final = _terminal(world, state.loop_id)
    (row,) = world["runtime"].list_iterations(state.loop_id)
    assert (final.status, final.metadata["state_reason"]) == (
        "stopped",
        "approval_rejected:plan_run",
    )
    assert (row.status, world["brokers"], world["client"].knowledge.proposals) == (
        "rejected",
        [],
        [],
    )
    assert "publication" not in row.summary


@pytest.mark.parametrize(("triggers", "asks"), [(("cost",), True), (("physical_action",), False)])
def test_ask_a_profile_asks_at_the_plan_run_only_when_it_names_cost(world, triggers, asks):
    world["script"] = UNDECIDED
    executor = pe.PlanIterationExecutor(world["client"], "proj", args={"judges": 2})
    from r4.runtime import LoopSpec

    spec = LoopSpec(
        project_id="proj",
        research_goal="g",
        max_iterations=1,
        iteration_plan="research-round",
        mode="profile",
        pause_triggers=triggers,
    )
    state = world["runtime"].start_loop(spec, executor=executor)
    if asks:
        _pending(world, state.loop_id, "plan_run")
        assert world["brokers"] == []
        world["runtime"].stop_loop(state.loop_id)
        return
    assert _terminal(world, state.loop_id).status == "completed"
    assert len(world["brokers"]) == 1


def test_stop_a_spent_wall_clock_runs_no_plan(world):
    state, _executor = _start(world, mode="auto", max_iterations=3, hours=1e-9)
    final = _terminal(world, state.loop_id)
    assert (final.status, final.metadata["state_reason"]) == (
        "stopped",
        "budget_exhausted:wall_clock",
    )
    assert world["brokers"] == [] and world["runtime"].list_iterations(state.loop_id) == []


def test_stop_the_clock_runs_while_a_human_decides(world):
    """Fail-before: the iteration got the wall clock read before the ask, so
    a plan ran after the loop's cap was spent waiting on the human."""
    world["script"] = UNDECIDED
    state, _executor = _start(world, mode="ask", max_iterations=1, hours=2.0 / 3600)
    approval = _pending(world, state.loop_id, "plan_run")
    time.sleep(2.3)  # the loop's 2 s cap is spent while the question waits
    world["runtime"].decide_approval(approval["id"], "once")
    final = _terminal(world, state.loop_id)
    assert (final.status, final.metadata["state_reason"]) == (
        "stopped",
        "budget_exhausted:wall_clock",
    )
    assert world["brokers"] == []
