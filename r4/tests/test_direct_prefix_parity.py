"""Direct-UMRS prefix parity for workflow/job clients (WP-08, WP-07 residual).

Finding: WorkflowClient/JobClient hardcoded ``/gw/…`` so every verb 404'd
against the sidecar in direct mode. The client's ``_api_prefix`` probe now
drives both families.
"""

from __future__ import annotations

from contextlib import contextmanager
from unittest.mock import MagicMock, patch

import pytest


@contextmanager
def _client(direct: bool):
    """Client with mocked http; calls run inside the patch scope."""
    from r4.client import Client

    mock_core = MagicMock()
    with patch.object(Client, "http", new_callable=lambda: property(lambda self: mock_core)):
        client = Client()
        client._is_umrs_direct = direct
        mock_core.request = MagicMock(return_value={})
        mock_core.get = MagicMock(return_value={})
        mock_core.delete = MagicMock(return_value={})
        mock_core.post = MagicMock(return_value={})
        yield client, mock_core


class TestWorkflowClientPrefix:
    def test_trigger_never_uses_zmq(self):
        from r4.config import TransportMode
        from r4.errors import R4Error

        with _client(direct=True) as (client, mock_core):
            client.config.transport_mode = TransportMode.DIRECT
            transport = MagicMock()
            client._umrs_transport = transport
            mock_core.post.return_value = {
                "execution_id": "exec-http",
                "workflow_name": "ct-analysis",
                "status": "running",
                "steps": 2,
                "workflow_version": "1.2.0",
                "source_sha256": "abc123",
            }

            result = client.workflows.trigger("ct-analysis", parameters={"threshold": 0.5})

            assert result.execution_id == "exec-http"
            assert result.workflow_name == "ct-analysis"
            assert result.status == "running"
            assert result.outputs == {"steps": 2}
            assert result.workflow_version == "1.2.0"
            assert result.source_sha256 == "abc123"
            transport.request_workflow_run.assert_not_called()
            assert mock_core.post.call_args.args[0].endswith("/umrs/workflows/ct-analysis/trigger")
            assert mock_core.post.call_args.kwargs["json_body"] == {
                "parameters": {"threshold": 0.5},
            }

            mock_core.post.side_effect = R4Error("HTTP run failed")
            with pytest.raises(R4Error, match="HTTP run failed"):
                client.workflows.trigger("ct-analysis")
            transport.request_workflow_run.assert_not_called()

    def test_direct_mode_uses_umrs_prefix(self):
        with _client(direct=True) as (client, mock_core):
            client.workflows.describe("demo")
        args, _ = mock_core.get.call_args
        assert "/umrs/workflows/demo" in args[0]

    def test_gateway_mode_uses_gw_prefix(self):
        with _client(direct=False) as (client, mock_core):
            client.workflows.describe("demo")
        args, _ = mock_core.get.call_args
        assert "/gw/workflows/demo" in args[0]

    def test_execution_url_direct(self):
        with _client(direct=True) as (client, _):
            url = client.workflows._execution_url("exec-1")
        assert url.endswith("/umrs/workflows/executions/exec-1")

    def test_list_workflows_direct(self):
        with _client(direct=True) as (client, mock_core):
            client.workflows._list_workflows_via_http(None)
        args, _ = mock_core.get.call_args
        assert args[0].endswith("/umrs/workflows")

    def test_list_all_users_rides_the_http_params(self):
        with _client(direct=True) as (client, mock_core):
            client.workflows._list_workflows_via_http(None, all_users=True)
            _, kwargs = mock_core.get.call_args
            assert kwargs["params"]["all_users"] == "true"
            client.workflows._list_workflows_via_http(None)
            _, kwargs = mock_core.get.call_args
            assert "all_users" not in kwargs["params"]

    @pytest.mark.parametrize("direct", [True, False], ids=["direct", "gateway"])
    def test_list_filters_use_http_in_every_transport_mode(self, direct):
        with _client(direct=direct) as (client, mock_core):
            transport = MagicMock()
            client._umrs_transport = transport
            client._ensure_transport_connected = MagicMock(
                side_effect=AssertionError("workflow catalog must not use ZeroMQ")
            )

            client.workflows.list_workflows(
                tags=["seismic", "v1"], all_users=True, all_versions=True
            )

            args, kwargs = mock_core.get.call_args
            prefix = "/umrs" if direct else "/gw"
            assert args[0].endswith(f"{prefix}/workflows")
            assert kwargs["params"] == {
                "tags": "seismic,v1",
                "all_users": "true",
                "all_versions": "true",
            }
            client._ensure_transport_connected.assert_not_called()
            transport.request_workflow_list.assert_not_called()

            client.workflows.list_workflows()
            assert mock_core.get.call_args.kwargs["params"] == {}


class TestJobClientPrefix:
    def test_direct_mode_job_list(self):
        with _client(direct=True) as (client, mock_core):
            client.jobs.list(project_id="p")
        args, _ = mock_core.request.call_args
        assert "/umrs/jobs" in args[1]

    def test_gateway_mode_job_list(self):
        with _client(direct=False) as (client, mock_core):
            client.jobs.list(project_id="p")
        args, _ = mock_core.request.call_args
        assert "/gw/jobs" in args[1]

    def test_route_translation_leaves_other_paths(self):
        with _client(direct=True) as (client, _):
            assert client.jobs._route("/other/x") == "/other/x"
            assert client.jobs._route("/gw/jobs") == "/umrs/jobs"
