"""Generic GitHub skill installer.

Generalizes the NVIDIA/skills integration to support installing
Agent Skills from **any** GitHub repository. Skills follow the
Agent Skills specification (https://agentskills.io/specification)
and are identified by a directory containing ``SKILL.md``.

Supported source formats:
    github:owner/repo                         Install all skills under skills/
    github:owner/repo/skills/                 Same, explicit path
    github:owner/repo/skills/my-skill         Install a single skill
    owner/repo                                Shorthand (no github: prefix)

Usage (Python):
    from r4.github_skills import install_from_github
    info = install_from_github("nvidia/skills", "skills/cudaq-guide", target_dir)

All network access uses stdlib urllib. An optional GITHUB_TOKEN
environment variable raises the GitHub API rate limit from 60 to
5000 requests/hour.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

GITHUB_API_BASE = "https://api.github.com/repos"
GITHUB_RAW_BASE = "https://raw.githubusercontent.com"


# -- HTTP helpers -----------------------------------------------------------


def _get_github_token() -> str | None:
    """Return optional GitHub token from env."""
    return os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")


def _github_api_get(path: str, token: str | None = None) -> Any:
    """GET request to GitHub API with optional auth."""
    url = f"{GITHUB_API_BASE}/{path}"
    req = urllib.request.Request(url)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "r4-github-skills")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _github_raw_get(repo: str, branch: str, path: str) -> bytes:
    """Fetch raw file content from GitHub."""
    req = urllib.request.Request(_raw_url(repo, branch, path))
    req.add_header("User-Agent", "r4-github-skills")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def _read_url(url: str, limit: int | None) -> bytes:
    """GET *url*; with *limit*, more than *limit* bytes is refused."""
    req = urllib.request.Request(url)
    req.add_header("User-Agent", "r4-github-skills")
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read() if limit is None else resp.read(limit + 1)
    if limit is not None and len(data) > limit:
        raise ValueError(f"file larger than {limit} bytes")
    return data


def _download_file(
    download_url: str, fallback_raw: str | None = None, limit: int | None = None
) -> bytes:
    """Download a file from GitHub, with optional raw fallback.

    A file over *limit* bytes is refused, never truncated or retried."""
    try:
        return _read_url(download_url, limit)
    except ValueError:
        raise
    except Exception:
        if fallback_raw:
            return _read_url(fallback_raw, limit)
        raise


def _raw_url(repo: str, branch: str, path: str) -> str:
    """raw.githubusercontent.com URL of *path* at *branch*, percent-encoded so
    a ``?`` or ``#`` can never cut the ref or the path short."""
    ref = urllib.parse.quote(branch, safe="")
    return f"{GITHUB_RAW_BASE}/{repo}/{ref}/{urllib.parse.quote(path)}"


def _contents_path(repo: str, path: str, branch: str) -> str:
    """The ``contents`` API path of *path* at *branch*, percent-encoded."""
    ref = urllib.parse.quote(branch, safe="")
    return f"{repo}/contents/{urllib.parse.quote(path)}?ref={ref}"


# -- Skill tree limits (hunt #34, 2026-11-23) -------------------------------
# The whole skill directory is installed (scripts/, references/, tests/), not
# only its top-level files. A tree past one of these limits is refused.

MAX_SKILL_DEPTH = 6  # directory levels below the skill directory
MAX_SKILL_FILES = 200
MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024
MAX_SKILL_TOTAL_BYTES = 20 * 1024 * 1024


def _child_path(parent: str, name: str) -> str:
    """``parent/name`` for one listing entry; *name* must be one plain
    segment (no ``/`` or ``\\``, not ``.`` or ``..``, not empty)."""
    if name in ("", ".", "..") or any(c in name for c in "/\\\0"):
        raise ValueError(f"Invalid file name in skill tree: {name!r}")
    return f"{parent}/{name}" if parent else name


def _check_entry_size(entry: dict[str, Any], rel: str) -> None:
    size = int(entry.get("size") or 0)
    if size > MAX_SKILL_FILE_BYTES:
        raise ValueError(f"{rel}: {size} bytes is over the {MAX_SKILL_FILE_BYTES}-byte limit")


class _SkillTree:
    """The files of one skill directory, walked through the contents API."""

    def __init__(self, repo: str, skill_path: str, branch: str, token: str | None) -> None:
        self.repo, self.skill_path, self.branch, self.token = repo, skill_path, branch, token
        self.files: dict[str, str] = {}
        self.skipped: list[str] = []

    def walk(self, entries: list[dict[str, Any]]) -> None:
        pending: list[tuple[str, list[dict[str, Any]]]] = [("", entries)]
        while pending:
            rel_dir, listing = pending.pop(0)
            for entry in listing:
                sub = self._take(rel_dir, entry)
                if sub is not None:
                    pending.append((sub, self._list(sub)))

    def _list(self, rel_dir: str) -> list[dict[str, Any]]:
        path = _contents_path(self.repo, f"{self.skill_path}/{rel_dir}", self.branch)
        listing = _github_api_get(path, self.token)
        return listing if isinstance(listing, list) else []

    def _take(self, rel_dir: str, entry: dict[str, Any]) -> str | None:
        """Record a file; return a directory's relative path to list next."""
        rel = _child_path(rel_dir, str(entry.get("name") or ""))
        kind = entry.get("type")
        if kind == "dir":
            if rel.count("/") + 1 > MAX_SKILL_DEPTH:
                raise ValueError(f"{rel}: deeper than {MAX_SKILL_DEPTH} levels")
            return rel
        if kind != "file":
            self.skipped.append(rel)  # symlink or submodule: never followed
            return None
        if len(self.files) >= MAX_SKILL_FILES:
            raise ValueError(f"more than {MAX_SKILL_FILES} files")
        _check_entry_size(entry, rel)
        self.files[rel] = entry.get("download_url", "")
        return None


# -- Source parsing ---------------------------------------------------------

_SEGMENT_RE = re.compile(r"[\w.-]+")


def _check_segments(text: str, what: str) -> None:
    """Refuse *text* unless each ``/`` segment is ``[\\w.-]+`` and none is
    ``.`` or ``..`` (no traversal, no query or fragment smuggled into a name)."""
    for segment in text.split("/"):
        if segment in (".", "..") or not _SEGMENT_RE.fullmatch(segment):
            raise ValueError(f"Invalid {what}: {text!r}")


def _checked(parsed: dict[str, str]) -> dict[str, str]:
    """*parsed* after checking its repo, ref, path and skill name."""
    _check_segments(parsed["repo"], "repository")
    _check_segments(parsed["branch"], "ref")
    _check_segments(parsed["skill_path"], "skill path")
    if parsed["skill_name"]:
        _check_segments(parsed["skill_name"], "skill name")
    return parsed


def parse_source(source: str) -> dict[str, str]:
    """Parse a skill source string into components.

    Supported formats:
        github:owner/repo                          → skills/ prefix
        github:owner/repo/skills/                  → explicit skills dir
        github:owner/repo/skills/my-skill          → single skill
        github:owner/repo/path/to/skills/my-skill  → custom path
        owner/repo                                 → shorthand
        owner/repo/skills/my-skill                 → shorthand with path

        https://github.com/owner/repo/tree/<ref>/<path>   → that path at <ref>
        https://github.com/owner/repo/blob/<ref>/<path>/SKILL.md → its directory

    Returns dict with keys:
        repo: "owner/repo"
        branch: "main", or the ref a github.com URL names
        skill_path: "skills/my-skill" or "skills/" for all
        skill_name: "my-skill" or "" for all
    """
    url = _parse_github_url(source)
    if url is not None:
        return _checked(url)
    # Strip optional github: prefix
    s = source
    if s.startswith("github:"):
        s = s[len("github:") :]

    # Split repo from path
    parts = s.split("/", 2)
    if len(parts) < 2:
        raise ValueError(f"Invalid source format: {source}")

    repo = f"{parts[0]}/{parts[1]}"
    path = parts[2] if len(parts) > 2 else "skills"

    # If path doesn't start with "skills", prepend it
    if not path.startswith("skills"):
        path = f"skills/{path}"

    # If path ends with /, it's a directory listing
    skill_name = ""
    if path.endswith("/"):
        path = path.rstrip("/")
    else:
        # Extract skill name from path
        path_parts = path.split("/")
        skill_name = path_parts[-1]

    return _checked(
        {
            "repo": repo,
            "branch": "main",
            "skill_path": path,
            "skill_name": skill_name,
        }
    )


_GITHUB_URL_RE = re.compile(
    r"https?://(?:www\.)?github\.com/(?P<owner>[\w.-]+)/(?P<repo>[\w.-]+?)(?:\.git)?"
    r"(?:/(?:tree|blob)/(?P<ref>[\w.-]+)(?:/(?P<path>[\w./-]*?))?)?/?"
)


def _url_path_and_name(ref: str | None, raw_path: str) -> tuple[str, str]:
    """``(skill_path, skill_name)`` of a URL's path: a ``SKILL.md`` names its
    directory; no ref or no path means the ``skills`` dir, all skills."""
    path = raw_path.strip("/")
    if path.rsplit("/", 1)[-1] == "SKILL.md":
        path = path.rsplit("/", 1)[0] if "/" in path else ""
    if not ref or not path:
        return path or "skills", ""
    return path, path.rsplit("/", 1)[-1]


def _parse_github_url(source: str) -> dict[str, str] | None:
    """A github.com repo / ``tree/<ref>/<path>`` / ``blob/<ref>/<path>`` URL
    as parse_source's dict, keeping the ref and the path as given (no
    ``skills/`` prefix); None for any other source. A ref holding ``/``
    cannot be told from the path in a URL: name such refs as a tag or sha.
    A query or fragment (``?plain=1``, ``#readme``) is dropped first."""
    split = urllib.parse.urlsplit(source.strip())
    match = _GITHUB_URL_RE.fullmatch(split._replace(query="", fragment="").geturl())
    if match is None:
        if split.netloc.lower() in ("github.com", "www.github.com"):
            raise ValueError(f"Unsupported GitHub URL: {source}")
        return None
    path, name = _url_path_and_name(match["ref"], match["path"] or "")
    return {
        "repo": f"{match['owner']}/{match['repo']}",
        "branch": match["ref"] or "main",
        "skill_path": path,
        "skill_name": name,
    }


def source_label(repo: str, branch: str = "main") -> str:
    """The lockfile ``source`` of a GitHub install: ``github:owner/repo``,
    with ``@ref`` when the ref is not ``main``."""
    return f"github:{repo}" + (f"@{branch}" if branch and branch != "main" else "")


def split_source_label(source: str) -> tuple[str, str]:
    """``(repo, branch)`` of a lockfile source written by :func:`source_label`."""
    repo = source[len("github:") :] if source.startswith("github:") else source
    repo, _, branch = repo.partition("@")
    return repo, branch or "main"


# -- Catalog operations -----------------------------------------------------


def list_skills(
    repo: str,
    branch: str = "main",
    skills_subdir: str = "skills",
    token: str | None = None,
) -> list[dict[str, Any]]:
    """List all skills in a GitHub repository.

    Args:
        repo: GitHub repo in owner/name format
        branch: Branch name
        skills_subdir: Subdirectory containing skills (default: "skills")
        token: Optional GitHub token

    Returns:
        List of dicts with keys: name, path, url
    """
    path = _contents_path(repo, skills_subdir, branch)
    entries = _github_api_get(path, token)

    skills = []
    for entry in entries:
        if entry.get("type") == "dir":
            skills.append(
                {
                    "name": entry["name"],
                    "path": entry["path"],
                    "url": entry.get("html_url", ""),
                }
            )
    return skills


def get_skill_info(
    repo: str,
    skill_path: str,
    branch: str = "main",
    token: str | None = None,
) -> dict[str, Any] | None:
    """Get metadata and file list for a specific skill.

    Args:
        repo: GitHub repo in owner/name format
        skill_path: Path to skill directory (e.g. "skills/cudaq-guide")
        branch: Branch name
        token: Optional GitHub token

    Returns:
        Dict with keys: name, files (relative path → download_url, the whole
        tree: subdirectories included), skipped (symlinks, submodules),
        or None if skill not found. A tree past the MAX_SKILL_* limits or
        with an unsafe name raises ValueError.
    """
    path = _contents_path(repo, skill_path, branch)
    try:
        entries = _github_api_get(path, token)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            logger.warning("Skill not found at %s", skill_path)
            return None
        raise

    # Handle single file response
    if isinstance(entries, dict) and entries.get("type") == "file":
        return {
            "name": entries.get("name", ""),
            "files": {entries["name"]: entries.get("download_url", "")},
        }

    tree = _SkillTree(repo, skill_path, branch, token)
    tree.walk(entries)
    return {"name": skill_path.split("/")[-1], "files": tree.files, "skipped": tree.skipped}


def _write_tree(
    repo: str, skill_path: str, branch: str, files: dict[str, str], target_dir: Path
) -> None:
    """Download *files* (relative path → url) under *target_dir*; raises on
    any failure, an unsafe path or the total size limit."""
    root = target_dir.resolve()
    total = 0
    for rel, download_url in files.items():
        dest = (target_dir / rel).resolve()
        if dest == root or root not in dest.parents:
            raise ValueError(f"{rel}: outside the skill directory")
        fallback_raw = _raw_url(repo, branch, f"{skill_path}/{rel}")
        content = _download_file(download_url, fallback_raw, MAX_SKILL_FILE_BYTES)
        total += len(content)
        if total > MAX_SKILL_TOTAL_BYTES:
            raise ValueError(f"skill larger than {MAX_SKILL_TOTAL_BYTES} bytes")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content)
        logger.debug("Downloaded %s", rel)


def _install_tree(
    repo: str, skill_path: str, branch: str, files: dict[str, str], target_dir: Path
) -> None:
    """Download the tree into a hidden staging directory beside
    *target_dir*, then move it into place (hunt #34 re-review, 2026-11-23).

    A refused or interrupted download (a file over its limit although the
    listing gave a smaller size, the total size limit, a failed request,
    Ctrl-C) leaves no half-written skill at *target_dir*: the staging
    directory is always removed and an existing *target_dir* is kept."""
    target_dir.parent.mkdir(parents=True, exist_ok=True)
    staging = _hidden_sibling(target_dir, "partial")
    # mkdir, not mkdtemp: the skill keeps the umask's mode (mkdtemp's 0700
    # made every installed skill unreadable to the group; review 2026-11-23).
    staging.mkdir()
    try:
        _write_tree(repo, skill_path, branch, files, staging)
        _swap_into_place(staging, target_dir)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def _hidden_sibling(target_dir: Path, kind: str) -> Path:
    """A fresh hidden path beside *target_dir* (``.<name>.<kind>-<hex>``);
    the skill loaders skip hidden directories."""
    return target_dir.parent / f".{target_dir.name}.{kind}-{secrets.token_hex(6)}"


def _swap_into_place(staging: Path, target_dir: Path) -> None:
    """Rename *staging* to *target_dir*; an existing *target_dir* is
    replaced and put back when the rename fails."""
    if not target_dir.exists():
        staging.rename(target_dir)
        return
    backup = _hidden_sibling(target_dir, "old")
    target_dir.rename(backup)
    try:
        staging.rename(target_dir)
    except OSError:
        backup.rename(target_dir)
        raise
    shutil.rmtree(backup, ignore_errors=True)


def install_from_github(
    repo: str,
    skill_path: str,
    target_dir: Path,
    branch: str = "main",
    token: str | None = None,
) -> dict[str, Any] | None:
    """Install a skill from any GitHub repository.

    Args:
        repo: GitHub repo in owner/name format
        skill_path: Path to skill directory (e.g. "skills/cudaq-guide")
        target_dir: Local directory to install the skill to
        branch: Branch name
        token: Optional GitHub token

    Returns:
        Dict with skill info (name, files, installed_files, skipped,
        installed_path) on success, None on failure. The whole directory
        tree is installed; ``installed_files`` lists the relative paths.
    """
    try:
        info = get_skill_info(repo, skill_path, branch, token)
    except ValueError as e:
        logger.error("Refused skill %s: %s", skill_path, e)
        return None
    if not info:
        return None

    try:
        _install_tree(repo, skill_path, branch, info["files"], target_dir)
    except Exception as e:
        logger.error("Failed to install %s: %s", skill_path, e)
        return None
    info["installed_files"] = sorted(info["files"])

    # Create companion-compatible config.json from SKILL.md front-matter
    _create_config_json(target_dir)

    # Compute hash for lockfile
    skill_hash = _compute_skill_hash(target_dir)

    info["installed_path"] = target_dir
    info["hash"] = skill_hash
    info["source"] = source_label(repo, branch)
    info["skill_path"] = skill_path
    info["branch"] = branch
    return info


def install_all_from_github(
    repo: str,
    target_base: Path,
    branch: str = "main",
    skills_subdir: str = "skills",
    token: str | None = None,
) -> list[dict[str, Any]]:
    """Install all skills from a GitHub repository.

    Args:
        repo: GitHub repo in owner/name format
        target_base: Base directory to install skills to
        branch: Branch name
        skills_subdir: Subdirectory containing skills
        token: Optional GitHub token

    Returns:
        List of install info dicts (one per successfully installed skill)
    """
    skills = list_skills(repo, branch, skills_subdir, token)
    results = []
    for skill in skills:
        target = target_base / skill["name"]
        if target.exists():
            logger.info("Skill '%s' already installed, skipping", skill["name"])
            continue
        info = install_from_github(repo, skill["path"], target, branch, token)
        if info:
            results.append(info)
    return results


# -- Config generation (shared with nvidia_skills.py) -----------------------


def _extract_frontmatter(skill_md_text: str) -> dict[str, Any]:
    """Extract YAML front-matter from a SKILL.md file.

    Returns a dict with parsed values. Only simple key-value and
    inline list ``[a, b, c]`` formats are supported.
    """
    if not skill_md_text.startswith("---"):
        return {}
    parts = skill_md_text.split("---", 2)
    if len(parts) < 3:
        return {}
    front = parts[1].strip()

    result: dict[str, Any] = {}

    # Simple key: value (handle quoted strings)
    for m in re.finditer(r"^(\w[\w\s-]*?):\s*(.+)$", front, re.MULTILINE):
        key = m.group(1).strip()
        val = m.group(2).strip().strip("'\"")
        result[key] = val

    # Inline list: key: [a, b, c]
    for m in re.finditer(r"^(\w[\w\s-]*?):\s*\[(.+?)\]$", front, re.MULTILINE):
        key = m.group(1).strip()
        items = [s.strip().strip("'\"") for s in m.group(2).split(",")]
        result[key] = items

    return result


def _create_config_json(target_dir: Path) -> None:
    """Create a companion-compatible config.json from SKILL.md front-matter.

    This normalizes Agent Skills metadata into the format expected by
    the companion's SkillRegistry, making GitHub-installed skills
    equivalent to other user-installed skills.
    """
    skill_md_path = target_dir / "SKILL.md"
    if not skill_md_path.exists():
        return

    md_text = skill_md_path.read_text(encoding="utf-8-sig", errors="replace")
    fm = _extract_frontmatter(md_text)

    # Map front-matter to companion config
    tags = fm.get("tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",")]

    config: dict[str, Any] = {
        "name": fm.get("name", target_dir.name),
        "version": fm.get("version", "1.0.0"),
        "description": fm.get("description", ""),
        "author": fm.get("author", ""),
        "keywords": tags,
        "tags": tags,
    }

    config_path = target_dir / "config.json"
    config_path.write_text(json.dumps(config, indent=2) + "\n")


def _compute_skill_hash(skill_dir: Path) -> str:
    """Compute SHA256 hash of all files in a skill directory."""
    h = hashlib.sha256()
    for file_path in sorted(skill_dir.rglob("*")):
        if file_path.is_file():
            h.update(file_path.read_bytes())
    return f"sha256:{h.hexdigest()}"
