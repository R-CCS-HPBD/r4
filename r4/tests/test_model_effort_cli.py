"""ADR-129 wave E3: ``r4 model effort``, a model's default reasoning effort.

Precedence: ``--effort``, the model's default, the environment, nothing.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from r4 import config as r4_config
from r4 import model_effort
from r4._cli import _helpers
from r4._cli.model import ModelCommand
from r4._http import HTTPCore
from r4.cli import _build_parser
from r4.companion.agent import ResearchCompanion
from r4.source import Source, get_source_store

KIMI = {"id": "kimi", "supports_reasoning_effort": True, "reasoning_effort_levels": ["low", "high"]}
ENV = "R4_COMPANION_REASONING_EFFORT"


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    """A scratch config with two sources whose model lists answer ``KIMI``."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    for name in (ENV, "R4_SOURCE", "R4_GATEWAY_URL", "R4_MODEL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(r4_config, "_config", None)
    monkeypatch.setattr(HTTPCore, "get", lambda *_a, **_kw: {"data": [KIMI]})
    monkeypatch.setattr(_helpers, "_preflight_check", lambda **_kw: pytest.fail("preflight ran"))
    for name, provider in (("far", None), ("near", None), ("oll", "ollama")):
        url = f"https://{name}.test/v1"
        get_source_store().add(Source(name=name, kind="public", url=url, provider=provider))


@pytest.fixture
def effort(capsys):
    """``r4 model effort ARGV``: ``(exit code, stdout, stderr)``."""

    def go(*argv: str) -> tuple[int, str, str]:
        code = ModelCommand().handle(_build_parser().parse_args(["model", "effort", *argv]))
        out = capsys.readouterr()
        return code, out.out, out.err

    return go


def _agent(model: str, effort: str | None = None) -> ResearchCompanion:
    client: Any = SimpleNamespace(config=r4_config.get_config())
    return ResearchCompanion(client, model=model, reasoning_effort=effort)


def _sent(agent: ResearchCompanion) -> Any:
    return agent._sampling().get("reasoning_effort")


def test_set_list_and_unset(effort) -> None:
    code, out, err = effort("set", "kimi", "high", "--source", "far")
    assert (code, out, err) == (0, "Default reasoning effort of far/kimi: high.\n", "")
    assert json.loads(effort("list", "--json")[1]) == {
        "efforts": {"far/kimi": "high"},
        "environment": None,
    }
    assert "far/kimi" in effort("list")[1]
    assert effort("unset", "kimi@far")[0] == 0
    assert effort("unset", "kimi@far")[0] == 1
    assert model_effort.load_efforts() == {}


@pytest.mark.parametrize(
    ("argv", "reason"),
    [
        (("kimi@far", "max"), "low, high"),
        (("kimi@oll", "high"), "does not send a reasoning effort"),
        (("kimi@absent", "high"), "not found"),
        (("kimi@far", "high", "--source", "near"), "different sources"),
        (("house@far", "deep"), "must be one of"),
    ],
)
def test_a_default_that_cannot_be_sent_is_not_stored(effort, argv, reason: str) -> None:
    code, _, err = effort("set", *argv)
    assert code == 2 and reason in err
    assert model_effort.load_efforts() == {}


def test_an_unknown_model_is_stored_with_the_notice(effort) -> None:
    code, _, err = effort("set", "house@far", "max")
    assert code == 0 and "not known to be honoured" in err
    assert model_effort.load_efforts() == {"far/house": "max"}


def test_precedence_flag_then_model_then_environment(effort, monkeypatch) -> None:
    monkeypatch.setenv(ENV, "medium")
    agent = _agent("kimi@far")
    assert _sent(agent) == "medium"
    effort("set", "kimi", "low", "--source", "near")
    assert _sent(agent) == "medium"  # another source's default
    model_effort.set_effort(agent.client, "kimi", "default")
    assert _sent(agent) is None  # every source's: send none, over the environment
    effort("set", "kimi", "high", "--source", "far")
    assert _sent(agent) == "high"
    assert _sent(_agent("kimi@far", "low")) == "low"
    assert _sent(_agent("kimi@far", "default")) is None
    assert _sent(_agent("other@far")) == "medium"


def test_a_sub_agent_on_another_model_follows_its_own_default(effort) -> None:
    effort("set", "kimi", "high", "--source", "far")
    parent = _agent("kimi@far")
    assert _sent(parent._new_subagent("kimi@far")) == "high"
    assert _sent(parent._new_subagent("other@far")) is None
    assert _sent(_agent("kimi@far", "low")._new_subagent("other@far")) == "low"


def test_the_headless_commands_settle_the_models_default(effort) -> None:
    client: Any = SimpleNamespace(
        config=r4_config.get_config(),
        honours_reasoning_effort=lambda _model: True,
        model_entry=lambda _model: KIMI,
    )
    assert model_effort.sends_nothing(None)
    effort("set", "kimi", "high", "--source", "far")
    assert not model_effort.sends_nothing(None)
    assert model_effort.effective(client, "kimi@far", None) == ("high", "")
    assert model_effort.effective(client, "kimi@far", "low") == ("low", "")
