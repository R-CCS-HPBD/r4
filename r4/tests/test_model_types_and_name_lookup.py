"""Model types reranker/ocr/vlm in the CLI, and name lookup past the first page (2026-11-02)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from r4.config import Config, DeployMode, TransportMode
from r4.models import MODEL_TYPE_CHOICES, ModelClient, ModelInfo, ModelScope, ModelType


def test_cli_type_choices_include_science_and_the_service_tier_types():
    assert set(MODEL_TYPE_CHOICES) == {
        "llm",
        "embedding",
        "vision",
        "reranker",
        "ocr",
        "vlm",
        "science",
    }
    assert ModelType("reranker") is ModelType.RERANKER
    assert ModelType("science") is ModelType.SCIENCE


def _model_with_type(model_type: str) -> ModelInfo:
    return ModelInfo.from_dict(
        {
            "model_id": f"model-{model_type}",
            "name": f"model-{model_type}",
            "scope": "user",
            "model_type": model_type,
            "storage_path": f"/models/{model_type}",
            "status": "available",
        }
    )


@pytest.mark.parametrize("server_type", ["science", "something-new"])
def test_model_info_preserves_science_and_unknown_type(server_type):
    model = _model_with_type(server_type)

    assert model.model_type.value == server_type
    assert ModelType(server_type) is model.model_type


def test_model_list_text_and_json_include_science_and_unknown_type(capsys):
    from r4._cli.model import _emit_model_list_json, _print_model_list_without_public

    models = [_model_with_type("science"), _model_with_type("something-new")]
    _print_model_list_without_public(models)
    text_output = capsys.readouterr().out
    _emit_model_list_json(models, [], "")
    json_output = json.loads(capsys.readouterr().out)

    for model in models:
        assert model.name in text_output
        assert model.model_type.value in text_output
    assert [entry["type"] for entry in json_output] == ["science", "something-new"]


def test_endpoint_up_refuses_science_model(monkeypatch, capsys):
    from r4._cli.endpoint import _cmd_endpoint_up
    from r4.cli import _build_parser

    client = MagicMock()
    client.get_model_by_name.return_value = SimpleNamespace(
        model_type=SimpleNamespace(value="science")
    )
    args = _build_parser().parse_args(["endpoint", "up", "--model", "model-science"])
    provision = MagicMock(return_value={"status": "pending", "instance_id": "e1"})
    monkeypatch.setattr("r4._cli.endpoint._provision_endpoint", provision)

    with pytest.raises(SystemExit) as exc_info:
        _cmd_endpoint_up(args, client)

    assert exc_info.value.code == 1
    provision.assert_not_called()
    assert (
        "A science model runs as a job with `umrs model run`, not as an endpoint."
        in capsys.readouterr().err
    )


def test_endpoint_picker_excludes_science_and_unknown_type(monkeypatch):
    from r4._cli._helpers import _available_models_for_picker

    client = MagicMock()
    client.list_models.return_value = [
        _model_with_type(model_type)
        for model_type in (
            "llm",
            "embedding",
            "vision",
            "reranker",
            "ocr",
            "vlm",
            "science",
            "something-new",
        )
    ]
    monkeypatch.setattr("r4.models.ModelClient", lambda: client)
    monkeypatch.setattr("r4.source.get_platform_sources", lambda: [])

    models = _available_models_for_picker(None)

    assert [model.model_type.value for model in models] == [
        "llm",
        "embedding",
        "vision",
        "reranker",
        "ocr",
        "vlm",
    ]


def test_model_register_science_refuses_and_names_umrs_register(capsys):
    from r4._cli.model import _cmd_model_register
    from r4.cli import _build_parser

    args = _build_parser().parse_args(
        ["model", "register", "M", "--path", "/models/M", "--type", "science"]
    )
    client = MagicMock()

    assert _cmd_model_register(args, client) == 1
    assert capsys.readouterr().err == (
        "Science models require a script block; register them with `umrs model register`.\n"
    )
    client.register_model.assert_not_called()


def test_model_register_science_refuses_before_preflight(monkeypatch, capsys):
    from r4._cli.model import ModelCommand
    from r4.cli import _build_parser

    args = _build_parser().parse_args(
        ["model", "register", "M", "--path", "/models/M", "--type", "science"]
    )
    monkeypatch.setattr(
        "r4._cli._helpers._preflight_check",
        lambda **_: pytest.fail("science registration must not need endpoint preflight"),
    )

    assert ModelCommand().handle(args) == 1
    assert "umrs model register" in capsys.readouterr().err


def test_science_shortcut_leaves_commands_without_model_type_unchanged(monkeypatch):
    from r4._cli.model import ModelCommand

    monkeypatch.setattr("r4.source.resolve_active_source", lambda _: None)
    monkeypatch.setattr("r4._cli._helpers._preflight_check", lambda **_: None)
    monkeypatch.setattr("r4._cli.model.cmd_model", lambda _: 0)
    args = SimpleNamespace(model_command="info", endpoint_source=None)

    assert ModelCommand().handle(args) == 0


@pytest.mark.parametrize("model_type", ["reranker", "ocr", "vlm"])
def test_register_accepts_the_new_types(model_type):
    from r4.cli import _build_parser

    args = _build_parser().parse_args(
        ["model", "register", "M", "--path", "/models/M", "--type", model_type]
    )
    assert args.model_type == model_type


def _client_with(
    names: list[str],
    calls: list[tuple[int, int]],
    pages: dict[int, list[str]] | None = None,
) -> ModelClient:
    client = ModelClient(
        config=Config(
            deploy_mode=DeployMode.HPC_LOCAL,
            transport_mode=TransportMode.DIRECT,
            umrs_username="alice",
        )
    )
    client._is_umrs_direct = True
    client._http_core = MagicMock()

    def list_models(_url: str, *, params: dict[str, int | str], timeout: int):
        assert timeout == 30
        limit, offset = int(params["limit"]), int(params["offset"])
        calls.append((limit, offset))
        if pages is None:
            page_names = names[offset : offset + limit]
        else:
            page_names = pages.get(offset, [])
        models = [
            {
                "model_id": name,
                "name": name,
                "scope": "user",
                "model_type": "llm",
                "storage_path": f"/models/{name}",
                "owner_id": "alice",
            }
            for name in page_names
        ]
        return {"status": "ok", "models": models}

    client._http_core.get.side_effect = list_models
    return client


def test_name_lookup_finds_a_model_past_the_first_page():
    names = [f"m{i}" for i in range(450)] + ["Qwen3-Reranker-0.6B"]
    calls: list[tuple[int, int]] = []
    found = _client_with(names, calls).get_model_by_name("Qwen3-Reranker-0.6B")
    assert found is not None and found.name == "Qwen3-Reranker-0.6B"
    assert [offset for _, offset in calls] == [0, 200, 400]


def test_name_lookup_scope_filter_does_not_stop_before_later_match():
    calls: list[tuple[int, int]] = []
    client = _client_with([], calls, pages={0: ["other"], 200: ["target"]})

    found = client.get_model_by_name("target", scope=ModelScope.USER)

    assert found is not None and found.name == "target"
    assert [offset for _, offset in calls] == [0, 200]


def test_name_lookup_filtered_empty_page_terminates():
    calls: list[tuple[int, int]] = []
    client = _client_with([], calls, pages={0: ["other"], 200: []})

    assert client.get_model_by_name("missing", project_id="project-1") is None
    assert [offset for _, offset in calls] == [0, 200]


def test_name_lookup_stops_on_a_short_page():
    calls: list[tuple[int, int]] = []
    assert _client_with(["a", "b"], calls).get_model_by_name("missing") is None
    assert len(calls) == 1
