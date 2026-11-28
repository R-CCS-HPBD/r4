"""Persistent, source-tracked permission rules (G14, 2026-10-29; ADR-104 D-3).

One loader, three files, deny-first, with content-level patterns:

- ``~/.config/r4/permissions.json`` (``user``) — ``allow``/``ask``/``deny``.
- ``~/.config/r4/projects/<id>/permissions.json`` (``user_project``) —
  ``allow``/``ask``/``deny`` for one project, edited by hand and listed or
  pruned with ``/settings rules`` (ADR-104 amendment 1: the approval card no
  longer writes it). The console's older list format
  ``[{"tool": "file_write", "note": …}]`` is read as ``allow`` entries (an
  entry with an argument glob never matched anything and is skipped).
- ``<workspace>/.r4/permissions.json`` (``project``) — only ``ask``/``deny``
  honored; a checked-in file must never *loosen* guardrails (``allow``
  entries are ignored with a warning — repo content must not grant itself
  privileges).

Entry shapes: ``"tool_name"`` (a whole tool; ``fnmatch`` wildcards, so
``"mcp.*"`` names every MCP tool) or ``"tool_name(prefix:text)"`` (the
call's primary string argument must start with the text, e.g.
``shell_exec(prefix:pytest)`` allows ``pytest -q`` but not ``npm publish``).
Every rule carries its source; denials name it.

A ``shell_exec`` prefix *allow* rule covers ONE simple command only
(tutorial dry run 2026-11-23, security): ``pytest x; touch y``,
``pytest $(curl …)``, backticks, redirections, ``&&``, ``||``, pipes,
background ``&`` and newlines never match it, so such a call falls through
to the mode's ask. A prefix *deny*/*ask* rule matches when any segment of a
compound command starts with the prefix (best effort; command substitution
inside a segment is not unpacked). Only space, tab and newline count as
blanks, as in bash: ``x\v#; touch y`` is not a comment.

Path tools (``file_write``, ``file_edit``, ``file_read``) match a prefix
on the path (harness bug hunt item 8, 2026-11-23): an *allow* rule covers a
path only when it has no ``..`` part and its real path (symlinks followed)
stays under the prefix's real path, so ``src/../.github/x`` or a link out
of ``src/`` never matches ``file_write(prefix:src/)``; a *deny*/*ask* rule
also matches the normalized spelling (``./secrets/x``). A ``python_exec``
*allow* rule matches only the exact program (item 10): Python is not a
command line, ``import json; os.system(…)`` starts with ``import json``.
The generic ``mcp_invoke`` call is also matched, for *deny* and *ask*, as
the MCP tool it names (item 6): UMRS invokes by the bare tool name, so a
rule naming ``mcp.<server>.<tool>`` (or ``mcp.*``) holds for
``mcp_invoke(tool_name=…)`` of that tool whatever server the call spells.

The user files live under the R4 config home (``$XDG_CONFIG_HOME/r4``,
else ``~/.config/r4``), like ``config.json``.

Also the dangerous-path fence: writes to paths that turn into code
execution or credential access (``.git/``, shell rc files, hook configs,
key material) ask — the project-level analog of the existing
credential/force-push fences. Since ADR-104 amendment 3 autopilot answers
that ask itself and records it; chat asks a person. The fence reads the path
as written and as resolved (symlinks followed, item 11), so a repo-shipped
link ``tools -> .git/hooks`` does not hide ``tools/pre-commit``.
"""

from __future__ import annotations

import fnmatch
import json
import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

USER_RULES_NAME = "permissions.json"
USER_PROJECT_RULES_DIR = "projects"
USER_HOOKS_NAME = "hooks.json"
PROJECT_RULES_FILE = ".r4/permissions.json"

_RULE_RE = re.compile(r"^(?P<tool>[A-Za-z0-9_*.?:-]+?)(?:\(prefix:(?P<prefix>.+)\))?$")
_BEHAVIORS = ("deny", "ask", "allow")  # evaluation order is deny-first

#: The first-string arg a prefix matches against, per tool (best effort).
_PRIMARY_ARGS = {
    "shell_exec": "command",
    "python_exec": "code",
    "file_write": "path",
    "file_edit": "path",
    "apply_patch": "patch_text",
    "file_read": "path",
}

#: Path fragments that always ask (never silently approved by rules/trust).
_DANGEROUS_PATH_PARTS = (
    "/.git/",
    "/.git\\",
    ".git/hooks",
    ".bashrc",
    ".bash_profile",
    ".zshrc",
    ".zprofile",
    "/.ssh/",
    "/.gnupg/",
    ".mcp.json",
    ".r4/hooks.json",
    ".r4/build",
    ".r4/permissions.json",
    # ADR-120 D-4: the worker gate; a worker never edits its own gate.
    ".r4/worker.json",
    # The rule files themselves: an agent never edits its own permissions.
    ".config/r4/permissions.json",
    ".config/r4/projects/",
    # User hooks: r4 runs them unsandboxed on every prompt and tool call.
    ".config/r4/hooks.json",
    # User skills: their text joins the prompt and may name allowed-tools.
    ".config/r4/skills/",
    ".config/r4/companion/skills/",
    # User MCP servers launch commands; config.json holds the sandbox policy.
    ".config/r4/mcp-servers.json",
    ".config/r4/config.json",
    "sources.json",
    "credentials.json",
)
_FILE_TOOLS = ("file_write", "file_edit")
#: Tools whose prefix rules read a file path (item 8).
_PATH_TOOLS = frozenset({"file_write", "file_edit", "file_read"})
#: Tools whose prefix allow rules match only the exact program (item 10).
_EXACT_ALLOW_TOOLS = frozenset({"python_exec"})
#: The generic MCP call; its rules are also read on the tool it names.
MCP_INVOKE = "mcp_invoke"
#: An MCP tool name no real server or tool has: a deny rule that matches it
#: matches every MCP tool (``mcp.*``, ``*``), so it hides ``mcp_invoke``.
_ANY_MCP_TOOL = "mcp.\x00.\x00"

#: Tools whose prefix rules read a shell command line.
_SHELL_TOOLS = frozenset({"shell_exec"})
#: Expansions that run another command even inside double quotes.
_SUBSTITUTIONS = ("$(", "`", "$'")


@dataclass
class PermissionRule:
    behavior: str
    tool_name: str
    prefix: str
    source: str
    raw: str = ""

    def matches_name(self, tool_name: str) -> bool:
        return fnmatch.fnmatchcase(tool_name, self.tool_name)

    def matches(self, tool_name: str, arguments: dict[str, Any]) -> bool:
        if not self.matches_name(tool_name):
            return False
        if not self.prefix:
            return True
        return self._prefix_matches(tool_name, _primary_arg(tool_name, arguments))

    def _prefix_matches(self, tool_name: str, text: str) -> bool:
        """The prefix test on the call's primary argument, per tool kind."""
        if tool_name in _PATH_TOOLS:
            return _path_matches(text, self.prefix, allow=self.behavior == "allow")
        if self.behavior == "allow" and tool_name in _EXACT_ALLOW_TOOLS:
            return text.strip() == self.prefix
        if tool_name not in _SHELL_TOOLS:
            return text.startswith(self.prefix)
        if self.behavior == "allow":
            return text.startswith(self.prefix) and single_simple_command(text)
        return any(segment.lstrip().startswith(self.prefix) for segment in _segments(text))


def _path_matches(path: str, prefix: str, *, allow: bool) -> bool:
    """A path prefix rule. Deny/ask: the path as written, normalized or
    resolved (absolute, symlinks followed) is under the prefix. Allow: as
    written, with no ``..`` part, and its real path under the prefix's real
    path (item 8; deny/ask resolution since its review, 2026-11-23)."""
    if not allow:
        return (
            path.startswith(prefix)
            or os.path.normpath(path).startswith(_as_prefix(os.path.normpath(prefix), prefix))
            or _real_under(path, prefix)
        )
    if not path.startswith(prefix) or ".." in Path(path.replace("\\", "/")).parts:
        return False
    return _real_under(path, prefix)


def _real_under(path: str, prefix: str) -> bool:
    """Whether ``path``'s real path is under ``prefix``'s real path (a
    prefix ending in ``/`` names a directory: ``secrets/`` does not cover
    ``secrets2/``)."""
    real, real_prefix = _resolved(path), _resolved(prefix)
    if real is None or real_prefix is None:
        return False
    return real.startswith(_as_prefix(real_prefix, prefix))


def _as_prefix(normalized: str, prefix: str) -> str:
    """``normalized`` (a normalized or resolved spelling of ``prefix``) with
    the directory separator ``prefix`` ended in, which normalizing drops."""
    if prefix.endswith(("/", os.sep)):
        return normalized.rstrip(os.sep) + os.sep
    return normalized


def _resolved(path: str) -> str | None:
    """The real path a file tool opens (agent workspace honoured, symlinks
    followed), or None when it cannot be resolved."""
    from . import agent_workspace

    try:
        return os.path.realpath(agent_workspace.resolve(path, write=False))
    except (OSError, ValueError, RuntimeError):
        return None


#: The only whitespace bash and sh split words on (newline also ends a command).
_SHELL_BLANKS = frozenset(" \t\n")


def _shell_blanks_only(command: str) -> str:
    """``command`` with every other whitespace character (``\\v``, ``\\f``,
    ``\\r``, NBSP, U+2028, …) made a plain word character.

    bash does not split words on them, so ``x\\v#`` is one word and the
    ``;`` after it is a real operator; the segment splitter (Python
    ``str.isspace``) would read the ``#`` as a comment and hide the rest of
    the line (review of the tutorial dry-run fix, 2026-11-23)."""
    return "".join("_" if _odd_blank(char) else char for char in command)


def _odd_blank(char: str) -> bool:
    """Whitespace to Python but an ordinary word character to bash."""
    return char.isspace() and char not in _SHELL_BLANKS


def _segments(command: str) -> list[str]:
    from .delete_guard import _shell_segments

    return _shell_segments(_shell_blanks_only(command))


def single_simple_command(command: str) -> bool:
    """True when ``command`` is one simple shell command: no control
    operator (``;``, ``&&``, ``||``, ``|``, ``&``, newline), no command or
    process substitution, no ANSI-C quoting, no redirection, quotes closed.
    Anything else is not covered by a prefix allow rule."""
    text = command.strip()
    if not text or len(_segments(text)) != 1:
        return False
    return not _expands_or_redirects(text)


def _expands_or_redirects(text: str) -> bool:
    from .delete_guard import _shell_state

    quote, escaped = "", False
    for index, char in enumerate(text):
        if _risky_at(text, index, quote, escaped):
            return True
        quote, escaped = _shell_state(char, quote, escaped)
    return bool(quote or escaped)


def _risky_at(text: str, index: int, quote: str, escaped: bool) -> bool:
    """A substitution (also inside double quotes), an unquoted ``<``/``>``, or
    unquoted whitespace bash does not split on (fail closed)."""
    if escaped or quote == "'":
        return False
    if any(text.startswith(token, index) for token in _SUBSTITUTIONS):
        return True
    char = text[index]
    return not quote and (char in "<>" or _odd_blank(char))


def _mcp_arguments(arguments: dict[str, Any]) -> dict[str, Any]:
    """The MCP tool's own arguments inside an ``mcp_invoke`` call."""
    inner = arguments.get("arguments")
    if isinstance(inner, str):
        try:
            inner = json.loads(inner or "{}")
        except ValueError:
            return {}
    return inner if isinstance(inner, dict) else {}


def _primary_arg(tool_name: str, arguments: dict[str, Any]) -> str:
    key = _PRIMARY_ARGS.get(tool_name)
    if key is not None:
        value = arguments.get(key)
        return value if isinstance(value, str) else ""
    for value in arguments.values():
        if isinstance(value, str):
            return value
    return ""


@dataclass
class RuleSet:
    rules: list[PermissionRule] = field(default_factory=list)

    def first(
        self, behavior: str, tool_name: str, arguments: dict[str, Any]
    ) -> PermissionRule | None:
        """The first rule of ``behavior`` that matches this call, or None."""
        for rule in self.rules:
            if rule.behavior == behavior and rule.matches(tool_name, arguments):
                return rule
        return None

    def decision(
        self, tool_name: str, arguments: dict[str, Any]
    ) -> tuple[str, PermissionRule] | None:
        """The first matching rule in deny → ask → allow order, or None."""
        for behavior in _BEHAVIORS:
            rule = self.first(behavior, tool_name, arguments)
            if rule is not None:
                return behavior, rule
        return None

    def prefix_misses(self, tool_name: str, arguments: dict[str, Any]) -> list[PermissionRule]:
        """The prefix allow rules for this tool that did not match the call."""
        return [
            rule
            for rule in self.rules
            if rule.behavior == "allow"
            and rule.prefix
            and rule.matches_name(tool_name)
            and not rule.matches(tool_name, arguments)
        ]

    def denies_tool(self, tool_name: str) -> bool:
        """True when a deny rule covers the tool whatever its arguments
        (``mcp_invoke``: also when it denies every MCP tool, item 6)."""
        names = (tool_name, _ANY_MCP_TOOL) if tool_name == MCP_INVOKE else (tool_name,)
        return any(
            rule.behavior == "deny" and not rule.prefix and rule.matches_name(name)
            for rule in self.rules
            for name in names
        )

    def allows_some(self, tool_name: str) -> bool:
        """True when an allow rule names this tool (some call may run
        without asking, so a refused call must not hide it; item 13)."""
        return any(rule.behavior == "allow" and rule.matches_name(tool_name) for rule in self.rules)

    def first_mcp_invoke(self, behavior: str, arguments: dict[str, Any]) -> PermissionRule | None:
        """The first ``behavior`` rule on the MCP tool an ``mcp_invoke`` call
        names (item 6), matched with the call's own MCP arguments."""
        inner = _mcp_arguments(arguments)
        for name in self._mcp_invoke_names(arguments):
            rule = self.first(behavior, name, inner)
            if rule is not None:
                return rule
        return None

    def _mcp_invoke_names(self, arguments: dict[str, Any]) -> list[str]:
        """The ``mcp.<server>.<tool>`` names an ``mcp_invoke`` call may
        reach. UMRS invokes by the bare tool name, so the server the call
        spells proves nothing: each server a rule names is a candidate, and
        ``*`` stands for any other."""
        raw = arguments.get("tool_name")
        if not isinstance(raw, str) or not raw:
            return []
        from .mcp_first_class import bare_mcp_tool_name

        bare = bare_mcp_tool_name(raw)
        servers = {"*"} | {
            rule.tool_name.split(".")[1]
            for rule in self.rules
            if rule.tool_name.startswith("mcp.") and rule.tool_name.count(".") >= 2
        }
        return [raw] + [f"mcp.{server}.{bare}" for server in sorted(servers)]

    def add(self, rule: PermissionRule) -> None:
        """Take a rule written during the session (no reload needed)."""
        if not any(r.raw == rule.raw and r.behavior == rule.behavior for r in self.rules):
            self.rules.append(rule)

    def remove(self, raw: str, behavior: str, source: str) -> None:
        self.rules = [
            r
            for r in self.rules
            if not (r.raw == raw and r.behavior == behavior and r.source == source)
        ]

    def __bool__(self) -> bool:
        return bool(self.rules)


def _parse_entry(entry: Any, behavior: str, source: str) -> PermissionRule | None:
    if not isinstance(entry, str):
        logger.warning("permission rules (%s): non-string entry %r skipped", source, entry)
        return None
    match = _RULE_RE.match(entry.strip())
    if not match:
        logger.warning("permission rules (%s): malformed entry %r skipped", source, entry)
        return None
    return PermissionRule(
        behavior=behavior,
        tool_name=match.group("tool"),
        prefix=(match.group("prefix") or "").strip(),
        source=source,
        raw=entry,
    )


def _legacy_list(data: list[Any]) -> dict[str, list[str]]:
    """The console's pre-ADR-104 project file: tool entries become ``allow``."""
    tools = []
    for item in data:
        if not isinstance(item, dict) or not isinstance(item.get("tool"), str):
            continue
        if item.get("pattern"):
            logger.warning("permission rules: argument glob %r skipped", item.get("pattern"))
            continue
        tools.append(item["tool"])
    return {"allow": tools}


def _read_rules(path: Path) -> dict[str, Any] | None:
    """The rule object a file holds ({} when absent), None when unreadable."""
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text())
    except Exception as exc:
        logger.warning("permission rules: %s unreadable (%s) — skipped", path, exc)
        return None
    if isinstance(data, list):
        return _legacy_list(data)
    if not isinstance(data, dict):
        logger.warning("permission rules: %s must hold an object — skipped", path)
        return None
    return data


def _load_file(path: Path, source: str, *, honor_allow: bool, into: list[PermissionRule]) -> None:
    data = _read_rules(path)
    if not data:
        return
    for behavior in _BEHAVIORS:
        if behavior == "allow" and not honor_allow:
            _warn_allow_ignored(data, path)
            continue
        _collect_entries(data, behavior, source, into)


def _warn_allow_ignored(data: dict[str, Any], path: Path) -> None:
    if data.get("allow"):
        logger.warning(
            "permission rules: %s allow entries ignored (project files may only tighten)",
            path,
        )


def _collect_entries(
    data: dict[str, Any], behavior: str, source: str, into: list[PermissionRule]
) -> None:
    for entry in data.get(behavior) or []:
        rule = _parse_entry(entry, behavior, source)
        if rule is not None:
            into.append(rule)


def _safe_project(project_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", project_id or "") or "default"


def config_home() -> Path:
    """The R4 config home (``$R4_CONFIG_HOME``, else ``$XDG_CONFIG_HOME/r4``,
    else ``~/.config/r4``; ``config._resolve_config_dir``)."""
    from ..config import _resolve_config_dir

    return _resolve_config_dir()


def user_rules_path() -> Path:
    """The user's rule file (all behaviors, every project)."""
    return config_home() / USER_RULES_NAME


def user_project_rules_path(project_id: str) -> Path:
    """The per-project user rule file (the card's "always for this project")."""
    return config_home() / USER_PROJECT_RULES_DIR / _safe_project(project_id) / USER_RULES_NAME


def prefix_miss_reason(ruleset: RuleSet | None, tool_name: str, arguments: dict[str, Any]) -> str:
    """Why the call's prefix allow rules did not approve it, or ``""``."""
    missed = ruleset.prefix_misses(tool_name, arguments) if ruleset else []
    if not missed:
        return ""
    names = ", ".join(rule.raw or f"{rule.tool_name}(prefix:{rule.prefix})" for rule in missed)
    text = _primary_arg(tool_name, arguments)
    start = text.strip().splitlines()[0][:60] if text.strip() else ""
    reason = f"allow rule {names} did not match `{start}`"
    if tool_name in _SHELL_TOOLS and any(text.startswith(r.prefix) for r in missed):
        reason += " (a prefix rule covers one simple command: no ; && || | & $( ) ` < > or newline)"
    return reason


def rule_sources(workspace_root: str | None, project_id: str = "") -> list[tuple[str, Path, bool]]:
    """``(source, path, allow honored)`` for each rule file, in load order."""
    sources = [("user", user_rules_path(), True)]
    if project_id:
        sources.append(("user_project", user_project_rules_path(project_id), True))
    if workspace_root:
        sources.append(("project", Path(workspace_root) / PROJECT_RULES_FILE, False))
    return sources


def load_permission_rules(workspace_root: str | None, project_id: str = "") -> RuleSet:
    """Merge user rules, the user's rules for ``project_id`` (all behaviors)
    and the workspace's checked-in rules (ask/deny only)."""
    merged: list[PermissionRule] = []
    for source, path, honor_allow in rule_sources(workspace_root, project_id):
        _load_file(path, source, honor_allow=honor_allow, into=merged)
    return RuleSet(merged)


def remove_project_rule(project_id: str, behavior: str, raw: str) -> bool:
    """Drop one entry from the project's user rule file; True when removed."""
    path = user_project_rules_path(project_id)
    data = _read_rules(path)
    entries = list((data or {}).get(behavior) or [])
    if raw not in entries:
        return False
    entries.remove(raw)
    path.write_text(json.dumps({**(data or {}), behavior: entries}, indent=2) + "\n")
    return True


def rule_rows(ruleset: RuleSet | None) -> list[dict[str, Any]]:
    """The rules as ``/settings rules`` lists them (index = position)."""
    rows = []
    for index, rule in enumerate(ruleset.rules if ruleset else []):
        rows.append(
            {
                "index": index,
                "behavior": rule.behavior,
                "rule": rule.raw or rule.tool_name,
                "source": rule.source,
                "removable": rule.source == "user_project",
            }
        )
    return rows


def _patch_paths(arguments: dict[str, Any]) -> list[str]:
    """The files an ``apply_patch`` call names (both diff and Codex forms)."""
    text = arguments.get("patch_text")
    if not isinstance(text, str) or not text:
        return []
    from .apply_patch import parse_patch

    try:
        patches = parse_patch(text)
    except Exception:  # noqa: BLE001 - a malformed patch fails in the tool
        return []
    return [p for fp in patches for p in (fp.old_path, fp.new_path) if p]


def _written_paths(tool_name: str, arguments: dict[str, Any]) -> list[str]:
    if tool_name == "apply_patch":
        return _patch_paths(arguments)
    if tool_name in _FILE_TOOLS:
        path = str(arguments.get("path") or "")
        return [path] if path else []
    return []


def _protected_marker(path: str) -> str | None:
    """The protected fragment the path names, as written or as resolved
    (a symlink into ``.git/hooks`` is ``.git/hooks``; item 11)."""
    for text in (path, _resolved(path) or path):
        marker = _dangerous_part(text)
        if marker is not None:
            return marker
    return _config_home_marker(path)


def _dangerous_part(path: str) -> str | None:
    lowered = "/" + path.replace("\\", "/").lower()
    for marker in _DANGEROUS_PATH_PARTS:
        if marker.replace("\\", "/").lower() in lowered:
            return marker
    return None


def _config_home_protected(home: Path) -> tuple[Path, ...]:
    """The config-home files and dirs an agent write always asks for: the
    rule files, the user hooks and the user skill dirs (skills joined
    2026-11-23 with hooks: a planted SKILL.md steers later sessions)."""
    from .config_paths import config_path

    skills = config_path("R4_COMPANION_SKILLS_DIR", "companion", "skills")
    return (
        home / USER_RULES_NAME,
        home / USER_PROJECT_RULES_DIR,
        home / USER_HOOKS_NAME,
        home / "skills",
        skills.resolve(),
        # Review 2026-11-23: the MCP server list launches commands and
        # config.json carries the sandbox policy, both read from this home.
        home / "mcp-servers.json",
        home / "config.json",
    )


def _within(target: Path, protected: Path) -> bool:
    """``target`` is ``protected`` or below it, ignoring case: on a
    case-insensitive volume (macOS default) ``HOOKS.json`` is ``hooks.json``."""
    folded, root = Path(str(target).casefold()), Path(str(protected).casefold())
    return folded == root or root in folded.parents


def _config_home_marker(path: str) -> str | None:
    """The rule files and user hooks under a relocated config home
    (``R4_CONFIG_HOME`` / ``XDG_CONFIG_HOME``).

    ``hooks.json`` joined 2026-11-23: it loads from the config home since
    then (hunt item 48), so a hook planted under a relocated home now runs.
    """
    try:
        target = Path(os.path.expanduser(path)).resolve()
        home = config_home().resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    for protected in _config_home_protected(home):
        if _within(target, protected):
            return str(protected)
    return None


def dangerous_path_reason(tool_name: str, arguments: dict[str, Any]) -> str | None:
    """Why a write to this path always asks, or None — paths that become
    code execution or credential access must not pass silently."""
    for path in _written_paths(tool_name, arguments):
        marker = _protected_marker(path)
        if marker is not None:
            return (
                f"{tool_name} targets a protected path ({marker.strip('/')}) — "
                "writes there turn into code execution or credential access"
            )
    return None
