"""Regression coverage for the retired attempt credential and presign surface."""

from __future__ import annotations

import pytest

from r4.cli import _build_parser
from r4.jobs import JobClient


def test_job_cli_drops_attempt_credential_and_presign_verbs(capsys) -> None:
    parser = _build_parser()

    for verb in ("attempt-credentials", "attempt-presign"):
        with pytest.raises(SystemExit) as exc_info:
            parser.parse_args(["job", verb, "job-9", "attempt-1"])
        assert exc_info.value.code == 2
        assert "invalid choice" in capsys.readouterr().err

    for method_name in (
        "attempt_credentials_mint",
        "attempt_credentials_sts",
        "attempt_presign",
    ):
        assert not hasattr(JobClient, method_name)
