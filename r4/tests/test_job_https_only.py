"""Durable job listings use the shared HTTP request path in every mode."""

from __future__ import annotations

import json
from unittest.mock import MagicMock, call

import pytest

from r4.errors import APIError
from r4.jobs import JobClient


def _create_client(*, zmq: bool) -> MagicMock:
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client.config.project_id = "project"
    client._api_prefix = "/gw"
    client.router.execute.side_effect = lambda _operation, http_fn, zmq_fn: (
        zmq_fn() if zmq else http_fn()
    )
    client._ensure_transport_connected.return_value = True
    client._get_username.return_value = "user"
    return client


def test_create_returns_existing_job_on_idempotency_conflict():
    client = _create_client(zmq=False)
    conflict = APIError(
        "API error: 409 — duplicate job",
        status_code=409,
        response_body=json.dumps(
            {
                "details": {
                    "message": "Job with this idempotency key already exists",
                    "existing_job_id": "job-existing",
                }
            }
        ),
    )
    client.http.request.side_effect = [conflict, {"job_id": "job-existing", "status": "queued"}]

    job = JobClient(client).create(
        "hpc_script",
        {"script_path": "/shared/sweeps/demo/jobs/job-0001.sbatch"},
        idempotency_key="sweep-key",
    )

    assert job.job_id == "job-existing"
    assert job.status == "queued"
    assert client.http.request.call_count == 2
    post, get = client.http.request.call_args_list
    assert post.args[:2] == ("POST", "https://gateway.example/gw/jobs")
    assert post.kwargs["json_body"]["idempotency_key"] == "sweep-key"
    assert get.args[:2] == ("GET", "https://gateway.example/gw/jobs/job-existing")


def test_create_reads_existing_job_from_zmq_idempotency_reply():
    client = _create_client(zmq=True)
    client.transport.request_job_submit.return_value = {
        "status": "ok",
        "message": "Job already exists: job-existing",
        "job": {"job_id": "job-existing", "status": "queued"},
    }
    client.http.request.side_effect = AssertionError("the nested ZMQ job record must be used")

    job = JobClient(client).create(
        "hpc_script",
        {"script_path": "/shared/sweeps/demo/jobs/job-0001.sbatch"},
        idempotency_key="sweep-key",
    )

    assert job.job_id == "job-existing"
    assert job.status == "queued"
    client.transport.request_job_submit.assert_called_once()
    payload = client.transport.request_job_submit.call_args.args[1]
    assert payload["idempotency_key"] == "sweep-key"
    client.http.request.assert_not_called()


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


def _cancel_client(*, direct: bool) -> MagicMock:
    client = MagicMock()
    client.config.gateway_url = "https://gateway.example"
    client._api_prefix = "/umrs" if direct else "/gw"
    client.http.request.side_effect = [
        {"status": "cancelling"},
        {
            "job_id": "job-1",
            "job_type": "index_build",
            "status": "cancelled",
        },
    ]
    client._ensure_transport_connected.side_effect = AssertionError(
        "job cancellation must not connect to the ZeroMQ transport"
    )
    client.transport.request_job_cancel.side_effect = AssertionError(
        "job cancellation must not use request_job_cancel"
    )
    client.router.execute.side_effect = AssertionError(
        "job cancellation must not use the transport router"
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


@pytest.mark.parametrize(
    ("direct", "prefix"),
    [(True, "/umrs"), (False, "/gw")],
    ids=["direct", "gateway"],
)
def test_cancel_uses_https_in_both_transport_modes(direct: bool, prefix: str):
    client = _cancel_client(direct=direct)

    job = JobClient(client).cancel("job-1")

    assert client.http.request.call_args_list == [
        call(
            "POST",
            f"https://gateway.example{prefix}/jobs/job-1/cancel",
            json_body=None,
            params=None,
            cancel_check=None,
            register_abort=None,
        ),
        call(
            "GET",
            f"https://gateway.example{prefix}/jobs/job-1",
            json_body=None,
            params=None,
            cancel_check=None,
            register_abort=None,
        ),
    ]
    client._ensure_transport_connected.assert_not_called()
    client.transport.request_job_cancel.assert_not_called()
    client.router.execute.assert_not_called()
    assert job.job_id == "job-1"
    assert job.status == "cancelled"
