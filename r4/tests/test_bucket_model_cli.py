"""Tests for optional pipeline-model selection in ``r4 bucket create``."""

from __future__ import annotations

import argparse
from unittest.mock import patch

import pytest

from r4._cli.bucket import BucketCommand, cmd_bucket


def _parse_create(*arguments: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="r4")
    BucketCommand().register(parser.add_subparsers(dest="command"))
    return parser.parse_args(["bucket", "create", *arguments])


def test_create_forwards_model() -> None:
    with patch("r4._cli.bucket.FilesClient") as client_class:
        client_class.return_value.create_bucket.return_value = {
            "bucket": "alice.lab.images",
            "output_bucket": "alice.lab.images-output",
        }

        assert cmd_bucket(_parse_create("lab", "images", "--model", "embedder-v1")) == 0

    client_class.return_value.create_bucket.assert_called_once_with(
        "lab", "images", model="embedder-v1"
    )


def test_create_without_model_keeps_legacy_call() -> None:
    with patch("r4._cli.bucket.FilesClient") as client_class:
        client_class.return_value.create_bucket.return_value = {
            "bucket": "alice.lab.images",
            "output_bucket": "alice.lab.images-output",
        }

        assert cmd_bucket(_parse_create("lab", "images")) == 0

    client_class.return_value.create_bucket.assert_called_once_with("lab", "images")


def test_create_help_documents_optional_model(capsys) -> None:
    parser = argparse.ArgumentParser(prog="r4")
    BucketCommand().register(parser.add_subparsers(dest="command"))

    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["bucket", "create", "--help"])

    assert exc_info.value.code == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert "--model MODEL" in help_text
    assert "Optional pipeline model identifier for this bucket" in help_text
    assert "Project / experiment name (letters, digits, '-')" in help_text
    assert "Bucket alias, e.g. videos" in help_text
