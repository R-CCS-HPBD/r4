"""A login changes the platform in use, never the selected public model source.

2026-12-22: ``r4 login`` to a UMRS deployment replaced an active public
source, so its models stopped working until it was selected again; and while
a public source was active, the platform fell back to the profile's gateway.
"""

from __future__ import annotations

import json
from argparse import Namespace

import pytest

from r4._cli.onboard import _sync_onboard_source
from r4._cli.source import SourceCommand
from r4.config import Config
from r4.source import Source, get_source_store, resolve_active_platform_source

AI4S = "https://gw.example/ai4s"
BDRT = "https://gw.example/bdrt"


@pytest.fixture(autouse=True)
def _no_env_routing(monkeypatch):
    for name in ("R4_MODEL", "R4_SOURCE", "R4_GATEWAY_URL", "R4_API_KEY", "R4_PROJECT_ID"):
        monkeypatch.delenv(name, raising=False)


def _registered():
    store = get_source_store()
    store.add(Source(name="pub", kind="public", url="https://llm.example/v1", api_key="sk-pub"))
    store.add(
        Source(name="ai4s", kind="platform", url=AI4S, project="proj", default_model="ai4s-model")
    )
    store.add(Source(name="bdrt", kind="platform", url=BDRT, api_key="sk-bdrt"))
    return store


def test_first_platform_add_becomes_the_platform_in_use() -> None:
    store = get_source_store()
    store.add(Source(name="pub", kind="public", url="https://llm.example/v1"))
    assert store.get_active_platform() is None

    store.set_active("pub")
    store.add(Source(name="ai4s", kind="platform", url=AI4S))
    assert store.get_active_platform() == "ai4s"
    assert store.get_active() == "pub"

    store.add(Source(name="bdrt", kind="platform", url=BDRT))
    assert store.get_active_platform() == "ai4s"
    assert store.get_active() == "pub"


def test_a_login_keeps_the_selected_public_source(capsys) -> None:
    store = _registered()
    store.set_active("pub")

    _sync_onboard_source("ai4s", AI4S, "sk-new")

    assert store.get_active() == "pub"
    assert store.get_active_platform() == "ai4s"
    out = capsys.readouterr().out
    assert "Models still come from source 'pub'" in out
    assert "r4 source use ai4s" in out


def test_a_login_with_no_public_source_selected_selects_the_platform(capsys) -> None:
    store = _registered()
    store.set_active("bdrt")

    _sync_onboard_source("ai4s", AI4S, "sk-new")

    assert store.get_active() == "ai4s"
    assert "Models still come" not in capsys.readouterr().out


def test_the_platform_stays_in_use_beside_a_public_source() -> None:
    store = _registered()
    store.set_active("ai4s")
    profile_model = Config().model
    store.set_active("pub")

    config = Config.from_env()

    assert config.gateway_url == AI4S
    assert config.project_id == "proj"
    assert config.model != "ai4s-model"
    assert profile_model != "ai4s-model"


def test_a_registry_written_before_the_split_keeps_its_platform() -> None:
    store = _registered()
    data = store._load()
    data.pop("active_platform", None)
    data["active"] = "ai4s"
    store._save(data)

    assert store.get_active_platform() == "ai4s"
    store.set_active("pub")
    assert store.get_active_platform() == "ai4s"


def test_selecting_a_platform_source_selects_both() -> None:
    store = _registered()
    store.set_active("ai4s")
    store.set_active("pub")
    store.set_active("bdrt")

    assert (store.get_active(), store.get_active_platform()) == ("bdrt", "bdrt")


def test_clearing_the_active_source_clears_the_platform_too() -> None:
    store = _registered()
    store.set_active("ai4s")
    store.set_active(None)

    assert store.get_active() is None
    assert store.get_active_platform() is None


@pytest.mark.parametrize(
    ("removed", "active", "platform"), [("pub", "ai4s", "ai4s"), ("ai4s", "pub", None)]
)
def test_removing_one_side_leaves_the_other(removed, active, platform) -> None:
    store = _registered()
    store.set_active("ai4s")
    store.set_active("pub")
    store.remove(removed)

    assert store.get_active() == active
    assert store.get_active_platform() == platform


def test_an_env_gateway_outranks_the_stored_platform(monkeypatch) -> None:
    store = _registered()
    store.set_active("ai4s")
    monkeypatch.setenv("R4_GATEWAY_URL", BDRT)
    monkeypatch.setenv("R4_SOURCE", "pub")

    assert resolve_active_platform_source() is None
    assert Config.from_env().gateway_url == BDRT


def test_the_listing_names_both(capsys) -> None:
    store = _registered()
    store.set_active("ai4s")
    SourceCommand()._handle_use(Namespace(name="pub"))
    assert "stays: ai4s" in capsys.readouterr().out

    SourceCommand()._handle_list(Namespace(remote=False, as_json=False))
    out = capsys.readouterr().out
    assert "Active: pub" in out
    assert "Platform (projects, jobs, files): ai4s" in out

    SourceCommand()._handle_list(Namespace(remote=False, as_json=True))
    rows = {row["name"]: row for row in json.loads(capsys.readouterr().out)}
    assert rows["pub"]["active"] and not rows["pub"]["active_platform"]
    assert rows["ai4s"]["active_platform"] and not rows["ai4s"]["active"]


def test_a_sensitive_project_still_refuses_a_public_source(monkeypatch) -> None:
    """The split must not open the ADR-062 gate: the project on the platform in
    use decides, also while the public source is the selected one."""
    from r4.client import Client
    from r4.errors import R4Error

    store = _registered()
    store.set_active("ai4s")
    store.set_active("pub")
    client = Client(config=Config.from_env())
    monkeypatch.setattr(client, "get", lambda *a, **k: {"project": {"data_class": "sensitive"}})

    with pytest.raises(R4Error, match="refused"):
        client._resolve_gated_route("m@pub")
