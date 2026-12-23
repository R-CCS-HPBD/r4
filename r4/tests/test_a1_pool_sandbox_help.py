"""ADR-128 D-1: UMRS names the model sandbox, not an endpoint kind."""

from __future__ import annotations


def test_pool_help_names_model_sandbox() -> None:
    from r4.cli import _build_parser

    parser = _build_parser()
    pool_parser = parser._lazy_subparsers_action.choices["pool"]

    assert pool_parser.description == (
        "Provision or stop multiple endpoints in the UMRS model sandbox "
        "from a YAML roster. Useful with X-R4-Task routing (`r4 chat --task ...`)."
    )
