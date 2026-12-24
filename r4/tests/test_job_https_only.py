"""Durable job listings use the shared HTTP request path in every mode."""

from __future__ import annotations

from unittest.mock import MagicMock

from r4.jobs import JobClient


def _list_client(*, direct: bool) -> MagicMock:
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client.config.project_id = "project"
    client._api_prefix = "/umrs" if direct else "/gw"
    client.http.request.return_value = {
        "jobs": [
            {
                "job_id": "job-1",
                "job_type": "index_build",
                "status": "running",
                "request_id": "request-1",
                "created_at": "2026-12-18T12:00:00Z",
            }
        ]
    }
    client._ensure_transport_connected.side_effect = AssertionError(
        "job listing must not connect to the ZeroMQ transport"
    )
    client.transport.request_job_list.side_effect = AssertionError(
        "job listing must not use request_job_list"
    )
    client.router.execute.side_effect = AssertionError(
        "job listing must use the HTTP request path directly"
    )
    return client


def _list_with_filters(client: MagicMock) -> list:
    return JobClient(client).list(
        project_id="project-a",
        status="running",
        job_type="index_build",
        limit=7,
        offset=11,
    )


def _assert_filters_reach_http(client: MagicMock, prefix: str) -> None:
    client.http.request.assert_called_once()
    args, kwargs = client.http.request.call_args
    assert args == ("GET", f"https://gateway.example{prefix}/jobs")
    assert kwargs["params"] == {
        "project_id": "project-a",
        "status": "running",
        "job_type": "index_build",
        "limit": 7,
        "offset": 11,
    }


def test_direct_mode_lists_jobs_over_https():
    client = _list_client(direct=True)

    jobs = _list_with_filters(client)

    _assert_filters_reach_http(client, "/umrs")
    client._ensure_transport_connected.assert_not_called()
    client.transport.request_job_list.assert_not_called()
    assert jobs[0].job_id == "job-1"
    assert jobs[0].request_id == "request-1"


def test_gateway_mode_list_forwards_filters_over_https():
    client = _list_client(direct=False)

    jobs = _list_with_filters(client)

    _assert_filters_reach_http(client, "/gw")
    assert jobs[0].job_id == "job-1"
