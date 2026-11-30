"""P1 stand-alone packaging for the native R4 Workspace (RA-1)."""

from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
STANDALONE = ROOT / "deploy" / "standalone"
DOCKERFILE = STANDALONE / "Dockerfile.gateway-workspace"
ROUTES = STANDALONE / "workspace.nginx.conf"


def _compose_service() -> dict:
    compose = yaml.safe_load((STANDALONE / "compose.yaml").read_text())
    return compose["services"]["gateway-nginx"]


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


def test_workspace_assets_are_non_writable_by_nginx() -> None:
    runtime = DOCKERFILE.read_text().split("AS runtime", 1)[1]
    assert "chown -R nginx:nginx /var/cache/nginx /data /srv/r4-app" not in runtime
    assert runtime.index("COPY --from=workspace-build") < runtime.index(
        "chown -R root:root /srv/r4-app"
    )
    assert runtime.index("chown -R root:root /srv/r4-app") < runtime.index(
        "chmod -R a-w /srv/r4-app"
    )


def test_workspace_redirect_is_relative_and_authenticated() -> None:
    routes = ROUTES.read_text()
    assert "absolute_redirect off;" not in routes.split("location = /app/next {", 1)[0], (
        "no server-wide redirect override is allowed"
    )
    redirect = routes.split("location = /app/next {", 1)[1].split("}", 1)[0]
    mount = routes.split("location ^~ /app/next/ {", 1)[1].split("location @r4_workspace_auth", 1)[
        0
    ]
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
    routes = ROUTES.read_text()
    mount = routes.split("location ^~ /app/next/ {", 1)[1].rsplit("}", 1)[0]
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
    assert "location ^~ /app/ {" not in routes, "the legacy dashboard stays unchanged"


def test_repo_build_context_admits_only_the_required_package_inputs() -> None:
    ignores = (ROOT / ".dockerignore").read_text()
    for required in (
        "!packages/r4-app/",
        "!packages/r4-console-core/",
        "!packages/r4-console-ui/",
        "!packages/r4-design/",
        "!gateway/nginx/",
        "!deploy/standalone/Dockerfile.gateway-workspace",
        "!deploy/standalone/workspace.nginx.conf",
    ):
        assert required in ignores
    assert "**/node_modules" in ignores
    assert "**/dist" in ignores
