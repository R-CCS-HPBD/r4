"""Model catalog reads use HTTPS in both direct and gateway modes."""

from unittest.mock import MagicMock

from r4.config import Config, DeployMode, TransportMode
from r4.models import ModelClient, ModelScope, ModelStatus, ModelType


def _model_row(
    name: str,
    *,
    scope: str = "user",
    model_type: str = "llm",
    status: str = "available",
) -> dict:
    return {
        "model_id": name,
        "name": name,
        "scope": scope,
        "model_type": model_type,
        "status": status,
        "storage_ref": f"/models/{name}",
    }


def _client(*, direct: bool, rows: list[dict]) -> ModelClient:
    client = ModelClient(
        config=Config(
            gateway_url="http://umrs.test" if direct else "http://gateway.test",
            deploy_mode=DeployMode.HPC_LOCAL if direct else DeployMode.CLOUD,
            transport_mode=TransportMode.DIRECT if direct else TransportMode.GATEWAY,
        )
    )
    client._is_umrs_direct = direct
    client._http_core = MagicMock()
    client._http_core.get.return_value = {"models": rows}
    client._transport_router = MagicMock()
    client._transport_router.execute.side_effect = lambda _operation, http_fn, zmq_fn: (
        zmq_fn() if direct else http_fn()
    )
    client._umrs_transport = MagicMock()
    client._umrs_transport.request_model_list.return_value = {"models": rows}
    client._ensure_transport_connected = MagicMock()
    return client


def test_direct_mode_lists_models_over_https():
    rows = [_model_row("chat"), _model_row("system", scope="system")]
    client = _client(direct=True, rows=rows)

    models = client.list_models(
        scope=ModelScope.USER,
        model_type=ModelType.LLM,
        project_id="project-7",
        status=ModelStatus.AVAILABLE,
        limit=25,
        offset=50,
    )

    assert [model.name for model in models] == ["chat"]
    assert models[0].storage_path == "/models/chat"
    assert models[0].scope is ModelScope.USER
    assert models[0].model_type is ModelType.LLM
    assert models[0].status is ModelStatus.AVAILABLE
    client._http_core.get.assert_called_once_with(
        "http://umrs.test/umrs/models",
        params={
            "scope": "user",
            "model_type": "llm",
            "project_id": "project-7",
            "status": "available",
            "limit": 25,
            "offset": 50,
        },
        timeout=30,
    )
    client._transport_router.execute.assert_not_called()
    client._ensure_transport_connected.assert_not_called()
    client._umrs_transport.request_model_list.assert_not_called()


def test_gateway_mode_lists_models_over_https():
    rows = [_model_row("chat"), _model_row("embed", model_type="embedding")]
    client = _client(direct=False, rows=rows)

    models = client.list_models(
        scope=ModelScope.USER,
        model_type=ModelType.LLM,
        project_id="project-7",
        status=ModelStatus.AVAILABLE,
        limit=10,
        offset=2,
    )

    assert [model.name for model in models] == ["chat"]
    client._http_core.get.assert_called_once_with(
        "http://gateway.test/gw/models",
        params={
            "scope": "user",
            "model_type": "llm",
            "project_id": "project-7",
            "status": "available",
            "limit": 10,
            "offset": 2,
        },
        timeout=30,
    )
    client._transport_router.execute.assert_not_called()
    client._ensure_transport_connected.assert_not_called()
    client._umrs_transport.request_model_list.assert_not_called()
