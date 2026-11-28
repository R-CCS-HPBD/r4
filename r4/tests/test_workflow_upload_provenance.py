"""ADR-108 W2c (D-6): a workflow upload says which commit its tree came
from, and ``knowledge ls --long`` prints an item's git source and work
level. ``artifact show`` reads the A2L ledger, which never holds those
stamps, so it stays pure JSON (W2c review, 2026-11-24).

Every git call in the scratch repository goes through ``git_hermetic``.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest
from git_hermetic import git_init, run_git

from r4.workflows import WorkflowClient, upload_provenance

_MANIFEST = {
    "name": "seg",
    "version": "1.0.0",
    "description": "Segments an image, then measures each region.",
    "source": {"type": "local_path", "path": "."},
    "steps": [{"name": "segment", "entrypoint": "steps:Segment", "depends_on": []}],
}


@pytest.fixture(autouse=True)
def _isolate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    for key in [k for k in os.environ if k.startswith("GIT_")]:
        monkeypatch.delenv(key, raising=False)


def _write_bundle(bundle: Path) -> None:
    bundle.mkdir(parents=True, exist_ok=True)
    (bundle / "workflow.json").write_text(json.dumps(_MANIFEST), encoding="utf-8")
    (bundle / "steps.py").write_text("class Segment: pass\n", encoding="utf-8")


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    _write_bundle(root / "workflows" / "seg")
    git_init(root)
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "init")
    run_git(root, "remote", "add", "origin", "https://bot:tok@github.com/lab/seg.git")
    return root


def _head(repo: Path) -> str:
    return run_git(repo, "rev-parse", "HEAD").stdout.strip()


def test_a_bundle_directory_reports_its_tree(repo: Path) -> None:
    block = upload_provenance(str(repo / "workflows" / "seg"))
    assert block is not None
    assert (block["path"], block["commit"], block["repo"], block["dirty"]) == (
        "workflows/seg",
        _head(repo),
        "github.com/lab/seg",
        False,
    )
    (repo / "workflows" / "seg" / "steps.py").write_text("class Segment: x = 1\n")
    assert upload_provenance(str(repo / "workflows" / "seg"))["dirty"] is True  # type: ignore[index]


def test_a_bundle_at_the_repository_root_is_still_in_it(tmp_path: Path) -> None:
    root = tmp_path / "bundle-repo"
    _write_bundle(root)
    git_init(root)
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "init")
    block = upload_provenance(str(root))
    assert block is not None and block["path"] == "." and block["commit"] == _head(root)


def test_outside_a_repository_there_is_none(tmp_path: Path) -> None:
    _write_bundle(tmp_path / "loose")
    assert upload_provenance(str(tmp_path / "loose")) is None


class _FakeHttp:
    posts: list[dict[str, Any]] = []

    def __init__(self, **_kw: Any) -> None:
        pass

    def __enter__(self) -> _FakeHttp:
        return self

    def __exit__(self, *_exc: Any) -> None:
        return None

    def post(self, url: str, **kwargs: Any) -> Any:
        _FakeHttp.posts.append({"url": url, **kwargs})
        body = {"status": "ok", "workflow_name": "seg", "accepted": True, "source_path": "/s"}
        return SimpleNamespace(json=lambda: body, status_code=202)


def _client() -> WorkflowClient:
    from r4.config import Config, TransportMode

    parent = MagicMock()
    parent.config = Config(
        project_id="p",
        gateway_url="http://gw:8000",
        umrs_username="alice",
        transport_mode=TransportMode.DIRECT,
    )
    parent._build_headers.return_value = {}
    return WorkflowClient(parent)


def test_the_http_upload_sends_the_provenance_field(repo: Path, monkeypatch) -> None:
    import httpx

    _FakeHttp.posts = []
    monkeypatch.setattr(httpx, "Client", _FakeHttp)
    _client().upload(str(repo / "workflows" / "seg"), force_http=True)
    form = _FakeHttp.posts[-1]["data"]
    assert form["workflow_name"] == "seg"
    sent = json.loads(form["provenance"])
    assert (sent["path"], sent["commit"], sent["repo"]) == (
        "workflows/seg",
        _head(repo),
        "github.com/lab/seg",
    )


def test_an_upload_outside_git_sends_no_provenance(tmp_path: Path, monkeypatch) -> None:
    import httpx

    _write_bundle(tmp_path / "seg")
    _FakeHttp.posts = []
    monkeypatch.setattr(httpx, "Client", _FakeHttp)
    _client().upload(str(tmp_path / "seg"), force_http=True)
    assert "provenance" not in _FakeHttp.posts[-1]["data"]


# ── showing it ────────────────────────────────────────────────────────────

_META = {
    "provenance": {
        "repo": "github.com/lab/seg",
        "branch": "main",
        "commit": "0123456789abcdef0123",
        "path": "data/a.csv",
        "dirty": True,
        "client_reported": True,
    },
    "scope_path": "s-1/loop-2",
}


def test_ls_long_prints_source_and_scope(capsys) -> None:
    from r4._cli.knowledge_ls import _print_listing

    artifact = {"artifact_id": "a1", "kind": "table", "metadata": _META, "contributions": []}
    _print_listing({"artifacts": [artifact]}, {}, "proj", True)
    out = capsys.readouterr().out
    assert "source: github.com/lab/seg@main 0123456789ab data/a.csv (uncommitted)" in out
    assert "scope:  s-1/loop-2" in out
    _print_listing({"artifacts": [artifact]}, {}, "proj")
    assert "source:" not in capsys.readouterr().out


def test_ls_parses_long() -> None:
    import argparse

    from r4._cli.knowledge_ls import register_ls

    parser = argparse.ArgumentParser()
    register_ls(parser.add_subparsers())
    assert parser.parse_args(["ls", "-l"]).long is True


def test_artifact_show_is_pure_json_even_with_provenance_metadata(capsys) -> None:
    from r4._cli.artifact import _cmd_artifact_show

    http = SimpleNamespace(get=lambda _url: {"id": "a1", "metadata": _META})
    _cmd_artifact_show(SimpleNamespace(artifact_id="a1", as_json=False), http, "/a", None)
    assert json.loads(capsys.readouterr().out)["id"] == "a1"
