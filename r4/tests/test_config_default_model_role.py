"""The stored platform chat role precedes only the built-in model default (D-67)."""

from __future__ import annotations

import pytest

from r4.config import Config, ProfileConfigStore
from r4.providers.litellm import LiteLLMProvider
from r4.source import Source, SourceStore

GATEWAY = "https://gateway.example"
BUILT_IN_MODEL = "svc-chat"


@pytest.fixture(autouse=True)
def isolated_config(tmp_path, monkeypatch):
    """Isolate every model layer and forbid live connect-info lookups."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("R4_GATEWAY_URL", GATEWAY)
    for name in ("R4_CONFIG_HOME", "R4_MODEL", "R4_PROFILE", "R4_SOURCE"):
        monkeypatch.delenv(name, raising=False)

    import r4.project

    monkeypatch.setattr(r4.project, "_project_manager", None)

    def fail_fetch(*args, **kwargs):
        pytest.fail("configuration loading must not fetch connect-info")

    monkeypatch.setattr("r4.service_roles._fetch_connect_info", fail_fetch)


def _add_platform(default_models: dict | None) -> None:
    SourceStore().add(
        Source(
            name="test-platform",
            kind="platform",
            url=GATEWAY,
            default_models=default_models,
        )
    )


def test_platform_chat_role_precedes_the_builtin_default() -> None:
    _add_platform({"chat": "svc-stored-chat"})

    assert Config.from_env().model == "svc-stored-chat"


@pytest.mark.parametrize(
    ("environment_model", "profile_model", "expected"),
    [
        pytest.param("x", None, "x", id="environment"),
        pytest.param(None, "y", "y", id="stored-profile"),
    ],
)
def test_explicit_models_keep_their_precedence(
    monkeypatch, environment_model, profile_model, expected
) -> None:
    _add_platform({"chat": "svc-chat"})
    if environment_model is not None:
        monkeypatch.setenv("R4_MODEL", environment_model)
    if profile_model is not None:
        ProfileConfigStore().save("default", model=profile_model)

    assert Config.from_env().model == expected


def test_missing_platform_chat_role_uses_svc_chat() -> None:
    assert Config().model == BUILT_IN_MODEL
    assert Config.from_env().model == BUILT_IN_MODEL


def test_litellm_provider_defaults_to_chat_role() -> None:
    assert LiteLLMProvider(gateway_url=GATEWAY)._default_model == BUILT_IN_MODEL
    assert (
        LiteLLMProvider(gateway_url=GATEWAY, default_model="explicit-model")._default_model
        == "explicit-model"
    )


def test_public_source_never_supplies_the_fallback() -> None:
    SourceStore().add(
        Source(
            name="public-provider",
            kind="public",
            url=GATEWAY,
            default_models={"chat": "svc-public"},
        )
    )

    assert Config.from_env().model == BUILT_IN_MODEL


@pytest.mark.parametrize(
    "default_models",
    [
        pytest.param({}, id="empty-map"),
        pytest.param({"chat": 7}, id="non-string-chat"),
        pytest.param({"chat": "  "}, id="blank-chat"),
    ],
)
def test_unusable_platform_chat_role_keeps_the_builtin_default(default_models) -> None:
    _add_platform(default_models)

    assert Config.from_env().model == BUILT_IN_MODEL


def test_malformed_source_store_keeps_the_builtin_default(tmp_path) -> None:
    store_path = tmp_path / "xdg" / "r4" / "sources.json"
    store_path.parent.mkdir(parents=True)
    store_path.write_text("{not json", encoding="utf-8")

    assert Config.from_env().model == BUILT_IN_MODEL


def test_source_store_read_failure_keeps_the_builtin_default(monkeypatch) -> None:
    def fail_list(self):
        raise OSError("source store is unreadable")

    monkeypatch.setattr(SourceStore, "list", fail_list)

    assert Config.from_env().model == BUILT_IN_MODEL
