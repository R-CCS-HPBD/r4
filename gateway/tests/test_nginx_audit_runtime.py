"""Runtime checks for the Gateway NGINX image: audit log, health probes."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import time
from pathlib import Path

import pytest

httpx = pytest.importorskip("httpx")


REPO_ROOT = Path(__file__).resolve().parents[2]
NGINX_CONTEXT = REPO_ROOT / "gateway" / "nginx"


def _command_available(command: list[str]) -> bool:
    try:
        result = subprocess.run(
            command,
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        return False
    return result.returncode == 0


def _container_runtime() -> str | None:
    requested = os.getenv("R4_CONTAINER_RUNTIME") or os.getenv("CONTAINER_RUNTIME")
    if requested:
        return requested if _command_available([requested, "info"]) else None

    for runtime in ("podman", "docker"):
        if _command_available([runtime, "info"]):
            return runtime
    return None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="module")
def nginx_image():
    runtime = _container_runtime()
    if runtime is None:
        pytest.skip(
            "No healthy Podman or Docker runtime is available for Gateway NGINX runtime test"
        )

    image_tag = f"r4-gateway-nginx-audit-test:{os.getpid()}"
    subprocess.run(
        [runtime, "build", "-t", image_tag, str(NGINX_CONTEXT)],
        cwd=REPO_ROOT,
        check=True,
    )
    try:
        yield runtime, image_tag
    finally:
        subprocess.run([runtime, "image", "rm", "-f", image_tag], cwd=REPO_ROOT, check=False)


def _upstream_env(umrs_port: int, extra: dict[str, str] | None = None) -> list[str]:
    """`-e` pairs for the upstreams; UMRS_PORT (and ``extra``) vary per fixture."""
    env = {
        "LITELLM_HOST": "127.0.0.1",
        "LITELLM_PORT": "11434",
        "UMRS_HOST": "127.0.0.1",
        "UMRS_PORT": str(umrs_port),
        "A2L_HOST": "127.0.0.1",
        "A2L_PORT": "8002",
        "SIDECAR_HOST": "127.0.0.1",
        "SIDECAR_PORT": "8081",
        **(extra or {}),
    }
    return [arg for key, value in env.items() for arg in ("-e", f"{key}={value}")]


def _gateway_container(
    image: tuple[str, str],
    suffix: str,
    umrs_port: int,
    app_conf: Path | None = None,
    extra_env: dict[str, str] | None = None,
    copies: list[tuple[Path, str]] | None = None,
):
    """Run the gateway image; yield (runtime, container name, service URL).

    ``app_conf`` is copied to the server-scoped ``/etc/nginx/app.d/`` before
    nginx starts (the include the deployment roles use), e.g. a stub UMRS
    route served by the gateway itself. ``copies`` adds hermetic static-file
    fixtures without relying on a host build or deployment checkout."""
    runtime, image_tag = image
    container_name = f"r4-nginx-{suffix}-test-{os.getpid()}"
    host_port = _free_port()
    subprocess.run(
        [runtime, "create", "--name", container_name, "-p", f"127.0.0.1:{host_port}:8080"]
        + _upstream_env(umrs_port, extra_env)
        + [image_tag],
        cwd=REPO_ROOT,
        check=True,
    )
    if app_conf is not None:
        target = f"{container_name}:/etc/nginx/app.d/{app_conf.name}"
        subprocess.run([runtime, "cp", str(app_conf), target], cwd=REPO_ROOT, check=True)
    for source, destination in copies or []:
        target = f"{container_name}:{destination}"
        subprocess.run([runtime, "cp", str(source), target], cwd=REPO_ROOT, check=True)
    subprocess.run([runtime, "start", container_name], cwd=REPO_ROOT, check=True)
    try:
        service_url = f"http://127.0.0.1:{host_port}"
        _wait_for_health(service_url)
        yield runtime, container_name, service_url
    finally:
        subprocess.run([runtime, "rm", "-f", container_name], cwd=REPO_ROOT, check=False)


@pytest.fixture(scope="module")
def nginx_container(nginx_image):
    """Nothing listens on 127.0.0.1:8082 in the container: the UMRS backend is down."""
    yield from _gateway_container(nginx_image, "audit", 8082)


@pytest.fixture
def nginx_container_fresh(nginx_image):
    """A fresh backend-down gateway per test: its rate-limit buckets are full
    whatever ran before (no order dependence on the module containers)."""
    yield from _gateway_container(nginx_image, "fresh", 8082)


@pytest.fixture(scope="module")
def nginx_container_backend_up(nginx_image):
    """UMRS upstream = the gateway's own :8080, whose /health answers 200: backend up."""
    yield from _gateway_container(nginx_image, "backend-up", 8080)


# A stub of UMRS GET /umrs/status/service-badge, served by the gateway itself
# (UMRS upstream = its own :8080). Its body echoes what reached "UMRS": the
# stub's own $request_id (one per upstream hit, so a cached answer repeats
# it), the client's credentials, query string and method, and the gateway's
# X-Request-ID. Its Cache-Control and Set-Cookie must not reach the client.
_BADGE_STUB_CONF = """
location = /umrs/status/service-badge {
    default_type application/json;
    add_header Cache-Control "max-age=999" always;
    add_header Set-Cookie "stub=1" always;
    return 200 '{"schemaVersion":1,"label":"models","message":"6/6 up","color":"brightgreen",\
"cacheSeconds":300,"hit":"$request_id","rid":"$http_x_request_id",\
"seen":"$http_authorization|$http_cookie|$http_x_user_id|$http_x_verified_hmac|$args|$request_method"}';
}
"""


@pytest.fixture(scope="module")
def nginx_container_badge_stub(nginx_image, tmp_path_factory):
    """UMRS upstream = the gateway's own :8080, with the badge route stubbed."""
    conf = tmp_path_factory.mktemp("badge-stub") / "badge-stub.conf"
    conf.write_text(_BADGE_STUB_CONF)
    yield from _gateway_container(nginx_image, "badge-stub", 8080, conf)


# A stub of umrs-infer's workstation route, served by the gateway itself
# (UMRS_INFER = its own :8080): it echoes the URI and the headers that
# reached "umrs-infer", so the relay's rewrite and header blanking show.
_INFER_STUB_CONF = """
location /w/ {
    default_type application/json;
    return 200 '{"uri":"$request_uri","xff":"$http_x_forwarded_for",\
"rip":"$http_x_real_ip","uid":"$http_x_user_id","hmac":"$http_x_verified_hmac",\
"cookie":"$http_cookie","auth":"$http_authorization"}';
}
"""


@pytest.fixture(scope="module")
def nginx_container_infer_stub(nginx_image, tmp_path_factory):
    """UMRS_INFER upstream = the gateway's own :8080 with /w/ stubbed."""
    conf = tmp_path_factory.mktemp("infer-stub") / "infer-stub.conf"
    conf.write_text(_INFER_STUB_CONF)
    extra = {"UMRS_INFER_HOST": "127.0.0.1", "UMRS_INFER_PORT": "8080"}
    yield from _gateway_container(nginx_image, "infer-stub", 8082, conf, extra)


def _wait_for_health(service_url: str) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        try:
            response = httpx.get(f"{service_url}/health", timeout=2)
            if response.status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(1)
    pytest.fail("Gateway NGINX test container did not become healthy")


def _audit_log(runtime: str, container_name: str, name: str = "audit.json.log") -> str:
    result = subprocess.run(
        [runtime, "exec", container_name, "cat", f"/var/log/nginx/{name}"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout


@pytest.mark.integration
@pytest.mark.e2e
def test_presigned_signature_redacted_in_runtime_audit_log(nginx_container):
    runtime, container_name, service_url = nginx_container
    query = "&".join(
        [
            "X-Amz-Signature=secret-amz",
            "X-Goog-Signature=secret-goog",
            "Signature=secret-signature",
            "X-Amz-Security-Token=secret-token",
            "sig=secret-short",
            "safe=visible",
        ]
    )

    response = httpx.get(f"{service_url}/health?{query}", timeout=5)
    assert response.status_code == 200

    log_text = _audit_log(runtime, container_name)
    audit_rows = [json.loads(line) for line in log_text.splitlines() if line.strip()]

    assert any(row["path"] == "/health" and row["query"] == "<redacted>" for row in audit_rows)
    for secret_value in (
        "secret-amz",
        "secret-goog",
        "secret-signature",
        "secret-token",
        "secret-short",
    ):
        assert secret_value not in log_text


def _all_logs(runtime: str, container_name: str) -> str:
    """The JSON log and the container's output, where the image sends the main
    log and the error log."""
    output = subprocess.run(
        [runtime, "logs", container_name],
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=True,
    )
    return output.stdout + _audit_log(runtime, container_name)


def _missing(logs: str, texts: tuple[str, ...]) -> list[str]:
    return [text for text in texts if text not in logs]


def _logs_up_to(runtime: str, container_name: str, *last: str) -> str:
    """All logs, once they hold every text of the *last* request: the runtime
    hands on what nginx prints a moment after the answer. Fails after 10 s."""
    deadline = time.monotonic() + 10
    logs = _all_logs(runtime, container_name)
    while _missing(logs, last) and time.monotonic() < deadline:
        time.sleep(0.2)
        logs = _all_logs(runtime, container_name)
    assert _missing(logs, last) == []
    return logs


@pytest.mark.integration
@pytest.mark.e2e
@pytest.mark.parametrize("path", ["/auth/web-login/callback", "/auth/cli-callback"])
def test_a_login_code_is_in_no_log(nginx_container_fresh, path):
    """ADR-137: the code is in the query of the way back. nginx answers here
    itself, because no sidecar listens (5xx) and the limit is used up (429):
    these codes were not redeemed yet."""
    runtime, container_name, service_url = nginx_container_fresh
    address = f"{service_url}{path}?state=s1&code=secret-code"
    limited = path == "/auth/web-login/callback"

    with httpx.Client(timeout=5) as client:
        codes = {client.get(address).status_code for _ in range(150)}
        # The browser names the page it was on, also to other addresses.
        client.get(f"{service_url}/health?x=visible", headers={"referer": address})
    assert codes == ({503, 429} if limited else {503})

    logs = _logs_up_to(
        runtime,
        container_name,
        '"GET /health?x=visible HTTP/1.1" 200 ',
        '"path":"/health","venue":"","query":"x=visible","status":200,',
    )
    assert "secret-code" not in logs
    for status in codes:
        assert f'"GET {path}?<redacted> HTTP/1.1" {status} ' in logs
        assert f'"path":"{path}","venue":"","query":"<redacted>","status":{status},' in logs


@pytest.mark.integration
@pytest.mark.e2e
def test_the_login_limit_counts_an_ipv6_network_as_one_client(nginx_container_fresh):
    _, _, service_url = nginx_container_fresh

    def statuses(address: str) -> list[int]:
        found = []
        with httpx.Client(timeout=5) as client:
            for number in range(13):
                headers = {"X-Forwarded-For": address.format(number + 1)}
                found.append(client.post(f"{service_url}/auth/web-login", headers=headers))
                time.sleep(0.03)  # below general_limit
        return [answer.status_code for answer in found]

    assert set(statuses("192.0.2.{}")) == {503}
    assert statuses("2001:db8:1:2:{}::1")[-1] == 429
    assert set(statuses("2001:db8:2:{}::1")) == {503}


@pytest.mark.integration
@pytest.mark.e2e
def test_a_group_behind_one_address_can_log_in_together(nginx_container_fresh):
    """Twenty-five people, three requests each (503: past the limits, no sidecar).
    The limit for guessed tokens stays, and theirs is not used up by pages."""
    _, _, service_url = nginx_container_fresh
    pages = ("/auth/web-login", "/auth/web-login/start", "/auth/web-login/callback")
    with httpx.Client(timeout=5, headers={"X-Forwarded-For": "192.0.2.1"}) as client:

        def status(method: str, path: str) -> int:
            time.sleep(0.03)  # below general_limit
            return client.request(method, service_url + path).status_code

        assert {status("GET", path) for _ in range(25) for path in pages} == {503}
        posts = [status("POST", "/auth/web-login") for _ in range(13)]
    assert posts[:11] == [503] * 11
    assert posts[-1] == 429


# --- backend-aware health (issue #634, 2026-10-30) ---------------------------
# /health is the gateway's own liveness and stays 200 with the backend down;
# /health/backend is 200 only when UMRS /health answers. Before the fix
# /health/backend fell into the `location /health` prefix and answered 200
# with no backend at all.


@pytest.mark.integration
@pytest.mark.e2e
def test_health_backend_fails_closed_when_umrs_is_down(nginx_container):
    _, _, service_url = nginx_container

    assert httpx.get(f"{service_url}/health", timeout=5).status_code == 200
    response = httpx.get(f"{service_url}/health/backend", timeout=10)

    assert response.status_code == 503
    assert response.json()["status"] == "unavailable"
    assert response.json()["service"] == "backend"


@pytest.mark.integration
@pytest.mark.e2e
def test_infer_relay_without_umrs_infer_is_a_typed_503(nginx_container):
    """S-D37-3: no UMRS_INFER_HOST/PORT set (a graph without umrs-infer):
    nginx still starts and /gw/infer/ answers a typed 503, never another
    route; lease minting stays behind auth_request (sidecar down: no 200)."""
    _, _, service_url = nginx_container

    relay = httpx.post(
        f"{service_url}/gw/infer/ws-x/v1/chat/completions",
        json={"model": "m"},
        headers={"authorization": "Bearer not-a-lease"},
        timeout=10,
    )
    assert relay.status_code == 503
    assert relay.json() == {"error": "infer_relay_unavailable"}
    minting = httpx.post(f"{service_url}/gw/infer/leases", json={}, timeout=10)
    assert minting.status_code != 200


@pytest.mark.integration
@pytest.mark.e2e
def test_infer_relay_lands_on_w_and_carries_no_caller_identity(nginx_container_infer_stub):
    """S-D37-3: the relay rewrites to umrs-infer's /w/ and blanks the
    forwarding chain, identity claims and cookies; only the lease token
    (Authorization) rides on, for umrs-infer to check and strip."""
    _, _, service_url = nginx_container_infer_stub

    response = httpx.post(
        f"{service_url}/gw/infer/ws-1/v1/chat/completions?x=1",
        json={},
        headers={
            "authorization": "Bearer lease-token",
            "x-forwarded-for": "198.51.100.7",
            "x-real-ip": "198.51.100.7",
            "x-user-id": "mallory",
            "x-verified-hmac": "forged",
            "cookie": "session=1",
        },
        timeout=10,
    )
    assert response.status_code == 200
    assert response.json() == {
        "uri": "/w/ws-1/v1/chat/completions?x=1",
        "xff": "",
        "rip": "",
        "uid": "",
        "hmac": "",
        "cookie": "",
        "auth": "Bearer lease-token",
    }


@pytest.mark.integration
@pytest.mark.e2e
@pytest.mark.parametrize(
    "path", ["/gw/infer/x/..%2F..%2Fs%2Fy", "/gw/infer/x/%2e%2e/%2e%2e/s/y", "/gw/infer/../s/y"]
)
def test_infer_relay_traversal_never_leaves_w(nginx_container_infer_stub, path):
    """Adversarial review (S-D37-3): an encoded or dotted path either stays
    under /w/ upstream or never reaches the relay at all."""
    _, _, service_url = nginx_container_infer_stub

    response = httpx.get(f"{service_url}{path}", timeout=10)
    if response.status_code == 200:
        assert response.json()["uri"].startswith("/w/")


@pytest.mark.integration
@pytest.mark.e2e
def test_health_backend_is_200_when_umrs_answers(nginx_container_backend_up):
    _, _, service_url = nginx_container_backend_up

    response = httpx.get(f"{service_url}/health/backend", timeout=10)

    assert response.status_code == 200
    body = response.json()
    # The "backend" here is the gateway's own /health ("service": "gateway"):
    # the fixed answer proves the backend's body is not relayed.
    assert (body["status"], body["service"]) == ("healthy", "backend")


@pytest.mark.integration
@pytest.mark.e2e
def test_edge_flood_does_not_spend_the_direct_probe_bucket(nginx_container):
    """Review 2026-11-07, item 1: behind Apache every public request carries
    X-Forwarded-For and shares one bucket per gateway. The converge's
    "Platform serving" probe calls the gateway directly (no X-Forwarded-For)
    and must keep its own bucket. Before the fix the zone key was
    $server_port alone: after this flood the direct probe answered 429 and
    the converge verdict went red with the backend healthy."""
    _, _, service_url = nginx_container
    edge = {"X-Forwarded-For": "203.0.113.7"}

    with httpx.Client(timeout=10) as client:
        flood = [client.get(f"{service_url}/health/backend", headers=edge) for _ in range(30)]
        direct = client.get(f"{service_url}/health/backend")

    assert 429 in [r.status_code for r in flood]
    assert direct.status_code == 503  # the backend is down; not rate-limited


# --- public service-model badge (ADR-106 amendment 2026-11-07) -------------


def _fixed_badge(message: str, color: str) -> dict[str, object]:
    """The gateway's own badge answers (no cacheSeconds: never cached)."""
    return {"schemaVersion": 1, "label": "models", "message": message, "color": color}


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_relays_umrs_answer_without_client_input(nginx_container_badge_stub):
    _, _, service_url = nginx_container_badge_stub
    client_headers = {
        "Authorization": "Bearer client-token",
        "Cookie": "r4_jwt=client-cookie",
        "X-User-ID": "mallory",
        "X-Verified-HMAC": "forged",
        "X-Request-ID": "client-chosen-id",
    }

    response = httpx.get(
        f"{service_url}/status/models.json?bust=1", headers=client_headers, timeout=10
    )

    assert response.status_code == 200
    body = response.json()
    assert (body["message"], body["color"], body["cacheSeconds"]) == ("6/6 up", "brightgreen", 300)
    assert body["seen"] == "|||||GET"  # no credential, header or query string reached UMRS
    assert body["rid"] and body["rid"] != "client-chosen-id"
    assert response.headers["Cache-Control"] == "max-age=300"
    assert "set-cookie" not in response.headers


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_is_micro_cached_under_one_key(nginx_container_badge_stub):
    """Two requests within 30 s cost UMRS one hit, whatever the query string."""
    _, _, service_url = nginx_container_badge_stub

    with httpx.Client(timeout=10) as client:
        first = client.get(f"{service_url}/status/models.json?a=1").json()
        second = client.get(f"{service_url}/status/models.json?b=2").json()

    assert first["hit"] == second["hit"]


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_serves_get_and_head_only(nginx_container_badge_stub):
    _, _, service_url = nginx_container_badge_stub

    assert httpx.head(f"{service_url}/status/models.json", timeout=10).status_code == 200
    response = httpx.post(f"{service_url}/status/models.json", content=b"x", timeout=10)

    assert response.status_code == 403
    assert "schemaVersion" not in response.text


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_rejects_large_get_bodies_before_proxying(nginx_container_badge_stub):
    """A large anonymous GET must not inherit the server's unlimited body size."""
    _, _, service_url = nginx_container_badge_stub
    response = httpx.request(
        "GET", f"{service_url}/status/models.json", content=b"x" * (256 * 1024), timeout=10
    )
    assert response.status_code == 200
    assert response.json() == _fixed_badge("unknown", "lightgrey")
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_without_the_umrs_route_is_unknown(nginx_container_backend_up):
    """An upstream 4xx (here: a UMRS without the route, 404) is replaced by a
    fixed grey "unknown"; the upstream body is never relayed."""
    _, _, service_url = nginx_container_backend_up

    response = httpx.get(f"{service_url}/status/models.json", timeout=10)

    assert response.status_code == 200
    assert response.json() == _fixed_badge("unknown", "lightgrey")
    assert response.headers["Cache-Control"] == "no-store"


# A UMRS error answer whose body carries a per-request id (``leak-…``).
_BADGE_ERROR_STUB_CONF = """
location = /umrs/status/service-badge {
    default_type application/json;
    return STATUS '{"detail":"x","request_id":"leak-$request_id"}';
}
"""


@pytest.mark.integration
@pytest.mark.e2e
@pytest.mark.parametrize(
    ("status", "message", "color"),
    [(415, "unknown", "lightgrey"), (505, "down", "red")],
)
def test_status_badge_never_relays_an_unlisted_upstream_error(
    nginx_image, tmp_path, status, message, color
):
    """Review 2026-11-07, item 3: before every code was mapped, a UMRS 415 or
    505 (no error_page) passed its body, request id included, straight to
    the anonymous caller."""
    conf = tmp_path / "badge-error.conf"
    conf.write_text(_BADGE_ERROR_STUB_CONF.replace("STATUS", str(status)))
    gateway = _gateway_container(nginx_image, f"badge-{status}", 8080, conf)
    _, _, service_url = next(gateway)
    try:
        response = httpx.get(f"{service_url}/status/models.json", timeout=10)
    finally:
        gateway.close()

    assert response.status_code == 200
    assert response.json() == _fixed_badge(message, color)
    assert "leak-" not in response.text


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_is_red_when_umrs_is_down(nginx_container):
    _, _, service_url = nginx_container

    response = httpx.get(f"{service_url}/status/models.json", timeout=10)

    assert response.status_code == 200
    assert response.json() == _fixed_badge("down", "red")
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
@pytest.mark.e2e
def test_status_badge_rate_limit_is_grey_not_red(nginx_container_fresh):
    """Review 2026-11-07, item 1: a flood must not paint the badge red. Its
    own zone (5 r/s, burst 20) answers grey "rate limited"; the health
    probe buckets are untouched. A fresh container, so the /health/backend
    floods of other tests cannot have spent the direct bucket first."""
    _, _, service_url = nginx_container_fresh
    url = f"{service_url}/status/models.json"

    with httpx.Client(timeout=10) as client:
        answers = [client.get(url).json() for _ in range(40)]
        health = client.get(f"{service_url}/health/backend")

    assert {a["message"] for a in answers} == {"down", "rate limited"}
    limited = next(a for a in answers if a["message"] == "rate limited")
    assert limited["color"] == "lightgrey"
    assert health.status_code == 503  # its own bucket: the backend is down, not 429


@pytest.mark.integration
@pytest.mark.e2e
def test_health_backend_is_rate_limited_with_the_json_429(nginx_container):
    """Review 2026-10-30: the anonymous /health/backend costs UMRS a DB round
    trip per hit, so it has its own limit_req zone (5 r/s, burst 10). The
    location-level error_page replaces the server-level one, so the 429 must
    still be the JSON @error429 answer, not nginx's default HTML page.
    Kept last in this module: it drains the bucket of the shared container."""
    _, _, service_url = nginx_container

    with httpx.Client(timeout=10) as client:
        responses = [client.get(f"{service_url}/health/backend") for _ in range(30)]

    codes = [r.status_code for r in responses]
    assert set(codes) == {429, 503}, codes  # the backend is down: 503 until the burst is spent
    limited = responses[codes.index(429)]
    assert (limited.json()["error"], limited.headers["Retry-After"]) == ("Too Many Requests", "1")


@pytest.fixture(scope="module")
def nginx_container_workspace(nginx_image, tmp_path_factory):
    """The exact staged Nginx fragment with a synthetic static artifact.

    The sidecar upstream points back at this Nginx on :8080. Its /validate
    stub accepts auth_request subrequests without credentials, secrets or any
    dependency on the developer's packages/r4-app/dist.
    """
    staging = tmp_path_factory.mktemp("workspace-static")
    static_root = staging / "r4-web"
    (static_root / "dist").mkdir(parents=True)
    (static_root / "next" / "assets").mkdir(parents=True)
    (static_root / "dist" / "index.html").write_text("<main>legacy-dashboard</main>")
    (static_root / "next" / "index.html").write_text("<main>native-workspace</main>")
    (static_root / "next" / "assets" / "main.js").write_text("export const asset = 'staged';")

    source = (
        REPO_ROOT / "deploy" / "ansible" / "roles" / "r4_web" / "templates" / "app.conf.j2"
    ).read_text()
    rendered = "\n".join(line for line in source.splitlines() if "{%" not in line)
    rendered = rendered.replace("{{ r4_web_static_root }}", "/srv/r4-web")
    rendered = rendered.replace("{{ r4_app_static_root }}", "/srv/r4-web/next")
    app_conf = staging / "workspace.conf"
    app_conf.write_text(rendered + "\nlocation = /validate { return 204; }\n")
    extra = {"SIDECAR_PORT": "8080"}
    yield from _gateway_container(
        nginx_image,
        "workspace",
        8082,
        app_conf,
        extra,
        copies=[(static_root, "/srv/r4-web")],
    )


def _assert_workspace_redirect(redirect: httpx.Response) -> None:
    assert redirect.status_code == 302
    assert redirect.headers["Location"] == "/app/next/"


def _assert_workspace_static_content(
    index: httpx.Response,
    deep_link: httpx.Response,
    asset: httpx.Response,
    legacy: httpx.Response,
) -> None:
    assert index.status_code == 200
    assert index.text == "<main>native-workspace</main>"
    assert deep_link.text == index.text
    assert asset.status_code == 200
    assert asset.text == "export const asset = 'staged';"
    assert legacy.text == "<main>legacy-dashboard</main>"


def _assert_workspace_security_headers(index: httpx.Response) -> None:
    csp = index.headers["Content-Security-Policy"]
    assert "script-src 'self';" in csp
    assert "frame-ancestors 'none';" in csp
    assert "unsafe" not in csp
    assert index.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
@pytest.mark.e2e
def test_workspace_static_artifact_and_spa_fallback_are_hermetic(nginx_container_workspace):
    """``/app/next/`` serves only its own dist; deep links fall back to it and
    the old dashboard stays on its own index at /app/."""
    _, _, service_url = nginx_container_workspace
    with httpx.Client(timeout=10) as client:
        redirect = client.get(f"{service_url}/app/next", follow_redirects=False)
        index = client.get(f"{service_url}/app/next/")
        deep_link = client.get(f"{service_url}/app/next/runs/example-run")
        asset = client.get(f"{service_url}/app/next/assets/main.js")
        legacy = client.get(f"{service_url}/app/")

    _assert_workspace_redirect(redirect)
    _assert_workspace_static_content(index, deep_link, asset, legacy)
    _assert_workspace_security_headers(index)
