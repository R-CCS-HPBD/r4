"""P1 stand-alone packaging of the two web apps: native Workspace (RA-1), r4-web console (M-9)."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
STANDALONE = ROOT / "deploy" / "standalone"
DOCKERFILE = STANDALONE / "Dockerfile.gateway-workspace"
ROUTES = STANDALONE / "workspace.nginx.conf"
WEB_SRC = ROOT / "packages" / "r4-web" / "src"
TUI = ROOT / "packages" / "r4-tui-v3"


def _compose_service() -> dict:
    compose = yaml.safe_load((STANDALONE / "compose.yaml").read_text())
    return compose["services"]["gateway-nginx"]


def _location(config: str, declaration: str) -> str:
    """One location block; these files close each block with "}" in column 0."""
    body = config.split(f"\n{declaration} {{\n", 1)[1]
    return body.split("\n}", 1)[0]


def _headers(block: str) -> dict[str, str]:
    """The response headers a location adds."""
    return dict(re.findall(r'add_header (\S+) "([^"]*)" always;', block))


def test_standalone_gateway_build_can_package_the_workspace() -> None:
    service = _compose_service()
    assert service["build"] == {
        "context": "../..",
        "dockerfile": "deploy/standalone/Dockerfile.gateway-workspace",
    }


def test_up_rebuilds_the_packaged_gateway_from_current_sources() -> None:
    script = (STANDALONE / "standalone.sh").read_text()
    assert "compose up -d --wait --build --remove-orphans" in script, (
        "a later checkout must not keep serving an older packaged Workspace"
    )


def test_workspace_runtime_contains_static_assets_not_a_javascript_server() -> None:
    text = DOCKERFILE.read_text()
    assert "FROM docker.io/oven/bun:1.3.14 AS workspace-build" in text
    assert "bun install --frozen-lockfile" in text
    assert "R4_APP_BASE=/app/next/" in text
    assert "bun run build" in text
    assert "COPY --from=workspace-build /workspace/packages/r4-app/dist /srv/r4-app/dist" in text
    runtime = text.split("AS runtime", 1)[1]
    for forbidden in (
        "bun install",
        "npm install",
        "node_modules",
        "COPY --from=workspace-build /workspace/node_modules",
    ):
        assert forbidden not in runtime


def test_console_is_built_from_the_lockfile_without_source_maps() -> None:
    build = DOCKERFILE.read_text().split("AS console-build", 1)[1].split("\nFROM ", 1)[0]
    assert "cd packages/r4-web && bun install --frozen-lockfile" in build
    assert "RUN bun run build --sourcemap false" in build
    assert "base: '/app/'" in (ROOT / "packages/r4-web/vite.config.ts").read_text()
    runtime = DOCKERFILE.read_text().split("AS runtime", 1)[1]
    assert "COPY --from=console-build /workspace/packages/r4-web/dist /srv/r4-web/dist" in runtime


def test_workspace_assets_are_non_writable_by_nginx() -> None:
    runtime = DOCKERFILE.read_text().split("AS runtime", 1)[1]
    lock = (
        "RUN chown -R root:root /srv/r4-app /srv/r4-web && chmod -R a-w /srv/r4-app /srv/r4-web\n"
    )
    assert "chown -R nginx:nginx /var/cache/nginx /data\n" in runtime
    assert runtime.rindex("COPY --from=") < runtime.index(lock)


def test_routes_file_has_no_server_wide_directive() -> None:
    outside = re.sub(r"^location .*?^}", "", ROUTES.read_text(), flags=re.M | re.S)
    assert [line for line in outside.splitlines() if line and not line.startswith("#")] == [], (
        "no server-wide directive, such as a redirect override, is allowed"
    )


def test_workspace_redirect_is_relative_and_authenticated() -> None:
    routes = ROUTES.read_text()
    redirect = _location(routes, "location = /app/next")
    mount = _location(routes, "location ^~ /app/next/")
    assert "auth_request /auth/validate;" in redirect
    assert "absolute_redirect off;" in redirect
    assert "absolute_redirect off;" in mount
    assert "error_page 401 = @r4_workspace_auth;" in mount
    assert "error_page 401 = @r4_workspace_auth;" in redirect
    assert "return 302 /app/next/;" in redirect


def test_workspace_auth_error_handler_preserves_login_and_json_contracts() -> None:
    auth = ROUTES.read_text().split("location @r4_workspace_auth {", 1)[1]
    assert "absolute_redirect off;" in auth
    assert "return 302 /auth/web-login?redirect_to=$request_uri;" in auth
    assert '401 \'{"error": "Unauthorized", "message": "Invalid or missing API key"}\'' in auth


def test_workspace_mount_serves_authenticated_spa_with_strict_csp() -> None:
    mount = _location(ROUTES.read_text(), "location ^~ /app/next/")
    assert "auth_request /auth/validate;" in mount
    assert "alias /srv/r4-app/dist/;" in mount
    assert "try_files $uri $uri/ /app/next/index.html;" in mount
    for directive in (
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        'X-Content-Type-Options "nosniff"',
    ):
        assert directive in mount
    assert "unsafe-inline" not in mount
    assert "unsafe-eval" not in mount


# 2026-12-24 (M-9): until now this file asserted that no "location ^~ /app/ {"
# exists. RA-1 (a0d55eafc, 2026-11-29) packaged only the Workspace and must not
# change /app/, which the stand-alone edge did not serve at all. M-9 serves the
# r4-web console there, so the contract is now the next two tests and
# tests/test_standalone_workspace_role_parity.py.
def test_console_mount_serves_authenticated_spa() -> None:
    routes = ROUTES.read_text()
    redirect = _location(routes, "location = /app")
    mount = _location(routes, "location ^~ /app/")
    assert "absolute_redirect off;" in redirect
    assert "return 302 /app/;" in redirect
    for line in (
        "auth_request /auth/validate;",
        "absolute_redirect off;",
        "error_page 401 = @r4_workspace_auth;",
        "alias /srv/r4-web/dist/;",
        "try_files $uri $uri/ /app/index.html;",
    ):
        assert line in mount


def test_console_csp_allows_same_origin_media_only() -> None:
    csp = _headers(_location(ROUTES.read_text(), "location ^~ /app/"))["Content-Security-Policy"]
    assert "media-src 'self';" in csp
    assert "frame-ancestors 'none';" in csp


def _tui_files_read_by_the_console() -> set[str]:
    """Files of the terminal console that r4-web reaches by relative import."""
    pattern = re.compile(r"""(?:from |import\()["'](\.[^"']+)["']""")
    queue, found = list(WEB_SRC.rglob("*.ts*")), set()
    while queue:
        source = queue.pop()
        targets = {(source.parent / name).resolve() for name in pattern.findall(source.read_text())}
        files = {target.with_suffix(".ts") for target in targets if target.is_relative_to(TUI)}
        queue.extend(files - found)
        found |= files
    return {path.relative_to(ROOT).as_posix() for path in found}


def test_build_context_admits_exactly_the_tui_files_the_console_reads() -> None:
    needed = _tui_files_read_by_the_console() | {"packages/r4-tui-v3/tsconfig.json"}
    ignores = (ROOT / ".dockerignore").read_text()
    admitted = set(re.findall(r"^!(packages/r4-tui-v3/.*)$", ignores, re.M))
    copied = set(re.findall(r"^COPY (packages/r4-tui-v3/\S+)", DOCKERFILE.read_text(), re.M))
    assert (admitted, copied) == (needed, needed)


def test_repo_build_context_admits_only_the_required_package_inputs() -> None:
    ignores = (ROOT / ".dockerignore").read_text()
    for required in (
        "!packages/r4-app/",
        "!packages/r4-console-core/",
        "!packages/r4-console-ui/",
        "!packages/r4-design/",
        "!packages/r4-web/",
        "!gateway/nginx/",
        "!deploy/standalone/Dockerfile.gateway-workspace",
        "!deploy/standalone/workspace.nginx.conf",
    ):
        assert required in ignores
    assert "**/node_modules" in ignores
    assert "**/dist" in ignores
    for local_only in ("\npackages/*/.env*\n", "\n**/*.tsbuildinfo\n"):
        assert ignores.index("!packages/r4-web/") < ignores.index(local_only)
