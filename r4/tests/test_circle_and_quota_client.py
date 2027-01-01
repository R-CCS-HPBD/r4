"""Client + CLI coverage for circles + quota (ADR-086, ADR-051)."""

from __future__ import annotations

from contextlib import contextmanager
from unittest.mock import MagicMock, patch


@contextmanager
def _client_with_http():
    from r4.client import Client

    mock_core = MagicMock()
    with patch.object(Client, "http", new_callable=lambda: property(lambda self: mock_core)):
        client = Client()
        mock_core.get = MagicMock(return_value={"circles": []})
        mock_core.post = MagicMock(return_value={"status": "ok"})
        yield client, mock_core


class TestCircleClient:
    def test_create_circle_payload_and_route(self):
        with _client_with_http() as (client, mock_core):
            client.create_circle("proj-a", "team-x", name="Team X")
        args, kwargs = mock_core.post.call_args
        assert args[0].endswith("/gw/circles")
        assert kwargs["json_body"] == {
            "project_id": "proj-a",
            "circle_id": "team-x",
            "name": "Team X",
        }

    def test_create_circle_for_user_admin_override(self):
        with _client_with_http() as (client, mock_core):
            client.create_circle("proj-a", "team-x", for_user="bob")
        _, kwargs = mock_core.post.call_args
        assert kwargs["json_body"]["for_user"] == "bob"

    def test_mine_uses_mine_route_and_flag(self):
        with _client_with_http() as (client, mock_core):
            client.list_my_circles(include_retired=True)
        args, kwargs = mock_core.get.call_args
        assert args[0].endswith("/gw/circles/mine")
        assert kwargs["params"] == {"include_retired": "true"}

    def test_list_circles_scopes_to_project(self):
        with _client_with_http() as (client, mock_core):
            client.list_circles("proj-a")
        args, _ = mock_core.get.call_args
        assert args[0].endswith("/gw/circles/proj-a")

    def test_retire_posts_patch_with_action(self):
        with _client_with_http() as (client, mock_core):
            client.retire_circle("proj-a", "team-x")
        args, kwargs = mock_core.patch.call_args
        assert args[0].endswith("/gw/circles/proj-a/team-x")
        assert kwargs["json_body"] == {"action": "retire"}

    def test_member_add_and_remove_routes(self):
        with _client_with_http() as (client, mock_core):
            client.add_circle_member("proj-a", "team-x", "alice", role="admin")
            client.remove_circle_member("proj-a", "team-x", "alice")
        assert mock_core.post.call_args[0][0].endswith("/gw/circles/proj-a/team-x/members")
        assert mock_core.post.call_args[1]["json_body"] == {
            "user_id": "alice",
            "role": "admin",
        }
        assert mock_core.delete.call_args[0][0].endswith("/gw/circles/proj-a/team-x/members/alice")


class TestQuotaClient:
    def test_quota_units_route(self):
        with _client_with_http() as (client, mock_core):
            client.quota_units()
        args, _kwargs = mock_core.get.call_args
        assert args[0].endswith("/gw/quota/units")


class TestCircleCLI:
    def test_command_registered(self):
        # two coexisting modules carried distinct names on purpose:
        # groups = CommandGroup framework infra (pre-existing, tracked),
        # circle = the ADR-086 handler verb.
        import r4._cli.circle as circle_mod  # noqa: F401 — @command registers on import
        from r4._cli import groups as groups_module
        from r4._cli import registry as cli_registry

        assert hasattr(groups_module, "CommandGroup")
        assert cli_registry.get("circle") is not None

    def test_quota_command_registered(self):
        import r4._cli.quota as _quota_mod  # noqa: F401 — @command registers on import
        from r4._cli import registry as cli_registry

        assert cli_registry.get("quota") is not None

    def test_circle_handler_dispatch_shape(self):
        import inspect

        import r4._cli.circle as mod

        handles = {
            "enter",
            "create",
            "mine",
            "list",
            "show",
            "retire",
            "members",
            "member-add",
            "member-remove",
        }
        src = inspect.getsource(mod.cmd_circle)
        for verb in handles:
            assert f'"{verb}"' in src


class TestQuotaCLI:
    _POLES = {
        "user_id": "alice",
        "cpu_process": {"current": 1, "limit": 4},
        "disk_bytes": {"current": 10, "limit": 100},
    }

    def _print(self, answer, capsys):
        from argparse import Namespace

        from r4._cli.quota import QuotaCommand

        client = MagicMock()
        client.return_value.quota_units.return_value = answer
        with patch("r4._cli._helpers._preflight_check"), patch("r4.client.Client", client):
            assert QuotaCommand().handle(Namespace(as_json=False)) == 0
        return capsys.readouterr().out

    def test_the_bytes_open_uploads_hold_are_shown(self, capsys):
        out = self._print({**self._POLES, "disk_reserved_bytes": 30}, capsys)
        assert "disk bytes:     10/100" in out
        assert "disk reserved:  30 (open uploads" in out

    def test_an_older_server_sends_no_reservation(self, capsys):
        assert "reserved" not in self._print(self._POLES, capsys)

    def test_zero_limits_are_not_uncapped(self, capsys):
        out = self._print(
            {
                **self._POLES,
                "cpu_process": {"current": 0, "limit": 0},
                "disk_bytes": {"current": 0, "limit": 0},
            },
            capsys,
        )
        assert "cpu processes:  0/0" in out
        assert "disk bytes:     0/0" in out
        assert "(uncapped)" not in out

        uncapped = self._print(
            {**self._POLES, "cpu_process": {"current": 0, "limit": None}}, capsys
        )
        assert "cpu processes:  0 (uncapped)" in uncapped
        assert "disk bytes:     10/100" in uncapped

    def test_token_and_estimated_usd_budget_poles_are_shown(self, capsys):
        out = self._print(
            {
                **self._POLES,
                "sessions": {"current": 2, "limit": 4},
                "tokens_today": {"current": 1200, "limit": None},
                "estimated_usd_today": {"current": 1.25, "limit": 2.5},
                "project_tokens_today": None,
                "project_estimated_usd_today": {"current": 0.75, "limit": None},
            },
            capsys,
        )

        assert "sessions: 2/4" in out
        assert "user tokens today: 1200 (uncapped)" in out
        assert "user estimated USD today: 1.25/2.5" in out
        assert "project tokens today: unavailable" in out
        assert "project estimated USD today: 0.75 (uncapped)" in out

        legacy = self._print(self._POLES, capsys)
        for label in (
            "sessions:",
            "user tokens today:",
            "user estimated USD today:",
            "project tokens today:",
            "project estimated USD today:",
        ):
            assert label not in legacy
