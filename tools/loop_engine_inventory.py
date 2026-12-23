#!/usr/bin/env python3
"""List the research loop engine modules and their imports.

The report is deliberately a source inventory.  It does not decide which
imports should move when the engine becomes an optional add-on.
"""

from __future__ import annotations

import argparse
import ast
from pathlib import Path

ENGINE_MODULES = (
    "umrs.api.loop",
    "umrs.knowledge.loop",
    "umrs.knowledge.loop_store",
    "umrs.knowledge.loop_hosting",
    "umrs.knowledge.loop_tracks",
    "umrs.knowledge.loop_iteration_kinds",
    "umrs.knowledge.http_loop_store",
    "umrs.knowledge.engine_loop_runner",
    "umrs.knowledge.agent_loop_runner",
    "umrs.knowledge.agentic_engine",
    "umrs.knowledge.agent_executor",
    "umrs.knowledge.cluster_loop_entry",
    "umrs.knowledge.execution_port",
    "umrs.knowledge.cluster_workflow_port",
    "umrs.knowledge.umrs_workflow_port",
    "umrs.knowledge.run_store",
    "umrs.knowledge.active_runs",
    "umrs.closed_loop_learning",
    "umrs.hypothesis_lifecycle",
    "umrs.hypothesis_lifecycle_pg",
    "umrs.scientific_reasoning_engine",
    "umrs.knowledge.knowledge_driven_planner",
    "umrs.knowledge.finding_ingest",
)

ROUTE_METHODS = frozenset({"get", "post", "put", "patch", "delete"})
ROOT = Path(__file__).resolve().parents[1]
COMMAND = (
    "Command: python tools/loop_engine_inventory.py --out "
    "docs/development/loop-engine-imports-2026-12-18.md"
)


def _module_name(path: Path, source_root: Path) -> str:
    relative = path.relative_to(source_root).with_suffix("")
    parts = list(relative.parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def _package_name(path: Path, source_root: Path) -> str:
    module = _module_name(path, source_root)
    if path.name == "__init__.py":
        return module
    return module.rpartition(".")[0]


def _resolve_from(module: str | None, package: str, level: int) -> str:
    if level == 0:
        return module or ""
    parts = package.split(".") if package else []
    keep = len(parts) - level + 1
    if keep < 0:
        return ""
    resolved = parts[:keep]
    if module:
        resolved.append(module)
    return ".".join(resolved)


def _alias_text(alias: ast.alias) -> str:
    if alias.asname:
        return f"{alias.name} as {alias.asname}"
    return alias.name


def _from_targets(node: ast.ImportFrom, base: str) -> list[tuple[str, str]]:
    if base in ENGINE_MODULES:
        names = ", ".join(_alias_text(alias) for alias in node.names)
        return [(base, names)]
    targets = []
    for alias in node.names:
        target = f"{base}.{alias.name}" if base else alias.name
        if target in ENGINE_MODULES:
            targets.append((target, _alias_text(alias)))
    return targets


def _import_targets(node: ast.AST, package: str) -> list[tuple[str, str]]:
    if isinstance(node, ast.Import):
        return [
            (alias.name, _alias_text(alias)) for alias in node.names if alias.name in ENGINE_MODULES
        ]
    if not isinstance(node, ast.ImportFrom):
        return []
    base = _resolve_from(node.module, package, node.level)
    return _from_targets(node, base)


def _python_files(source_root: Path) -> list[Path]:
    return sorted(
        path
        for path in source_root.rglob("*.py")
        if "tests" not in path.relative_to(source_root).parts
    )


def _scan_file(path: Path, source_root: Path, root: Path) -> list[tuple[str, str, str, str]]:
    module = _module_name(path, source_root)
    package = _package_name(path, source_root)
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Import, ast.ImportFrom)):
            continue
        for engine, names in _import_targets(node, package):
            found.append((node.lineno, engine, names))
    found.sort(key=lambda row: (row[0], row[1], row[2]))
    prefix = path.relative_to(root).as_posix()
    return [(f"{prefix}:{line}", module, engine, names) for line, engine, names in found]


def _scan_tree(
    root: Path, source_root: Path, module_root: Path, skip_engine: bool
) -> list[tuple[str, str, str, str]]:
    rows = []
    for path in _python_files(source_root):
        if skip_engine and _module_name(path, module_root) in ENGINE_MODULES:
            continue
        rows.extend(_scan_file(path, module_root, root))
    return rows


def _is_route_decorator(node: ast.AST) -> bool:
    target = node.func if isinstance(node, ast.Call) else node
    return (
        isinstance(target, ast.Attribute)
        and target.attr in ROUTE_METHODS
        and isinstance(target.value, ast.Name)
        and target.value.id == "router"
    )


def _route_count(tree: ast.AST) -> int:
    count = 0
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        count += sum(1 for decorator in node.decorator_list if _is_route_decorator(decorator))
    return count


def _sql_table_name(tokens: list[str], index: int) -> str:
    index += 2
    if index < len(tokens) and tokens[index].upper() == "IF":
        index += 3
    if index >= len(tokens):
        return ""
    name = tokens[index].strip('()"`,;')
    return name.rsplit(".", 1)[-1].strip('"')


def _sql_table_names(text: str) -> list[str]:
    tokens = " ".join(line.split("--", 1)[0] for line in text.splitlines()).split()
    names = []
    for index, token in enumerate(tokens):
        if token.upper() != "CREATE":
            continue
        if index + 1 >= len(tokens) or tokens[index + 1].upper() != "TABLE":
            continue
        name = _sql_table_name(tokens, index)
        if name:
            names.append(name)
    return names


def _migration_tables(root: Path) -> dict[str, list[str]]:
    tables = {}
    migration_root = root / "umrs/src/umrs/migrations"
    for path in sorted(migration_root.glob("*.sql")):
        migration = path.relative_to(root).as_posix()
        for name in _sql_table_names(path.read_text(encoding="utf-8")):
            paths = tables.setdefault(name, [])
            if migration not in paths:
                paths.append(migration)
    return tables


def _is_word_char(char: str) -> bool:
    return char.isalnum() or char == "_"


def _contains_word(text: str, word: str) -> bool:
    start = 0
    while True:
        index = text.find(word, start)
        if index < 0:
            return False
        end = index + len(word)
        left_ok = index == 0 or not _is_word_char(text[index - 1])
        right_ok = end == len(text) or not _is_word_char(text[end])
        if left_ok and right_ok:
            return True
        start = index + 1


def _module_tables(text: str, migrations: dict[str, list[str]]) -> list[tuple[str, list[str]]]:
    return [
        (name, paths) for name, paths in sorted(migrations.items()) if _contains_word(text, name)
    ]


def _format_tables(tables: list[tuple[str, list[str]]]) -> str:
    return ", ".join(f"{name} ({', '.join(paths)})" for name, paths in tables)


def _engine_rows(root: Path) -> list[tuple[str, int, int, str]]:
    migrations = _migration_tables(root)
    rows = []
    for module in ENGINE_MODULES:
        path = root / "umrs/src" / Path(*module.split(".")).with_suffix(".py")
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        tables = _format_tables(_module_tables(text, migrations))
        rows.append(
            (
                path.relative_to(root).as_posix(),
                len(text.splitlines()),
                _route_count(ast.parse(text, filename=str(path))),
                tables,
            )
        )
    return rows


def _append_table(lines: list[str], headers: tuple[str, ...], rows: list[tuple]) -> None:
    lines.append("| " + " | ".join(headers) + " |")
    lines.append("| " + " | ".join("---" for _ in headers) + " |")
    for row in rows:
        lines.append("| " + " | ".join(str(cell) for cell in row) + " |")
    lines.append("")


def render_markdown(root: Path) -> str:
    root = root.resolve()
    lines = [COMMAND, "", "## Engine modules", ""]
    _append_table(
        lines,
        ("Path", "Line count", "Route decorators", "SQL tables (migration)"),
        _engine_rows(root),
    )
    lines.extend(["## Imports from core modules", ""])
    core_rows = _scan_tree(root, root / "umrs/src/umrs", root / "umrs/src", skip_engine=True)
    _append_table(
        lines,
        ("Path:line", "Importing module", "Engine module", "Imported names"),
        core_rows,
    )
    lines.extend(["## Imports from the add-on", ""])
    addon_root = root / "umrs/packages/umrs-r4/src"
    addon_rows = _scan_tree(root, addon_root, addon_root, skip_engine=False)
    _append_table(
        lines,
        ("Path:line", "Importing module", "Engine module", "Imported names"),
        addon_rows,
    )
    return "\n".join(lines).rstrip() + "\n"


def _default_root() -> Path:
    cwd = Path.cwd()
    if (cwd / "umrs").is_dir():
        return cwd
    return ROOT


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--out", type=Path, help="write the Markdown report")
    action.add_argument("--check", type=Path, help="fail if the report differs")
    parser.add_argument("--root", type=Path, help="repository root (for isolated scans)")
    args = parser.parse_args(argv)
    root = args.root if args.root is not None else _default_root()
    output = render_markdown(root)
    if args.out is not None:
        args.out.write_text(output, encoding="utf-8")
        return 0
    try:
        current = args.check.read_text(encoding="utf-8")
    except OSError:
        return 1
    return int(current != output)


if __name__ == "__main__":
    raise SystemExit(main())
