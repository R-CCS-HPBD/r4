"""``r4 workflow upload --scope {user,system}`` (2026-12-04).

UMRS has taken a ``scope`` form field on the upload route for a long time
(``system`` from admins only), but the client never sent one, so a
system-scope workflow could only be registered with a hand-made HTTP POST.

Also pinned here, through the CLI handler: a folder upload without
``--name`` registers workflow.json's ``name``, never the folder name.
"""

from __future__ import annotations

import argparse
import json
import os
from argparse import Namespace
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from r4._cli import workflow as cli
from r4.errors import R4Error
from r4.workflows import WorkflowClient

_MANIFEST = {
    "name": "userpath-hello",
    "version": "1.0.0",
    "description": "One step writes a small JSON result file.",
    "source": {"type": "uploaded", "path": "."},
    "execution_mode": "slurm",
    "steps": [{"name": "hello", "entrypoint": "steps:Hello", "depends_on": []}],
}


@pytest.fixture(autouse=True)
def _isolate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for key in [k for k in os.environ if k.startswith("GIT_")]:
        monkeypatch.delenv(key, raising=False)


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
        body = {"status": "ok", "accepted": True, "version": "1.0.0", "source_path": "/s"}
        return SimpleNamespace(json=lambda: body, status_code=202)


@pytest.fixture
def http(monkeypatch: pytest.MonkeyPatch) -> type[_FakeHttp]:
    import httpx

    _FakeHttp.posts = []
    monkeypatch.setattr(httpx, "Client", _FakeHttp)
    return _FakeHttp


def _bundle(tmp_path: Path, folder: str = "hello") -> Path:
    bundle = tmp_path / folder
    bundle.mkdir()
    (bundle / "workflow.json").write_text(json.dumps(_MANIFEST), encoding="utf-8")
    (bundle / "steps.py").write_text("class Hello: pass\n", encoding="utf-8")
    return bundle


def _client() -> WorkflowClient:
    from r4.config import Config, TransportMode

    parent = MagicMock()
    parent.config = Config(
        project_id="p",
        gateway_url="http://gw:8000",
        umrs_username="admin",
        transport_mode=TransportMode.DIRECT,
    )
    parent._build_headers.return_value = {}
    return WorkflowClient(parent)


def _parse(*argv: str) -> Namespace:
    parser = argparse.ArgumentParser()
    cli.WorkflowCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["workflow", "upload", *argv])


def test_the_parser_takes_scope_and_defaults_to_user() -> None:
    assert _parse("wf").scope == "user"
    assert _parse("wf", "--scope", "system").scope == "system"
    with pytest.raises(SystemExit):
        _parse("wf", "--scope", "project")


def test_a_system_upload_sends_the_scope_field(tmp_path: Path, http: type[_FakeHttp]) -> None:
    _client().upload(str(_bundle(tmp_path)), scope="system", force_http=True)
    assert http.posts[-1]["data"]["scope"] == "system"


def test_a_system_upload_never_takes_the_zmq_path(tmp_path: Path, http: type[_FakeHttp]) -> None:
    """The ZMQ upload has no scope field: it would register a user row."""
    client = _client()
    router = MagicMock()
    client._parent.router = router  # what WorkflowClient._router returns
    client.upload(str(_bundle(tmp_path)), scope="system")
    assert not router.execute.called
    assert len(http.posts) == 1
    assert http.posts[0]["data"]["scope"] == "system"


def test_a_user_upload_still_goes_through_the_transport_router(tmp_path: Path) -> None:
    client = _client()
    router = MagicMock()
    client._parent.router = router
    client.upload(str(_bundle(tmp_path)))
    assert router.execute.call_args.args[0] == "workflow_upload"


def test_a_plain_upload_sends_no_scope_field(tmp_path: Path, http: type[_FakeHttp]) -> None:
    """UMRS defaults to ``user``: a plain upload's form stays as it was."""
    _client().upload(str(_bundle(tmp_path)), force_http=True)
    assert "scope" not in http.posts[-1]["data"]


def test_an_unknown_scope_is_refused_before_any_request(
    tmp_path: Path, http: type[_FakeHttp]
) -> None:
    with pytest.raises(R4Error, match="scope must be one of user, system"):
        _client().upload(str(_bundle(tmp_path)), scope="project", force_http=True)
    assert http.posts == []


def test_the_cli_passes_the_scope_and_prints_it(capsys: pytest.CaptureFixture[str]) -> None:
    wf = MagicMock()
    wf.upload.return_value = SimpleNamespace(
        workflow_id="demo-hello", version="1.0.0", status="ok", accepted=True, error=None
    )
    rc = cli._cmd_upload(wf, _parse("demo-hello", "--scope", "system"))
    assert rc == 0
    assert wf.upload.call_args.kwargs["scope"] == "system"
    assert "scope       : system" in capsys.readouterr().out


def test_the_cli_prints_no_scope_line_for_a_user_upload(
    capsys: pytest.CaptureFixture[str],
) -> None:
    wf = MagicMock()
    wf.upload.return_value = SimpleNamespace(
        workflow_id="x", version="1.0.0", status="ok", accepted=True, error=None
    )
    assert cli._cmd_upload(wf, Namespace(path="x", name=None, as_json=False)) == 0
    assert wf.upload.call_args.kwargs["scope"] == "user"
    assert "scope" not in capsys.readouterr().out


@pytest.mark.parametrize("folder", ["hello", "workflow_staged", "workflow_vision"])
def test_the_cli_upload_of_a_folder_registers_the_manifest_name(
    tmp_path: Path, http: type[_FakeHttp], capsys: pytest.CaptureFixture[str], folder: str
) -> None:
    """A bundle declaring ``userpath-hello`` is registered under that manifest
    name even when its directory is ``workflow_staged`` or ``workflow_vision``.
    The form field, archive filename and printed id must never inherit the
    directory name (the client has done so since the 2026-11-23 dry-run fix;
    this pins it at the CLI handler, with no ``--name``.)"""
    wf = _client()
    wf.upload = partial(wf.upload, force_http=True)  # type: ignore[method-assign]
    args = Namespace(path=str(_bundle(tmp_path, folder=folder)), name=None, as_json=False)
    assert cli._cmd_upload(wf, args) == 0
    sent = http.posts[-1]
    assert sent["data"]["workflow_name"] == "userpath-hello"
    assert sent["files"]["file"][0] == "userpath-hello.zip"
    assert "workflow_id : userpath-hello" in capsys.readouterr().out
