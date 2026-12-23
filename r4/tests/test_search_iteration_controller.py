"""Offline behavior pins for IterationController completeness decisions."""

import runpy
from pathlib import Path

import pytest

from r4.search.iteration import (
    Gap,
    IterationConfig,
    IterationController,
    IterationDecision,
    IterationReason,
)

QUESTION = "What remains unknown?"
ANSWER = "A partial answer."
SOURCES = [{"title": "stub source"}]


def _important_gap() -> Gap:
    return Gap(
        description="Missing supporting detail",
        importance=0.8,
        suggested_query="Find supporting detail",
    )


def _assert_helper_order(calls):
    assert [call[0] for call in calls] == ["gaps", "conflicts", "confidence"]


@pytest.fixture
def stub_assessment(monkeypatch):
    """Replace model-dependent assessment helpers and record their call order."""

    def install(controller, *, gaps=(), conflicts=0, confidence=0.9):
        calls = []

        async def detect_gaps(question, answer, sub_questions):
            calls.append(("gaps", question, answer, sub_questions))
            return list(gaps)

        def detect_conflicts(sources):
            calls.append(("conflicts", sources))
            return conflicts

        def estimate_confidence(answer, sources):
            calls.append(("confidence", answer, sources))
            return confidence

        monkeypatch.setattr(controller, "_detect_gaps", detect_gaps)
        monkeypatch.setattr(controller, "_detect_conflicts", detect_conflicts)
        monkeypatch.setattr(controller, "_estimate_confidence", estimate_confidence)
        return calls

    return install


@pytest.mark.asyncio
async def test_iteration_limit_short_circuits_before_detection(stub_assessment):
    controller = IterationController(IterationConfig(max_iterations=2))
    controller.state.iteration_number = 1
    controller.state.confidence_history.append(0.4)
    controller.state.no_improvement_count = 2
    calls = stub_assessment(controller, gaps=[_important_gap()], conflicts=3, confidence=0.1)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=False,
        confidence=0.1,
        reason=None,
        gaps=[],
        explanation="Maximum iterations reached",
    )
    assert controller.state.iteration_number == 2
    assert controller.state.confidence_history == [0.4]
    assert controller.state.no_improvement_count == 2
    assert [call[0] for call in calls] == ["confidence"]


@pytest.mark.asyncio
async def test_diminishing_returns_stop_after_confidence_update(stub_assessment):
    controller = IterationController(IterationConfig(diminishing_returns_limit=2))
    controller.state.confidence_history.extend([0.5, 0.56])
    controller.state.no_improvement_count = 1
    calls = stub_assessment(controller, gaps=[_important_gap()], conflicts=3, confidence=0.56)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=False,
        confidence=0.56,
        reason=None,
        gaps=[],
        explanation="Diminishing returns - no significant improvement",
    )
    assert controller.state.iteration_number == 1
    assert controller.state.confidence_history == [0.5, 0.56, 0.56]
    assert controller.state.no_improvement_count == 2
    _assert_helper_order(calls)


@pytest.mark.asyncio
async def test_confidence_improvement_resets_no_improvement_count(stub_assessment):
    controller = IterationController()
    controller.state.confidence_history.extend([0.5, 0.55])
    controller.state.no_improvement_count = 2
    calls = stub_assessment(controller, confidence=0.71)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=False,
        confidence=0.71,
        reason=None,
        gaps=[],
        explanation="Answer is complete and confident",
    )
    assert controller.state.confidence_history == [0.5, 0.55, 0.71]
    assert controller.state.no_improvement_count == 0
    _assert_helper_order(calls)


@pytest.mark.asyncio
async def test_important_gaps_take_precedence_over_confidence_and_conflicts(
    stub_assessment,
):
    controller = IterationController()
    gaps = [_important_gap()]
    calls = stub_assessment(controller, gaps=gaps, conflicts=2, confidence=0.2)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=True,
        confidence=0.2,
        reason=IterationReason.GAP_DETECTED,
        gaps=gaps,
        explanation="Found 1 important knowledge gaps",
    )
    assert controller.state.iteration_number == 1
    assert controller.state.confidence_history == [0.2]
    _assert_helper_order(calls)


@pytest.mark.asyncio
async def test_low_confidence_takes_precedence_over_conflicts(stub_assessment):
    controller = IterationController()
    calls = stub_assessment(controller, conflicts=2, confidence=0.2)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=True,
        confidence=0.2,
        reason=IterationReason.LOW_CONFIDENCE,
        gaps=[],
        explanation="Confidence 0.20 below threshold 0.7",
    )
    assert controller.state.confidence_history == [0.2]
    _assert_helper_order(calls)


@pytest.mark.asyncio
async def test_conflicts_trigger_iteration_when_confidence_is_sufficient(stub_assessment):
    controller = IterationController()
    calls = stub_assessment(controller, conflicts=2, confidence=0.8)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=True,
        confidence=0.8,
        reason=IterationReason.CONFLICTING_INFO,
        gaps=[],
        explanation="Found 2 conflicting sources",
    )
    assert controller.state.confidence_history == [0.8]
    _assert_helper_order(calls)


@pytest.mark.asyncio
async def test_complete_answer_stops_normally(stub_assessment):
    controller = IterationController()
    calls = stub_assessment(controller, confidence=0.9)

    decision = await controller.assess_completeness(QUESTION, ANSWER, SOURCES)

    assert decision == IterationDecision(
        should_iterate=False,
        confidence=0.9,
        reason=None,
        gaps=[],
        explanation="Answer is complete and confident",
    )
    assert controller.state.iteration_number == 1
    assert controller.state.confidence_history == [0.9]
    assert controller.state.no_improvement_count == 0
    _assert_helper_order(calls)


def test_assess_completeness_and_decision_helper_meet_complexity_limit():
    repo_root = Path(__file__).resolve().parents[2]
    # The SDK suite runs from r4/, where the repository-level tools directory
    # is not importable. Load the canonical auditor without splicing sys.path.
    audit_file = runpy.run_path(str(repo_root / "tools/complexity_audit.py"))["audit_file"]
    findings, error = audit_file(repo_root / "r4/src/r4/search/iteration.py", repo_root, 9, 13)
    assert error is None
    complexities = {finding.function: finding.complexity for finding in findings}

    assert complexities["IterationController.assess_completeness"] <= 9
    assert complexities["IterationController._decide_next_iteration"] <= 9
