"""One-command workflow runs: ``r4 workflow trigger|run --data … --download …``.

The setup pass reads what the workflow declares (``stage_inputs``, models),
creates the bucket when none is given, uploads the local data, refuses a run
whose declared prefix is still empty, and only then triggers. Hermetic: the
files client and the workflow client are fakes; no HTTP leaves the process.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from r4._cli import workflow as workflow_cli
from r4._cli import workflow_setup
from r4.cli import _build_parser
from r4.workflows import WorkflowClient

HMAE_STEPS = [
    {
        "name": "hmae_infer",
        "stage_inputs": {"params": ["input_files"], "prefixes": ["models/", "images/"]},
    },
    {"name": "hmae_report", "depends_on": ["hmae_infer"]},
]


class _FakeFiles:
    """A bucket store in memory: ``{bucket: {key: size}}``."""

    def __init__(self, objects: dict[str, dict[str, int]] | None = None) -> None:
        self.objects = objects or {}
        self.created: list[tuple[str, str]] = []
        self.uploads: list[tuple[str, str]] = []
        self.downloads: list[tuple[str, str]] = []
        self._config = SimpleNamespace(project_id="proj")

    def create_bucket(self, project: str, alias: str) -> dict:
        self.created.append((project, alias))
        bucket = f"me.{project}.{alias}"
        self.objects.setdefault(bucket, {})
        return {"bucket": bucket, "output_bucket": f"{bucket}-output"}

    def list_objects(self, bucket: str, prefix: str = "") -> list[dict]:
        if bucket not in self.objects:
            raise RuntimeError("404 no such bucket")
        held = self.objects[bucket]
        return [{"key": k, "size": v} for k, v in sorted(held.items()) if k.startswith(prefix)]

    def upload_file(self, path, *, key=None, bucket=None, **_kwargs) -> dict:
        self.uploads.append((bucket, key))
        self.objects[bucket][key] = Path(path).stat().st_size
        return {"key": key, "bucket": bucket}

    def download_file(self, key, *, dest=None, bucket=None, transfer="auto") -> None:
        self.downloads.append((bucket, key))
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(b"x")


class _FakeWorkflows:
    def __init__(self, steps: list[dict] | None = None) -> None:
        self.steps = HMAE_STEPS if steps is None else steps
        self.triggers: list[dict] = []
        self.uploaded: list[str] = []

    def definition_package(self, name, version=None):
        return {"workflow_name": name, "steps": self.steps}

    def describe(self, name, version=None):
        return {"workflow_name": name, "steps": []}

    def upload(self, workflow_path, workflow_name=None):
        self.uploaded.append(workflow_path)
        return SimpleNamespace(accepted=True, workflow_id="hmae", version="2.1.0", error=None)

    def trigger(self, workflow_id, **kwargs):
        self.triggers.append({"workflow_id": workflow_id, **kwargs})
        return SimpleNamespace(execution_id="wf-1", status="completed", error=None)


@pytest.fixture
def files(monkeypatch) -> _FakeFiles:
    fake = _FakeFiles()
    monkeypatch.setattr(workflow_setup, "FilesClient", lambda: fake)
    return fake


@pytest.fixture
def data(tmp_path) -> dict[str, Path]:
    slices = tmp_path / "slices"
    (slices / "sub").mkdir(parents=True)
    (slices / "a.png").write_bytes(b"aaaa")
    (slices / "sub" / "b.png").write_bytes(b"bb")
    weights = tmp_path / "w.pth"
    weights.write_bytes(b"weights")
    return {"slices": slices, "weights": weights}


def _trigger(wf: _FakeWorkflows, argv: list[str]) -> int:
    args = _build_parser().parse_args(["workflow", "trigger", *argv])
    return workflow_cli._cmd_trigger(wf, args)


def test_needs_are_read_from_every_step():
    steps = [
        {"stage_inputs": {"prefixes": ["images/", "s3://other/ref/"], "params": ["videos"]}},
        {"stage_inputs": {"prefixes": ["images/"]}, "model": "svc-vision2", "requires": ["vision"]},
        {"requires": ["llm"]},
    ]
    needs = workflow_setup.needs_of({"steps": steps})
    assert needs.prefixes == ("images/",)
    assert needs.params == ("videos",)
    assert needs.models == ("svc-vision2", "any llm model")


def test_one_command_creates_the_bucket_uploads_and_triggers(files, data, capsys):
    wf = _FakeWorkflows()
    code = _trigger(
        wf,
        [
            "hmae@2.1.0",
            "--project",
            "mylab",
            "--data",
            f"images/={data['slices']}",
            "--data",
            f"models/={data['weights']}",
        ],
    )
    assert code == 0
    assert files.created == [("mylab", "hmae")]
    bucket = "me.mylab.hmae"
    assert sorted(files.uploads) == [
        (bucket, "images/a.png"),
        (bucket, "images/sub/b.png"),
        (bucket, "models/w.pth"),
    ]
    assert wf.triggers[0]["parameters"]["bucket"] == bucket
    err = capsys.readouterr().err
    assert f"bucket {bucket} (created)" in err
    assert "3 file(s) uploaded, 0 already there" in err


def test_a_given_bucket_is_used_and_same_size_objects_are_skipped(files, data):
    files.objects["mine"] = {"images/a.png": 4, "models/w.pth": 7}
    wf = _FakeWorkflows()
    code = _trigger(wf, ["hmae", "-p", "bucket=mine", "--data", f"images/={data['slices']}"])
    assert code == 0
    assert files.created == []
    assert files.uploads == [("mine", "images/sub/b.png")]


def test_a_declared_prefix_that_stays_empty_stops_the_run(files, data, capsys):
    wf = _FakeWorkflows()
    code = _trigger(wf, ["hmae", "--project", "p", "--data", f"images/={data['slices']}"])
    assert code == 2
    assert wf.triggers == []
    err = capsys.readouterr().err
    assert "setup failed" in err
    assert "--data models/=<path>" in err


def test_setup_alone_checks_an_existing_bucket(files):
    files.objects["mine"] = {"images/a.png": 4}
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "-p", "bucket=mine", "--setup"]) == 2
    files.objects["mine"]["models/w.pth"] = 7
    assert _trigger(wf, ["hmae", "-p", "bucket=mine", "--setup"]) == 0
    assert len(wf.triggers) == 1


def test_an_unreadable_bucket_is_a_setup_error(files, capsys):
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "-p", "bucket=nope", "--setup"]) == 2
    assert "cannot read bucket nope" in capsys.readouterr().err
    assert wf.triggers == []


def test_data_for_a_staged_parameter_sets_that_parameter(files, data):
    files.objects["mine"] = {"models/w.pth": 7, "images/x.png": 1}
    wf = _FakeWorkflows()
    code = _trigger(
        wf, ["hmae", "-p", "bucket=mine", "--data", f"input_files={data['slices'] / 'a.png'}"]
    )
    assert code == 0
    assert wf.triggers[0]["parameters"]["input_files"] == ["input_files/a.png"]


def test_data_and_the_same_parameter_together_are_refused(files, data, capsys):
    wf = _FakeWorkflows()
    code = _trigger(
        wf,
        ["hmae", "-p", "input_files=images/a.png", "--data", f"input_files={data['weights']}"],
    )
    assert code == 2
    assert "both set" in capsys.readouterr().err
    assert files.uploads == []


def test_a_destination_is_inferred_only_when_the_workflow_declares_one(files, data, capsys):
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "--project", "p", "--data", str(data["slices"])]) == 2
    assert "say where it goes as DEST=PATH" in capsys.readouterr().err

    one = _FakeWorkflows(steps=[{"stage_inputs": {"prefixes": ["clips/"]}}])
    assert _trigger(one, ["w", "--project", "p", "--data", str(data["slices"])]) == 0
    assert ("me.p.w", "clips/a.png") in files.uploads


def test_a_missing_local_path_is_refused_before_anything_is_created(files, capsys):
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "--project", "p", "--data", "images/=/no/such/dir"]) == 2
    assert "does not exist" in capsys.readouterr().err
    assert files.created == []


def test_plan_setup_changes_nothing(files, data, capsys):
    wf = _FakeWorkflows(steps=[*HMAE_STEPS, {"name": "seg", "model": "svc-vision2"}])
    code = _trigger(
        wf, ["hmae", "--project", "p", "--plan-setup", "--data", f"images/={data['slices']}"]
    )
    assert code == 0
    assert (files.created, files.uploads, wf.triggers) == ([], [], [])
    out = capsys.readouterr().out
    assert "plan: bucket <you>.<project>.hmae (created if missing)" in out
    assert "plan: upload 2 file(s)" in out
    assert "plan: models/ must already hold objects" in out
    assert "plan: model svc-vision2" in out


def test_no_project_and_no_bucket_is_a_setup_error(files, data, capsys):
    files._config.project_id = None
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "--data", f"images/={data['slices']}"]) == 2
    assert "no project" in capsys.readouterr().err


def test_without_the_flags_the_trigger_is_unchanged(monkeypatch):
    def _refuse():
        raise AssertionError("the setup pass must not run")

    monkeypatch.setattr(workflow_setup, "FilesClient", _refuse)
    wf = _FakeWorkflows()
    assert _trigger(wf, ["hmae", "-p", "bucket=mine"]) == 0
    assert wf.triggers[0]["parameters"] == {"bucket": "mine"}
    assert wf.triggers[0]["wait"] is False


def test_download_waits_and_mirrors_the_run_outputs(files, tmp_path):
    files.objects["mine"] = {"images/a.png": 4, "models/w.pth": 7}
    files.objects["mine-output"] = {
        "runs/wf-1/hmae_report/report.md": 9,
        "runs/wf-2/other.txt": 1,
    }
    wf = _FakeWorkflows()
    dest = tmp_path / "out"
    code = _trigger(wf, ["hmae", "-p", "bucket=mine", "--setup", "--download", str(dest)])
    assert code == 0
    assert wf.triggers[0]["wait"] is True
    assert files.downloads == [("mine-output", "runs/wf-1/hmae_report/report.md")]
    assert (dest / "hmae_report" / "report.md").is_file()


def test_download_of_a_run_without_outputs_is_reported(files, tmp_path, capsys):
    files.objects["mine"] = {"images/a.png": 4, "models/w.pth": 7}
    files.objects["mine-output"] = {}
    wf = _FakeWorkflows()
    code = _trigger(wf, ["hmae", "-p", "bucket=mine", "--download", str(tmp_path / "o")])
    assert code == 1
    assert "0/0 object(s)" in capsys.readouterr().out


def _bundle(tmp_path: Path) -> Path:
    bundle = tmp_path / "hmae"
    bundle.mkdir()
    manifest = {"name": "hmae", "version": "2.1.0", "steps": HMAE_STEPS}
    (bundle / "workflow.json").write_text(json.dumps(manifest), encoding="utf-8")
    return bundle


def test_run_reads_the_local_bundle_and_stops_before_the_upload(files, data, tmp_path, capsys):
    wf = _FakeWorkflows()
    argv = ["workflow", "run", str(_bundle(tmp_path)), "--project", "p"]
    args = _build_parser().parse_args([*argv, "--data", f"images/={data['slices']}"])
    assert workflow_cli._cmd_run(wf, args) == 2
    assert wf.uploaded == []
    assert "--data models/=<path>" in capsys.readouterr().err

    args = _build_parser().parse_args(
        [*argv, "--data", f"images/={data['slices']}", "--data", f"models/={data['weights']}"]
    )
    assert workflow_cli._cmd_run(wf, args) == 0
    assert len(wf.uploaded) == 1
    assert wf.triggers[0]["parameters"]["bucket"] == "me.p.hmae"


def test_local_manifest_reads_a_zip_bundle(tmp_path):
    import zipfile

    archive = tmp_path / "wf.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("wf/workflow.json", json.dumps({"name": "z", "steps": []}))
    assert workflow_setup.local_manifest(archive)["name"] == "z"
    assert workflow_setup.local_manifest(tmp_path / "missing") == {}


def test_registered_manifest_falls_back_and_then_refuses():
    class _Old:
        def definition_package(self, name, version=None):
            raise RuntimeError("404")

        def describe(self, name, version=None):
            return {"steps": [{"name": "a"}]}

    assert workflow_setup.registered_manifest(_Old(), "w", None)["steps"] == [{"name": "a"}]

    class _Gone(_Old):
        def describe(self, name, version=None):
            raise RuntimeError("404")

    with pytest.raises(workflow_setup.SetupError):
        workflow_setup.registered_manifest(_Gone(), "w", None)


def _results(wf, argv: list[str]) -> int:
    args = _build_parser().parse_args(["workflow", "results", *argv])
    return workflow_cli._cmd_results(wf, args)


class _ResultsWorkflows(WorkflowClient):
    def __init__(
        self,
        artifacts: list[str],
        *,
        files: _FakeFiles | None = None,
        outputs: list[dict[str, str]] | None = None,
    ) -> None:
        super().__init__(SimpleNamespace(files=files or _FakeFiles()))
        self.artifacts = artifacts
        self.outputs = outputs or []

    def get_results(self, execution_id):
        return SimpleNamespace(
            execution_id=execution_id,
            status="completed",
            error=None,
            outputs={"steps": {}},
            artifacts=self.artifacts,
        )

    def get_result_manifest(self, execution_id):
        return {
            "schema_version": "1.0",
            "execution_id": execution_id,
            "outputs": self.outputs,
        }


def test_results_download_fetches_a_finished_run_later(files, tmp_path):
    key = "native/results/report.md"
    files.objects["mine-output"] = {key: 9, "runs/wf-2/x": 1}
    wf = _ResultsWorkflows(
        ["mine-output/runs/wf-1/hmae_report/report.md"],
        files=files,
        outputs=[{"bucket": "mine-output", "key": key}],
    )
    dest = tmp_path / "later"
    assert _results(wf, ["wf-1", "--download", str(dest)]) == 0
    assert files.downloads == [("mine-output", key)]
    assert (dest / key).is_file()


def test_results_download_reads_an_s3_artifact_ref(files, tmp_path):
    key = "native/results/a.json"
    files.objects["mine-output"] = {key: 2}
    wf = _ResultsWorkflows(
        ["s3://mine-output/runs/wf-1/a.json"],
        files=files,
        outputs=[{"bucket": "mine-output", "key": key}],
    )
    dest = tmp_path / "o"
    assert _results(wf, ["wf-1", "--download", str(dest)]) == 0
    assert (dest / key).is_file()


def test_results_download_of_a_run_without_outputs_says_so(files, tmp_path, capsys):
    wf = _ResultsWorkflows([], files=files)
    assert _results(wf, ["wf-1", "--download", str(tmp_path / "o")]) == 0
    assert capsys.readouterr().err == ""
    assert files.downloads == []


def test_results_without_download_only_prints_the_hint(files, capsys):
    wf = _ResultsWorkflows(["mine-output/runs/wf-1/a.json"], files=files)
    assert _results(wf, ["wf-1"]) == 0
    assert "download all: r4 workflow results wf-1 --download results/" in capsys.readouterr().out
    assert files.downloads == []
