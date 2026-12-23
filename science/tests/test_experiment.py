"""Unit tests for Experiment.

See: docs/autonomous-science/DEVELOPMENT_PLAN.md §2.4
"""

from types import SimpleNamespace

from science.experiment import (
    Experiment,
    ExperimentResults,
    ExperimentStatus,
)


def test_execute_preserves_native_result_manifest():
    """The native manifest survives execution and result serialisation intact."""
    manifest = {
        "schema_version": 1,
        "execution_id": "exec-native-1",
        "outputs": [
            {
                "bucket": "research-results",
                "key": "executions/exec-native-1/model.json",
                "version_id": "version-7",
                "etag": '"0123456789abcdef"',
                "checksum": {"algorithm": "sha256", "value": "ab" * 32},
                "verification": {
                    "status": "verified",
                    "verified_at": "2026-12-18T12:00:00Z",
                },
            }
        ],
        "provenance": {"workflow_version": "1.2.0"},
    }
    record = SimpleNamespace(
        status="succeeded",
        results={"accuracy": 0.9375, "result_manifest": manifest},
        logs="workflow completed",
        error=None,
    )

    def runner(*args, **kwargs):
        return record

    exp = Experiment(hypothesis_id="h_native", workflow_ref="example_analyze")
    results = exp.execute(workflow_runner=runner, workflow_json={})

    assert results.result_manifest is manifest
    assert results.result_manifest == manifest
    assert results.metrics == {"accuracy": 0.9375}
    serialised = results.to_dict()
    assert serialised["result_manifest"] is manifest
    assert serialised["result_manifest"] == manifest
    artifact_uri = "s3://research-results/executions/exec-native-1/model.json"
    assert results.artifacts == [artifact_uri]
    assert serialised["artifacts"] == [artifact_uri]


def test_execute_preserves_failed_status_and_native_results():
    """A failed record retains its native outputs for later diagnosis."""
    manifest = {
        "schema_version": 1,
        "execution_id": "exec-failed-1",
        "outputs": [
            {
                "bucket": "research-results",
                "key": "executions/exec-failed-1/partial-model.json",
                "version_id": "version-failed-1",
                "checksum": {"algorithm": "sha256", "value": "cd" * 32},
            }
        ],
        "provenance": {"workflow_version": "1.2.0"},
    }
    record = SimpleNamespace(
        execution_id="exec-failed-1",
        status="failed",
        results={"recall": 0.41, "result_manifest": manifest},
        artifacts=["s3://research-results/executions/exec-failed-1/config.json"],
        logs="training step failed after writing a partial model",
        error="training step failed",
    )

    def runner(workflow_json, **kwargs):
        return record

    exp = Experiment(hypothesis_id="h_failed", workflow_ref="example_train")
    results = exp.execute(workflow_runner=runner, workflow_json={})

    assert (exp.status, results.succeeded, results.error) == (
        ExperimentStatus.FAILED,
        False,
        "training step failed",
    )
    assert (results.metrics, results.logs) == ({"recall": 0.41}, record.logs)
    assert results.result_manifest is manifest
    assert results.artifacts == [
        "s3://research-results/executions/exec-failed-1/config.json",
        "s3://research-results/executions/exec-failed-1/partial-model.json",
    ]

    serialised = exp.to_dict()
    assert serialised["status"] == "failed"
    assert serialised["results"]["succeeded"] is False
    assert serialised["results"]["result_manifest"] is manifest
    assert (serialised["results"]["artifacts"], serialised["results"]["logs"]) == (
        results.artifacts,
        record.logs,
    )


class TestExperimentCreation:
    """Tests for Experiment construction."""

    def test_default_creation(self):
        """Experiment can be created with minimal args."""
        exp = Experiment(hypothesis_id="h_001")
        assert exp.hypothesis_id == "h_001"
        assert exp.status == ExperimentStatus.PENDING
        assert exp.results is None
        assert exp.reward_score == 0.0
        assert exp.id.startswith("exp_")

    def test_with_protocol(self):
        """Experiment accepts a protocol dict."""
        exp = Experiment(
            hypothesis_id="h_001",
            protocol={"distance_threshold": 0.05},
            workflow_ref="example_analyze",
        )
        assert exp.protocol == {"distance_threshold": 0.05}
        assert exp.workflow_ref == "example_analyze"

    def test_unique_ids(self):
        """Each Experiment gets a unique id."""
        exp1 = Experiment(hypothesis_id="h_001")
        exp2 = Experiment(hypothesis_id="h_001")
        assert exp1.id != exp2.id


class TestExperimentExecute:
    """Tests for the ``execute()`` method."""

    def test_execute_without_runner(self):
        """Execute without a workflow runner returns empty results."""
        exp = Experiment(hypothesis_id="h_001")
        results = exp.execute()
        assert exp.status == ExperimentStatus.COMPLETED
        assert results.succeeded
        assert results.metrics == {}

    def test_execute_with_mock_runner(self):
        """Execute with a mock runner extracts metrics."""

        class MockRecord:
            results = {"recall": 0.82, "false_positive_rate": 0.15}
            artifacts = ["s3://bucket/output.json"]
            logs = "Processing complete"

        def mock_runner(workflow_json, **kwargs):
            return MockRecord()

        exp = Experiment(hypothesis_id="h_001", protocol={"threshold": 0.05})
        results = exp.execute(workflow_runner=mock_runner, workflow_json={})

        assert exp.status == ExperimentStatus.COMPLETED
        assert results.succeeded
        assert results.metrics["recall"] == 0.82
        assert results.metrics["false_positive_rate"] == 0.15
        assert len(results.artifacts) == 1

    def test_execute_failure(self):
        """Execute captures errors on failure."""

        def failing_runner(workflow_json, **kwargs):
            raise RuntimeError("Workflow crashed")

        exp = Experiment(hypothesis_id="h_001")
        results = exp.execute(workflow_runner=failing_runner, workflow_json={})

        assert exp.status == ExperimentStatus.FAILED
        assert not results.succeeded
        assert "Workflow crashed" in results.error


def test_execute_populates_artifacts_from_native_result_manifest():
    """Native outputs extend explicit artifacts without duplicates."""

    class MockRecord:
        status = "completed"
        results = {
            "recall": 0.82,
            "result_manifest": {
                "outputs": [
                    {"bucket": "bucket", "key": "native/output.json"},
                    {"bucket": "bucket", "key": "native/metrics.json"},
                ]
            },
        }
        artifacts = [
            "s3://bucket/existing.json",
            "s3://bucket/native/output.json",
        ]
        logs = "Execution completed"

    def mock_runner(workflow_json, **kwargs):
        return MockRecord()

    exp = Experiment(hypothesis_id="h_001")
    results = exp.execute(workflow_runner=mock_runner, workflow_json={})

    assert results.metrics == {"recall": 0.82}
    assert results.artifacts == [
        "s3://bucket/existing.json",
        "s3://bucket/native/output.json",
        "s3://bucket/native/metrics.json",
    ]


class TestExperimentResults:
    """Tests for ExperimentResults."""

    def test_succeeded_property(self):
        """``succeeded`` is True when no error."""
        results = ExperimentResults(metrics={"recall": 0.8})
        assert results.succeeded

    def test_failed_results(self):
        """``succeeded`` is False when error is present."""
        results = ExperimentResults(error="Something went wrong")
        assert not results.succeeded

    def test_to_dict(self):
        """``to_dict`` contains all fields."""
        results = ExperimentResults(
            metrics={"recall": 0.8},
            artifacts=["s3://bucket/output.json"],
            duration_seconds=60.0,
        )
        d = results.to_dict()
        assert "metrics" in d
        assert "artifacts" in d
        assert "duration_seconds" in d
        assert "succeeded" in d


class TestExperimentSerialisation:
    """Tests for Experiment serialisation."""

    def test_to_dict(self):
        """``to_dict`` contains all experiment fields."""
        exp = Experiment(
            hypothesis_id="h_001",
            protocol={"threshold": 0.05},
            workflow_ref="example_analyze",
        )
        d = exp.to_dict()
        assert d["hypothesis_id"] == "h_001"
        assert d["protocol"] == {"threshold": 0.05}
        assert d["workflow_ref"] == "example_analyze"
        assert d["status"] == "pending"
