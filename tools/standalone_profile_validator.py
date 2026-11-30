"""Deploy-profile validator: no dev knob in a hardened overlay (S-D62-2).

Decision record 2026-11-24 §1 (DEC-090) names three deploy profiles, and
every one of them must refuse a missing or relaxed control BY NAME:

  P1  stand-alone (``deploy/standalone/``): ``site.yaml`` plus the env
      overlays ``env/base.env`` -> ``env/profile.<hardened|dev>.env`` ->
      the host's ``env/local.env``;
  P2  stand-alone + the user's own Slurm cluster: P1 with ``site.hpc.yaml``
      (from ``site.hpc.example.yaml``, slice S-D62-4) as the site file;
  P3  institutional front: a ``frontend-multi-hpc``-shaped site file and the
      front's env file (the hosted fleet is one P3 instance; its site files
      live outside this repository and are passed with ``--site``/``--env``).

What is checked (each refusal carries its rule id):

  SP-AUTH      UMRS_AUTH_MODE must be ``strict`` in every profile (the code
               default; the dev overlay relaxes credentials, never the gate).
  SP-DEV-AUTH  GATEWAY_ALLOW_INSECURE_DEV_AUTH is never on.
  SP-ZMQ       hardened and P3: no ZMQ ``none`` auth, no
               UMRS_ZMQ_SESSION_IDENTITY=off, no
               UMRS_ZMQ_CURVE_ALLOW_ANY_CLIENT_KEY.
  SP-GATEWAY   hardened and P3: GATEWAY_ENVIRONMENT, when set, is
               ``production``.
  SP-UPLOADED  hardened and P3: UMRS_STEP_UPLOADED_CODE is never
               ``legacy_in_process``; no site file sets
               ``step_executor.uploaded_code: legacy_in_process`` (only the
               stand-alone dev overlay may, through its env).
  SP-EXECUTOR  stand-alone overlays name UMRS_STEP_EXECUTOR; hardened never
               runs platform steps ``inproc``.
  SP-SECRET    hardened and P3: no env value is a known development secret.
  SP-PROFILE   the overlay's STANDALONE_PROFILE equals its file name.
  SP-SITE      the site file has the profile's shape: P1 ``scheduler.kind:
               compose``; P2 ``extends: site.yaml``, ``name: standalone``,
               ``scheduler.kind: slurm-remote``, ``remote_enabled: true``;
               P3 a Slurm scheduler kind.
  SP-MISSING   a file the profile needs does not exist.

The values a P2 overlay must fill in (placeholders, absolute cluster paths,
the SSH files) are ``lib/preflight.sh``'s (S-D62-4); this module checks the
profile's shape and its security posture, not the user's cluster.

Stdlib only: ``standalone.sh preflight`` runs it with the host's python3,
which need not have PyYAML. The site reader therefore understands the subset
the site files use (nested mappings and sequences of scalars; block scalar
bodies are skipped), and tests/test_standalone_profile_validator.py pins it
against ``yaml.safe_load`` on every shipped file.

Usage:
    python3 tools/standalone_profile_validator.py            # shipped files
    python3 tools/standalone_profile_validator.py --profile P1 --env-profile hardened \\
        --dir deploy/standalone --env deploy/standalone/env/local.env --environ

Exit 0: no refusal; 1: refused (one ``REFUSED [rule] where: why`` line each);
2: usage.

Enforcement class: HARD-FAIL (registered in tools/enforcement_maturity_scorer.py)
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
STANDALONE_DIR = REPO_ROOT / "deploy" / "standalone"
P3_TEMPLATE_DIR = REPO_ROOT / "umrs" / "deploy" / "templates" / "frontend-multi-hpc"

PROFILES = ("P1", "P2", "P3")
ENV_PROFILES = ("hardened", "dev")
P3_SCHEDULERS = frozenset({"slurm-remote", "slurm-podman", "slurm"})
LEGACY_IN_PROCESS = "legacy_in_process"
_TRUE = frozenset({"1", "true", "yes", "on"})
#: Values that only a development setup may carry (gateway/sidecar/main.py,
#: config_drift_validator.FORBIDDEN_DEPLOY_PATTERNS, the gateway's dev DSN).
DEV_SECRETS = frozenset({"dev-secret-change-in-production", "minioadmin", "r4-dev"})
#: The knobs this validator reads; ``--environ`` overlays only these, because
#: a variable set in the shell wins over every env file at compose time.
KNOBS = (
    "UMRS_AUTH_MODE",
    "GATEWAY_ALLOW_INSECURE_DEV_AUTH",
    "GATEWAY_ENVIRONMENT",
    "UMRS_ZMQ_AUTH_TYPE",
    "UMRS_ZMQ_SESSION_IDENTITY",
    "UMRS_ZMQ_CURVE_ALLOW_ANY_CLIENT_KEY",
    "UMRS_STEP_UPLOADED_CODE",
    "UMRS_STEP_EXECUTOR",
)
#: Compose's env-file grammar (compose-go dotenv): ``KEY=v``, ``KEY = v`` and
#: ``KEY: v`` all set KEY, so all three are read here (review 2026-11-24).
_ENV_LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[=:](.*)$")
#: ``$NAME``, ``${NAME}``, ``${NAME:-alt}``, ``${NAME-alt}``, ``${NAME:+alt}``
#: and ``${NAME+alt}``: compose expands them in unquoted and double-quoted
#: env-file values (the shell first, then the values read so far).
_REF = re.compile(
    r"\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([^}]*))?\}|([A-Za-z_][A-Za-z0-9_]*))"
)
#: A line the stdlib site reader cannot interpret, but yaml.safe_load (and so
#: UMRS) would: a flow mapping, an anchor, alias or tag, a quoted or complex
#: key. Refused by name instead of skipped (review 2026-11-24).
_UNREADABLE_HEAD = frozenset("'\"?{&*!")
_YAML_KEY = re.compile(r"^(\s*)([^\s#'\"-][^:]*?):(?:\s+(.*))?$")
_YAML_LIST_ITEM = re.compile(r"^\s*-\s*(.*)$")


@dataclass(frozen=True)
class Refusal:
    """One named refusal."""

    rule: str
    where: str
    why: str

    def __str__(self) -> str:
        return f"REFUSED [{self.rule}] {self.where}: {self.why}"


@dataclass(frozen=True)
class Target:
    """One profile instance to validate."""

    profile: str  # P1 | P2 | P3
    env_profile: str  # hardened | dev (P3: hardened)
    site: Path
    env_files: tuple[Path, ...]


# ── readers ────────────────────────────────────────────────────────────────


def _unquote(value: str) -> str:
    """An env or YAML scalar without its trailing comment and quotes."""
    value = value.strip()
    if value[:1] in ("'", '"'):
        end = value.find(value[0], 1)
        return value[1:end] if end > 0 else value[1:]
    return re.sub(r"\s+#.*$", "", value).strip()


def _env_pairs(path: Path) -> Iterator[tuple[str, str, bool]]:
    """(key, value, expandable) per assignment; single quotes stay literal."""
    for line in path.read_text(encoding="utf-8").splitlines():
        match = _ENV_LINE.match(line)
        if match:
            raw = match.group(2).strip()
            yield match.group(1), _unquote(raw), not raw.startswith("'")


def read_env(path: Path) -> dict[str, str]:
    """KEY=VALUE pairs of one env file, unexpanded (comments skipped)."""
    return {key: value for key, value, _ in _env_pairs(path)}


_SUBSTITUTIONS: dict[str, Callable[[str | None, str], str]] = {
    ":-": lambda got, alt: got or alt,
    "-": lambda got, alt: alt if got is None else got,
    ":+": lambda got, alt: alt if got else "",
    "+": lambda got, alt: "" if got is None else alt,
}


def _substitute(got: str | None, op: str, alt: str) -> str:
    """One ``${NAME<op>alt}`` the way compose resolves it."""
    rule = _SUBSTITUTIONS.get(op)
    return rule(got, alt) if rule else (got or "")


def expand(value: str, lookup: Callable[[str], str | None]) -> str:
    """VALUE with every ``$NAME`` / ``${NAME...}`` reference resolved."""

    def one(match: re.Match[str]) -> str:
        name = match.group(1) or match.group(4)
        return _substitute(lookup(name), match.group(2) or "", match.group(3) or "")

    return _REF.sub(one, value)


def _content_lines(text: str) -> Iterator[tuple[int, str, re.Match[str] | None, str]]:
    """(line number, line, key match, raw value) per content line; comments,
    blank lines and block-scalar bodies skipped."""
    block_indent = -1
    for number, line in enumerate(text.splitlines(), 1):
        stripped = line.lstrip()
        indent = len(line) - len(stripped)
        if _in_block(block_indent, indent, stripped):
            continue
        block_indent = -1
        if stripped and not stripped.startswith("#"):
            match = _YAML_KEY.match(line)
            raw = (match.group(3) or "").strip() if match else ""
            block_indent = indent if raw[:1] in (">", "|") else -1
            yield number, line, match, raw


def _in_block(block_indent: int, indent: int, stripped: str) -> bool:
    """True for a line of a block scalar's body (deeper, or blank)."""
    return block_indent >= 0 and (indent > block_indent or not stripped)


def _yaml_list_item(line: str) -> tuple[str, str, bool] | None:
    """A block sequence item's inline mapping key/value, or scalar value."""
    item = _YAML_LIST_ITEM.match(line)
    if not item:
        return None
    raw = item.group(1).strip()
    nested = _YAML_KEY.match(raw)
    if nested:
        return nested.group(2), (nested.group(3) or "").strip(), True
    return "", raw, True


def _yaml_lines(text: str) -> Iterator[tuple[int, str, str, bool]]:
    """(indent, key, raw value, sequence-item) per plain YAML content line."""
    for _, line, match, raw in _content_lines(text):
        indent = len(line) - len(line.lstrip())
        if match:
            yield indent, match.group(2), raw, False
        elif (item := _yaml_list_item(line)) is not None:
            yield indent, *item


def unreadable_lines(text: str) -> list[int]:
    """Line numbers this reader would skip but YAML (and UMRS) would apply."""
    return [
        number
        for number, line, _, raw in _content_lines(text)
        if line.lstrip()[:1] in _UNREADABLE_HEAD or raw[:1] in _UNREADABLE_HEAD - {"'", '"'}
    ]


class UnreadableSiteError(ValueError):
    """A site file uses YAML the stdlib reader cannot interpret."""

    def __init__(self, path: Path, lines: list[int]) -> None:
        super().__init__(f"{path}: line(s) {', '.join(map(str, lines))}")
        self.path = path
        self.lines = lines


def _scalar(raw: str) -> str | None:
    """A non-empty scalar value, or None (empty, a flow list/map, a block)."""
    value = "" if raw.startswith("#") else _unquote(raw)
    if value and value[0] not in "[{>|":
        return value
    return None


def _read_mapping_line(
    flat: dict[str, str], stack: list[tuple[int, str]], indent: int, key: str, raw: str
) -> None:
    value = _scalar(raw)
    if value is not None:
        flat[".".join([k for _, k in stack] + [key])] = value
    elif not raw or raw.startswith("#"):
        stack.append((indent, key))


def _read_sequence_line(
    flat: dict[str, str],
    stack: list[tuple[int, str]],
    indexes: dict[tuple[str, int], int],
    indent: int,
    key: str,
    raw: str,
) -> None:
    position = (".".join(k for _, k in stack), indent)
    index = indexes.get(position, -1) + 1
    indexes[position] = index
    stack.append((indent, str(index)))
    value = _scalar(raw)
    if value is not None:
        path = [k for _, k in stack] + ([key] if key else [])
        flat[".".join(path)] = value
    elif key:
        stack.append((indent + 2, key))


def read_site_flat(text: str) -> dict[str, str]:
    """Scalar leaves as dotted keys; sequence indexes are numeric path parts."""
    flat: dict[str, str] = {}
    stack: list[tuple[int, str]] = []
    indexes: dict[tuple[str, int], int] = {}
    for indent, key, raw, list_item in _yaml_lines(text):
        while stack and stack[-1][0] >= indent:
            stack.pop()
        if list_item:
            _read_sequence_line(flat, stack, indexes, indent, key, raw)
        else:
            _read_mapping_line(flat, stack, indent, key, raw)
    return flat


def load_site(path: Path, depth: int = 0) -> dict[str, str]:
    """A site file merged over the file it ``extends`` (scalars replace)."""
    text = path.read_text(encoding="utf-8")
    bad = unreadable_lines(text)
    if bad:
        raise UnreadableSiteError(path, bad)
    flat = read_site_flat(text)
    parent = flat.get("extends", "")
    if not parent or depth >= 4:
        return flat
    return {**load_site(path.parent / parent, depth + 1), **flat}


# ── rules ──────────────────────────────────────────────────────────────────


def _env_rules_all(env: Mapping[str, str], where: str) -> Iterator[Refusal]:
    mode = env.get("UMRS_AUTH_MODE", "strict").strip().lower()
    if mode != "strict":
        yield Refusal("SP-AUTH", where, f"UMRS_AUTH_MODE={mode}; every profile keeps strict")
    if env.get("GATEWAY_ALLOW_INSECURE_DEV_AUTH", "").strip().lower() in _TRUE:
        yield Refusal("SP-DEV-AUTH", where, "GATEWAY_ALLOW_INSECURE_DEV_AUTH is on")


def _zmq_rules(env: Mapping[str, str], where: str) -> Iterator[Refusal]:
    if env.get("UMRS_ZMQ_AUTH_TYPE", "").strip().lower() == "none":
        yield Refusal("SP-ZMQ", where, "UMRS_ZMQ_AUTH_TYPE=none (no CURVE, no identity binding)")
    if env.get("UMRS_ZMQ_SESSION_IDENTITY", "").strip().lower() == "off":
        yield Refusal("SP-ZMQ", where, "UMRS_ZMQ_SESSION_IDENTITY=off (client_id self-asserted)")
    if env.get("UMRS_ZMQ_CURVE_ALLOW_ANY_CLIENT_KEY", "").strip().lower() in _TRUE:
        yield Refusal("SP-ZMQ", where, "UMRS_ZMQ_CURVE_ALLOW_ANY_CLIENT_KEY is on")


def _hardened_env_rules(env: Mapping[str, str], where: str) -> Iterator[Refusal]:
    yield from _zmq_rules(env, where)
    gateway = env.get("GATEWAY_ENVIRONMENT", "production").strip().lower()
    if gateway != "production":
        yield Refusal("SP-GATEWAY", where, f"GATEWAY_ENVIRONMENT={gateway}, not production")
    if env.get("UMRS_STEP_UPLOADED_CODE", "").strip().lower() == LEGACY_IN_PROCESS:
        yield Refusal("SP-UPLOADED", where, "UMRS_STEP_UPLOADED_CODE=legacy_in_process")
    secrets = sorted(k for k, v in env.items() if v.strip() in DEV_SECRETS)
    if secrets:
        yield Refusal("SP-SECRET", where, f"development secret value in {', '.join(secrets)}")


def _standalone_env_rules(
    env: Mapping[str, str], env_profile: str, where: str
) -> Iterator[Refusal]:
    executor = env.get("UMRS_STEP_EXECUTOR", "").strip().lower()
    if not executor:
        yield Refusal("SP-EXECUTOR", where, "UMRS_STEP_EXECUTOR is not named")
    elif env_profile == "hardened" and executor == "inproc":
        yield Refusal("SP-EXECUTOR", where, "UMRS_STEP_EXECUTOR=inproc in hardened")


def env_refusals(
    env: Mapping[str, str], profile: str, env_profile: str, where: str
) -> list[Refusal]:
    """Every env refusal for one effective environment."""
    found = list(_env_rules_all(env, where))
    if env_profile == "hardened" or profile == "P3":
        found.extend(_hardened_env_rules(env, where))
    if profile != "P3":
        found.extend(_standalone_env_rules(env, env_profile, where))
    return found


def _expect(site: Mapping[str, str], key: str, want: str, where: str) -> Iterator[Refusal]:
    got = site.get(key, "")
    if got != want:
        yield Refusal("SP-SITE", where, f"{key} must be {want} (got {got or 'nothing'})")


def _site_shape(site: Mapping[str, str], profile: str, where: str) -> Iterator[Refusal]:
    if profile == "P1":
        yield from _expect(site, "scheduler.kind", "compose", where)
    elif profile == "P2":
        yield from _expect(site, "extends", "site.yaml", where)
        yield from _expect(site, "name", "standalone", where)
        yield from _expect(site, "scheduler.kind", "slurm-remote", where)
        yield from _expect(site, "step_executor.remote_enabled", "true", where)
    elif site.get("scheduler.kind", "") not in P3_SCHEDULERS:
        kind = site.get("scheduler.kind") or "nothing"
        yield Refusal("SP-SITE", where, f"scheduler.kind must be a Slurm kind (got {kind})")


def site_refusals(site: Mapping[str, str], profile: str, where: str) -> list[Refusal]:
    """Every site refusal for one merged site file."""
    found = list(_site_shape(site, profile, where))
    if site.get("step_executor.uploaded_code", "").strip().lower() == LEGACY_IN_PROCESS:
        found.append(
            Refusal("SP-UPLOADED", where, "step_executor.uploaded_code: legacy_in_process")
        )
    return found


# ── one target ─────────────────────────────────────────────────────────────


def _missing(paths: Iterable[Path]) -> list[Refusal]:
    return [Refusal("SP-MISSING", str(p), "file does not exist") for p in paths if not p.is_file()]


def _profile_name_refusal(overlay: Path, env_profile: str) -> list[Refusal]:
    named = read_env(overlay).get("STANDALONE_PROFILE", "")
    if named == env_profile:
        return []
    why = f"STANDALONE_PROFILE={named or 'unset'} in the {env_profile} overlay"
    return [Refusal("SP-PROFILE", str(overlay), why)]


def effective_env(files: Iterable[Path], environ: Mapping[str, str] | None) -> dict[str, str]:
    """Env files in order (later wins), then the process's knobs (they win).

    Values are expanded as compose expands them: a reference resolves from
    the shell first, then from the values read so far (any earlier file).
    """
    env: dict[str, str] = {}
    shell: Mapping[str, str] = environ if environ is not None else {}

    def lookup(name: str) -> str | None:
        return shell[name] if name in shell else env.get(name)

    for path in files:
        for key, value, expandable in _env_pairs(path):
            env[key] = expand(value, lookup) if expandable else value
    for key in KNOBS if environ is not None else ():
        if key in environ:
            env[key] = environ[key]
    return env


def validate(target: Target, environ: Mapping[str, str] | None = None) -> list[Refusal]:
    """All refusals for one profile instance; empty when it passes."""
    missing = _missing((target.site, *target.env_files))
    if missing:
        return missing
    try:
        site = load_site(target.site)
    except FileNotFoundError as exc:
        return [Refusal("SP-MISSING", str(exc.filename), f"{target.site.name} extends it")]
    except UnreadableSiteError as exc:
        why = (
            f"line(s) {', '.join(map(str, exc.lines))} use YAML this check cannot read "
            "(flow mapping, anchor/alias, tag or quoted key); write plain block mappings"
        )
        return [Refusal("SP-SITE", str(exc.path), why)]
    found: list[Refusal] = []
    if target.profile != "P3":
        found.extend(_profile_name_refusal(target.env_files[1], target.env_profile))
    env = effective_env(target.env_files, environ)
    where = f"{target.profile}/{target.env_profile} env"
    found.extend(env_refusals(env, target.profile, target.env_profile, where))
    found.extend(site_refusals(site, target.profile, str(target.site)))
    return found


def standalone_target(
    profile: str, env_profile: str, directory: Path, extra_env: Iterable[Path] = ()
) -> Target:
    """A P1/P2 target: base.env -> profile.<env_profile>.env -> extra files."""
    env_dir = directory / "env"
    site = directory / ("site.hpc.yaml" if profile == "P2" else "site.yaml")
    files = (env_dir / "base.env", env_dir / f"profile.{env_profile}.env", *extra_env)
    return Target(profile, env_profile, site, files)


def shipped_targets(root: Path = REPO_ROOT) -> list[Target]:
    """The profiles as this repository ships them."""
    standalone = root / "deploy" / "standalone"
    p2 = standalone_target("P2", "hardened", standalone)
    p3 = root / "umrs" / "deploy" / "templates" / "frontend-multi-hpc"
    return [
        standalone_target("P1", "hardened", standalone),
        standalone_target("P1", "dev", standalone),
        Target("P2", "hardened", standalone / "site.hpc.example.yaml", p2.env_files),
        Target("P3", "hardened", p3 / "site.cluster-a.yaml", (p3 / "env.example",)),
        Target("P3", "hardened", p3 / "site.cluster-b.yaml", (p3 / "env.example",)),
    ]


# ── CLI ────────────────────────────────────────────────────────────────────


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--profile", choices=PROFILES)
    parser.add_argument("--env-profile", choices=ENV_PROFILES, default="hardened")
    parser.add_argument("--dir", type=Path, default=STANDALONE_DIR)
    parser.add_argument("--site", type=Path, help="site file (P3: required)")
    parser.add_argument("--env", type=Path, action="append", default=[], help="env file")
    parser.add_argument("--environ", action="store_true", help="the shell's knobs win")
    return parser


def _target_from_args(args: argparse.Namespace) -> Target:
    if args.profile == "P3":
        if args.site is None:
            raise SystemExit("P3 needs --site (and --env for the front's env file)")
        return Target("P3", "hardened", args.site, tuple(args.env))
    target = standalone_target(args.profile, args.env_profile, args.dir, args.env)
    if args.site is not None:
        return Target(target.profile, target.env_profile, args.site, target.env_files)
    return target


def main(argv: list[str] | None = None) -> int:
    """Validate the shipped profiles, or the one named on the command line."""
    args = _parser().parse_args(argv)
    targets = [_target_from_args(args)] if args.profile else shipped_targets()
    environ = os.environ if args.environ else None
    refusals = [r for t in targets for r in validate(t, environ)]
    for refusal in refusals:
        print(refusal)
    if not refusals:
        names = ", ".join(f"{t.profile}/{t.env_profile}" for t in targets)
        print(f"standalone_profile_validator: OK ({names})")
    return 1 if refusals else 0


if __name__ == "__main__":
    sys.exit(main())
