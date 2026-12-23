"""Static/config contracts for the staged native R4 Workspace mount."""

from __future__ import annotations

from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
APP_TEMPLATE = "deploy/ansible/roles/r4_web/templates/app.conf.j2"
GATEWAY_APP_TEMPLATE = "gateway/nginx/templates/app.conf.j2"


def _read(relative: str) -> str:
    return (REPO_ROOT / relative).read_text()


def _location(config: str, declaration: str) -> str:
    """Return one location block, including any simple nested directives."""
    lines = config[config.index(declaration) :].splitlines(keepends=True)
    depth = 1
    consumed = [lines[0]]
    for line in lines[1:]:
        consumed.append(line)
        stripped = line.strip()
        if stripped.endswith("{"):
            depth += 1
        elif stripped == "}":
            depth -= 1
        if depth == 0:
            return "".join(consumed)
    raise AssertionError(f"unclosed location: {declaration}")


def test_workspace_static_mount_is_staged_and_spa_routed() -> None:
    template = _read(APP_TEMPLATE)
    redirect = _location(template, "location = /app/next {")
    mount = _location(template, "location ^~ /app/next/ {")

    assert "auth_request /auth/validate;" in redirect
    assert "absolute_redirect off;" in redirect
    assert "return 302 /app/next/;" in redirect
    assert "auth_request /auth/validate;" in mount
    assert "alias {{ r4_app_static_root }}/;" in mount
    assert "index index.html;" in mount
    assert "try_files $uri $uri/ /app/next/index.html;" in mount


def test_workspace_mount_has_strict_csp_and_preserves_legacy_dashboard() -> None:
    template = _read(APP_TEMPLATE)
    mount = _location(template, "location ^~ /app/next/ {")
    legacy = _location(template, "location ^~ /app/ {")

    for directive in (
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
    ):
        assert directive in mount
    assert "'unsafe-inline'" not in mount
    assert "'unsafe-eval'" not in mount

    assert "alias {{ r4_web_static_root }}/dist/;" in legacy
    assert "try_files $uri $uri/ /app/index.html;" in legacy
    assert "'unsafe-inline'" in legacy, "the staged slice must not change the old dashboard"


@pytest.mark.parametrize(
    ("template_path", "location_declaration"),
    [
        (APP_TEMPLATE, "location ^~ /app/ {"),
        (GATEWAY_APP_TEMPLATE, "location /app/ {"),
    ],
    ids=("ansible-role", "gateway-template"),
)
def test_legacy_media_csp_allows_same_origin_video(
    template_path: str, location_declaration: str
) -> None:
    legacy = _location(_read(template_path), location_declaration)
    csp = next(
        line for line in legacy.splitlines() if "add_header Content-Security-Policy " in line
    )
    directives = dict(
        directive.strip().split(maxsplit=1)
        for directive in csp.split('"')[1].split(";")
        if directive.strip()
    )

    assert directives["media-src"] == "'self'"
    assert "blob:" not in directives["media-src"].split()


def _assert_browser_request_headers(block: str, route: str) -> None:
    for header in (
        "Cookie $http_cookie",
        "Authorization $http_authorization",
        "Origin $http_origin",
        "Sec-Fetch-Site $http_sec_fetch_site",
        "X-Forwarded-Proto $scheme",
    ):
        assert f"proxy_set_header {header};" in block, (route, header)


def _assert_browser_session_route(config: str, route: str) -> None:
    block = _location(config, f"location {route} {{")
    assert f"proxy_pass http://auth_sidecar{route[2:]};" in block
    assert "auth_request" not in block
    _assert_browser_request_headers(block, route)
    assert "proxy_hide_header Set-Cookie" not in block
    assert "proxy_pass_request_body on;" in block
    assert "client_max_body_size 16k;" in block


def test_browser_session_routes_preserve_the_sidecar_contract() -> None:
    config = _read("gateway/nginx/conf.d/server.conf")
    for route in ("= /auth/session", "= /auth/logout"):
        _assert_browser_session_route(config, route)

    session = _location(config, "location = /auth/session {")
    assert "proxy_set_header X-Project-ID $http_x_project_id;" in session


def test_public_apache_edges_proxy_workspace_session_routes() -> None:
    sources = (
        _read("deploy/ansible/roles/front_end/templates/umrs-gateway.conf.j2"),
        _read("deploy/ansible/roles/front_end/tasks/apache-gateway-proxy.yaml"),
    )
    for source in sources:
        normalized = "\n".join(" ".join(line.strip().split()) for line in source.splitlines())
        for route in ("/auth/session", "/auth/logout"):
            upstream = "http://127.0.0.1:{{ umrs_front_rccs_gateway_port }}" + route
            assert f"ProxyPass {route} {upstream}" in normalized


def _assert_workspace_prebuilt_defaults(defaults: str) -> None:
    assert 'r4_app_static_root: "{{ r4_web_static_root }}/next"' in defaults
    assert "r4_app_build_before_deploy: false" in defaults
    assert '"{{ (r4_web_local_build_dir | dirname | dirname) ~' in defaults


def _assert_workspace_dist_is_rebuilt_and_synchronized(tasks: str) -> None:
    assert "bun install --frozen-lockfile" in tasks
    assert "R4_APP_BASE: /app/next/" in tasks
    assert 'src: "{{ r4_app_local_build_dir }}/"' in tasks
    assert 'dest: "{{ r4_app_static_root }}/"' in tasks
    assert "state: absent" in tasks
    assert "get_checksum: true" in tasks
    assert "checksum_algorithm: sha256" in tasks
    assert "r4_app_local_fingerprint != r4_app_remote_fingerprint" in tasks


def _assert_workspace_index_override_is_guarded(tasks: str) -> None:
    assert "r4_app_index.content | default('') | b64decode" in tasks
    assert "r4_app_local_index_file.stat.isreg | default(false)" in tasks
    assert "r4_app_local_index_file.stat.isfile" not in tasks
    assert "'/app/next/' in r4_app_index_text" in tasks


def test_workspace_artifact_is_an_exact_prebuilt_dist_snapshot() -> None:
    defaults = _read("deploy/ansible/roles/r4_web/defaults/main.yaml")
    tasks = _read("deploy/ansible/roles/r4_web/tasks/main.yaml")

    _assert_workspace_prebuilt_defaults(defaults)
    _assert_workspace_dist_is_rebuilt_and_synchronized(tasks)
    _assert_workspace_index_override_is_guarded(tasks)


def test_next_artifact_changes_recreate_the_static_gateway() -> None:
    tasks = _read("deploy/ansible/roles/login_node/tasks/nginx-sidecar.yaml")
    assert "r4_app_assets_copy.changed | default(false)" in tasks
