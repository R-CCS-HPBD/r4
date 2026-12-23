"""Tests for the resource monitor."""

from __future__ import annotations

import subprocess

from r4.companion.resource_monitor import ResourceMonitor
from r4.jobs import Job


def test_get_resources_returns_dict():
    rm = ResourceMonitor()
    result = rm.get_resources()
    assert isinstance(result, dict)


def test_get_resources_has_expected_keys():
    rm = ResourceMonitor()
    result = rm.get_resources()
    assert "gpu" in result
    assert "cpu" in result
    assert "memory" in result
    assert "slurm_jobs" in result
    assert "hostname" in result


def test_gpu_usage_returns_list():
    rm = ResourceMonitor()
    result = rm._get_gpu_usage()
    assert isinstance(result, list)


def test_cpu_usage_returns_dict_or_none():
    rm = ResourceMonitor()
    result = rm._get_cpu_usage()
    if result is not None:
        assert isinstance(result, dict)
        assert "percent" in result
        assert "count" in result


def test_memory_usage_returns_dict_or_none():
    rm = ResourceMonitor()
    result = rm._get_memory_usage()
    if result is not None:
        assert isinstance(result, dict)
        assert "total" in result
        assert "used" in result
        assert "percent" in result


def test_slurm_jobs_returns_list():
    rm = ResourceMonitor()
    result = rm._get_slurm_jobs()
    assert isinstance(result, list)


def test_slurm_jobs_never_spawns_a_scheduler(monkeypatch):
    def fail_if_called(*args, **kwargs):
        raise AssertionError("ResourceMonitor must not spawn a scheduler")

    monkeypatch.setattr(subprocess, "run", fail_if_called)

    assert ResourceMonitor()._get_slurm_jobs() == []


def test_slurm_jobs_reads_umrs_durable_jobs():
    jobs = [
        Job.from_dict(
            {
                "job_id": "job-workflow",
                "job_type": "workflow_run",
                "spec": {"workflow_name": "fit-model"},
                "status": "running",
            }
        ),
        Job.from_dict(
            {
                "job_id": "job-named",
                "job_type": "hpc_script",
                "spec": {"name": "analysis"},
                "status": "queued",
            }
        ),
    ]

    rm = ResourceMonitor(job_provider=lambda: jobs)

    assert rm._get_slurm_jobs() == [
        {"job_id": "job-workflow", "status": "running", "name": "fit-model"},
        {"job_id": "job-named", "status": "queued", "name": "analysis"},
    ]


def test_slurm_jobs_umrs_failure_keeps_local_snapshot(monkeypatch):
    def fail_job_listing():
        raise RuntimeError("UMRS unavailable")

    def fail_if_called(*args, **kwargs):
        raise AssertionError("resource collection must not spawn a scheduler")

    rm = ResourceMonitor(job_provider=fail_job_listing)
    monkeypatch.setattr(rm, "_get_gpu_usage", lambda: [{"index": 0}])
    monkeypatch.setattr(rm, "_get_cpu_usage", lambda: {"percent": 12.5, "count": 2})
    monkeypatch.setattr(rm, "_get_memory_usage", lambda: {"percent": 25.0})
    monkeypatch.setattr(rm, "_get_hostname", lambda: "test-host")
    monkeypatch.setattr(subprocess, "run", fail_if_called)

    assert rm.get_resources() == {
        "gpu": [{"index": 0}],
        "cpu": {"percent": 12.5, "count": 2},
        "memory": {"percent": 25.0},
        "slurm_jobs": [],
        "hostname": "test-host",
    }


def test_get_resources_does_not_raise():
    rm = ResourceMonitor()
    rm.get_resources()
    rm.get_resources()
    rm.get_resources()
