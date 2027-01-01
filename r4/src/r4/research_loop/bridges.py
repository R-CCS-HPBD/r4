"""Integration bridges between Research Loop and existing R4 subsystems.

Phase 1 scope:
- HypothesisBridge: converts between Research Loop HypothesisRecord and
  r4.agent.hypothesis.Hypothesis (the existing ResearchOrchestrator model).
- ExperimentBridge: converts experimental protocols to UMRS pipeline JSON.
  Phase 1 stub only — full implementation in Phase 2.
- EvidenceBridge: converts experiment results to structured evidence records.
  Phase 1 stub only — DA agent integration in Phase 3.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from ..errors import R4Error
from .state import EvidenceRecord, ExperimentRecord, HypothesisRecord

if TYPE_CHECKING:
    pass  # r4.agent imports are lazy to avoid circular deps

logger = logging.getLogger(__name__)


class HypothesisBridge:
    """Converts between Research Loop HypothesisRecord and r4.agent Hypothesis.

    The existing ResearchOrchestrator and HypothesisManager use
    r4.agent.hypothesis.Hypothesis. This bridge maps the Research Loop's
    HypothesisRecord to/from that model without coupling the loop state to
    the agent module.
    """

    @staticmethod
    def to_orchestrator(h: HypothesisRecord) -> Any:
        """Convert a HypothesisRecord to r4.agent.hypothesis.Hypothesis."""
        try:
            from r4.agent.hypothesis import Hypothesis as AgentHypothesis
            from r4.agent.hypothesis import HypothesisStatus as AgentStatus

            status_map = {
                "proposed": AgentStatus.PROPOSED,
                "testing": AgentStatus.TESTING,
                "supported": AgentStatus.SUPPORTED,
                "refuted": AgentStatus.REFUTED,
                "inconclusive": AgentStatus.INCONCLUSIVE,
                "retired": AgentStatus.RETIRED,
            }
            return AgentHypothesis(
                statement=h.statement,
                confidence=h.confidence,
                status=status_map.get(h.status.value, AgentStatus.PROPOSED),
                evidence_for=[],  # populated by orchestrator via EvidenceBridge
                evidence_against=[],
            )
        except ImportError:
            logger.debug("r4.agent.hypothesis not available — returning dict")
            return {
                "statement": h.statement,
                "confidence": h.confidence,
                "status": h.status.value,
            }

    @staticmethod
    def from_orchestrator(h: Any) -> HypothesisRecord:
        """Convert r4.agent.hypothesis.Hypothesis to a HypothesisRecord."""
        try:
            from r4.agent.hypothesis import Hypothesis as AgentHypothesis

            if isinstance(h, AgentHypothesis):
                status_map = {
                    "PROPOSED": "proposed",
                    "TESTING": "testing",
                    "SUPPORTED": "supported",
                    "REFUTED": "refuted",
                    "INCONCLUSIVE": "inconclusive",
                    "RETIRED": "retired",
                }
                return HypothesisRecord(
                    id="",
                    statement=h.statement,
                    status=status_map.get(h.status.name, "proposed"),
                    confidence=h.confidence,
                )
        except ImportError:
            pass

        # Fallback for dict or unknown types
        return HypothesisRecord(
            id="",
            statement=h.get("statement", "") if isinstance(h, dict) else str(h),
            confidence=h.get("confidence", 0.5) if isinstance(h, dict) else 0.5,
        )


class ExperimentBridge:
    """Converts protocols with declared steps to UMRS pipeline definitions."""

    @staticmethod
    def protocol_to_pipeline(protocol: dict[str, Any]) -> dict[str, Any]:
        """Convert an experimental protocol to a UMRS pipeline definition.

        Protocol format (designed by ED agent):
        {
            "name": "GCMC_MOF5_CO2_uptake",
            "steps": [
                {"name": "gcmc_sim", "type": "slurm_job",
                 "script": "run_gcmc.sh", "resources": {"gpus": 4, "time": "2h"}},
                {"name": "analysis", "type": "python_exec",
                 "script": "analyze.py", "depends_on": ["gcmc_sim"]},
            ]
        }

        Returns: UMRS pipeline JSON compatible with r4 workflow upload.
        """
        if not protocol or not protocol.get("steps"):
            raise R4Error(
                "Experiment protocol must declare at least one step before conversion to a pipeline"
            )

        steps = []
        for step in protocol.get("steps", []):
            step_spec = {
                "name": step.get("name", f"step_{len(steps)}"),
                "entrypoint": _entrypoint_for_step_type(step.get("type", "shell")),
                "depends_on": step.get("depends_on", []),
                "config": step,
                "max_retries": step.get("max_retries", 1),
            }
            if "resources" in step:
                step_spec["resources"] = {
                    "gpu_count": step["resources"].get("gpus", 0),
                    "cpu_limit": step["resources"].get("cpus", 1),
                    "timeout_seconds": _parse_timeout(step["resources"].get("time", "1h")),
                    "memory_limit": step["resources"].get("memory", ""),
                }
            steps.append(step_spec)

        return {
            "name": protocol.get("name", "research-experiment"),
            "version": "1.0",
            "description": protocol.get("description", "Research loop experiment"),
            "steps": steps,
        }

    @staticmethod
    def results_from_pipeline_output(output: dict[str, Any]) -> dict[str, Any]:
        """Expose native result manifests while preserving raw pipeline output."""
        manifest = output.get("result_manifest")
        if manifest is None:
            return {
                "raw_output": output,
                "parsed": False,  # Phase 2: True after DA agent parsing
                "summary": "Pipeline output (Phase 2 parsing pending)",
            }

        if not isinstance(manifest, dict):
            raise R4Error("Malformed workflow result manifest: result_manifest must be an object")
        outputs = manifest.get("outputs", [])
        if not isinstance(outputs, list):
            raise R4Error("Malformed workflow result manifest: outputs must be a list")
        outputs_total = manifest.get("outputs_total", len(outputs))
        return {
            "raw_output": output,
            "parsed": True,
            "result_manifest": manifest,
            "outputs": outputs,
            "metrics": output.get("metrics", {}),
            "summary": f"Native result manifest with {outputs_total} output(s)",
        }


class EvidenceBridge:
    """Converts experiment results to structured evidence.

    The result mapping may contain the outcome, an explicit strength, and
    statistical metadata produced by the DA agent. When strength is omitted,
    the available statistical metadata is used to estimate it.
    """

    @staticmethod
    def results_to_evidence(
        experiment: ExperimentRecord,
        hypothesis: HypothesisRecord,
        results: dict[str, Any],
    ) -> EvidenceRecord:
        """Convert raw experiment results to structured evidence.

        ``supports_hypothesis``/``evidence_strength`` are the original result
        keys; ``supports``/``strength`` are accepted as their record-shaped
        equivalents. Missing outcomes remain neutral, while missing
        statistical fields retain the helper's documented fallback behavior.
        """
        supports = results.get("supports_hypothesis", results.get("supports", True))
        strength = results.get("evidence_strength", results.get("strength"))
        sample_size = results.get("sample_size")
        has_statistics = any(
            results.get(field) is not None for field in ("p_value", "effect_size", "sample_size")
        )
        if strength is None and has_statistics:
            strength = EvidenceBridge.compute_evidence_strength(
                p_value=results.get("p_value"),
                effect_size=results.get("effect_size"),
                sample_size=sample_size if sample_size is not None else 1,
            )
        if strength is None:
            strength = 0.5

        return EvidenceRecord(
            id="",  # assigned by state.add_evidence()
            experiment_id=experiment.id,
            hypothesis_id=hypothesis.id,
            supports=supports,
            strength=strength,
            summary=results.get("summary", ""),
            source_artifact=results.get("source_artifact"),
            statistical_test=results.get("statistical_test"),
            p_value=results.get("p_value"),
            effect_size=results.get("effect_size"),
            sample_size=sample_size,
        )

    @staticmethod
    def compute_evidence_strength(
        p_value: float | None = None,
        effect_size: float | None = None,
        sample_size: int = 1,
    ) -> float:
        """Compute evidence strength from statistical test results.

        Strength scale:
        - 0.0–0.2: Weak (high variance, small sample, marginal significance)
        - 0.2–0.5: Moderate
        - 0.5–0.8: Strong (p < 0.01, large effect size)
        - 0.8–1.0: Decisive (p < 0.001, very large effect size)

        Phase 1: heuristic. Phase 2: full statistical computation by DA agent.
        """
        strength = 0.5  # neutral baseline

        if p_value is not None:
            if p_value < 0.001:
                strength += 0.3
            elif p_value < 0.01:
                strength += 0.2
            elif p_value < 0.05:
                strength += 0.1
            elif p_value > 0.1:
                strength -= 0.2

        if effect_size is not None:
            if effect_size > 0.8:  # Cohen's d large
                strength += 0.2
            elif effect_size > 0.5:  # medium
                strength += 0.1
            elif effect_size < 0.2:  # negligible
                strength -= 0.2

        if sample_size > 100:
            strength += 0.1
        elif sample_size < 10:
            strength -= 0.1

        return max(0.0, min(1.0, strength))


# -- Helpers ---------------------------------------------------------------


def _entrypoint_for_step_type(step_type: str) -> str:
    """Map a logical step type to a UMRS pipeline entrypoint."""
    entrypoint_map = {
        "slurm_job": "research_steps.slurm:SlurmStep",
        "python_exec": "research_steps.python:PythonExecStep",
        "shell": "research_steps.shell:ShellStep",
        "ml_inference": "research_steps.ml:MLInferenceStep",
        "rag_query": "research_steps.rag:RAGQueryStep",
        "data_collection": "research_steps.data:DataCollectionStep",
        "analysis": "research_steps.analysis:AnalysisStep",
    }
    return entrypoint_map.get(step_type, f"research_steps.{step_type}:ResearchStep")


def _parse_timeout(time_str: str) -> int:
    """Parse a human-readable time string to seconds."""
    try:
        time_str = time_str.strip().lower()
        if time_str.endswith("h"):
            return int(float(time_str[:-1]) * 3600)
        elif time_str.endswith("m"):
            return int(float(time_str[:-1]) * 60)
        elif time_str.endswith("s"):
            return int(float(time_str[:-1]))
        return int(time_str)
    except (ValueError, TypeError):
        return 3600  # default 1h
