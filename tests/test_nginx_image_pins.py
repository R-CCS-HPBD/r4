"""nginx image pins and nginx2root exposure guard (2026-11-19).

The umrs-front converge builds the gateway image from a cached base without
``--pull``, so a floating ``FROM nginx:stable-alpine-slim`` froze data0 at
1.30.4 and silently skipped three security releases. The venue sidecar pulled
``nginx:1.27-alpine``, an end-of-life branch. nginx 1.30.7 / 1.31.9
(2026-11-18) fix the nginx2root CVEs (CVE-2026-123007, -123633, -123634,
-121810, -113425) and CVE-2026-125283 (alias + try_files, used by /app/).

The second half pins the configuration facts that keep the nginx2root chains
unreachable even on an unpatched build: no HTTP/2 or HTTP/3 listener, no
resolver, no mail proxy, no mirror in the gateway nginx.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
GATEWAY_NGINX = ROOT / "gateway" / "nginx"
VENUE_TASKS = ROOT / "deploy/ansible/roles/front_end/tasks/frontend-venue.yaml"
FRONT_VARS = ROOT / "deploy/ansible/inventory/umrs-front/group_vars/umrs_front.yaml"

# First releases carrying the 2026-11-18 fixes, per branch (major, minor) → patch.
FIXED = {(1, 30): 7, (1, 31): 9}
NGINX_REF = re.compile(r"nginx:(\d+)\.(\d+)\.(\d+)-alpine(?:-slim)?\b")
FORBIDDEN = re.compile(
    r"^\s*(http2|http3|quic|resolver|mirror|mail|auth_http)\b|^\s*listen\b[^;]*\b(http2|quic)\b"
)


def _is_fixed(ref: str) -> bool:
    match = NGINX_REF.search(ref)
    if match is None:
        return False
    major, minor, patch = (int(g) for g in match.groups())
    floor = FIXED.get((major, minor))
    return floor is not None and patch >= floor


def _nginx_refs(text: str) -> list[str]:
    return re.findall(r"docker\.io/(?:library/)?nginx:[^\s'\")]+", text)


def test_gateway_dockerfile_pins_a_fixed_nginx():
    froms = [
        ln
        for ln in (GATEWAY_NGINX / "Dockerfile").read_text().splitlines()
        if ln.startswith("FROM ")
    ]
    assert len(froms) == 1, froms
    assert _is_fixed(froms[0]), f"gateway nginx base must be pinned to a fixed release: {froms[0]}"


def test_venue_nginx_image_inventory_is_fixed():
    image = yaml.safe_load(FRONT_VARS.read_text())["umrs_front_venue_nginx_image"]
    assert _is_fixed(image), image


def test_venue_nginx_image_role_defaults_are_fixed():
    refs = _nginx_refs(VENUE_TASKS.read_text())
    assert refs, "expected nginx image defaults in frontend-venue.yaml"
    stale = [ref for ref in refs if not _is_fixed(ref)]
    assert not stale, stale


def _gateway_conf_files() -> list[Path]:
    files = [GATEWAY_NGINX / "nginx.conf", *sorted((GATEWAY_NGINX / "conf.d").glob("*.conf"))]
    return files + sorted((GATEWAY_NGINX / "templates").glob("*.j2"))


def test_gateway_nginx_has_no_nginx2root_preconditions():
    hits = []
    for path in _gateway_conf_files():
        for number, line in enumerate(path.read_text().splitlines(), 1):
            if FORBIDDEN.search(line.split("#", 1)[0]):
                hits.append(f"{path.relative_to(ROOT)}:{number}: {line.strip()}")
    assert not hits, "HTTP/2, HTTP/3, resolver, mirror or mail in gateway nginx:\n" + "\n".join(
        hits
    )


def test_fixed_version_check_rejects_stale_refs():
    assert not _is_fixed("FROM docker.io/nginx:stable-alpine-slim")
    assert not _is_fixed("docker.io/library/nginx:1.27-alpine")
    assert not _is_fixed("docker.io/library/nginx:1.30.4-alpine")
    assert _is_fixed("FROM docker.io/nginx:1.30.7-alpine-slim")
    assert _is_fixed("docker.io/library/nginx:1.31.9-alpine")
