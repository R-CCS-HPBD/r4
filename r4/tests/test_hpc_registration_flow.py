"""Named-site registration offered by a gated workflow trigger (ADR-135 D-4).

Every boundary is mocked: terminal answers, the existing add/link handlers,
the proposal, and signing.  These tests never contact a site or read a real
key or credential.
"""

from __future__ import annotations

from argparse import Namespace
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4 import hpc_intents as intents
from r4 import hpc_registration as registration
from r4 import hpc_signing as signing
from r4.knowledge import COMPANION_SHELL_ENV

SITE = "example-site"
DOMAIN = "gate.example.invalid"
PROJECT = "project-1"
ACCOUNT = "typed-allocation"


def _request(*, project: str | None = PROJECT) -> intents.TriggerRequest:
    return intents.TriggerRequest("workflow", None, {}, [], project, site=SITE, yes=True)


def _person_terminal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(signing, "_stdin_is_tty", lambda: True)


def _answers(monkeypatch: pytest.MonkeyPatch, values: list[str]) -> list[str]:
    prompts: list[str] = []
    answers = iter(values)

    def ask(prompt: str) -> str:
        prompts.append(prompt)
        return next(answers)

    monkeypatch.setattr("builtins.input", ask)
    return prompts


def test_register_runs_add_and_link_after_interactive_answers(monkeypatch):
    _person_terminal(monkeypatch)
    prompts = _answers(
        monkeypatch,
        ["y", "login.example.invalid", "ed25519", "n", PROJECT, ACCOUNT],
    )
    registered = {"done": False}
    add_calls: list[Namespace] = []
    link_calls: list[Namespace] = []

    def add(args: Namespace) -> int:
        add_calls.append(args)
        registered["done"] = True
        return 0

    def link(args: Namespace) -> int:
        link_calls.append(args)
        return 0

    monkeypatch.setattr(registration, "_add", add)
    monkeypatch.setattr(registration, "_link", link)
    monkeypatch.setattr(
        intents,
        "read_site_record",
        lambda _site: {"domain": DOMAIN} if registered["done"] else {},
    )
    monkeypatch.setattr(intents, "prepare", lambda *_args: (SimpleNamespace(intent_id="run-1"), []))
    monkeypatch.setattr(intents, "render_summary", lambda *_args, **_kwargs: "summary")
    monkeypatch.setattr(intents, "sign_intent", lambda *_args, **_kwargs: "signature")
    monkeypatch.setattr(intents, "trigger_body", lambda *_args: {"signed": True})
    client = SimpleNamespace(
        hpc_account=MagicMock(return_value={"account": {}, "links": []}),
        workflow_trigger_signed=MagicMock(return_value={"run_id": "run-1"}),
    )

    result = intents.run_gated_trigger(
        client, _request(project=None), confirm=lambda _prompt: True, out=lambda _text: None
    )

    assert result == {"run_id": "run-1", "intent_id": "run-1"}
    assert len(add_calls) == len(link_calls) == 1
    assert vars(add_calls[0]) == {
        "site": SITE,
        "ssh": "login.example.invalid",
        "key_type": "ed25519",
        "manual": False,
        "home": None,
    }
    assert vars(link_calls[0]) == {"site": SITE, "project": PROJECT, "account": ACCOUNT}
    assert client.workflow_trigger_signed.call_count == 1
    assert "Slurm account (required; no default): " in prompts
    assert not any("typed-allocation" in prompt for prompt in prompts)


def test_agent_session_refuses_before_registration_prompt(monkeypatch):
    monkeypatch.setenv(COMPANION_SHELL_ENV, "1")
    monkeypatch.setattr(signing, "_stdin_is_tty", lambda: True)
    monkeypatch.setattr(registration, "_confirm", lambda _prompt: pytest.fail("no prompt"))
    monkeypatch.setattr(registration, "_add", lambda _args: pytest.fail("no add"))
    monkeypatch.setattr(registration, "_link", lambda _args: pytest.fail("no link"))
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match="person's act"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)

    client.hpc_account.assert_not_called()


def test_slurm_account_is_required_and_has_no_prefill(monkeypatch):
    prompts = _answers(monkeypatch, ["login.example.invalid", "sk", "n", ""])

    assert registration._answers(SITE, PROJECT) is None
    account_prompt = prompts[-1]
    assert account_prompt == "Slurm account (required; no default): "
    assert "[" not in account_prompt
    assert "default" not in account_prompt.lower().replace("no default", "")
    assert ACCOUNT not in account_prompt


def test_declining_registration_keeps_actionable_refusal(monkeypatch, capsys):
    _person_terminal(monkeypatch)
    monkeypatch.setattr(registration, "_confirm", lambda _prompt: False)
    monkeypatch.setattr(registration, "_add", lambda _args: pytest.fail("no add"))
    monkeypatch.setattr(intents, "read_site_record", lambda _site: {})
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match=r"r4 hpc add example-site"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)
    assert "Register your HPC account" not in capsys.readouterr().out


def test_failed_add_does_not_link_or_sign(monkeypatch):
    _person_terminal(monkeypatch)
    _answers(monkeypatch, ["y", "login.example.invalid", "sk", "n", PROJECT, ACCOUNT])
    monkeypatch.setattr(registration, "_add", lambda _args: 1)
    monkeypatch.setattr(registration, "_link", lambda _args: pytest.fail("no link"))
    monkeypatch.setattr(intents, "read_site_record", lambda _site: {})
    sign = MagicMock()
    monkeypatch.setattr(intents, "sign_intent", sign)
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match=r"r4 hpc add example-site"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)
    sign.assert_not_called()


def test_home_site_missing_account_keeps_existing_refusal(monkeypatch):
    _person_terminal(monkeypatch)
    monkeypatch.setattr(registration, "_confirm", lambda _prompt: pytest.fail("no home prompt"))
    client = SimpleNamespace(hpc_account=MagicMock(return_value={"account": {}, "links": []}))
    request = intents.TriggerRequest("workflow", None, {}, [], PROJECT, yes=True)

    with pytest.raises(signing.HpcSigningError, match="no HPC account at this site"):
        intents.run_gated_trigger(client, request, confirm=lambda _prompt: True)
    client.hpc_account.assert_called_once_with()


def test_registered_account_has_no_registration_prompt(monkeypatch):
    _person_terminal(monkeypatch)
    monkeypatch.setattr(
        registration, "_confirm", lambda _prompt: pytest.fail("no registration prompt")
    )
    monkeypatch.setattr(intents, "read_site_record", lambda _site: {"domain": DOMAIN})
    monkeypatch.setattr(intents, "fork_refusal", lambda *_args: None)
    proposal = SimpleNamespace(intent_id="intent-1")
    monkeypatch.setattr(intents, "prepare", lambda *_args: (proposal, []))
    monkeypatch.setattr(intents, "render_summary", lambda *_args, **_kwargs: "summary")
    monkeypatch.setattr(intents, "sign_intent", lambda *_args, **_kwargs: "signature")
    monkeypatch.setattr(intents, "trigger_body", lambda *_args: {})
    client = SimpleNamespace(
        hpc_account=MagicMock(return_value={"account": {"login": "person"}}),
        workflow_trigger_signed=MagicMock(return_value={"run_id": "run-1"}),
    )

    answer = intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)

    assert answer == {"run_id": "run-1", "intent_id": "intent-1"}
    client.workflow_trigger_signed.assert_called_once_with("workflow", {})


def test_eof_declines_without_add_or_signing(monkeypatch):
    _person_terminal(monkeypatch)

    def closed_input(_prompt: str) -> str:
        raise EOFError

    monkeypatch.setattr("builtins.input", closed_input)
    monkeypatch.setattr(registration, "_add", lambda _args: pytest.fail("no add"))
    monkeypatch.setattr(intents, "read_site_record", lambda _site: {})
    sign = MagicMock()
    monkeypatch.setattr(intents, "sign_intent", sign)
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match=r"r4 hpc add example-site"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)
    sign.assert_not_called()


def test_non_terminal_refuses_before_registration_prompt(monkeypatch):
    monkeypatch.delenv(COMPANION_SHELL_ENV, raising=False)
    monkeypatch.setattr(signing, "_stdin_is_tty", lambda: False)
    monkeypatch.setattr(registration, "_confirm", lambda _prompt: pytest.fail("no prompt"))
    monkeypatch.setattr(registration, "_add", lambda _args: pytest.fail("no add"))
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match="needs a terminal"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)
    client.hpc_account.assert_not_called()


@pytest.mark.parametrize("failed_handler", ["add", "link"])
def test_failed_add_or_link_stops_before_signing(monkeypatch, failed_handler):
    _person_terminal(monkeypatch)
    monkeypatch.setattr(registration, "_confirm", lambda _prompt: True)
    monkeypatch.setattr(
        registration,
        "_answers",
        lambda _site, _project: Namespace(
            site=SITE,
            ssh="login.example.invalid",
            key_type="sk",
            manual=False,
            home=None,
            project=PROJECT,
            account=ACCOUNT,
        ),
    )
    add = MagicMock(return_value=1 if failed_handler == "add" else 0)
    link = MagicMock(return_value=1)
    monkeypatch.setattr(registration, "_add", add)
    monkeypatch.setattr(registration, "_link", link)
    monkeypatch.setattr(intents, "read_site_record", lambda _site: {})
    sign = MagicMock()
    monkeypatch.setattr(intents, "sign_intent", sign)
    client = SimpleNamespace(hpc_account=MagicMock())

    with pytest.raises(signing.HpcSigningError, match=r"r4 hpc add example-site"):
        intents.run_gated_trigger(client, _request(), confirm=lambda _prompt: True)
    sign.assert_not_called()
    if failed_handler == "add":
        link.assert_not_called()
