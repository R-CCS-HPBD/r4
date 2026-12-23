"""ADR-128 A1: bucket help names model entries and their buckets."""

from argparse import ArgumentParser

from r4._cli.bucket import BucketCommand


def test_bucket_help_names_model_entries() -> None:
    parser = ArgumentParser(prog="r4")
    bucket_parser = BucketCommand().register(parser.add_subparsers(dest="command"))

    top_level_help = " ".join(parser.format_help().split())
    description = " ".join(bucket_parser.description.split())
    bucket_help = " ".join(bucket_parser.format_help().split())

    assert "model entries name their buckets" in top_level_help
    assert "data for workflows on HPC lanes" in top_level_help
    assert "model entries name their buckets" in description
    assert "workflow results" in description
    assert "model entries name their buckets" in bucket_help
