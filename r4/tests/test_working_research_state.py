"""Tests for serialising and restoring working research state."""

from datetime import datetime, timedelta, timezone

from r4.agent.belief_state import BeliefState
from r4.agent.working_research_state import (
    ResearchProgram,
    ResearchQuestion,
    WorkingResearchState,
)


def _state_with_evidence() -> WorkingResearchState:
    state = WorkingResearchState(
        program=ResearchProgram(
            id="program-1",
            name="Materials discovery",
            goals=["Find a stable candidate"],
            questions=["question-1", "question-2"],
            status="active",
        ),
        last_synced_at=datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone(timedelta(hours=2))),
    )
    state.add_question(
        ResearchQuestion(
            id="question-1",
            statement="Which candidate is stable?",
            program_id="program-1",
            status="investigating",
        )
    )
    state.add_question(
        ResearchQuestion(
            id="question-2",
            statement="Can the result be reproduced?",
            program_id="program-1",
        )
    )
    state.add_hypothesis("hypothesis-1", confidence=0.25)
    state.add_hypothesis("hypothesis-2", confidence=0.75)
    state.record_experiment("experiment-1", 0.5, gpu_hours=2.5, cost=10.0)
    state.record_experiment("experiment-2", 0.75, gpu_hours=1.5, cost=5.0)
    state.budget.total_gpu_hours = 20.0
    state.budget.total_iterations = 8
    state.budget.used_iterations = 3
    state.budget.total_cost = 100.0
    state.portfolio.abandoned_question_ids.append("question-old")
    state.portfolio.answered_question_ids.append("question-answered")
    return state


def test_round_trip_restores_research_evidence():
    """Restoring a state preserves its evidence and derived research metrics."""
    state = _state_with_evidence()
    serialized = state.to_dict()

    restored = WorkingResearchState.from_dict(serialized)

    assert restored.to_dict() == serialized


def test_round_trip_restores_nested_dataclasses_and_beliefs():
    """The inverse reconstructs the existing state dataclasses and beliefs."""
    state = _state_with_evidence()

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert restored.program is not None
    assert restored.program.id == state.program.id
    assert restored.program.name == state.program.name
    assert restored.program.goals == state.program.goals
    assert restored.program.questions == state.program.questions
    assert restored.program.status == state.program.status
    assert restored.budget == state.budget
    assert restored.portfolio == state.portfolio


def test_round_trip_restores_beliefs():
    """Belief reconstruction retains confidence and evidence counts."""
    state = _state_with_evidence()

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert isinstance(restored.beliefs, BeliefState)
    assert restored.beliefs.hypotheses == state.beliefs.hypotheses


def test_round_trip_restores_reward_evidence():
    """Every serialized experiment id and reward is restored."""
    state = _state_with_evidence()

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert [(entry.experiment_id, entry.reward) for entry in restored.reward_history] == [
        ("experiment-1", 0.5),
        ("experiment-2", 0.75),
    ]


def test_round_trip_restores_question_fields():
    """Question identity and status survive the existing serialization schema."""
    state = _state_with_evidence()

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert set(restored.questions) == set(state.questions)
    assert restored.questions["question-1"].statement == "Which candidate is stable?"
    assert restored.questions["question-1"].program_id == "program-1"
    assert restored.questions["question-1"].status == "investigating"
    assert restored.questions["question-2"].statement == "Can the result be reproduced?"
    assert restored.questions["question-2"].status == "open"


def test_program_created_at_round_trips_through_working_state():
    """A program creation timestamp retains its instant and UTC offset."""
    created_at = datetime(
        2026,
        1,
        2,
        3,
        4,
        5,
        tzinfo=timezone(timedelta(hours=5, minutes=30)),
    )
    state = WorkingResearchState(
        program=ResearchProgram(
            id="program-1",
            name="Materials discovery",
            created_at=created_at,
        )
    )

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert restored.program is not None
    assert restored.program.created_at == created_at
    assert restored.program.created_at.utcoffset() == created_at.utcoffset()


def test_from_dict_defaults_missing_program_created_at():
    """A program without a serialized creation time uses the dataclass default."""
    before = datetime.now(timezone.utc)

    restored = WorkingResearchState.from_dict(
        {"program": {"id": "program-1", "name": "Materials discovery"}}
    )

    after = datetime.now(timezone.utc)
    assert restored.program is not None
    assert before <= restored.program.created_at <= after
    assert restored.program.created_at.utcoffset() == timedelta(0)


def test_round_trip_restores_timezone_aware_sync_time():
    """An ISO sync timestamp retains its instant and UTC offset."""
    state = _state_with_evidence()

    restored = WorkingResearchState.from_dict(state.to_dict())

    assert restored.last_synced_at == state.last_synced_at
    assert restored.last_synced_at is not None
    assert restored.last_synced_at.tzinfo is not None
    assert restored.last_synced_at.utcoffset() == timedelta(hours=2)


def test_from_dict_uses_empty_defaults_for_minimal_state():
    """Missing optional collections do not create research evidence."""
    restored = WorkingResearchState.from_dict({})

    assert restored.program is None
    assert restored.reward_history == []
    assert restored.questions == {}
    assert restored.beliefs.hypotheses == {}
    assert restored.adr == 0.0
    assert restored.last_synced_at is None
    assert restored.to_dict()["last_synced_at"] is None


def test_from_dict_treats_null_sections_as_empty():
    """Explicit null optional sections restore like omitted sections."""
    restored = WorkingResearchState.from_dict(
        {
            "program": None,
            "questions": None,
            "beliefs": None,
            "reward_history": None,
            "budget": None,
            "portfolio": None,
            "last_synced_at": None,
        }
    )
    empty = WorkingResearchState.from_dict({})

    assert restored == empty
    assert restored.questions == {}
    assert restored.reward_history == []
