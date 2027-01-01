"""Static regression tests for Gateway NGINX configuration."""

from __future__ import annotations

import re
from pathlib import Path

import pytest


def _nginx_config_text() -> str:
    repo_root = Path(__file__).resolve().parents[2]
    return (repo_root / "gateway" / "nginx" / "nginx.conf").read_text()


def _nginx_server_config_text() -> str:
    repo_root = Path(__file__).resolve().parents[2]
    return (repo_root / "gateway" / "nginx" / "conf.d" / "server.conf").read_text()


def test_audit_log_uses_redacted_query_variable():
    """Audit JSON must not log raw presigned URL query strings."""
    config = _nginx_config_text()

    assert "map $args $audit_query" in config
    assert '"query":"$audit_query"' in config
    assert '"query":"$args"' not in config
    assert config.index("map $args $audit_query") < config.index("log_format audit_json")


def test_audit_log_records_the_path_derived_venue():
    """Audit JSON uses the path-derived venue, never a client header."""
    config = _nginx_config_text()
    server_config = _nginx_server_config_text()
    start = config.index("log_format audit_json")
    audit_format = config[start : config.index("access_log", start)]

    assert '"venue":"$umrs_venue"' in audit_format
    assert "$http_x_umrs_venue" not in audit_format
    assert "map $args $audit_query" in config
    assert '"query":"$audit_query"' in audit_format
    assert '"query":"$args"' not in audit_format

    # The generic capture distinguishes arbitrary prefixes; the default keeps
    # an unprefixed request empty instead of trusting X-UMRS-Venue.
    assert "map $request_uri $umrs_venue" in server_config
    assert 'default "";' in server_config
    assert "~^/(?<umrs_path_prefix>[^/]+)/gw(?:/|$) $umrs_path_prefix;" in server_config


def test_audit_query_redacts_signed_url_credentials():
    """The redaction map must cover common S3/GCS signed URL secrets."""
    config = _nginx_config_text()

    for param_name in (
        "X-Amz-Signature",
        "X-Goog-Signature",
        "Signature",
        "X-Amz-Security-Token",
        "sig",
    ):
        assert param_name in config
    assert '"<redacted>"' in config


def test_nginx_forwards_verified_auth_headers_to_umrs():
    """Strict-mode UMRS APIs depend on verified auth headers from the sidecar."""
    config = _nginx_server_config_text()

    for route in (
        "location /gw/llm/",
        "location /gw/rag/",
        "location /gw/mcp/",
        "location /gw/skills/",
        "location = /gw/skills",
        "location /gw/endpoints/",
        "location = /gw/endpoints",
        "location /gw/jobs/",
        "location = /gw/jobs",
        "location /gw/models/",
        "location = /gw/models",
        "location /gw/workflows/",
        "location = /gw/workflows",
        # /gw/rag-profiles intentionally absent: locations removed with the
        # UMRS rag-profiles CRUD (2026-10-18, H-10.1 rag-profiles wave);
        # test_nginx_has_no_rag_profiles_location pins the removal.
        "location /gw/components/",
        "location /gw/files/upload",
        "location /gw/uploads/",
        "location = /gw/sources",
        "location /gw/sources/",
        "location /gw/catalog/",
        "location /gw/vision/",
        "location /gw/batch/",
    ):
        start = config.index(route)
        next_location = config.find("\n    location ", start + len(route))
        block = config[start:] if next_location == -1 else config[start:next_location]
        assert "auth_request_set $auth_verified_project_id" in block
        assert "proxy_set_header X-Verified-Project-ID $auth_verified_project_id" in block
        assert "proxy_set_header X-Verified-Is-Admin $auth_verified_is_admin" in block


def test_nginx_proxies_catalog_workflow_and_pipeline_routes_to_umrs():
    """The NGINX Gateway path must mirror Python Gateway UMRS adapters."""
    config = _nginx_server_config_text()

    for gateway_path, umrs_path in (
        ("/gw/workflows", "/umrs/workflows"),
        ("/gw/components", "/umrs/components"),
        ("/gw/skills", "/umrs/skills"),
        ("/gw/catalog", "/umrs/catalog"),
        ("/gw/vision", "/umrs/vision"),
    ):
        assert f"location {gateway_path}/" in config
        assert f"rewrite ^{gateway_path}/(.*)$ {umrs_path}/$1 break;" in config
        if gateway_path not in ("/gw/components", "/gw/vision", "/gw/catalog"):
            assert f"location = {gateway_path}" in config
            assert f"rewrite ^ {umrs_path} break;" in config


def test_nginx_has_no_pipelines_location():
    """2026-10-18 (hardening H-10.1 follow-up): UMRS deleted the
    /umrs/pipelines CRUD, so the edge no longer proxies /gw/pipelines."""
    config = _nginx_server_config_text()

    assert "location /gw/pipelines" not in config
    assert "location = /gw/pipelines" not in config
    assert "/umrs/pipelines" not in config


def test_nginx_has_no_rag_profiles_location():
    """2026-10-18 (hardening H-10.1 rag-profiles wave): UMRS deleted the
    /umrs/rag-profiles CRUD (ephemeral, never read at runtime, 410 since
    2026-08-22), so the edge no longer proxies /gw/rag-profiles. On the old
    config both location blocks existed."""
    config = _nginx_server_config_text()

    assert "location /gw/rag-profiles" not in config
    assert "location = /gw/rag-profiles" not in config
    assert "/umrs/rag-profiles" not in config


def _endpoints_prefix_block(config: str) -> str:
    start = config.index("location /gw/endpoints/ {")
    return config[start : config.index("\n    }", start)]


@pytest.mark.parametrize("action", ["extend", "keep"])
def test_endpoint_extend_rides_the_endpoints_prefix_to_umrs(action):
    """``POST /gw/endpoints/{id}/extend`` (ADR-122 Slice 3, ``r4 endpoint
    extend``) has no route of its own: the generic ``/gw/endpoints/`` prefix
    rewrites it to ``/umrs/endpoints/{id}/extend`` like ``/used`` and
    ``/deprovision``. Pin that no regex location shadows it and that the
    prefix block neither filters methods nor drops the verified identity."""
    config = _nginx_server_config_text()
    path = f"/gw/endpoints/12345/{action}"
    for pattern in re.findall(r"location ~ (\S+) \{", config):
        # nginx is PCRE: ``(?<name>`` is Python's ``(?P<name>``.
        assert not re.search(pattern.replace("(?<", "(?P<"), path), pattern
    block = _endpoints_prefix_block(config)
    rewrite = re.search(r"rewrite (\S+) (\S+) break;", block)
    assert rewrite is not None
    target = re.sub(rewrite.group(1), rewrite.group(2).replace("$1", r"\1"), path)
    assert target == f"/umrs/endpoints/12345/{action}"
    assert "limit_except" not in block
    assert "proxy_set_header X-User-ID $auth_user_id;" in block
    assert "proxy_set_header X-Verified-HMAC $auth_verified_hmac;" in block


def test_nginx_bare_collection_routes_have_exact_matches():
    """UMRS collection routes without a trailing slash (list/create) need an
    exact-match block: a prefix-only ``location /gw/<fam>/`` answers the bare
    path with nginx's slash 301, whose absolute ``http://<host>:<port>``
    Location dropped the client's credentials behind the TLS edge (D-05,
    2026-09-25)."""
    config = _nginx_server_config_text()
    # ``groups`` became ``circles`` with ADR-086 (the route moved, this list did not).
    for fam in ("scientific-catalogs", "circles", "evidence", "projects"):
        assert f"location = /gw/{fam} {{" in config, fam
        assert f"rewrite ^ /umrs/{fam} break;" in config, fam
        start = config.index(f"location = /gw/{fam} {{")
        block = config[start : config.index("\n    }", start)]
        assert "auth_request /auth/validate;" in block, fam
        assert "proxy_set_header X-Verified-HMAC $auth_verified_hmac;" in block, fam


def test_nginx_health_uses_single_json_content_type():
    """Avoid duplicate Content-Type headers on the lightweight health route."""
    config = _nginx_server_config_text()
    start = config.index("location /health {")
    end = config.index("\n    location /health/ready", start)
    block = config[start:end]

    assert "default_type application/json" in block
    assert "add_header Content-Type" not in block


def _location_block(config: str, route: str) -> str:
    start = config.index(route)
    next_location = config.find("\n    location ", start + len(route))
    return config[start:] if next_location == -1 else config[start:next_location]


def test_uploads_intake_route_is_authenticated_and_streams_parts():
    """I-5: relay resumable intake through UMRS, including a 64 MiB part."""
    block = _location_block(_nginx_server_config_text(), "location /gw/uploads/ {")

    for directive in (
        "auth_request /auth/validate;",
        "rewrite ^/gw/uploads/(.*)$ /umrs/uploads/$1 break;",
        "proxy_pass http://umrs;",
        "proxy_set_header X-Part-SHA256 $http_x_part_sha256;",
        "proxy_request_buffering off;",
        "proxy_set_header X-Verified-Project-ID $auth_verified_project_id;",
        "proxy_set_header X-Verified-HMAC $auth_verified_hmac;",
    ):
        assert directive in block

    size = re.search(r"client_max_body_size\s+(\d+)([kKmM]?);", block)
    assert size is not None
    multiplier = {"": 1, "k": 1024, "m": 1024 * 1024}[size.group(2).lower()]
    assert int(size.group(1)) * multiplier >= 65 * 1024 * 1024


def test_download_capability_route_is_exact_and_post_only():
    """ADR-128 D-2: expose one-object download capabilities, never uploads."""
    config = _nginx_server_config_text()
    route = "location = /gw/files/download-capability {"
    block = _location_block(config, route)
    relay = _location_block(config, "location /gw/files/download/ {")

    assert config.count(route) == 1
    assert "location /gw/files/download-capability" not in config
    route_directives = (
        "limit_except POST { deny all; }",
        "rewrite ^ /umrs/files/download-capability break;",
        "proxy_pass http://umrs;",
        "proxy_cache off;",
        'add_header Cache-Control "private, no-store" always;',
        "access_log off;",
    )
    assert all(directive in block for directive in route_directives)

    # Keep the relay's authentication and verified identity contract intact.
    identity_directives = (
        "auth_request /auth/validate;",
        "auth_request_set $auth_error $upstream_http_x_auth_error;",
        "auth_request_set $auth_user_id $upstream_http_x_user_id;",
        "auth_request_set $auth_project_id $upstream_http_x_project_id;",
        "auth_request_set $auth_verified_project_id $upstream_http_x_verified_project_id;",
        "auth_request_set $auth_verified_is_admin $upstream_http_x_verified_is_admin;",
        "auth_request_set $auth_verified_hmac $upstream_http_x_verified_hmac;",
        "auth_request_set $auth_verified_project_memberships $upstream_http_x_verified_project_memberships;",
        "auth_request_set $auth_verified_memberships_hmac $upstream_http_x_verified_memberships_hmac;",
        "proxy_set_header X-UMRS-Venue $umrs_venue;",
        "proxy_set_header X-User-ID $auth_user_id;",
        "proxy_set_header X-Project-ID $auth_project_id;",
        "proxy_set_header X-Verified-Project-ID $auth_verified_project_id;",
        "proxy_set_header X-Verified-Is-Admin $auth_verified_is_admin;",
        "proxy_set_header X-Verified-HMAC $auth_verified_hmac;",
        "proxy_set_header X-Verified-Project-Memberships $auth_verified_project_memberships;",
        "proxy_set_header X-Verified-Memberships-HMAC $auth_verified_memberships_hmac;",
        "proxy_set_header Authorization $http_authorization;",
    )
    assert all(directive in relay and directive in block for directive in identity_directives)
    assert not re.search(r"/umrs/files/presign(?:/batch)?", config)


def test_media_playable_route_requires_gateway_authentication():
    """ADR-115 D-12: playable lookups cross the authenticated gateway."""
    block = _location_block(_nginx_server_config_text(), "location /gw/media/ {")

    for directive in (
        "auth_request /auth/validate;",
        "rewrite ^/gw/media/(.*)$ /umrs/media/$1 break;",
        "proxy_pass http://umrs;",
        "proxy_set_header X-UMRS-Venue $umrs_venue;",
        "limit_req zone=general_limit burst=30 nodelay;",
        "limit_conn conn_limit 8;",
        "proxy_http_version 1.1;",
        'proxy_set_header Connection "";',
        "proxy_set_header Host $host;",
        "proxy_set_header X-Request-ID $request_id;",
        "proxy_set_header X-User-ID $auth_user_id;",
        "proxy_set_header X-Project-ID $auth_project_id;",
        "proxy_set_header X-Verified-Project-ID $auth_verified_project_id;",
        "proxy_set_header X-Verified-Is-Admin $auth_verified_is_admin;",
        "proxy_set_header X-Verified-HMAC $auth_verified_hmac;",
        "proxy_set_header X-Verified-Project-Memberships $auth_verified_project_memberships;",
        "proxy_set_header X-Verified-Memberships-HMAC $auth_verified_memberships_hmac;",
        "proxy_set_header Authorization $http_authorization;",
        "proxy_read_timeout 30s;",
    ):
        assert directive in block


@pytest.mark.parametrize(
    ("route", "rewrite", "body_limit"),
    [
        ("location = /gw/sources {", "rewrite ^ /umrs/sources break;", "64k"),
        (
            "location /gw/sources/ {",
            "rewrite ^/gw/sources/(.*)$ /umrs/sources/$1 break;",
            "8m",
        ),
    ],
    ids=["root", "below"],
)
def test_sources_routes_carry_the_verified_identity_like_buckets(route, rewrite, body_limit):
    """ADR-131 S-6: no source route without login, and the same identity
    headers, from the same auth answer, as the buckets route beside it."""
    config = _nginx_server_config_text()
    block = _location_block(config, route)
    neighbour = _location_block(config, "location /gw/buckets/ {")

    assert "auth_request /auth/validate;" in block
    assert rewrite in block
    assert f"client_max_body_size {body_limit};" in block
    carried = ("auth_request", "proxy_set_header", "proxy_pass")
    for line in (line.strip() for line in neighbour.splitlines()):
        if line.startswith(carried):
            assert line in block


def test_sources_tree_outlasts_the_transfer_workers_listing():
    """UMRS waits 45 s for a listing; the edge must not give up before it."""
    block = _location_block(_nginx_server_config_text(), "location /gw/sources/ {")
    timeout = re.search(r"proxy_read_timeout (\d+)s;", block)
    assert timeout is not None and int(timeout.group(1)) > 45


def test_nginx_llm_and_companion_routes_allow_two_hour_upstream_reads():
    """W5/U2 (2026-10-05): a non-streaming reasoning turn sends no byte until
    the model finishes (measured up to 93 min), so /gw/llm/ and /gw/companion/
    wait up to 7200 s — the UMRS proxies' total deadline — instead of the
    600 s that cut long turns. Streaming stays unbuffered."""
    config = _nginx_server_config_text()
    for route in ("location /gw/llm/ {", "location /gw/companion/ {"):
        block = _location_block(config, route)
        assert "proxy_read_timeout 7200s;" in block, route
        assert "proxy_send_timeout 7200s;" in block, route
        assert "proxy_read_timeout 600s;" not in block, route
        assert "proxy_buffering off;" in block, route
        assert "auth_request /auth/validate;" in block, route


def test_nginx_two_hour_reads_stay_scoped_to_llm_and_companion():
    """The raise is per route: the Assistant chat route keeps its 600 s limit."""
    block = _location_block(_nginx_server_config_text(), "location /gw/chat/ {")
    assert "proxy_read_timeout 600s;" in block
    assert "proxy_send_timeout 600s;" in block


# ── Error-page honesty (cycle-2 umrs-api lane, 2026-10-21) ─────────────────
# Live: a burst over general_limit answered 503 "Backend service temporarily
# unavailable" (nginx's default limit_req_status is 503, so @error429 never
# ran and clients saw an outage instead of a rate limit), and the JSON 401/
# 503 bodies went out as application/octet-stream.


def test_rate_limits_answer_429_not_503():
    config = _nginx_config_text()
    assert "limit_req_status 429;" in config
    assert "limit_conn_status 429;" in config


def _named_location(config: str, name: str) -> str:
    start = config.index(f"location {name} {{")
    return config[start : config.index("\n    }", start)]


def test_json_error_pages_send_one_json_content_type():
    config = _nginx_server_config_text()
    for name in ("@error401", "@error429", "@error5xx"):
        block = _named_location(config, name)
        assert "default_type application/json;" in block, name
        assert "add_header Content-Type" not in block, name


def test_rate_limited_answer_says_when_to_retry():
    block = _named_location(_nginx_server_config_text(), "@error429")
    assert "add_header Retry-After" in block


def test_sites_me_route_is_authenticated_and_reaches_umrs():
    """Multi-HPC plan S2 (2026-10-24): ``/gw/sites/me`` carries the caller's
    own account row, so it rides auth_request and signed identity like
    ``/gw/quota/``; the open ``/health`` stays static."""
    config = _nginx_server_config_text()
    start = config.index("location /gw/sites/ {")
    end = config.find("\n    location ", start + 1)
    block = config[start:end]
    assert "auth_request /auth/validate;" in block
    assert "rewrite ^/gw/sites/(.*)$ /umrs/sites/$1 break;" in block
    assert "proxy_set_header X-Verified-HMAC $auth_verified_hmac;" in block
    assert "proxy_set_header X-User-ID $auth_user_id;" in block


def test_health_backend_probes_umrs_and_fails_closed():
    """Issue #634 (2026-10-30): ``/health`` is the gateway's own liveness and
    answered 200 with every backend down, and ``/health/backend`` fell into
    that prefix too. The exact-match ``/health/backend`` must ask UMRS
    ``/health`` (auth_request, 2 s timeouts) and map every failed probe to a
    fixed 503, never relay the backend's body. Runtime proof:
    test_nginx_audit_runtime.py::test_health_backend_*."""
    config = _nginx_server_config_text()
    block = _named_location(config, "= /health/backend")
    assert "auth_request /_health/umrs;" in block
    assert "error_page 401 403 500 502 503 504 = @health_backend_down;" in block
    assert "@health_backend_up;" in block.split("try_files", 1)[1]
    assert "proxy_pass" not in block
    assert "return 200 " in _named_location(config, "@health_backend_up")
    assert "return 503 " in _named_location(config, "@health_backend_down")


def test_health_backend_is_rate_limited_on_its_own_zone():
    """Review 2026-10-30: ``/health/backend`` is anonymous and every hit costs
    UMRS a ``/health`` (sync DB round trip), so it is rate-limited on its own
    zone (behind Apache every client is 127.0.0.1: ``general_limit`` would be
    one bucket shared with real /gw traffic), and the location-level
    ``error_page`` list must keep 429 on the JSON ``@error429`` answer.
    Runtime proof: test_nginx_audit_runtime.py::test_health_backend_is_rate_limited_with_the_json_429."""
    block = _named_location(_nginx_server_config_text(), "= /health/backend")
    assert "limit_req zone=health_backend burst=10 nodelay;" in block
    assert "error_page 429 = @error429;" in block
    zone = "limit_req_zone $server_port:$health_backend_lane zone=health_backend:1m rate=5r/s;"
    assert zone in _nginx_config_text()


def test_web_login_is_rate_limited_per_client_address():
    """data0 handoff A2 (2026-12-23): 1,801 guessed tokens in one day passed
    under ``general_limit`` (50 r/s, one bucket per gateway behind Apache).
    The login has its own zone keyed on the hop Apache appends."""
    block = _named_location(_nginx_server_config_text(), "= /auth/web-login")
    assert "limit_req zone=web_login_limit burst=10 nodelay;" in block
    config = _nginx_config_text()
    assert "limit_req_zone $web_login_guesser zone=web_login_limit:10m rate=6r/m;" in config
    guesser = config.split("map $request_method $web_login_guesser {", 1)[1].split("}", 1)[0]
    assert guesser.split() == ["GET", '"";', "default", "$web_login_client;"]
    key = config.split("map $http_x_forwarded_for $web_login_address {", 1)[1].split("}", 1)[0]
    pattern = re.search(r'"~(.+)"\s+\$web_login_last_hop;', key).group(1).replace("(?<", "(?P<")
    last_hop = lambda header: re.search(pattern, header).group("web_login_last_hop")  # noqa: E731
    assert last_hop("203.0.113.9") == "203.0.113.9"
    assert last_hop("10.0.0.1, 198.51.100.7,203.0.113.9") == "203.0.113.9"
    assert "default $remote_addr;" in key


@pytest.mark.parametrize(
    ("address", "key"),
    [
        ("203.0.113.9", "203.0.113.9"),
        ("::ffff:203.0.113.9", "::ffff:203.0.113.9"),
        ("::1", "::1"),
        ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2:"),
        ("2001:db8:1:2::6", "2001:db8:1:2:"),
        ("2001:DB8:1::6", "2001:DB8:1::"),
        ("2001:db8::3:4:5:6", "2001:db8::"),
    ],
)
def test_web_login_counts_an_ipv6_network_as_one_client(address, key):
    """Runtime proof: test_nginx_audit_runtime.py."""
    block = _nginx_config_text().split("map $web_login_address $web_login_client {", 1)[1]
    pattern = re.search(r'"~\*(.+)"\s+\$web_login_net;', block).group(1).replace("(?<", "(?P<")
    found = re.search(pattern, address, re.IGNORECASE)
    assert (found.group("web_login_net") if found else address) == key


def test_the_console_login_has_the_login_limits_and_no_code_in_a_log():
    """ADR-137. Runtime proof of the logs:
    test_nginx_audit_runtime.py::test_a_login_code_is_in_no_log."""
    server = _nginx_server_config_text()
    for path in ("/auth/web-login/start", "/auth/web-login/callback"):
        block = _named_location(server, f"= {path}")
        assert "limit_req zone=web_login_pages burst=90 nodelay;" in block
        assert "zone=web_login_limit" not in block  # that one is for guessed tokens
        assert "client_max_body_size 16k;" in block
        assert f"proxy_pass http://auth_sidecar{path};" in block
    for path in ("/auth/web-login/callback", "/auth/cli-callback"):
        assert "error_log /var/log/nginx/error.log emerg;" in _named_location(server, f"= {path}")


def test_each_access_log_leaves_the_same_parameters_out():
    config = _nginx_config_text()
    names = re.findall(r"\((code\|[^)]*)\)=", config)
    assert len(names) == 3
    assert len(set(names)) == 1
    formats = config[config.index("log_format main") : config.index("access_log ")]
    assert "$request " not in formats and '"$request"' not in formats
    assert "$http_referer" not in formats


def test_health_backend_bucket_is_split_by_lane():
    """Review 2026-11-07, item 1: one bucket per gateway let any public
    caller (behind Apache everyone shares it) 429 the converge's "Platform
    serving" probe. Apache always adds X-Forwarded-For; the probe calls
    127.0.0.1:<port> directly without it, so the key splits the two lanes.
    Runtime proof: test_nginx_audit_runtime.py::test_edge_flood_does_not_spend_the_direct_probe_bucket."""
    config = _nginx_config_text()
    start = config.index("map $http_x_forwarded_for $health_backend_lane {")
    block = config[start : config.index("}", start)]
    assert '""      direct;' in block
    assert "default edge;" in block
    assert config.index("$health_backend_lane {") < config.index("zone=health_backend:")


def _status_badge_block() -> str:
    return _location_block(_nginx_server_config_text(), "location = /status/models.json {")


def test_status_badge_is_anonymous_and_reaches_only_the_umrs_badge_route():
    """ADR-106 amendment 2026-11-07: the public service-model badge. No
    auth_request (anonymous, like /health/backend and /gw/ops/ping), one
    fixed UMRS route, the query string dropped (trailing ``?``)."""
    block = _status_badge_block()
    assert "auth_request" not in block
    assert "rewrite ^ /umrs/status/service-badge? break;" in block
    assert "proxy_pass http://umrs;" in block
    assert "limit_except GET HEAD { deny all; }" in block


def test_status_badge_forwards_nothing_from_the_client():
    """Security review 2026-11-07, item 3: no client header (Authorization,
    Cookie, X-User-ID, X-Verified-*, X-Request-ID) and no body reach UMRS;
    Host and X-Request-ID are the gateway's own."""
    block = _status_badge_block()
    for directive in (
        "proxy_pass_request_headers off;",
        "proxy_pass_request_body off;",
        "proxy_set_header Host $proxy_host;",
        "proxy_set_header X-Request-ID $request_id;",
        "client_max_body_size 16k;",
    ):
        assert directive in block, directive
    assert "$http_" not in block


def test_status_badge_has_its_own_zone_and_a_micro_cache():
    """Security review 2026-11-07, item 1: never the health_backend bucket;
    a 30 s cache under one fixed key, stale only while updating (never on
    error or timeout, so it cannot stick on green); upstream cache headers
    cannot stretch the 30 s."""
    block = _status_badge_block()
    config = _nginx_config_text()
    assert "limit_req zone=status_badge_limit burst=20 nodelay;" in block
    assert "health_backend" not in block
    assert "limit_req_zone $server_port zone=status_badge_limit:1m rate=5r/s;" in config
    assert "keys_zone=status_badge_cache:1m" in config
    for directive in (
        "proxy_cache status_badge_cache;",
        'proxy_cache_key "status-models-json";',
        "proxy_cache_valid 200 30s;",
        "proxy_cache_lock on;",
        "proxy_cache_use_stale updating;",
        "proxy_ignore_headers Cache-Control Expires Set-Cookie Vary X-Accel-Expires;",
        'add_header Cache-Control "max-age=300";',
    ):
        assert directive in block, directive
    assert block.count("proxy_cache_use_stale") == 1


def test_status_badge_errors_are_fixed_answers_never_relayed():
    """Security review 2026-11-07, item 2: without proxy_intercept_errors a
    UMRS 5xx (its body carries a request id) went straight through. Upstream
    5xx -> fixed red "down"; a 429 -> grey "rate limited", never red; another
    4xx or a redirect -> grey "unknown"; all no-store."""
    block = _status_badge_block()
    config = _nginx_server_config_text()
    assert "proxy_intercept_errors on;" in block
    assert "error_page 429 =200 @status_badge_limited;" in block
    expected = {
        "@status_badge_down": '"message":"down","color":"red"}',
        "@status_badge_limited": '"message":"rate limited","color":"lightgrey"}',
        "@status_badge_unknown": '"message":"unknown","color":"lightgrey"}',
    }
    for name, tail in expected.items():
        named = _named_location(config, name)
        assert 'return 200 \'{"schemaVersion":1,"label":"models",' + tail + "';" in named
        assert 'add_header Cache-Control "no-store" always;' in named
        assert "default_type application/json;" in named


def _error_page_targets(block: str) -> dict[int, str]:
    """status code -> the ``error_page`` target (with its ``=code``) in ``block``."""
    targets: dict[int, str] = {}
    directives = re.sub(r"#[^\n]*", "", block)  # comments may name codes too
    for line in re.findall(r"^\s*error_page\s+([^;]+);", directives, re.M):
        words = line.split()
        target = " ".join(w for w in words if not w.isdigit())
        for code in (int(w) for w in words if w.isdigit()):
            assert code not in targets, f"error_page {code} mapped twice"
            targets[code] = target
    return targets


def test_status_badge_maps_every_upstream_error():
    """Review 2026-11-07, item 3: an upstream code with no error_page passes
    its body through (e.g. 406, 415, 431, 501, 505 before the fix). Every
    3xx redirect and every 4xx/5xx must land on a fixed answer."""
    targets = _error_page_targets(_status_badge_block())
    expected = dict.fromkeys(range(500, 600), "=200 @status_badge_down")
    # nginx refuses ``error_page 499`` (its own client-closed code).
    expected |= dict.fromkeys(range(400, 499), "=200 @status_badge_unknown")
    expected |= dict.fromkeys(range(300, 309), "=200 @status_badge_unknown")
    expected |= {429: "=200 @status_badge_limited", 403: "= @error403"}
    assert targets == expected


def test_status_badge_hides_the_umrs_request_id():
    """Review 2026-11-07, item 4: UMRS's X-Request-ID response header is a
    per-request id the anonymous caller has no use for; it is hidden."""
    assert "proxy_hide_header X-Request-ID;" in _status_badge_block()


def test_health_backend_probe_asks_umrs_health_with_short_timeouts():
    """The auth_request target of ``/health/backend`` (issue #634)."""
    probe = _named_location(_nginx_server_config_text(), "= /_health/umrs")
    assert "internal;" in probe
    assert "proxy_pass http://umrs/health;" in probe
    assert "proxy_connect_timeout 2s;" in probe
    assert "proxy_read_timeout 2s;" in probe
    assert 'proxy_set_header Authorization "";' in probe


def test_gateway_liveness_stays_static():
    """``/health`` is the nginx container's liveness (HEALTHCHECK, k8s): it
    must not start depending on the backend, or a backend outage restarts
    a healthy gateway (issue #634 kept it static and added /health/backend)."""
    liveness = _named_location(_nginx_server_config_text(), "/health")
    assert "return 200 " in liveness
    assert "auth_request" not in liveness


def test_file_download_forwards_ranges_for_seeking():
    """ADR-115 D-1/D-12 (2026-11-13): UMRS answers Range with 206/416, so the
    download lane forwards Range and If-Range explicitly, lets HEAD through
    (no method filter), keeps auth_request and caps concurrent streams."""
    block = _location_block(_nginx_server_config_text(), "location /gw/files/download/ {")
    assert "proxy_set_header Range $http_range;" in block
    assert "proxy_set_header If-Range $http_if_range;" in block
    assert "limit_conn conn_limit 8;" in block
    assert "auth_request /auth/validate;" in block
    assert "limit_except" not in block
    assert "proxy_buffering off;" in block


def test_presign_shaped_stream_paths_are_gone():
    """ADR-115 D-1: /gw/stream/ proxied to a sidecar-set X-Upstream-URL that
    nothing set, and /internal/s3/ proxied to $arg_url for the removed
    /validate-download chain. Media streams only through UMRS."""
    config = _nginx_server_config_text()
    assert "location /gw/stream/" not in config
    assert "location /internal/s3/" not in config
    assert "$upstream_http_x_upstream_url" not in config
    assert "proxy_pass $arg_url" not in config


def test_auth_validation_forwards_the_client_address():
    """ADR-088 W0: auth.failed rows fingerprint the client, so both validate
    locations forward X-Real-IP (their own proxy_set_header lines drop any
    inherited one)."""
    config = _nginx_server_config_text()
    for name in ("= /auth/validate", "= /auth/validate-optional"):
        block = _named_location(config, name)
        assert "proxy_set_header X-Real-IP $remote_addr;" in block, name


def _entrypoint_text() -> str:
    repo_root = Path(__file__).resolve().parents[2]
    return (repo_root / "gateway" / "nginx" / "docker-entrypoint.sh").read_text()


def test_infer_relay_default_upstream_is_no_tcp_port():
    """S-D37-3 review: /gw/infer/ has no auth_request, so its default upstream
    (no umrs-infer in the graph) must be unreachable by construction. A
    loopback TCP port is not: a host-networked gateway shares the host's
    loopback, where another process may listen and would receive the lease
    tokens and prompts. The default is a unix socket path nothing creates."""
    config = _nginx_config_text()
    upstream = re.search(r"upstream umrs_infer \{(.*?)\n    \}", config, re.S)
    assert upstream is not None
    assert "server ${UMRS_INFER_UPSTREAM};" in upstream.group(1)
    entrypoint = _entrypoint_text()
    assert "${UMRS_INFER_UPSTREAM}" in entrypoint
    assert re.search(r'UMRS_INFER_UPSTREAM="unix:/[^"]+"', entrypoint)
    assert not re.search(r"UMRS_INFER_HOST:-[^}]", entrypoint), "a default TCP host"
