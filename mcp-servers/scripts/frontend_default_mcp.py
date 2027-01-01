#!/usr/bin/env python3
"""Bring up the default Hatch! MCP server set on the frontend host.

Launches generic default packages from ``mcp-servers/hatch-registry/packages/``
via the stdlib Hatch runtime bridge and registers them with explicitly selected
gateways. Institutional adapters are opt-in by package name and external host
configuration; the launcher packages no production provider or front roster.

Designed to run on a frontend host where UMRS servers run
with ``--network=host`` and can reach the loopback runtime URLs. Requires
``MCP_URL_ALLOWLIST=127.0.0.1/32`` in the UMRS environment (set by the
Ansible umrs-front profile).

Stdlib-only. Idempotent: healthy runtimes are reused, registration is
an upsert.

Usage::

    python3 mcp-servers/scripts/frontend_default_mcp.py \
        --repo-root <checkout> \
        --gateway-ports <port>,<port>,...

Registration goes through each cluster gateway (loopback) with
``Bearer $R4_GATEWAY_TOKEN``: UMRS accepts registry writes only with a
gateway-verified caller identity (2026-09-25 — direct POSTs to the UMRS
ports answer 401, and the launcher had been failing silently since July).

Site tokens (ADR-137): ``--site-token PORT=SITE=FILE`` names the file with the
service token of the site behind that gateway port, and ``--tools-token
SITE=FILE`` the one the tools use at ``R4_GATEWAY_URL``. A gateway with a file
gets that token or none; the shared token goes only to the other ports. A port
given twice gets none. A redirect is never followed: it would take the token along.
``--check-tokens`` reads the files, says what is wrong or ends soon, starts and
sends nothing, and exits 1 when a file cannot be used.

Exit codes: 0 all launched and registered; 1 a runtime failed to start;
3 runtimes up but registration incomplete (no token, or a gateway refused)
— the systemd unit treats 3 as success (SuccessExitStatus) so healthy
runtimes are not killed, and `systemctl --user status` shows status=3.

Environment:
    R4_GATEWAY_URL    Required gateway base URL passed to tool runtimes
    --gateway-ports   Required comma-separated loopback registration ports
    UMRS_MCP_REGISTER_TOKEN  Admin-role service token for registration only
                      (converge-minted on the host; never passed to runtimes)
    R4_GATEWAY_TOKEN  Token the tools use for their own Gateway calls (and the
                      registration fallback); owner-provisioned in
                      ~/.config/umrs/default-mcp.env. With --site-token or
                      --tools-token it is never used to register.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_PACKAGES = {
    "platform-tools": 8171,
    "rag-search": 8172,
    "knowledge-tools": 8173,
}
PACKAGE_PORTS = {
    **DEFAULT_PACKAGES,
    "rikyu-hpc": 8174,
    "rikyu-docs": 8175,
    "fugaku": 8176,
}

# Per-package default env for the spawned runtimes. Values from the calling
# environment always win (Ansible injects real paths/secrets via .env).
PACKAGE_DEFAULT_ENV: dict[str, dict[str, str]] = {
    "rikyu-hpc": {"RIKYU_TOOL_DENY": "run_command_on_cluster"},
    "fugaku": {"FUGAKU_TOOL_DENY": "run_command,check_update"},
}

# Tools removed from the surface registered with UMRS (still callable
# directly against the runtime for debugging). Conservative defaults chosen
# by the maintainers (ADR-023 hardening contract).
PACKAGE_TOOL_DENY: dict[str, set[str]] = {
    "rikyu-hpc": {"run_command_on_cluster"},
    "fugaku": {"run_command", "check_update"},
}

STATE_DIR = Path.home() / ".local" / "state" / "r4-default-mcp"
# Admin-role service token used ONLY to register the platform-wide default set
# (non-admin registrations are bound to the caller's project). Minted on the
# host by the converge; stripped from every runtime's environment.
REGISTER_TOKEN_ENV = "UMRS_MCP_REGISTER_TOKEN"
STATE_FILE = STATE_DIR / "state.json"

# Site tokens (ADR-137). The site checks the signature; here a file is only
# matched to its site, so that no token is sent to another one.
SITE_TOKEN_TYPE = "umrs-site+jwt"
TOKEN_WARN_DAYS = 7
_TOKEN_SHAPE = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
_SITE_NAME = re.compile(r"[A-Za-z0-9._-]{1,64}")


class TokenFileError(Exception):
    """Why a token file is not used. The text never holds the token."""


def _read_private(path: str) -> str:
    """The text of a regular file that only its owner can read."""
    try:
        descriptor = os.open(os.path.expanduser(path), os.O_RDONLY | os.O_NONBLOCK)
        handle = os.fdopen(descriptor, encoding="ascii", errors="replace")
    except OSError as exc:
        raise TokenFileError(f"it cannot be read ({exc.strerror})") from None
    with handle:
        mode = os.fstat(descriptor).st_mode
        if not stat.S_ISREG(mode):
            raise TokenFileError("it is not a regular file")
        if mode & 0o077:
            raise TokenFileError(f"its mode is {stat.S_IMODE(mode):04o}; run chmod 600 on it")
        return handle.read(16385).strip()


def _token_part(part: str) -> dict[str, Any]:
    try:
        data = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def _token_site(claims: dict[str, Any]) -> str:
    """The site a token names, for a message: only a plain name is repeated."""
    site = claims.get("aud")
    return site if isinstance(site, str) and _SITE_NAME.fullmatch(site) else "(no plain name)"


def _load_site_token(site: str, path: str) -> tuple[str, float]:
    """(token, days left) of ``path``, which must hold a token for ``site``.

    ``site`` is the site's JWT_SITE_NAME: one name, or several with commas.
    """
    token = _read_private(path)
    if not token:
        raise TokenFileError("it is empty")
    if not _TOKEN_SHAPE.fullmatch(token):
        raise TokenFileError("it does not hold one token and nothing else")
    header, claims = (_token_part(part) for part in token.split(".")[:2])
    if header.get("typ") != SITE_TOKEN_TYPE:
        raise TokenFileError("it does not hold a site token (umrs-issuer service-token)")
    if claims.get("aud") not in site.split(","):
        raise TokenFileError(f"its token is for the site {_token_site(claims)}")
    expires = claims.get("exp")
    left = (expires - time.time()) / 86400 if isinstance(expires, int) else 0.0
    if left <= 0:
        raise TokenFileError("its token has expired")
    return token, left


def _usable_token(site: str, path: str) -> str:
    """The token of ``path`` for ``site``, or "" after saying why there is none."""
    try:
        token, left = _load_site_token(site, path)
    except TokenFileError as exc:
        print(f"  ! token file {path} for site {site} is not used: {exc}")
        return ""
    if left <= TOKEN_WARN_DAYS:
        print(f"WARNING: the token in {path} for site {site} ends in {left:.1f} days; renew it")
    return token


def _site_token_arg(text: str) -> tuple[int, str, str]:
    port, site, path = text.split("=", 2)
    return int(port), site, path


def _tools_token_arg(text: str) -> tuple[str, str]:
    site, path = text.split("=", 1)
    return site, path


def _use_tools_token(tools: tuple[str, str]) -> bool:
    """Give the runtimes this token, or none, in place of the one in the environment."""
    os.environ.pop("R4_GATEWAY_TOKEN", None)
    token = _usable_token(*tools)
    if token:
        os.environ["R4_GATEWAY_TOKEN"] = token
    return bool(token)


def _site_tokens(given: list[tuple[int, str, str]]) -> dict[int, str]:
    """The token per port; "" for a port given twice, whose site is not known."""
    ports = [port for port, _, _ in given]
    tokens = {port: "" for port in ports}
    for port, site, path in given:
        if ports.count(port) > 1:
            print(f"  ! gateway :{port} is given more than once (site {site}): it gets no token")
        else:
            tokens[port] = _usable_token(site, path)
    return tokens


def _resolve_tokens(args: argparse.Namespace) -> tuple[str, dict[int, str], bool]:
    """(shared registration token, token per port with a file, all files usable)."""
    shared = os.environ.get(REGISTER_TOKEN_ENV, "").strip()
    if not (args.site_token or args.tools_token):
        return shared or os.environ.get("R4_GATEWAY_TOKEN", "").strip(), {}, True
    by_port = _site_tokens(args.site_token)
    tools_usable = _use_tools_token(args.tools_token) if args.tools_token else True
    return shared, by_port, tools_usable and all(by_port.values())


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an error: urllib would repeat the token at the new address."""

    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


def _http_json(
    url: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    timeout: int = 10,
    token: str = "",
) -> Any:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.build_opener(_NoRedirect).open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _load_state() -> dict[str, Any]:
    if STATE_FILE.is_file():
        try:
            return json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
    return {}


def _save_state(state: dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")


def _runtime_healthy(port: int) -> bool:
    try:
        payload = _http_json(f"http://127.0.0.1:{port}/health", timeout=3)
    except (urllib.error.URLError, OSError, json.JSONDecodeError):
        return False
    return isinstance(payload, dict)


def _launch_runtime(
    repo_root: Path,
    package: str,
    port: int,
) -> int:
    """Launch a hatch runtime for a package; return the PID."""
    runtime_script = repo_root / "r4" / "src" / "r4" / "integrations" / "hatch_runtime.py"
    entry_point = repo_root / "mcp-servers" / "hatch-registry" / "packages" / package / "server.py"
    if not runtime_script.is_file():
        raise FileNotFoundError(f"hatch runtime not found: {runtime_script}")
    if not entry_point.is_file():
        raise FileNotFoundError(f"package entry point not found: {entry_point}")

    env = os.environ.copy()
    # The registration identity is admin-scoped: never hand it to tool code.
    env.pop(REGISTER_TOKEN_ENV, None)
    if not env.get("R4_GATEWAY_URL"):
        raise RuntimeError("R4_GATEWAY_URL is required; no gateway default is packaged")
    for key, value in PACKAGE_DEFAULT_ENV.get(package, {}).items():
        env.setdefault(key, value)

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    log_path = STATE_DIR / f"{package}.log"
    with open(log_path, "ab") as log_file:
        proc = subprocess.Popen(
            [
                sys.executable,
                str(runtime_script),
                "--entry-point",
                str(entry_point),
                "--package-name",
                package,
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
            ],
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=log_file,
            start_new_session=True,
            env=env,
        )
    return proc.pid


def _wait_healthy(port: int, timeout_sec: int = 20) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if _runtime_healthy(port):
            return True
        time.sleep(0.5)
    return False


def _fetch_tools(port: int) -> list[dict[str, Any]]:
    try:
        payload = _http_json(f"http://127.0.0.1:{port}/tools", timeout=5)
    except (urllib.error.URLError, OSError, json.JSONDecodeError):
        return []
    if isinstance(payload, dict):
        return [t for t in payload.get("tools", []) if isinstance(t, dict)]
    if isinstance(payload, list):
        return [t for t in payload if isinstance(t, dict)]
    return []


def _load_capabilities(repo_root: Path, package: str) -> dict[str, Any]:
    """Read the ``capabilities`` block from the package's hatch.json."""
    manifest = repo_root / "mcp-servers" / "hatch-registry" / "packages" / package / "hatch.json"
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    caps = data.get("capabilities", {})
    return caps if isinstance(caps, dict) else {}


def _load_contract(repo_root: Path, package: str) -> dict:
    """Read the ``contract`` block (S8 schema pinning) from hatch.json."""
    manifest = repo_root / "mcp-servers" / "hatch-registry" / "packages" / package / "hatch.json"
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    contract = data.get("contract", {})
    return contract if isinstance(contract, dict) else {}


def _register(
    gateway_port: int,
    package: str,
    runtime_port: int,
    tools: list,
    repo_root: Path,
    token: str,
) -> bool:
    """Upsert-register a runtime with one cluster's UMRS, via its gateway."""
    body = {
        "name": f"default-{package}",
        "url": f"http://127.0.0.1:{runtime_port}",
        "transport": "http",
        "placement": "frontend",
        "trust_class": "front-end",
        "description": f"Default platform MCP package: {package}",
        "auth_type": "none",
        "metadata": {
            "source": "default-set",
            "package": package,
            "capabilities": _load_capabilities(repo_root, package),
            "contract": _load_contract(repo_root, package),
        },
        "tools": tools,
    }
    try:
        _http_json(
            f"http://127.0.0.1:{gateway_port}/gw/mcp/servers",
            method="POST",
            body=body,
            timeout=10,
            token=token,
        )
        return True
    except (urllib.error.URLError, OSError) as exc:
        print(f"  ! register {package} via gateway :{gateway_port} failed: {exc}")
        return False


def _ensure_runtime(repo_root: Path, package: str, port: int, state: dict) -> bool:
    """Ensure a package runtime is running; update state. Returns health."""
    if _runtime_healthy(port):
        pid = state.get(package, {}).get("pid", "unknown")
        print(f"  = {package}: already running (pid={pid}, port={port})")
        return True
    pid = _launch_runtime(repo_root, package, port)
    if not _wait_healthy(port):
        print(f"  ! {package}: runtime failed to become healthy on port {port}")
        return False
    state[package] = {"pid": pid, "port": port}
    print(f"  + {package}: launched (pid={pid}, port={port})")
    return True


def _register_all(
    repo_root: Path, package: str, port: int, tokens: dict[int, str], tools: list
) -> bool:
    """Register with every gateway that has a token; True when none was left out."""
    registered = 0
    for gateway_port, token in tokens.items():
        if not token:
            print(f"  ! not registered via gateway :{gateway_port}: no usable token for it")
        elif _register(gateway_port, package, port, tools, repo_root, token):
            registered += 1
            print(f"  ✓ registered via gateway :{gateway_port} ({len(tools)} tools)")
    return registered == len(tokens)


def _process_package(
    repo_root: Path,
    package: str,
    gateway_ports: list[int],
    state: dict,
    token: str,
    site_tokens: dict[int, str] | None = None,
) -> tuple[bool, bool]:
    """Bring up one package and register it: (runtime healthy, fully registered)."""
    port = PACKAGE_PORTS.get(package)
    if port is None:
        print(f"  ! unknown default package: {package}")
        return False, False
    print(f"[{package}]")
    if not _ensure_runtime(repo_root, package, port, state):
        return False, False
    if not (token or site_tokens):
        print(
            f"  ! not registered: neither {REGISTER_TOKEN_ENV} nor R4_GATEWAY_TOKEN is set "
            "(~/.config/umrs/default-mcp.env; with a token file only the first one counts)"
        )
        return True, False
    deny = PACKAGE_TOOL_DENY.get(package, set())
    tools = [t for t in _fetch_tools(port) if t.get("name") not in deny]
    tokens = {p: (site_tokens or {}).get(p, token) for p in gateway_ports}
    return True, _register_all(repo_root, package, port, tokens, tools)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo-root",
        default=str(Path(__file__).resolve().parents[2]),
        help="R4 checkout root (default: derived from script path)",
    )
    parser.add_argument(
        "--gateway-ports",
        required=True,
        help="Comma-separated external gateway ports to register through",
    )
    parser.add_argument(
        "--umrs-ports",
        default="",
        help="Deprecated (direct UMRS registration answers 401); ignored",
    )
    parser.add_argument(
        "--packages",
        default=",".join(DEFAULT_PACKAGES),
        help="Comma-separated package names from the default set",
    )
    parser.add_argument(
        "--site-token",
        action="append",
        default=[],
        type=_site_token_arg,
        metavar="PORT=SITE=FILE",
        help="Service token file for the site behind one gateway port (repeatable)",
    )
    parser.add_argument(
        "--tools-token",
        type=_tools_token_arg,
        metavar="SITE=FILE",
        help="Service token file for the tools' own calls to R4_GATEWAY_URL",
    )
    parser.add_argument(
        "--check-tokens",
        action="store_true",
        help="Only check the token files, then exit (1 = a file cannot be used)",
    )
    return parser.parse_args()


def _names(text: str) -> list[str]:
    return [name.strip() for name in text.split(",") if name.strip()]


def main() -> int:
    args = _parse_args()
    token, site_tokens, usable = _resolve_tokens(args)
    if args.check_tokens:
        return 0 if usable else 1

    repo_root = Path(args.repo_root).expanduser().resolve()
    gateway_ports = [int(p) for p in _names(args.gateway_ports)]
    packages = _names(args.packages)

    state = _load_state()
    results = [
        _process_package(repo_root, p, gateway_ports, state, token, site_tokens) for p in packages
    ]
    _save_state(state)
    code = _exit_code(results)
    return code if code or usable else 3


def _exit_code(results: list[tuple[bool, bool]]) -> int:
    """1 = a runtime failed; 3 = runtimes up, registration incomplete; 0 = all good."""
    if not all(healthy for healthy, _ in results):
        return 1
    if not all(registered for _, registered in results):
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
