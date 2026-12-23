"""D-37 C-1: R4 must not open store, SSH, or scheduler clients.

The scanner is deliberately exercised on synthetic violations as well as the
source tree.  Bedrock inference clients remain allowed; only S3 is a store
client for this boundary.
"""

from __future__ import annotations

import ast
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import pytest

_R4_ROOT = Path(__file__).resolve().parents[1] / "src" / "r4"
_FORBIDDEN_IMPORTS = frozenset(
    {"psycopg", "psycopg2", "sqlalchemy", "asyncpg", "paramiko", "asyncssh", "fabric"}
)
_SCHEDULER_COMMANDS = frozenset({"sbatch", "squeue", "sacct", "scancel"})
_SUBPROCESS_METHODS = frozenset(
    {"run", "Popen", "call", "check_call", "check_output", "getoutput", "getstatusoutput"}
)
_CLIENT_METHODS = frozenset({"client", "resource", "create_client"})

# One entry permits one occurrence.  Remove the entry when the call is replaced.
_ALLOWLIST = {
    ("companion/resource_monitor.py", "subprocess:squeue"): (
        "2026-12-20: Read-only legacy cluster visibility; ResourceMonitor has no "
        "session or UMRS client, so durable-job listing requires bridge lifecycle "
        "wiring outside C-1's small-change scope."
    ),
}


@dataclass(frozen=True)
class _Violation:
    path: str
    line: int
    rule: str
    detail: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.rule} ({self.detail})"


def _dotted_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        prefix = _dotted_name(node.value)
        return f"{prefix}.{node.attr}" if prefix else ""
    return ""


def _import_violations(node: ast.AST, path: str) -> list[_Violation]:
    if isinstance(node, ast.Import):
        names = [alias.name for alias in node.names]
    elif isinstance(node, ast.ImportFrom) and node.level == 0:
        names = [node.module or ""]
    else:
        return []
    return [
        _Violation(path, node.lineno, f"import:{name.partition('.')[0]}", name)
        for name in names
        if name.partition(".")[0] in _FORBIDDEN_IMPORTS
    ]


def _service_name(call: ast.Call) -> str | None:
    if not isinstance(call.func, ast.Attribute) or call.func.attr not in _CLIENT_METHODS:
        return None
    service = call.args[0] if call.args else None
    if service is None:
        service = next(
            (keyword.value for keyword in call.keywords if keyword.arg == "service_name"),
            None,
        )
    if isinstance(service, ast.Constant) and isinstance(service.value, str):
        return service.value
    return None


def _import_aliases(node: ast.AST) -> dict[str, str]:
    if isinstance(node, ast.Import):
        return {
            alias.asname or alias.name: "subprocess"
            for alias in node.names
            if alias.name == "subprocess"
        }
    if isinstance(node, ast.ImportFrom) and node.module == "subprocess":
        return {alias.asname or alias.name: f"subprocess.{alias.name}" for alias in node.names}
    return {}


def _subprocess_aliases(tree: ast.AST) -> dict[str, str]:
    aliases: dict[str, str] = {}
    for node in ast.walk(tree):
        aliases.update(_import_aliases(node))
    return aliases


def _subprocess_method(call: ast.Call, aliases: dict[str, str]) -> str | None:
    name = _dotted_name(call.func)
    root, _, suffix = name.partition(".")
    if root in aliases:
        name = aliases[root] + (f".{suffix}" if suffix else "")
    module, _, method = name.rpartition(".")
    if module == "subprocess" and method in _SUBPROCESS_METHODS:
        return method
    return None


def _scheduler_constants(node: ast.AST | None) -> set[str]:
    if node is None:
        return set()
    return {
        child.value
        for child in ast.walk(node)
        if isinstance(child, ast.Constant) and child.value in _SCHEDULER_COMMANDS
    }


def _scope_for(node: ast.AST, parents: dict[ast.AST, ast.AST]) -> ast.AST:
    scope = node
    while scope in parents:
        scope = parents[scope]
        if isinstance(scope, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            return scope
    return scope


def _assignment_commands(scope: ast.AST, names: set[str]) -> set[str]:
    commands: set[str] = set()
    for node in ast.walk(scope):
        if not isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            continue
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        if any(
            isinstance(child, ast.Name) and child.id in names
            for target in targets
            for child in ast.walk(target)
        ):
            commands.update(_scheduler_constants(node.value))
    return commands


def _call_commands(call: ast.Call, scope: ast.AST) -> set[str]:
    commands = _scheduler_constants(call)
    names = {node.id for node in ast.walk(call) if isinstance(node, ast.Name)}
    commands.update(_assignment_commands(scope, names))
    return commands


def _scan_source(source: str, path: str = "synthetic.py") -> list[_Violation]:
    tree = ast.parse(source, filename=path)
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    aliases = _subprocess_aliases(tree)
    violations: list[_Violation] = []
    for node in ast.walk(tree):
        violations.extend(_import_violations(node, path))
        if not isinstance(node, ast.Call):
            continue
        service = _service_name(node)
        if service is not None and service.lower() == "s3":
            violations.append(_Violation(path, node.lineno, "s3-client", _dotted_name(node.func)))
        method = _subprocess_method(node, aliases)
        if method is not None:
            scope = _scope_for(node, parents)
            for command in sorted(_call_commands(node, scope)):
                violations.append(
                    _Violation(path, node.lineno, f"subprocess:{command}", f"{method}({command})")
                )
    return violations


@pytest.mark.parametrize("module", sorted(_FORBIDDEN_IMPORTS))
def test_scanner_reports_forbidden_imports(module: str) -> None:
    violations = _scan_source(f"import {module}\n")
    assert [violation.rule for violation in violations] == [f"import:{module}"]


def test_scanner_reports_from_import() -> None:
    violations = _scan_source("from paramiko import SSHClient\n")
    assert [violation.rule for violation in violations] == ["import:paramiko"]


@pytest.mark.parametrize(
    "source",
    [
        'import boto3\nboto3.client("s3")',
        'import boto3\nboto3.resource(service_name="s3")',
        'import boto3\nsession = boto3.Session()\nsession.client("s3")',
        'import botocore.session\nbotocore.session.Session().create_client("s3")',
    ],
    ids=["client", "resource", "session", "botocore"],
)
def test_scanner_reports_s3_clients(source: str) -> None:
    assert "s3-client" in {violation.rule for violation in _scan_source(source)}


@pytest.mark.parametrize("command", sorted(_SCHEDULER_COMMANDS))
def test_scanner_reports_scheduler_subprocesses(command: str) -> None:
    source = f'import subprocess\nsubprocess.run(["{command}", "argument"])'
    assert f"subprocess:{command}" in {violation.rule for violation in _scan_source(source)}


def test_scanner_follows_subprocess_command_variables_and_aliases() -> None:
    source = (
        "from subprocess import run as spawn\n"
        'cmd = ["squeue", "--me"]\n'
        "spawn(cmd, capture_output=True)\n"
    )
    assert "subprocess:squeue" in {violation.rule for violation in _scan_source(source)}


def test_bedrock_runtime_is_not_a_store_client() -> None:
    source = 'import boto3\nboto3.client("bedrock-runtime", region_name="test-region")'
    assert _scan_source(source) == []


def test_allowlist_entries_have_dated_reasons() -> None:
    assert _ALLOWLIST
    for (path, rule), reason in _ALLOWLIST.items():
        assert path.endswith(".py") and rule
        assert re.match(r"^20\d\d-\d\d-\d\d: \S", reason)


def test_r4_source_tree_has_no_unallowlisted_boundary_violations() -> None:
    violations = [
        violation
        for path in sorted(_R4_ROOT.rglob("*.py"))
        for violation in _scan_source(
            path.read_text(encoding="utf-8"), path.relative_to(_R4_ROOT).as_posix()
        )
    ]
    allowed_counts: Counter[tuple[str, str]] = Counter()
    unexpected: list[_Violation] = []
    for violation in violations:
        key = (violation.path, violation.rule)
        allowed_counts[key] += 1
        if key not in _ALLOWLIST or allowed_counts[key] > 1:
            unexpected.append(violation)
    assert not unexpected, "\n".join(str(violation) for violation in unexpected)
