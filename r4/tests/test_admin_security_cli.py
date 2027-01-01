"""ADR-088 admin security label and precision commands (D-61)."""

from __future__ import annotations

import json
from argparse import ArgumentParser

import pytest

from r4.errors import APIError

_LABEL = {
    "label_id": "lbl-1",
    "action_id": "act/2",
    "incident_id": "inc-1",
    "verdict": "correct",
    "labelled_by": "operator",
    "labelled_ts": 1766700000.0,
    "note": "seen in the log",
}

_THRESHOLDS = {"shadow_days": 14, "would_be_actions": 10, "precision": 0.9}
_PRECISION_ROWS = [
    {
        "action": "suspend_token",
        "shadow_days": 15.2,
        "would_be_actions": 12,
        "labelled": 11,
        "correct": 10,
        "wrong": 1,
        "unclear": 0,
        "precision": 0.909,
        "eligible": True,
        "blockers": [],
    },
    {
        "action": "revoke_grant",
        "shadow_days": 15.2,
        "would_be_actions": 12,
        "labelled": 8,
        "correct": 8,
        "wrong": 0,
        "unclear": 0,
        "precision": 1.0,
        "eligible": False,
        "blockers": ["judged_labels_below_10", "watch_off"],
    },
    {
        "action": "quarantine",
        "shadow_days": 2,
        "would_be_actions": 1,
        "labelled": 0,
        "correct": 0,
        "wrong": 0,
        "unclear": 0,
        "precision": None,
        "eligible": False,
        "blockers": ["shadow_days_below_14"],
    },
]


def _report(actions: list[dict], *, watch_on: bool = True) -> dict:
    return {
        "venue": "front",
        "watch_on": watch_on,
        "generated_ts": 1766700001.0,
        "thresholds": _THRESHOLDS,
        "actions": actions,
    }


class _FakeClient:
    def __init__(self, *, prefix="/umrs", label=None, report=None, error=None):
        self._api_prefix = prefix
        self.label = _LABEL if label is None else label
        self.report = _report([]) if report is None else report
        self.error = error
        self.posts = []
        self.gets = []

    def post(self, path, json=None, **kwargs):
        self.posts.append((path, json, kwargs))
        if self.error is not None:
            raise self.error
        return self.label

    def get(self, path, params=None, **kwargs):
        self.gets.append((path, params, kwargs))
        if self.error is not None:
            raise self.error
        return self.report


def _run(monkeypatch, fake: _FakeClient, *argv: str) -> int:
    """Parse through the real admin group, then dispatch with a fake client."""
    import r4.client
    import r4.config
    from r4._cli.admin import AdminGroup

    monkeypatch.setattr(r4.config, "get_config", lambda: object())
    monkeypatch.setattr(r4.client, "Client", lambda config: fake)

    parser = ArgumentParser(prog="r4")
    subparsers = parser.add_subparsers(dest="command", required=True)
    group = AdminGroup()
    group.register(subparsers)
    args = parser.parse_args(["admin", "security", *argv])
    return group.handle(args)


def test_label_posts_encoded_ids_and_note(monkeypatch, capsys):
    fake = _FakeClient()

    rc = _run(
        monkeypatch,
        fake,
        "label",
        "inc-1",
        "act/2",
        "correct",
        "--note",
        "seen in the log",
    )

    assert rc == 0
    assert fake.posts == [
        (
            "/umrs/admin/security/incidents/inc-1/actions/act%2F2/label",
            {"verdict": "correct", "note": "seen in the log"},
            {},
        )
    ]
    output = capsys.readouterr().out
    assert "lbl-1" in output
    assert "correct" in output


def test_label_without_note_omits_note_and_uses_client_prefix(monkeypatch, capsys):
    fake = _FakeClient(prefix="/gw", label={**_LABEL, "note": ""})

    rc = _run(monkeypatch, fake, "label", "inc-1", "act/2", "correct")

    assert rc == 0
    assert fake.posts == [
        (
            "/gw/admin/security/incidents/inc-1/actions/act%2F2/label",
            {"verdict": "correct"},
            {},
        )
    ]
    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("verdict", ["maybe", "Correct", ""])
def test_label_rejects_invalid_verdict_without_a_request(monkeypatch, capsys, verdict):
    fake = _FakeClient()

    rc = _run(monkeypatch, fake, "label", "inc-1", "act-2", verdict)

    assert rc != 0
    assert fake.posts == []
    assert "verdict" in capsys.readouterr().err.lower()


def test_label_rejects_a_501_character_note_without_a_request(monkeypatch, capsys):
    fake = _FakeClient()

    rc = _run(monkeypatch, fake, "label", "inc-1", "act-2", "wrong", "--note", "x" * 501)

    assert rc != 0
    assert fake.posts == []
    assert "500" in capsys.readouterr().err


def test_label_json_prints_the_server_object(monkeypatch, capsys):
    fake = _FakeClient()

    rc = _run(monkeypatch, fake, "label", "inc-1", "act/2", "correct", "--json")

    assert rc == 0
    assert json.loads(capsys.readouterr().out) == _LABEL


def test_precision_with_venue_sends_one_get(monkeypatch, capsys):
    fake = _FakeClient()

    rc = _run(monkeypatch, fake, "precision", "--venue", "front")

    assert rc == 0
    assert fake.gets == [("/umrs/admin/security/precision", {"venue": "front"}, {})]
    assert "no shadow actions yet" in capsys.readouterr().out.lower()


def test_precision_without_venue_sends_no_venue_parameter(monkeypatch, capsys):
    fake = _FakeClient(prefix="/gw")

    rc = _run(monkeypatch, fake, "precision")

    assert rc == 0
    assert fake.gets == [("/gw/admin/security/precision", {}, {})]
    assert capsys.readouterr().err == ""


def _precision_lines(monkeypatch, capsys):
    fake = _FakeClient(report=_report(_PRECISION_ROWS))

    rc = _run(monkeypatch, fake, "precision")

    assert rc == 0
    lines = capsys.readouterr().out.strip().splitlines()
    assert len(lines) == 4
    return lines


def test_precision_prints_eligible_action_row(monkeypatch, capsys):
    lines = _precision_lines(monkeypatch, capsys)

    assert "suspend_token" in lines[1]
    assert "15.2" in lines[1]
    assert "0.909" in lines[1]
    assert "yes" in lines[1]
    assert lines[1].split()[-1] == "-"


def test_precision_prints_blockers_for_ineligible_action(monkeypatch, capsys):
    lines = _precision_lines(monkeypatch, capsys)

    assert "revoke_grant" in lines[2]
    assert "no" in lines[2]
    assert "judged_labels_below_10,watch_off" in lines[2]


def test_precision_prints_dash_for_null_precision(monkeypatch, capsys):
    lines = _precision_lines(monkeypatch, capsys)

    assert lines[3].split()[-3:-1] == ["-", "no"]


def test_precision_watch_off_prints_one_explanatory_line(monkeypatch, capsys):
    fake = _FakeClient(report=_report([], watch_on=False))

    rc = _run(monkeypatch, fake, "precision")

    assert rc == 0
    lines = capsys.readouterr().out.strip().splitlines()
    assert len(lines) == 1
    assert "watch is off" in lines[0].lower()
    assert "nothing is eligible" in lines[0].lower()


def test_precision_empty_actions_prints_one_line_and_succeeds(monkeypatch, capsys):
    fake = _FakeClient(report=_report([]))

    rc = _run(monkeypatch, fake, "precision")

    assert rc == 0
    lines = capsys.readouterr().out.strip().splitlines()
    assert len(lines) == 1
    assert "no shadow actions yet" in lines[0].lower()


def test_precision_json_prints_the_server_object(monkeypatch, capsys):
    report = _report([], watch_on=False)
    fake = _FakeClient(report=report)

    rc = _run(monkeypatch, fake, "precision", "--json")

    assert rc == 0
    assert json.loads(capsys.readouterr().out) == report


def test_precision_403_names_the_venue_admin_requirement(monkeypatch, capsys):
    fake = _FakeClient(error=APIError("denied", status_code=403))

    rc = _run(monkeypatch, fake, "precision")

    assert rc != 0
    assert "not an admin at this venue" in capsys.readouterr().err


def test_precision_404_names_the_missing_gateway_routes(monkeypatch, capsys):
    fake = _FakeClient(error=APIError("not found", status_code=404))

    rc = _run(monkeypatch, fake, "precision")

    assert rc != 0
    assert "gateway does not serve the admin security routes" in capsys.readouterr().err


def test_admin_help_lists_security(capsys):
    from r4._cli.admin import AdminGroup

    parser = ArgumentParser(prog="r4")
    subparsers = parser.add_subparsers(dest="command", required=True)
    AdminGroup().register(subparsers)

    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["admin", "--help"])

    assert exc_info.value.code == 0
    assert "security" in capsys.readouterr().out
