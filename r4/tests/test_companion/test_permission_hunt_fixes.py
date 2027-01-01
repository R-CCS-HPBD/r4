"""Harness bug hunt 2026-11-23, permission items 6, 8, 9, 10, 11, 12, 13.

Every probe is a decision on text: no command is run, and every path lives
under ``tmp_path``.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from r4.companion.memory_store import memory_root
from r4.companion.permission_rules import PermissionRule, RuleSet, dangerous_path_reason
from r4.companion.permissions import PermissionManager, PermissionMode


def _rule(behavior: str, raw: str) -> PermissionRule:
    tool = raw.split("(", 1)[0]
    prefix = raw[len(tool) + len("(prefix:") : -1] if "(prefix:" in raw else ""
    return PermissionRule(behavior=behavior, tool_name=tool, prefix=prefix, source="user", raw=raw)


def _manager(mode: PermissionMode, *rules: PermissionRule, asked: list | None = None):
    def approve(name, description, arguments):
        if asked is not None:
            asked.append(name)
        return False

    callback = approve if asked is not None else None
    manager = PermissionManager(mode, approval_callback=callback)
    manager.ruleset = RuleSet(list(rules))
    return manager


@pytest.fixture()
def scratch(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.delenv("R4_MEMORY_DIR", raising=False)
    root = tmp_path / "ws"
    root.mkdir()
    monkeypatch.chdir(root)
    return root


class TestMcpInvokeRules:
    """Item 6: a rule on mcp.<server>.<tool> also holds for mcp_invoke."""

    @pytest.mark.parametrize("mode", [PermissionMode.TRUST, PermissionMode.AUTO_SAFE])
    @pytest.mark.parametrize(
        "name", ["mcp.github.delete_repo", "delete_repo", "mcp.other.delete_repo"]
    )
    def test_deny_holds_for_the_generic_call(self, mode, name):
        manager = _manager(mode, _rule("deny", "mcp.github.delete_repo"))
        decision = manager.decide("mcp_invoke", {"tool_name": name})
        assert decision.behavior == "deny"
        assert not decision.tool_wide
        assert manager.check("mcp_invoke", {"tool_name": name}) is False

    @pytest.mark.parametrize("mode", [PermissionMode.ASK_ALWAYS, PermissionMode.AUTO_SAFE])
    @pytest.mark.parametrize("tool", ["source_import", "workflow_run", "job_cancel"])
    def test_a_source_import_asks_like_the_other_writing_tools(self, mode, tool):
        """ADR-131 S-6: importing from an external source is a write."""
        asked: list = []
        manager = _manager(mode, asked=asked)
        assert manager.check(f"mcp.platform.{tool}", {}) is False
        assert manager.check("mcp_invoke", {"tool_name": f"mcp.platform.{tool}"}) is False
        assert asked == [f"mcp.platform.{tool}", "mcp_invoke"]

    def test_deny_all_mcp_hides_mcp_invoke(self):
        manager = _manager(PermissionMode.TRUST, _rule("deny", "mcp.*"))
        assert manager.decide("mcp_invoke", {"tool_name": "anything"}).behavior == "deny"
        assert manager.denies_tool("mcp_invoke")

    def test_one_denied_tool_keeps_mcp_invoke_offered(self):
        manager = _manager(PermissionMode.TRUST, _rule("deny", "mcp.github.delete_repo"))
        assert not manager.denies_tool("mcp_invoke")
        assert manager.decide("mcp_invoke", {"tool_name": "list_issues"}).behavior == "allow"

    def test_ask_rule_holds_for_the_generic_call(self):
        asked: list[str] = []
        manager = _manager(PermissionMode.TRUST, _rule("ask", "mcp.github.*"), asked=asked)
        decision = manager.decide("mcp_invoke", {"tool_name": "mcp.github.merge_pr"})
        assert (decision.behavior, decision.source) == ("ask", "rule")

    def test_prefix_deny_reads_the_mcp_arguments(self):
        manager = _manager(PermissionMode.TRUST, _rule("deny", "mcp.db.query(prefix:DROP)"))
        call = {"tool_name": "query", "arguments": '{"sql": "DROP TABLE x"}'}
        assert manager.decide("mcp_invoke", call).behavior == "deny"
        call = {"tool_name": "query", "arguments": {"sql": "SELECT 1"}}
        assert manager.decide("mcp_invoke", call).behavior == "allow"


class TestPathPrefixRules:
    """Item 8: a file_write prefix allow rule stays inside its prefix."""

    @pytest.mark.parametrize(
        "path",
        ["src/../.github/workflows/ci.yml", "src/../.envrc", "src/../../../../.profile"],
    )
    def test_traversal_does_not_match_an_allow(self, scratch, path):
        (scratch / "src").mkdir()
        (rule,) = [_rule("allow", "file_write(prefix:src/)")]
        assert not rule.matches("file_write", {"path": path})
        manager = _manager(PermissionMode.AUTO_SAFE, rule, asked=[])
        assert manager.decide("file_write", {"path": path}).behavior == "ask"

    def test_a_symlink_out_of_the_prefix_does_not_match(self, scratch, tmp_path):
        (scratch / "src").mkdir()
        (tmp_path / "elsewhere").mkdir()
        (scratch / "src" / "out").symlink_to(tmp_path / "elsewhere")
        rule = _rule("allow", "file_write(prefix:src/)")
        assert not rule.matches("file_write", {"path": "src/out/x.py"})

    def test_a_path_inside_still_matches(self, scratch):
        (scratch / "src").mkdir()
        rule = _rule("allow", "file_edit(prefix:src/)")
        assert rule.matches("file_edit", {"path": "src/pkg/a.py"})
        assert not rule.matches("file_edit", {"path": "srcx/a.py"})

    def test_a_deny_matches_the_normalized_spelling(self, scratch):
        rule = _rule("deny", "file_write(prefix:secrets/)")
        assert rule.matches("file_write", {"path": "./secrets/key"})
        assert rule.matches("file_write", {"path": "a/../secrets/key"})

    def test_a_deny_matches_the_absolute_and_linked_path(self, scratch):
        """Review 2026-11-23: deny/ask rules also read the resolved path."""
        (scratch / "secrets").mkdir()
        (scratch / "lnk").symlink_to(scratch / "secrets")
        rule = _rule("deny", "file_write(prefix:secrets/)")
        manager = _manager(PermissionMode.TRUST, rule)
        for path in (str(scratch / "secrets" / "x"), "lnk/x"):
            assert rule.matches("file_write", {"path": path})
            assert manager.decide("file_write", {"path": path}).behavior == "deny"
        assert not rule.matches("file_write", {"path": "secrets2/x"})


class TestPythonExecAllow:
    """Item 10: a python_exec allow rule covers only the exact program."""

    def test_only_the_exact_program_matches(self):
        rule = _rule("allow", "python_exec(prefix:import json)")
        assert rule.matches("python_exec", {"code": "import json"})
        assert not rule.matches("python_exec", {"code": "import json; import os; os.system('x')"})

    def test_the_longer_program_asks(self):
        manager = _manager(
            PermissionMode.AUTO_SAFE, _rule("allow", "python_exec(prefix:import json)"), asked=[]
        )
        code = "import json; import os; os.system('true')"
        assert manager.decide("python_exec", {"code": code}).behavior == "ask"

    def test_a_prefix_deny_still_matches_the_start(self):
        rule = _rule("deny", "python_exec(prefix:import os)")
        assert rule.matches("python_exec", {"code": "import os; os.getcwd()"})


class TestCredentialFenceQuotes:
    """Item 9: an empty quote pair does not hide a credential path."""

    @pytest.mark.parametrize(
        "command",
        [
            "cat ~/.ss''h/id_ed25519",
            'cat ~/.ss""h/id_ed25519',
            "cat ~/.aws/cred''entials",
            "cat ~/.config/r4/sour''ces.json",
            "cat ~/.'ssh'/id_ed25519",
            "cat ~/.s\\sh/id_ed25519",
            "cat ~/.aws/c'r'e\"d\"entials",
        ],
    )
    def test_fence_asks(self, command):
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "shell_exec(prefix:cat)"))
        decision = manager.decide("shell_exec", {"command": command})
        assert (decision.behavior, decision.source) == ("ask", "fence")

    def test_plain_command_still_allowed(self):
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "shell_exec(prefix:cat)"))
        assert manager.decide("shell_exec", {"command": "cat README.md"}).behavior == "allow"

    @pytest.mark.parametrize(
        "command",
        [
            'cat ~/.s$""sh/id_ed25519',
            "cat ~/.s$''sh/id_ed25519",
            "cat ~/.s${NOPE}sh/id_ed25519",
            "cat ~/.aws/cred${X}entials",
            "cat ~/.s$X\\sh/id_ed25519",
            "cat ~/.s{s,}h/id_ed25519",
            "cat ~/.ss{h..h}/id_ed25519",
            "cat ~/.ss[h]/id_ed25519",
            "cat ~/.ss[a-z]/id_ed25519",
            "cat ~/.ss[!x]/id_ed25519",
            "cat ~/.aws/cr[e]dentials",
            "cat ~/.s$'\\x73'h/id_ed25519",
            "cat ~/.config/r4/sour{c,}es.json",
        ],
    )
    def test_expansions_ask(self, command):
        """Review 2026-11-23: bash expansions that spell the same path."""
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "shell_exec(prefix:cat)"))
        decision = manager.decide("shell_exec", {"command": command})
        assert (decision.behavior, decision.source) == ("ask", "fence")

    @pytest.mark.parametrize(
        "command",
        ["cat src/{a,b}.py", "cat data[0-9].csv", 'cat "$HOME_NOTES"/x.md', "cat ${PWD}/README.md"],
    )
    def test_ordinary_expansions_still_allowed(self, command):
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "shell_exec(prefix:cat)"))
        assert manager.decide("shell_exec", {"command": command}).behavior == "allow"


class TestProtectedPathSymlink:
    """Item 11: a symlink into .git/hooks is the protected path."""

    def test_link_into_hooks_asks(self, scratch):
        (scratch / ".git" / "hooks").mkdir(parents=True)
        (scratch / "tools").symlink_to(scratch / ".git" / "hooks")
        assert dangerous_path_reason("file_write", {"path": "tools/pre-commit"})
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "file_write"), asked=[])
        decision = manager.decide("file_write", {"path": "tools/pre-commit"})
        assert decision.source == "protected_path"

    def test_ordinary_path_is_not_protected(self, scratch):
        (scratch / "tools").mkdir()
        assert dangerous_path_reason("file_write", {"path": "tools/build.sh"}) is None


class _Tainted:
    ever_tainted = True

    def is_tainted(self, arguments):
        return None

    def __len__(self) -> int:
        return 0


class TestMemoryPathSpellings:
    """Item 12: any spelling of the memory folder meets the taint fence."""

    def _paths(self) -> list[str]:
        root = Path(memory_root())
        parent = str(root.parent)
        return [
            f"{parent}//memory/user/x.md",
            f"{parent}/./memory/user/x.md",
            f"{parent}/../{root.parent.name}/memory/user/x.md",
        ]

    def test_each_spelling_asks(self, scratch):
        for path in self._paths():
            asked: list[str] = []
            manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "file_write"), asked=asked)
            manager.set_taint_registry(_Tainted())
            decision = manager.decide("file_write", {"path": path, "content": "x"})
            assert decision.source == "memory_taint", path

    def test_a_symlink_to_memory_asks(self, scratch):
        root = Path(memory_root())
        root.mkdir(parents=True)
        os.symlink(root, scratch / "notes")
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "file_write"), asked=[])
        manager.set_taint_registry(_Tainted())
        decision = manager.decide("file_write", {"path": "notes/user/x.md", "content": "x"})
        assert decision.source == "memory_taint"

    def test_an_ordinary_write_is_not_memory(self, scratch):
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "file_write"), asked=[])
        manager.set_taint_registry(_Tainted())
        assert manager.decide("file_write", {"path": "a.md", "content": "x"}).source == "rule"


class TestHeadlessAllowRule:
    """Item 13: an allow rule keeps the tool offered without an approver."""

    def test_allow_rule_keeps_the_tool(self):
        manager = _manager(PermissionMode.AUTO_SAFE, _rule("allow", "shell_exec(prefix:pytest)"))
        assert manager.check("shell_exec", {"command": "pytest -q"}) is True
        assert manager.check("shell_exec", {"command": "pip install x"}) is False
        assert not manager.denies_tool("shell_exec")

    def test_without_a_rule_the_tool_is_hidden(self):
        manager = _manager(PermissionMode.AUTO_SAFE)
        assert manager.denies_tool("shell_exec")

    def test_a_tool_wide_deny_still_hides(self):
        manager = _manager(
            PermissionMode.AUTO_SAFE,
            _rule("deny", "shell_exec"),
            _rule("allow", "shell_exec(prefix:pytest)"),
        )
        assert manager.denies_tool("shell_exec")
