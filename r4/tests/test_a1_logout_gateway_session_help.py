"""ADR-128 D-37: logout revocation names the gateway session."""

from argparse import ArgumentParser

from r4._cli.logout import LogoutCommand


def test_logout_revoke_help_names_gateway_session() -> None:
    parser = ArgumentParser(prog="r4")
    logout_parser = LogoutCommand().register(parser.add_subparsers(dest="command"))

    help_text = " ".join(logout_parser.format_help().split())

    assert "revoke the gateway session" in help_text
    assert "umrs session" not in help_text.casefold()
