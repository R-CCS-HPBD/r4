"""Contract pins for the companion ``workflow.delete`` bridge RPC."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import Mock

from r4.companion.ui.bridge_server import (
    BRIDGE_RPC_NAMES,
    CompanionBridgeServer,
    _bridge_rpc_bindings,
)
from r4.companion.ui.rpc_concurrency import RpcClass, rpc_class
from r4.companion.ui.rpc_schema import RPC_RESULT_TYPES, validate_result


def test_workflow_delete_is_bound_and_forwards_version() -> None:
    response = {
        "status": "ok",
        "workflow_name": "example",
        "version": "1.2.3",
        "removed": 1,
        "versions": ["1.2.3"],
        "files_deferred": 0,
        "message": "Workflow 'example' version 1.2.3 deleted",
    }
    workflows = SimpleNamespace(delete=Mock(return_value=response))
    server = CompanionBridgeServer.__new__(CompanionBridgeServer)
    server._session = SimpleNamespace(client=SimpleNamespace(workflows=workflows))

    result = _bridge_rpc_bindings(server)["workflow.delete"](
        {"workflow_name": "example", "version": "1.2.3"}
    )

    workflows.delete.assert_called_once_with("example", version="1.2.3")
    assert result is response
    assert "workflow.delete" in BRIDGE_RPC_NAMES
    assert rpc_class("workflow.delete") is RpcClass.MUTATE
    assert "workflow.delete" in RPC_RESULT_TYPES
    assert validate_result("workflow.delete", result) == []


def test_workflow_delete_forwards_an_omitted_version_as_none() -> None:
    workflows = SimpleNamespace(delete=Mock(return_value={"workflow_name": "example"}))
    server = CompanionBridgeServer.__new__(CompanionBridgeServer)
    server._session = SimpleNamespace(client=SimpleNamespace(workflows=workflows))

    result = server.workflow_delete({"workflow_name": "example"})

    workflows.delete.assert_called_once_with("example", version=None)
    assert result == {"workflow_name": "example"}
