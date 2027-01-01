"""Tests for research-loop experiment and evidence bridges."""

from __future__ import annotations

import pytest

from r4.errors import R4Error
from r4.research_loop.bridges import EvidenceBridge, ExperimentBridge
from r4.research_loop.state import ExperimentRecord, HypothesisRecord


def _records() -> tuple[ExperimentRecord, HypothesisRecord]:
    experiment = ExperimentRecord(id="EXP-001", hypothesis_id="HYP-001")
    hypothesis = HypothesisRecord(id="HYP-001", statement="The treatment changes the outcome")
    return experiment, hypothesis


def test_results_to_evidence_uses_result_outcome_and_statistics() -> None:
    experiment, hypothesis = _records()
    results = {
        "supports_hypothesis": False,
        "evidence_strength": 0.82,
        "summary": "The measured effect was opposite to the prediction.",
        "statistical_test": "paired t-test",
        "p_value": 0.03,
        "effect_size": 0.42,
        "sample_size": 24,
    }

    evidence = EvidenceBridge.results_to_evidence(experiment, hypothesis, results)

    assert (
        evidence.id,
        evidence.experiment_id,
        evidence.hypothesis_id,
        evidence.supports,
        evidence.strength,
        evidence.summary,
        evidence.source_artifact,
        evidence.statistical_test,
        evidence.p_value,
        evidence.effect_size,
        evidence.sample_size,
    ) == (
        "",
        experiment.id,
        hypothesis.id,
        False,
        0.82,
        results["summary"],
        None,
        "paired t-test",
        0.03,
        0.42,
        24,
    )


def test_results_to_evidence_preserves_source_artifact() -> None:
    experiment, hypothesis = _records()
    results = {"source_artifact": "a2l-art-42"}

    evidence = EvidenceBridge.results_to_evidence(experiment, hypothesis, results)

    assert evidence.source_artifact == "a2l-art-42"


def test_results_to_evidence_computes_strength_from_statistics() -> None:
    experiment, hypothesis = _records()

    evidence = EvidenceBridge.results_to_evidence(
        experiment,
        hypothesis,
        {
            "supports": False,
            "p_value": 0.01,
            "effect_size": 0.5,
            "sample_size": 50,
        },
    )

    assert evidence.supports is False
    assert evidence.strength == EvidenceBridge.compute_evidence_strength(
        p_value=0.01, effect_size=0.5, sample_size=50
    )
    assert evidence.strength == 0.6
    assert evidence.p_value == 0.01
    assert evidence.effect_size == 0.5
    assert evidence.sample_size == 50


def test_results_to_evidence_uses_summary_and_neutral_defaults() -> None:
    experiment, hypothesis = _records()

    summarized = EvidenceBridge.results_to_evidence(
        experiment, hypothesis, {"summary": "A result-specific summary"}
    )
    defaulted = EvidenceBridge.results_to_evidence(experiment, hypothesis, {})

    assert summarized.summary == "A result-specific summary"
    assert defaulted.supports is True
    assert defaulted.strength == 0.5
    assert defaulted.summary == ""
    assert defaulted.statistical_test is None
    assert defaulted.p_value is None
    assert defaulted.effect_size is None
    assert defaulted.sample_size is None


def test_results_to_evidence_accepts_strength_alias() -> None:
    experiment, hypothesis = _records()

    evidence = EvidenceBridge.results_to_evidence(
        experiment, hypothesis, {"supports": False, "strength": 0.25}
    )

    assert evidence.supports is False
    assert evidence.strength == 0.25


@pytest.mark.parametrize(
    "protocol",
    [
        pytest.param({}, id="empty-protocol"),
        pytest.param({"name": "missing-steps"}, id="missing-steps"),
        pytest.param({"name": "empty-steps", "steps": []}, id="empty-steps"),
    ],
)
def test_empty_protocol_is_rejected_instead_of_placeholder_pipeline(
    protocol: dict[str, object],
) -> None:
    with pytest.raises(R4Error, match="at least one step"):
        ExperimentBridge.protocol_to_pipeline(protocol)


def test_protocol_with_declared_step_still_converts_to_pipeline() -> None:
    protocol = {
        "name": "declared-step-experiment",
        "description": "Run the declared simulation",
        "steps": [
            {
                "name": "simulate",
                "type": "slurm_job",
                "depends_on": ["prepare"],
                "config": {"script": "run.sh"},
                "resources": {"gpus": 2, "cpus": 8, "time": "30m", "memory": "16G"},
                "max_retries": 2,
            }
        ],
    }

    pipeline = ExperimentBridge.protocol_to_pipeline(protocol)

    assert pipeline == {
        "name": "declared-step-experiment",
        "version": "1.0",
        "description": "Run the declared simulation",
        "steps": [
            {
                "name": "simulate",
                "entrypoint": "research_steps.slurm:SlurmStep",
                "depends_on": ["prepare"],
                "config": protocol["steps"][0],
                "max_retries": 2,
                "resources": {
                    "gpu_count": 2,
                    "cpu_limit": 8,
                    "timeout_seconds": 1800,
                    "memory_limit": "16G",
                },
            }
        ],
    }
