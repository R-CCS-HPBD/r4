"""A1: search help names the UMRS knowledge service."""

from argparse import ArgumentParser

from r4._cli.search import build_search_parser


def test_search_help_names_umrs_knowledge_service() -> None:
    parser = ArgumentParser(prog="r4")
    search_parser = build_search_parser(parser.add_subparsers(dest="command"))

    assert search_parser.description == (
        "Run an agentic search over the UMRS knowledge service, code, and optionally the web."
    )
