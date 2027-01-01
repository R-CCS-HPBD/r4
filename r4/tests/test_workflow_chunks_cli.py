"""``r4 workflow`` on a chunked selection (ADR-115 D-7, slice S8): the split of
the plan, the parent's chunks and exit code, and a server without chunks."""

from __future__ import annotations

import json
from argparse import ArgumentParser, Namespace
from pathlib import PosixPath
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from r4._cli import workflow as workflow_cli
from r4._cli import workflow_setup
from r4.errors import R4Error
from r4.workflows import WorkflowClient, _validate_result_output_targets

_REFS = [f"s3://media/f{i}.mp4" for i in range(5)]


def _chunk(index: int, status: str, items: int = 2) -> dict[str, Any]:
    return {
        "index": index,
        "execution_id": f"wf-c{index}",
        "durable_job_id": f"job-c{index}",
        "status": status,
        "items": items,
        "input_manifest_digest": "sha256:" + "0" * 64,
    }


_CHUNKS = [_chunk(0, "succeeded"), _chunk(1, "failed"), _chunk(2, "running", 1)]


class _Http:
    """The gateway of one parent run, as UMRS answers for it."""

    def __init__(self, status: str, chunks: list[dict[str, Any]] | None) -> None:
        self.status, self.chunks, self.gets, self.posts = status, chunks, [], []
        self.plan: dict[str, Any] = {"signed": {"plan_id": "p"}, "digest": "d"}
        if chunks:
            sizes = [chunk["items"] for chunk in chunks]
            self.plan["input_manifest"] = {"chunks": sizes, "items": []}

    def _own(self) -> dict[str, Any]:
        return {"chunks": self.chunks} if self.chunks else {}

    def post(self, url: str, **kwargs: Any) -> dict[str, Any]:
        self.posts.append((url, kwargs))
        if url.endswith("/plan"):
            return self.plan
        return {
            "status": "ok",
            "execution_id": "wf-p",
            "durable_job_id": "job-p",
            "plan_id": "plan-1",
            **self._own(),
        }

    def get(self, url: str, **_kwargs: Any) -> dict[str, Any]:
        self.gets.append(url)
        if url.endswith("/manifest"):
            return {"schema_version": "1.0", "execution_id": url.split("/")[-2], "outputs": []}
        children = [chunk["durable_job_id"] for chunk in self.chunks or []]
        if url.endswith("/results"):
            return {
                "status": "ok",
                "execution_id": "wf-p",
                "execution_status": self.status,
                "error": None,
                "results": {"steps": {}, "final": None},
                "artifacts": [],
                "durable_job_id": "job-p",
                "durable_job": {"job_id": "job-p", "fan_out_child_job_ids": children},
            }
        failed = [c["execution_id"] for c in self.chunks or [] if c["status"] == "failed"]
        return {
            "status": "ok",
            "execution": {
                "execution_id": "wf-p",
                "workflow_name": "media",
                "status": self.status,
                "progress": 1 / 3,
                "error": f"chunks failed: {', '.join(failed)}" if failed else None,
                "steps": [],
                "durable_job_id": "job-p",
                "serving": {"v": 1, "unavailable": "record_not_in_memory"},
                **self._own(),
            },
        }


def _client(status: str = "failed", chunks: list[dict[str, Any]] | None = None) -> WorkflowClient:
    http = _Http(status, _CHUNKS if chunks is None else chunks)
    config = SimpleNamespace(project_id=None, timeout=5, gateway_url="https://gw.test")
    return WorkflowClient(
        SimpleNamespace(http=http, config=config, _api_prefix="/gw", files=MagicMock())
    )


def _run(wf: WorkflowClient, argv: list[str]) -> int:
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["workflow", *argv])
    return workflow_cli._subcommands()[args.workflow_command](wf, args)


def _http(wf: WorkflowClient) -> _Http:
    return wf._parent.http  # type: ignore[no-any-return]


# ── plan, commit, trigger ──────────────────────────────────────────────────


def test_a_plan_says_how_many_runs_and_keeps_its_json_clean(capsys):
    wf = _client()
    assert _run(wf, ["plan", "media"]) == 0
    out, err = capsys.readouterr()
    assert json.loads(out) == _http(wf).plan
    assert "chunks       : 3 runs for 5 objects (2, 2, 1)" in err


def test_a_plan_written_to_a_file_says_it_on_stdout(tmp_path, capsys):
    assert _run(_client(), ["plan", "media", "-o", str(tmp_path / "plan.json")]) == 0
    assert "3 runs for 5 objects" in capsys.readouterr().out


def test_a_long_split_is_cut_in_the_plans_line():
    line = workflow_cli.batch.plan_line({"input_manifest": {"chunks": [200] * 40}})
    assert line == "chunks       : 40 runs for 8000 objects (200, 200, 200, 200, 200, …)"


def test_a_commit_lists_the_runs_it_started(tmp_path, capsys):
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"signed": {"plan_id": "p"}, "digest": "d"}), encoding="utf-8")
    assert _run(_client(), ["commit", "media", "--plan", str(plan)]) == 0
    out = capsys.readouterr().out
    assert "chunks       : 3 runs" in out and "wf-c0" in out and "wf-c2" in out


def test_a_trigger_lists_the_runs_and_its_json_carries_them_as_sent(capsys):
    assert _run(_client(), ["trigger", "media"]) == 0
    assert "chunks       : 3 runs" in capsys.readouterr().out
    assert _run(_client(), ["trigger", "media", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["chunks"] == _CHUNKS


@pytest.mark.parametrize(("status", "code"), [("succeeded", 0), ("failed", 1), ("cancelled", 1)])
@pytest.mark.parametrize("extra", [[], ["--json"]])
def test_a_waited_trigger_ends_as_the_parent_did(status, code, extra, capsys):
    wf = _client(status, [_chunk(0, status)])
    assert _run(wf, ["trigger", "media", "--wait", *extra]) == code
    assert "wf-c0" in capsys.readouterr().out


def test_a_downloaded_trigger_keeps_each_chunk_in_its_own_folder(tmp_path):
    wf = _client("succeeded", [_chunk(0, "succeeded"), _chunk(1, "succeeded")])
    with patch.object(workflow_setup, "mirror_run", return_value=0) as mirror:
        code = _run(
            wf, ["trigger", "media", "--param", "bucket=media", "--download", str(tmp_path)]
        )
    assert code == 0
    assert [call.args for call in mirror.call_args_list] == [
        ("media-output", "wf-c0", tmp_path / "chunk-0"),
        ("media-output", "wf-c1", tmp_path / "chunk-1"),
    ]


# ── status, watch, results ─────────────────────────────────────────────────


@pytest.mark.parametrize("command", ["status", "watch", "results"])
def test_a_parent_shows_its_chunks_and_fails_with_them(command, capsys):
    assert _run(_client("failed"), [command, "wf-p"]) == 1
    out = capsys.readouterr().out
    assert "3 runs (1 succeeded, 1 failed, 1 running)" in out
    row = next(line for line in out.splitlines() if "wf-c1" in line and "failed  " in line)
    assert row.split() == ["1", "2", "failed", "wf-c1"]
    assert "serving" not in out


@pytest.mark.parametrize("command", ["status", "watch", "results"])
def test_a_parent_that_succeeded_exits_zero(command, capsys):
    assert _run(_client("succeeded", [_chunk(0, "succeeded")]), [command, "wf-p"]) == 0
    assert "reproduce" not in capsys.readouterr().out


@pytest.mark.parametrize("command", ["status", "results"])
def test_a_running_parent_with_a_failed_chunk_exits_zero(command, capsys):
    assert _run(_client("running"), [command, "wf-p"]) == 0
    assert "r4 job reproduce job-p" in capsys.readouterr().out


@pytest.mark.parametrize("command", ["status", "watch", "results"])
def test_json_carries_the_chunks_as_sent(command, capsys):
    assert _run(_client("failed"), [command, "wf-p", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["chunks"] == _CHUNKS


def test_the_retry_command_names_the_site_that_was_asked(capsys):
    assert _run(_client("failed"), ["status", "wf-p", "--site", "other"]) == 1
    assert "R4_SOURCE=other r4 job reproduce job-p" in capsys.readouterr().out


@pytest.mark.parametrize("command", ["status", "results"])
def test_the_retry_command_names_the_site_of_the_default_venue(command, monkeypatch, capsys):
    from r4.config import ProfileConfigStore

    wf = _client("failed")
    ProfileConfigStore().save("default", session_default_venue="cluster:siteb")
    monkeypatch.setattr("r4.config.get_config", lambda: SimpleNamespace(profile="default"))
    sites = [(SimpleNamespace(name="siteb"), False)]
    monkeypatch.setattr("r4.sites.site_sources", lambda _base: sites)
    monkeypatch.setattr("r4.source_context.config_for_source", lambda source, _base: source)
    monkeypatch.setattr("r4.client.Client", lambda config: SimpleNamespace(workflows=wf))
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_kwargs: None)
    parser = ArgumentParser()
    workflow_cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    args = parser.parse_args(["workflow", command, "wf-p"])
    assert workflow_cli.WorkflowCommand().handle(args) == 1
    assert "R4_SOURCE=siteb r4 job reproduce job-p" in capsys.readouterr().out


def _watched(monkeypatch, capsys, height: int, chunks: list[dict[str, Any]]) -> list[str]:
    """The lines of one frame on a terminal of *height* lines."""
    monkeypatch.setenv("COLUMNS", "80")
    monkeypatch.setenv("LINES", str(height))
    monkeypatch.setattr("sys.stdout.isatty", lambda: True, raising=False)
    _run(_client("failed", chunks), ["watch", "wf-p"])
    return capsys.readouterr().out.removeprefix("\033[2J\033[H").splitlines()


def test_watch_fits_hundreds_of_chunks_on_the_terminal(monkeypatch, capsys):
    chunks = [_chunk(i, "submitted") for i in range(500)]
    chunks[300], chunks[400] = _chunk(300, "running"), _chunk(400, "failed")
    lines = _watched(monkeypatch, capsys, 12, chunks)
    assert len(lines) == 11
    assert "status: failed" in lines[1]
    assert "500 runs (498 submitted, 1 running, 1 failed)" in lines[3]
    assert [line.split()[0] for line in lines[5:]] == ["400", "300", "0", "1", "2", "..."]
    assert lines[-1] == "... 495 more (r4 workflow status wf-p lists all)"


def test_watch_shows_every_chunk_that_fits_in_its_order(monkeypatch, capsys):
    lines = _watched(monkeypatch, capsys, 9, _CHUNKS)
    assert [line.split()[0] for line in lines[5:]] == ["0", "1", "2"]


@pytest.mark.parametrize("room", [-1, 0, 1, 2])
def test_tiny_terminal_never_exceeds_room(room):
    lines = workflow_cli.batch.cut_lines(_CHUNKS, room, "wf-p")
    available = max(room, 0)

    assert len(lines) <= available
    assert lines == workflow_cli.batch.chunk_lines(_CHUNKS)[:available]


def test_a_watch_that_is_not_on_a_terminal_lists_every_chunk(capsys):
    _run(_client("failed", [_chunk(i, "failed") for i in range(500)]), ["watch", "wf-p"])
    assert len(capsys.readouterr().out.splitlines()) == 505


def test_a_parents_download_fetches_every_chunk(tmp_path, capsys):
    wf = _client("failed")
    assert _run(wf, ["results", "wf-p", "--download", str(tmp_path)]) == 1
    manifests = [url.split("/")[-2] for url in _http(wf).gets if url.endswith("/manifest")]
    assert manifests == ["wf-c0", "wf-c1", "wf-c2"]
    assert "0 file(s)" in capsys.readouterr().out


def _pages(*pages: tuple[list[str], str | None]) -> tuple[WorkflowClient, MagicMock]:
    wf = _client()
    answers = [
        {
            "schema_version": "1.0",
            "execution_id": "wf-c0",
            "outputs": [{"bucket": "b", "key": key} for key in keys],
            "next_cursor": cursor,
        }
        for keys, cursor in pages
    ]
    get = MagicMock(side_effect=answers)
    _http(wf).get = get  # type: ignore[method-assign]
    return wf, get


_LONG = ((["a", "b"], "c1"), (["c"], "c2"), (["d"], None))


def test_a_result_manifest_is_one_page():
    wf, get = _pages(*_LONG)
    manifest = wf.get_result_manifest("wf-c0")
    assert [output["key"] for output in manifest["outputs"]] == ["a", "b"]
    assert manifest["next_cursor"] == "c1"
    assert get.call_count == 1


def test_the_manifest_command_reads_to_the_last_page(capsys):
    wf, get = _pages(*_LONG)
    assert _run(wf, ["manifest", "wf-c0", "--json"]) == 0
    manifest = json.loads(capsys.readouterr().out)
    assert [output["key"] for output in manifest["outputs"]] == ["a", "b", "c", "d"]
    assert manifest["next_cursor"] is None
    assert [c.kwargs.get("params") for c in get.call_args_list] == [
        None,
        {"cursor": "c1"},
        {"cursor": "c2"},
    ]


def test_a_manifest_cursor_that_does_not_advance_is_an_error(tmp_path):
    wf, _get = _pages((["a"], "c1"), (["a"], "c1"))
    with pytest.raises(R4Error, match="does not advance"):
        wf.download_result_outputs("wf-c0", tmp_path)


def test_an_agents_download_fetches_and_answers_with_every_page(tmp_path):
    from r4.companion.workflow_tools import build_workflow_tools

    wf, _get = _pages(*_LONG)
    wf._parent.files.download_file.side_effect = lambda _key, *, dest, **_kwargs: dest.touch()
    client = SimpleNamespace(workflows=wf, config=SimpleNamespace(project_id=None))
    tools = {tool["name"]: tool["execute"] for tool in build_workflow_tools(client)}
    answer = json.loads(tools["workflow_results"](execution_id="wf-c0", destination=str(tmp_path)))
    assert sorted(path.name for path in tmp_path.iterdir()) == ["a", "b", "c", "d"]
    assert [output["key"] for output in answer["outputs"]] == ["a", "b", "c", "d"]
    assert answer["next_cursor"] is None
    assert answer["downloaded_files"] == [
        str(tmp_path / "a"),
        str(tmp_path / "b"),
        str(tmp_path / "c"),
        str(tmp_path / "d"),
    ]
    assert len(answer["downloaded_files"]) == 4


class _CountedPath(PosixPath):
    """A path that fails the test when paths are compared too often."""

    compared = 0
    __hash__ = PosixPath.__hash__

    def __eq__(self, other: object) -> bool:
        type(self).compared += 1
        assert self.compared < 50_000, "every pair of outputs is compared"
        return super().__eq__(other)


def test_the_collision_check_does_not_compare_every_pair_of_outputs():
    targets = [({"key": f"r/{i}"}, _CountedPath(f"/d/r/{i}/out.json")) for i in range(5000)]
    _validate_result_output_targets(targets)
    with pytest.raises(R4Error, match="collide: r/7 and r/late"):
        _validate_result_output_targets([*targets, ({"key": "r/late"}, _CountedPath("/d/r/7"))])


# ── one run, and a server without chunks ───────────────────────────────────


@pytest.mark.parametrize(
    "argv", [["status", "wf-p"], ["results", "wf-p"], ["trigger", "media"], ["plan", "media"]]
)
def test_one_run_reads_as_before(argv, capsys):
    wf = _client("failed", [])
    assert _run(wf, argv) == 0
    out, err = capsys.readouterr()
    assert "chunk" not in out + err
    assert not any(url.endswith("/wf-p") for url in _http(wf).gets if argv[0] == "results")


# ── the client's own limits ────────────────────────────────────────────────


def _select(selection: dict[str, Any]) -> dict[str, Any]:
    params: dict[str, Any] = {}
    files = MagicMock()
    files.metadata.return_value = {"size": 10}
    args = Namespace(select=list(_REFS))
    declared = {"selection": {"param": "videos", "form": "refs", **selection}}
    workflow_setup.apply_selection(args, params, declared, files=files)
    return params


@pytest.mark.parametrize("limit", [{"max_items": 2}, {"max_total_bytes": 25}])
def test_a_workflows_limits_bound_one_chunk_not_the_selection(limit):
    assert _select({"mode": "chunked", **limit}) == {"videos": _REFS}
    with pytest.raises(workflow_setup.SetupError):
        _select(limit)
