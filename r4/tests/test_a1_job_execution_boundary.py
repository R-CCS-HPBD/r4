"""ADR-128 D-1: job help separates workflow isolation from model serving."""

from __future__ import annotations


def test_job_help_distinguishes_durable_jobs_from_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    subcommands = parser._lazy_subparsers_action
    job_parser = subcommands.choices["job"]
    job_help = next(choice.help for choice in subcommands._choices_actions if choice.dest == "job")

    assert job_help == "Durable UMRS jobs"
    assert "mini-RiVault" not in job_help
    assert job_parser.description == (
        "Inspect, cancel, and retry durable UMRS jobs. Workflow jobs use "
        "scheduler-managed job isolation; model servers run in the mini-RiVault model sandbox."
    )
