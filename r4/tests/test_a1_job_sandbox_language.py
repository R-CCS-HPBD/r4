"""ADR-128 D-1: durable job help does not overstate the model sandbox."""

from __future__ import annotations


def test_job_help_does_not_place_durable_jobs_in_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    subcommands = parser._lazy_subparsers_action
    job_parser = subcommands.choices["job"]
    job_help = next(choice.help for choice in subcommands._choices_actions if choice.dest == "job")

    assert job_help == "Durable UMRS jobs"
    assert "mini-RiVault" not in job_help
    assert "durable UMRS jobs in the mini-RiVault model sandbox" not in job_parser.description
