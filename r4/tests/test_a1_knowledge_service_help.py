"""ADR-128 D-1: knowledge help names the UMRS knowledge service."""

from argparse import ArgumentParser

from r4._cli.knowledge import KnowledgeCommand


def test_knowledge_help_names_umrs_service() -> None:
    parser = ArgumentParser(prog="r4")
    knowledge_parser = KnowledgeCommand().register(parser.add_subparsers(dest="command"))

    top_level_help = " ".join(parser.format_help().split())
    description = " ".join(knowledge_parser.description.split())
    knowledge_help = " ".join(knowledge_parser.format_help().split())

    assert "UMRS knowledge service" in top_level_help
    assert "portable knowledge bundles" in top_level_help
    assert "UMRS knowledge service" in description
    assert "portable knowledge bundles" in description
    assert ".kb" in knowledge_help
