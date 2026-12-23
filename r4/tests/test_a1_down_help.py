"""D-16/A1: down help names the UMRS model sandbox."""

from r4.cli import _build_parser


def test_down_help_names_umrs_model_sandbox() -> None:
    parser = _build_parser()
    down_parser = parser._lazy_subparsers_action.choices["down"]
    description = down_parser.description

    assert description is not None
    assert "Stop an endpoint running in the UMRS model sandbox." in description
    assert "mini-RiVault" not in description
