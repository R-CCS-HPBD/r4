"""The shared ``default`` project is no sharing audience (2026-12-04).

``r4 workflow access`` and ``r4 bucket access`` refuse ``project:default``
before a request is sent, in the server's words; ``r4 workflow upload``
prints one note when the current project is ``default``.
"""

from __future__ import annotations

from argparse import Namespace
from types import SimpleNamespace

import pytest

from r4._cli import commons_guard
from r4._cli.bucket import BucketCommand
from r4._cli.workflow import _cmd_access as workflow_access
from r4._cli.workflow import _cmd_upload

REFUSAL = (
    "project:default is the shared starting project of every account, so "
    "sharing with it shares with everyone; share with user:<id> or "
    "circle:<project>/<id>, or register your own project "
    "(r4 project register <id>)"
)


class _AccessClient:
    def __init__(self) -> None:
        self.sent: list = []

    def set_workflow_access(self, name, access):
        self.sent.append(access)
        return {"workflow_name": name, "owner": "u", "access": access}

    def set_bucket_access(self, bucket, access):
        self.sent.append(access)
        return {"bucket": bucket, "owner": "u", "access": access}


def _ns(**kw) -> SimpleNamespace:
    base = {"access_set": None, "private": False}
    base.update(kw)
    return SimpleNamespace(**base)


def _upload_wf(project, accepted: bool = True) -> SimpleNamespace:
    result = SimpleNamespace(workflow_id="wf", status="registered", accepted=accepted)
    parent = SimpleNamespace(config=SimpleNamespace(project_id=project))
    return SimpleNamespace(_parent=parent, upload=lambda **_kw: result)


def _upload_args(as_json: bool = False) -> Namespace:
    return Namespace(path="wf-dir", name=None, as_json=as_json)


def test_the_refusal_is_the_servers_sentence():
    assert commons_guard.COMMONS_SHARE_REFUSAL == REFUSAL


@pytest.mark.parametrize("scopes", [["project:default"], ["user:rin", " project:default "]])
def test_workflow_access_refuses_project_default_before_sending(capsys, scopes):
    client = _AccessClient()
    wf = SimpleNamespace(_parent=client)
    assert workflow_access(wf, _ns(workflow_name="wf1", access_set=scopes)) == 2
    assert client.sent == []
    assert REFUSAL in capsys.readouterr().err


@pytest.mark.parametrize("scopes", [["project:default"], ["circle:lab/a", "project:default"]])
def test_bucket_access_refuses_project_default_before_sending(monkeypatch, capsys, scopes):
    client = _AccessClient()
    monkeypatch.setattr("r4.client.Client", lambda *a, **k: client)
    assert BucketCommand()._access(_ns(bucket="u.default.videos", access_set=scopes)) == 2
    assert client.sent == []
    assert REFUSAL in capsys.readouterr().err


def test_other_scopes_are_still_sent(monkeypatch, capsys):
    client = _AccessClient()
    monkeypatch.setattr("r4.client.Client", lambda *a, **k: client)
    wanted = ["project:default-lab", "user:rin", "circle:default/a"]
    wf = SimpleNamespace(_parent=client)
    assert workflow_access(wf, _ns(workflow_name="wf1", access_set=wanted)) == 0
    assert BucketCommand()._access(_ns(bucket="u.p.videos", access_set=wanted)) == 0
    assert client.sent == [wanted, wanted]
    assert capsys.readouterr().err == ""


def test_private_clears_the_list_whatever_set_names(capsys):
    client = _AccessClient()
    wf = SimpleNamespace(_parent=client)
    args = _ns(workflow_name="wf1", private=True, access_set=["project:default"])
    assert workflow_access(wf, args) == 0
    assert client.sent == [[]]
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("project", ["default", "", None])
def test_upload_from_default_prints_the_private_note(capsys, project):
    assert _cmd_upload(_upload_wf(project), _upload_args()) == 0
    err = capsys.readouterr().err
    assert err.count("\n") == 1
    assert 'shared project "default"' in err and "stays private to you" in err
    assert "user:<id> or circle:<project>/<id>" in err and "r4 project register" in err


def test_upload_from_a_real_project_prints_no_note(capsys):
    assert _cmd_upload(_upload_wf("research"), _upload_args()) == 0
    assert capsys.readouterr().err == ""


def test_a_refused_upload_prints_no_note(capsys):
    assert _cmd_upload(_upload_wf("default", accepted=False), _upload_args()) == 1
    assert "stays private" not in capsys.readouterr().err


def test_the_note_keeps_json_output_clean(capsys):
    assert _cmd_upload(_upload_wf("default"), _upload_args(as_json=True)) == 0
    captured = capsys.readouterr()
    assert "stays private" in captured.err
    assert "note:" not in captured.out


def test_the_note_reads_the_project_of_a_real_workflow_client(capsys):
    """The real ``WorkflowClient`` keeps its config on the parent client; a
    lookup that misses it would print the note in every project."""
    from r4.workflows import WorkflowClient

    result = SimpleNamespace(workflow_id="wf", status="registered", accepted=True)
    for project, noted in (("research", False), ("default", True)):
        wf = WorkflowClient(SimpleNamespace(config=SimpleNamespace(project_id=project)))
        wf.upload = lambda **_kw: result
        assert _cmd_upload(wf, _upload_args()) == 0
        assert ("stays private" in capsys.readouterr().err) is noted
