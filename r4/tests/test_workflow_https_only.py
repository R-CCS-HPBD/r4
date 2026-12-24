"""Workflow catalog reads use HTTP even when direct ZeroMQ is available."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock


def test_direct_mode_lists_workflows_over_https() -> None:
    from r4.config import Config, TransportMode
    from r4.workflows import WorkflowClient

    config = Config(
        gateway_url="https://umrs.example",
        transport_mode=TransportMode.DIRECT,
    )
    transport = MagicMock()
    transport.request_workflow_list.side_effect = AssertionError(
        "workflow catalog must not use ZeroMQ"
    )
    http = MagicMock()
    http.get.return_value = {"workflows": [{"name": "catalog-wf", "description": "catalog entry"}]}
    parent = SimpleNamespace(
        config=config,
        transport=transport,
        http=http,
        _api_prefix="/umrs",
        _ensure_transport_connected=MagicMock(
            side_effect=AssertionError("workflow catalog must not connect ZeroMQ")
        ),
    )

    (item,) = WorkflowClient(parent).list_workflows(
        tags=["alpha", "beta"], all_users=True, all_versions=True
    )

    http.get.assert_called_once_with(
        "https://umrs.example/umrs/workflows",
        params={"tags": "alpha,beta", "all_users": "true", "all_versions": "true"},
        timeout=config.timeout,
    )
    parent._ensure_transport_connected.assert_not_called()
    transport.request_workflow_list.assert_not_called()
    assert (item.workflow_name, item.description) == ("catalog-wf", "catalog entry")
