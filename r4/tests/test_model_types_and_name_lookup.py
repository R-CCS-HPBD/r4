"""Model types reranker/ocr/vlm in the CLI, and name lookup past the first page (2026-11-02)."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from r4.config import Config, DeployMode, TransportMode
from r4.models import MODEL_TYPE_CHOICES, ModelClient, ModelType


def test_cli_type_choices_include_the_service_tier_types():
    assert set(MODEL_TYPE_CHOICES) == {"llm", "embedding", "vision", "reranker", "ocr", "vlm"}
    assert ModelType("reranker") is ModelType.RERANKER


@pytest.mark.parametrize("model_type", ["reranker", "ocr", "vlm"])
def test_register_accepts_the_new_types(model_type):
    from r4.cli import _build_parser

    args = _build_parser().parse_args(
        ["model", "register", "M", "--path", "/models/M", "--type", model_type]
    )
    assert args.model_type == model_type


def _client_with(names: list[str], calls: list[tuple[int, int]]) -> ModelClient:
    client = ModelClient(
        config=Config(
            deploy_mode=DeployMode.HPC_LOCAL,
            transport_mode=TransportMode.DIRECT,
            umrs_username="alice",
        )
    )
    transport = MagicMock(is_connected=True)

    def request_model_list(username: str, filters: dict[str, int]):
        assert username == "alice"
        limit, offset = filters["limit"], filters["offset"]
        calls.append((limit, offset))
        models = [
            {
                "model_id": name,
                "name": name,
                "scope": "user",
                "model_type": "llm",
                "storage_path": f"/models/{name}",
                "owner_id": username,
            }
            for name in names[offset : offset + limit]
        ]
        return {"status": "ok", "models": models}

    transport.request_model_list.side_effect = request_model_list
    client._umrs_transport = transport
    return client


def test_name_lookup_finds_a_model_past_the_first_page():
    names = [f"m{i}" for i in range(450)] + ["Qwen3-Reranker-0.6B"]
    calls: list[tuple[int, int]] = []
    found = _client_with(names, calls).get_model_by_name("Qwen3-Reranker-0.6B")
    assert found is not None and found.name == "Qwen3-Reranker-0.6B"
    assert [offset for _, offset in calls] == [0, 200, 400]


def test_name_lookup_stops_on_a_short_page():
    calls: list[tuple[int, int]] = []
    assert _client_with(["a", "b"], calls).get_model_by_name("missing") is None
    assert len(calls) == 1
