"""Skill system — named bundles of prompt + tools + activation keywords.

All skills — builtin, user, and project — use the general Agent Skills
format (https://agentskills.io/specification): a directory containing a
``SKILL.md`` file with YAML front-matter and a Markdown body.

Front-matter fields::

    name            required (falls back to the directory name)
    description     required — what the skill does and when to use it
    license         optional, informational
    compatibility   optional, informational
    allowed-tools   optional — space-separated tool names enabled while the
                    skill is active (r4 tool gating)
    metadata:
      x-r4-keywords      comma-separated auto-activation keywords (whole
                         words, plural-tolerant; a keyword before a core tool
                         verb such as ``python_exec`` does not count; a word in
                         GENERIC_KEYWORDS needs a second keyword of the same
                         skill and is also joined by ``_``)
      x-r4-dependencies  comma-separated skill names activated together

Builtin skills ship in ``companion/builtin/<name>/SKILL.md`` and are loaded
through the exact same parser as user skills, so the registry has a single
code path for every source.

Body placeholders: ``{{contract:<python.module>:<CONSTANT>}}`` is
substituted at load time from r4-contracts modules, keeping procedural
guidance single-sourced (adapters import — they never rephrase).
"""

from __future__ import annotations

import importlib
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Collection

logger = logging.getLogger(__name__)

# H19(d), 2026-10-24: the code skill no longer steers verification to
# compile_code / run_code / test_code, which no TB 4.0 trial used. With
# R4_COMPANION_PROMPT_HYGIENE=0 the pre-H19 wording comes back, so that arm's
# prompt is byte-identical to the build before the fixes (review 2026-10-24).
_PRE_HYGIENE_WORDING: dict[str, tuple[tuple[str, str], ...]] = {
    "code": (
        (
            "6. Verify with the project's own build and test commands (shell_exec, or "
            "compile_code / run_code / test_code when they are offered).",
            "6. Prefer compile_code, run_code, and test_code for local verification "
            "before falling back to shell_exec.",
        ),
        (
            "- After every edit group, re-verify with the project's build or tests\n"
            "  before presenting the result;",
            "- After every edit group, re-verify with compile_code or test_code before\n"
            "  presenting the result;",
        ),
    ),
}


def _prompt_body(skill: "Skill") -> str:
    """The skill's body as the prompt carries it (pre-H19 wording when hygiene is off)."""
    from .agent_profile import hygiene_enabled

    body = skill.system_prompt
    if hygiene_enabled():
        return body
    for current, previous in _PRE_HYGIENE_WORDING.get(skill.name, ()):
        body = body.replace(current, previous)
    return body


def skills_dir() -> Path:
    """The companion's user skill dir, read now: ``R4_COMPANION_SKILLS_DIR``,
    else ``companion/skills`` under r4's config home (XDG_CONFIG_HOME aware;
    it was fixed at import to ``~/.config/r4``)."""
    from .config_paths import config_path

    return config_path("R4_COMPANION_SKILLS_DIR", "companion", "skills")


# Builtin skills directory (general Agent Skills format, one dir per skill).
BUILTIN_SKILLS_DIR = Path(__file__).resolve().parent / "builtin"

# Pattern for contract placeholder references inside SKILL.md bodies.
_CONTRACT_REF_RE = re.compile(r"\{\{contract:([A-Za-z0-9_.]+):([A-Z0-9_]+)\}\}")


def _one_line(text: str, *, limit: int = 120) -> str:
    """Collapse whitespace + cap for one-line catalog entries."""
    collapsed = " ".join(str(text or "").split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 3].rstrip() + "…"


def _substitute_contract_refs(body: str) -> str:
    """Resolve ``{{contract:<module>:<CONSTANT>}}`` placeholders in a body.

    Unknown module / constant references are left verbatim and logged —
    a skill file must never fail to load because guidance moved.
    """

    def _resolve(match: re.Match[str]) -> str:
        module_name, constant = match.group(1), match.group(2)
        try:
            module = importlib.import_module(module_name)
            value = getattr(module, constant)
        except (ImportError, AttributeError) as exc:
            logger.warning(
                "skill contract reference {%s:%s} unresolved: %s",
                module_name,
                constant,
                exc,
            )
            return match.group(0)
        # Verbatim — callers compare against the canonical constant text.
        return str(value)

    return _CONTRACT_REF_RE.sub(_resolve, body)


def _split_csv(value: Any) -> list[str]:
    """Normalize a comma-separated string, whitespace list, or list.

    Comma wins when present (multi-word entries like keywords); plain
    whitespace splitting is used otherwise (e.g. ``allowed-tools``).
    """
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    if not isinstance(value, str):
        return []
    value = value.strip().strip('"').strip("'")
    if "," in value:
        parts = value.split(",")
    else:
        parts = value.split()
    return [p for p in (s.strip() for s in parts) if p]


@dataclass
class Skill:
    """A named capability bundle."""

    name: str
    description: str
    system_prompt: str
    tool_names: list[str] = field(default_factory=list)
    keywords: list[str] = field(default_factory=list)
    dependencies: list[str] = field(default_factory=list)
    source: str = "builtin"  # builtin | user | project | mcp
    # Declared ``version:`` front-matter, empty when absent. Part of the
    # catalog pin (gap row D-27 / defect V-06, 2026-09-22).
    version: str = ""
    # "Skills as tested code" (design suggestion 8, D-27): a skill bundle
    # may carry a ``tests/`` directory with an executable entry
    # (``tests/run.sh``). Discovery-only here — the runner is the CLI verb;
    # the merge-on-green rule (loop-proposed edits merge only when tests
    # pass) enforces at the promotion seam.
    tests_dir: str = ""
    has_tests: bool = False

    def matches(self, text: str) -> bool:
        """Check if any activation keyword appears in the text as a whole word.

        W3 (2026-10-05): substring matching fired "ara" inside "compare", "rag"
        inside "average", "gate" inside "investigate". A keyword now needs a
        non-alphanumeric boundary on both sides; a plural "s"/"es" is allowed.
        """
        text_lower = text.lower()
        return any(_keyword_pattern(kw).search(text_lower) for kw in self.keywords if kw)


def _keyword_pattern(keyword: str) -> "re.Pattern[str]":
    """Whole-word (plural-tolerant) matcher for one activation keyword.

    Underscores (2026-11-23, review of the generic-word fix): a keyword
    directly followed by a core tool verb (``_exec``, ``_read``, ``_write``,
    ``_edit``) is part of a tool name, so ``python_exec`` holds no "python".
    A word in :data:`GENERIC_KEYWORDS` is also joined by ``_`` on either side
    (``fetch_isc_picks.py`` holds no "pick"). Any other keyword still matches
    inside a snake_case name: ``residual_report.py`` holds "residual"."""
    cached = _KEYWORD_PATTERNS.get(keyword)
    if cached is None:
        cached = re.compile(_keyword_regex(keyword.lower()))
        _KEYWORD_PATTERNS[keyword] = cached
    return cached


def _keyword_regex(low: str) -> str:
    word = "a-z0-9_" if low in GENERIC_KEYWORDS else "a-z0-9"
    return rf"(?<![{word}]){re.escape(low)}(?:e?s)?(?![{word}])(?!_(?:exec|read|write|edit)\b)"


_KEYWORD_PATTERNS: dict[str, "re.Pattern[str]"] = {}

# Everyday words that cannot switch a skill on by themselves (2026-11-23,
# tutorial final check on a 32k window): "Which models are available on the
# platform?" turned on model_management and platform_ops, "check the
# reference solution" turned on research, each adding 3-5 tool schemas. A
# generic word still counts when a second keyword of the same skill matches
# too ("list models in the registry"); any other keyword activates alone.
# The rule covers every source: an author's keyword in this list needs a
# partner, and the activation notice names both words.
GENERIC_KEYWORDS: frozenset[str] = frozenset(
    {
        # model_management, platform_ops
        "model", "models", "registry", "stage", "platform", "health", "ready",
        "serve", "attempt", "job",
        # research, project_setup, analysis
        "reference", "review", "survey", "project", "init", "setup", "graph",
        # code, data_management
        "file", "create", "generate", "write the", "download", "index",
        "document", "knowledge", "catalog", "embed",
        # decisions
        "decide", "decision", "is it", "should we", "which one", "route",
        "gate", "judge", "probability",
        # hpc, vision, teamup, workflow_ops
        "node", "queue", "image", "team", "trigger", "execution",
        # residual-report (tutorial project skill): "which model should I pick"
        "pick", "picks",
    }
)  # fmt: skip


def _keyword_stem(keyword: str) -> str:
    low = keyword.lower()
    return low[:-1] if low.endswith("s") else low


def _matched_keywords(skill: Skill, text_lower: str) -> list[str]:
    """``skill``'s keywords found in ``text_lower`` (whole words, one per stem)."""
    found: dict[str, str] = {}
    for kw in skill.keywords:
        if kw and _keyword_pattern(kw).search(text_lower):
            found.setdefault(_keyword_stem(kw), kw)
    return list(found.values())


def _activation_trigger(skill: Skill, text: str) -> str:
    """Why ``text`` switches ``skill`` on, or ``""``: one specific keyword, or
    two different generic ones (:data:`GENERIC_KEYWORDS`)."""
    matched = _matched_keywords(skill, text.lower())
    specific = next((kw for kw in matched if kw.lower() not in GENERIC_KEYWORDS), "")
    if specific:
        return f'keyword "{specific}"'
    if len(matched) >= 2:
        return f'keywords "{matched[0]}" + "{matched[1]}"'
    return ""


#: Leads the description of a user/project skill that replaces a builtin of
#: the same name, so /skills (TUI, console, ACP) shows the replacement.
REPLACES_BUILTIN_MARK = "[replaces builtin]"

#: Session metadata key holding the skills the user turned off, so the
#: turn-off survives a resume (hunt #29 re-review, 2026-11-23).
USER_OFF_METADATA_KEY = "skills_user_off"

_REPLACED_WARNED: set[tuple[str, str, str]] = set()


#: Sources whose skills load from disk and may replace an earlier one of the
#: same name (load order: builtin, then user, then project).
_REPLACING_SOURCES = frozenset({"user", "project"})


def replaces_mark(source: str) -> str:
    """The description mark of a skill replacing one from ``source``."""
    return f"[replaces {source}]"


def _replaced_source(existing: "Skill", skill: "Skill") -> str:
    """The source ``skill`` replaces (``builtin``, or ``user`` when a project
    skill shadows a user one: hunt #31 re-review), or '' when none."""
    if skill.source not in _REPLACING_SOURCES or existing.source == skill.source:
        return ""
    return existing.source


def _mark_replaced(skill: "Skill", replaced: str) -> None:
    """Mark ``skill`` as replacing the ``replaced`` skill of its name; log it once."""
    mark = replaces_mark(replaced)
    if not skill.description.startswith(mark):
        skill.description = f"{mark} {skill.description}".rstrip()
    key = (skill.name, skill.source, replaced)
    if key in _REPLACED_WARNED:
        return
    _REPLACED_WARNED.add(key)
    logger.warning(
        "%s skill %r replaces the %s skill of the same name", skill.source, skill.name, replaced
    )


class ActivatedSkill(str):
    """A newly activated skill's name, carrying why it turned on (``trigger``).

    A ``str`` so every caller that compares or collects names is unchanged."""

    trigger: str = ""

    @classmethod
    def of(cls, name: str, trigger: str) -> "ActivatedSkill":
        item = cls(name)
        item.trigger = trigger
        return item


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

# Meta tools available on every turn even when a skill filter is active.
ALWAYS_ON_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "ask_user",
        "todo_write",
        "tool_search",
        "final_output",
        "platform_guide",
        # ADR-111: saved memory is harness plumbing too; a skill filter never
        # hides it (the lead session alone carries these tools).
        "memory_read",
        "memory_write",
        "memory_forget",
        # ADR-114: session messaging is lead-session harness plumbing too.
        # A domain skill must not block a console wake's session_inbox (or the
        # matching list/send); off-bus sessions still lose them at the
        # availability gate. Team roles, plan agents and recipes never carry
        # these builders (CompanionSession adds them to the lead only).
        "session_list",
        "session_send",
        "session_inbox",
        # G9: background-agent orchestration metas (like todo_write, they are
        # harness plumbing, not skill domain tools).
        "async_agent_spawn",
        "async_agent_status",
        "async_agent_cancel",
        # G17b: follow-ups resume a finished agent's context.
        "async_agent_message",
        # G15: the sprint reviewer drives the same harness lane.
        "build_contract_review",
    }
)

# The agent's own workspace tools stay offered under any skill filter: a skill
# narrows the domain tools, never the agent's hands (2026-10-05, harness repair
# W3). Before W3 the substring keyword match activated the ``code`` skill on
# almost every prompt, which hid that a domain-only filter (vision, research,
# data_management) dropped shell_exec and the file tools entirely; whole-word
# matching exposed it on the TB 4.0 re-run (7 tools offered, no shell).
WORKSPACE_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "shell_exec",
        "python_exec",
        "file_read",
        "file_write",
        "file_edit",
        "apply_patch",
        "list_dir",
        "grep_search",
        "glob_search",
    }
)

# Skills pre-activated for every new session (baseline knowledge). Applied
# by SkillRegistry.apply_defaults() from the session factories — a bare
# SkillRegistry() (listings, tests) starts with nothing active. W3
# (2026-10-05): skills in PLATFORM_DEFAULT_SKILLS are pre-activated only when
# the session has a live platform; otherwise their keywords still activate them.
DEFAULT_ACTIVE_SKILLS: frozenset[str] = frozenset({"umrs"})
PLATFORM_DEFAULT_SKILLS: frozenset[str] = frozenset({"umrs"})


_NO_YAML_WARNED = False


def _warn_no_yaml() -> None:
    global _NO_YAML_WARNED
    if not _NO_YAML_WARNED:
        _NO_YAML_WARNED = True
        logger.error(
            "PyYAML is not installed: skill metadata (keywords, dependencies) cannot be "
            "parsed and skills will not auto-activate. Install pyyaml>=6.0."
        )


class SkillRegistry:
    """Manages discovery, activation, and loading of skills."""

    def __init__(self) -> None:
        self._skills: dict[str, Skill] = {}
        self._active: set[str] = set()
        # Skills the user turned off this session (hunt #29, 2026-11-23):
        # keywords and dependencies never turn them back on; only an explicit
        # activate() does.
        self._user_off: set[str] = set()
        # Active skills whose body stays out of the prompt (H19): the session
        # sets it, e.g. platform skills while no platform is reachable.
        self._body_omitted: Callable[[Skill], str] | None = None

        # Register built-in skills from SKILL.md files (same parser as
        # user/project skills — one code path for all sources).
        self._load_builtin_skills()

    # -- registration ---------------------------------------------------------

    def register(self, skill: Skill) -> None:
        """Register a skill.

        A user or project skill named like a builtin replaces it, and so
        does a project skill named like a user one (hunt #31, 2026-11-23):
        said once in the log, and its description carries the mark
        (:data:`REPLACES_BUILTIN_MARK`, ``[replaces user]``) so every
        /skills listing shows it."""
        existing = self._skills.get(skill.name)
        replaced = _replaced_source(existing, skill) if existing is not None else ""
        if replaced:
            _mark_replaced(skill, replaced)
        self._skills[skill.name] = skill

    def get(self, name: str) -> Skill | None:
        """Get a skill by name."""
        return self._skills.get(name)

    def list_all(self) -> list[Skill]:
        """List all registered skills."""
        return list(self._skills.values())

    def list_active(self) -> list[Skill]:
        """List currently active skills."""
        return [self._skills[name] for name in sorted(self._active) if name in self._skills]

    @property
    def builtin_skills(self) -> list[Skill]:
        """Built-in skills (source == 'builtin'), in name order."""
        return sorted(
            (s for s in self._skills.values() if s.source == "builtin"),
            key=lambda s: s.name,
        )

    # -- activation ---------------------------------------------------------

    def activate(self, name: str) -> bool:
        """Manually activate a skill (this also lifts a user's turn-off)."""
        if name in self._skills:
            self._active.add(name)
            self._user_off.discard(name)
            return True
        return False

    def deactivate(self, name: str, *, by_user: bool = True) -> None:
        """Deactivate a skill.

        ``by_user`` (the default: /skills off, /code off, the pane) keeps it
        off until :meth:`activate`: keywords and dependencies skip it. A
        harness drop (the terminal profile) passes ``by_user=False``."""
        self._active.discard(name)
        if by_user:
            self._user_off.add(name)

    @property
    def user_disabled(self) -> frozenset[str]:
        """Skills the user turned off this session (auto-activation skips them)."""
        return frozenset(self._user_off)

    def restore_user_disabled(self, names: Collection[str]) -> None:
        """Turn ``names`` off again as the user had (a resumed session:
        the set is saved in the session metadata, :data:`USER_OFF_METADATA_KEY`)."""
        for name in names:
            self.deactivate(str(name))

    def apply_defaults(self, *, platform_live: bool = True) -> None:
        """Activate DEFAULT_ACTIVE_SKILLS (called once per new session).

        ``platform_live=False`` (no platform credentials or gateway unreachable)
        skips the platform skills: their tools would only fail (TB 4.0, W3).
        """
        for name in DEFAULT_ACTIVE_SKILLS:
            if not platform_live and name in PLATFORM_DEFAULT_SKILLS:
                continue
            if name in self._skills:
                self._active.add(name)

    def auto_activate(self, text: str, *, only: Collection[str] | None = None) -> list[str]:
        """Activate skills whose keywords match the text.

        Returns list of newly activated skill names.
        Dependencies are resolved recursively across all sources
        (builtin, user, project, mcp, nvidia). ``only`` limits which skills
        keywords may activate (the terminal profile, H2); None means all.

        Each name is an :class:`ActivatedSkill` (a ``str``) whose ``trigger``
        says why it turned on: ``keyword "residual"`` or ``needed by <skill>``
        (re-verification 2026-11-23 #3: the console names the trigger).
        A word in :data:`GENERIC_KEYWORDS` activates only together with a
        second keyword of the same skill (``keywords "model" + "registry"``).
        """
        newly: list[str] = []
        for skill in self._skills.values():
            if not self._may_auto_activate(skill.name, only):
                continue
            trigger = "" if skill.name in self._active else _activation_trigger(skill, text)
            if trigger:
                newly.extend(self._activate_with_deps(skill, trigger))
        return newly

    def _may_auto_activate(self, name: str, only: Collection[str] | None) -> bool:
        if name in self._user_off:
            return False
        return only is None or name in only

    def _activate_with_deps(self, skill: Skill, trigger: str) -> list[str]:
        """Activate a skill and all its dependencies recursively.

        Returns the newly activated names, each carrying its trigger.
        """
        newly: list[str] = []
        if skill.name not in self._active:
            self._active.add(skill.name)
            newly.append(ActivatedSkill.of(skill.name, trigger))
        for dep_name in skill.dependencies:
            dep = self._skills.get(dep_name)
            if not dep or dep_name in self._active or dep_name in self._user_off:
                continue
            newly.extend(self._activate_with_deps(dep, f"needed by {skill.name}"))
        return newly

    # -- context assembly ---------------------------------------------------

    def set_body_filter(self, omitted: Callable[[Skill], str] | None) -> None:
        """Keep active skills' bodies out of :meth:`active_system_prompt` (H19).

        ``omitted(skill)`` returns why the body stays out (one short clause),
        or ``""`` to load it; None loads every active body.
        """
        self._body_omitted = omitted

    def _omission(self, skill: Skill) -> str:
        omitted = getattr(self, "_body_omitted", None)
        return omitted(skill) if omitted is not None else ""

    def active_system_prompt(self) -> str:
        """Combine system prompts of all active skills.

        A body the body filter omits is named on one line with the reason
        instead: the skill stays active, its tools are not offered.
        """
        parts = []
        omitted: dict[str, list[str]] = {}
        for skill in self.list_active():
            reason = self._omission(skill)
            if reason:
                omitted.setdefault(reason, []).append(skill.name)
                continue
            parts.append(f"[Skill: {skill.name}]\n{_prompt_body(skill)}")
        for reason, names in omitted.items():
            parts.append(f"[Skills not loaded: {', '.join(names)} ({reason})]")
        return "\n\n".join(parts)

    def discovery_catalog_prompt(self, *, max_entries: int = 40) -> str:
        """ADR-037 progressive disclosure: the discovery layer.

        Every registered skill listed as ``name — one-line description``;
        FULL bodies stay out (bodies load only for selected/active skills —
        that filter is the whole point; discovery must not leak them).
        One line per skill, stable-sorted; overflow reduces to
        ``+N more skills`` so the catalog never dominates the prompt.
        """
        if not self._skills:
            return ""
        skills = sorted(self._skills.values(), key=lambda s: (s.source or "", s.name))
        lines = [
            f"- {skill.name} — {_one_line(skill.description)}" for skill in skills[:max_entries]
        ]
        overflow = len(skills) - max_entries
        if overflow > 0:
            lines.append(f"- … +{overflow} more skills")
        body = "\n".join(lines)
        return "[Skills available (bodies load on activation only)]\n" + body

    def active_tool_names(self) -> set[str]:
        """Collect tool names from all active skills."""
        names: set[str] = set()
        for skill in self.list_active():
            names.update(skill.tool_names)
        return names

    # -- MCP-derived skills (bug.memo C6, 2026-04-25) -----------------------

    @staticmethod
    def _mcp_server_name(srv: Any) -> str | None:
        if isinstance(srv, dict):
            return srv.get("name")
        return getattr(srv, "name", None)

    @staticmethod
    def _mcp_tool_identity(tool: Any) -> tuple[str | None, str | None]:
        if isinstance(tool, dict):
            return tool.get("server"), tool.get("name")
        return getattr(tool, "server", None), getattr(tool, "name", None)

    @staticmethod
    def _group_mcp_tools_by_server(tools: list[Any]) -> dict[str, list[str]]:
        tools_by_server: dict[str, list[str]] = {}
        for tool in tools:
            server_name, tool_name = SkillRegistry._mcp_tool_identity(tool)
            if server_name and tool_name:
                tools_by_server.setdefault(server_name, []).append(tool_name)
        return tools_by_server

    def load_mcp_skills(self, client: Any, tools: list[Any] | None = None) -> int:
        """Auto-register one Skill per registered MCP server.

        Closes the duplication between ``mcp-servers/`` capability
        bundles and the companion's builtin skills: an MCP
        server's tool set becomes selectable as a skill bundle without
        the user editing a SKILL.md by hand.

        Idempotent — re-running just refreshes the synthesized skills.
        Returns the number of skills registered.
        """
        try:
            servers = client.mcp.list_servers()
        except Exception as e:
            logger.debug("load_mcp_skills: list_servers failed: %s", e)
            return 0

        if tools is None:
            try:
                tools = client.mcp.list_tools()
            except Exception as e:
                logger.debug("load_mcp_skills: list_tools failed: %s", e)
                tools = []

        tools_by_server = self._group_mcp_tools_by_server(tools)

        count = 0
        for srv in servers:
            srv_name = self._mcp_server_name(srv)
            if not srv_name:
                continue
            description = (
                srv.get("description") if isinstance(srv, dict) else ""
            ) or f"Tools from MCP server '{srv_name}'"
            srv_tools = sorted(set(tools_by_server.get(srv_name, [])))
            skill = Skill(
                name=f"mcp:{srv_name}",
                description=description,
                system_prompt=(
                    f"You have access to the MCP server '{srv_name}'. "
                    f"Available tools: {', '.join(srv_tools) or '(none)'}. "
                    "Invoke them via the mcp_invoke tool when relevant."
                ),
                tool_names=srv_tools,
                keywords=[srv_name.lower()],
                source="mcp",
            )
            self.register(skill)
            count += 1
        return count

    # -- skill directories ----------------------------------------------------

    # Directories scanned for user skills.  The companion directory is the
    # primary location; the CLI ``r4 skill install`` directory is also scanned
    # so that NVIDIA Agent Skills (and any other skill installed via the CLI)
    # are visible to the companion session.
    # None resolves them under r4's config home at each scan
    # (user_skill_roots); a list overrides them (tests).
    _USER_SKILL_DIRS: list[Path] | None = None

    @classmethod
    def user_skill_roots(cls) -> list[Path]:
        """The user skill dirs: the override, else the companion dir and the
        ``r4 skill install`` dir under r4's config home, read now."""
        if cls._USER_SKILL_DIRS is not None:
            return list(cls._USER_SKILL_DIRS)
        from .config_paths import config_path

        return [skills_dir(), config_path(None, "skills")]

    @staticmethod
    def _project_skill_dirs() -> list[Path]:
        """Return project-scoped skill directories (relative to cwd)."""
        return [
            Path.cwd() / ".r4" / "skills",
            Path.cwd() / "skills",
        ]

    def _user_skill_dirs(self, directory: Path | None = None) -> list[tuple[Path, str | None]]:
        """``(root, source)`` pairs: user roots are ``user``, project roots
        ``project`` (hunt #31: the ``parts[-2] == "skills"`` guess called
        every ``companion/skills`` skill a project one). An explicit
        ``directory`` keeps the guess (None)."""
        if directory is not None:
            return [(directory, None)]
        roots: list[tuple[Path, str | None]] = [(d, "user") for d in self.user_skill_roots()]
        return roots + [(d, "project") for d in self._project_skill_dirs()]

    def _register_parsed_skill(self, skill: Skill, entry: Path, source: str | None) -> None:
        if source is not None:
            skill.source = source
        else:
            is_project = ".r4" in entry.parts or entry.parts[-2] == "skills"
            skill.source = "project" if is_project else "user"
        self.register(skill)

    def _load_skill_dir(self, directory: Path, seen: set[str], source: str | None = None) -> int:
        if not directory.is_dir():
            return 0

        count = 0
        for entry in sorted(directory.iterdir(), key=lambda p: p.name):
            # A hidden directory is an install in progress (github_skills
            # stages ".<name>.partial-*" beside the skill), never a skill.
            if entry.name.startswith(".") or not entry.is_dir():
                continue
            key = str(entry.resolve())
            if key in seen:
                continue
            skill_file = entry / "SKILL.md"
            if not skill_file.exists():
                continue
            seen.add(key)
            try:
                skill = self._parse_skill_md(skill_file)
                if skill:
                    self._register_parsed_skill(skill, entry, source)
                    count += 1
            except Exception as e:
                logger.warning("Failed to load skill from %s: %s", entry, e)
        return count

    def _load_builtin_skills(self) -> int:
        """Load builtin skills from companion/builtin/*/SKILL.md."""
        return self._load_skill_dir(BUILTIN_SKILLS_DIR, set(), source="builtin")

    def load_user_skills(self, directory: Path | None = None) -> int:
        """Load user-defined skills from disk.

        Each sub-directory holds a general-format ``SKILL.md``
        (front-matter + body; see module docstring).

        Scans both user-level directories (companion/skills/ and skills/
        under r4's config home) and project-scoped directories
        (./.r4/skills/ and ./skills/) so that skills committed to a
        project repo are auto-discovered.

        Returns number of skills loaded.
        """
        seen: set[str] = set()
        return sum(
            self._load_skill_dir(root, seen, source)
            for root, source in self._user_skill_dirs(directory)
        )

    # -- SKILL.md parsing --------------------------------------------------------

    @staticmethod
    def _parse_skill_md(path: Path) -> Skill | None:
        """Parse a general Agent Skills format SKILL.md into a Skill.

        Supported front-matter (https://agentskills.io/specification)::

            name            required (default: directory name)
            description     required
            version         optional (semver string; catalog pin — D-27)
            license         optional (informational)
            compatibility   optional (informational)
            allowed-tools   optional; space-separated tool names
            metadata:
              x-r4-keywords      comma/space separated activation keywords
              x-r4-dependencies  comma/space separated skill dependencies

        Legacy keys ``tools`` (inline list), ``keywords``/``tags`` and
        ``dependencies`` (inline lists) are still honored for older files.
        """
        # utf-8-sig: a BOM (Windows editors) hid the front-matter fence and
        # the skill was dropped without a word (hunt #32, 2026-11-23).
        text = path.read_text(encoding="utf-8-sig", errors="replace")
        if not text.startswith("---"):
            logger.warning("skill %s has no front-matter (--- fence); not loaded", path)
            return None

        parts = text.split("---", 2)
        if len(parts) < 3:
            return None

        front = parts[1].strip()
        body = _substitute_contract_refs(parts[2].strip())
        fields = SkillRegistry._parse_frontmatter(front)
        return SkillRegistry._build_skill(path, fields, body)

    @staticmethod
    def _list_field(
        fields: dict[str, Any], metadata: dict[str, Any], meta_key: str, *legacy_keys: str
    ) -> list[str]:
        """First present list-valued field among metadata key and legacy keys.

        The primary key is looked up in BOTH the metadata map and the
        top-level front-matter (top-level wins nothing — metadata wins by
        order), followed by legacy top-level keys.
        """
        candidates = [metadata.get(meta_key), fields.get(meta_key)] + [
            fields.get(k) for k in legacy_keys
        ]
        for value in candidates:
            if value:
                return _split_csv(value)
        return []

    @staticmethod
    def _build_skill(path: Path, fields: dict[str, Any], body: str) -> Skill:
        """Assemble a Skill from parsed front-matter fields and body."""
        name = str(fields.get("name") or path.parent.name).strip()
        if name != path.parent.name:
            # General spec: name should match the parent directory. Warn but
            # accept — never block loading on a naming style difference.
            logger.info(
                "skill name %r does not match directory %r (%s)",
                name,
                path.parent.name,
                path,
            )

        metadata = fields.get("metadata")
        if not isinstance(metadata, dict):
            metadata = {}

        return Skill(
            name=name,
            description=str(fields.get("description") or "").strip(),
            system_prompt=body,
            tool_names=SkillRegistry._list_field(
                fields, {}, "allowed-tools", "allowed_tools", "tools"
            ),
            keywords=SkillRegistry._list_field(
                fields, metadata, "x-r4-keywords", "keywords", "tags"
            ),
            dependencies=SkillRegistry._list_field(
                fields, metadata, "x-r4-dependencies", "dependencies"
            ),
            version=str(fields.get("version") or "").strip(),
            tests_dir=str(path.parent / "tests"),
            has_tests=(path.parent / "tests" / "run.sh").is_file(),
        )

    @staticmethod
    def _parse_frontmatter(front: str) -> dict[str, Any]:
        """Parse YAML front-matter into a dict.

        Uses :func:`yaml.safe_load` when PyYAML is available. Falls back to
        a small regex parser (scalars + inline lists) so minimal envs keep
        working.
        """
        try:
            import yaml
        except ImportError:
            yaml = None  # type: ignore[assignment]

        if yaml is not None:
            data = yaml.safe_load(front)
            if isinstance(data, dict):
                return data
            return {}
        # PyYAML is a declared dependency; without it nested metadata
        # (x-r4-keywords, x-r4-dependencies) is lost and auto-activation
        # silently stops working — say so loudly (W3, plan row H14).
        _warn_no_yaml()
        return SkillRegistry._parse_frontmatter_fallback(front)

    @staticmethod
    def _parse_frontmatter_fallback(front: str) -> dict[str, Any]:
        """Regex fallback front-matter parser (no PyYAML): scalars + inline lists."""
        out: dict[str, Any] = {}
        for line in front.splitlines():
            m = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
            if not m:
                continue
            key, raw = m.group(1), m.group(2).strip()
            if raw.startswith("[") and raw.endswith("]"):
                items = [s.strip().strip("'\"") for s in raw[1:-1].split(",")]
                out[key] = [s for s in items if s]
            else:
                out[key] = raw.strip("'\"")
        return out
