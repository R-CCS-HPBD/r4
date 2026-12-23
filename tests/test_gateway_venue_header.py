"""D-47/H-4a-2: the edge owns the UMRS venue header."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONF = ROOT / "gateway" / "nginx" / "conf.d" / "server.conf"


def _rendered_config() -> str:
    """Render the only environment substitution in the server template."""
    return CONF.read_text().replace("${GATEWAY_PORT}", "8080")


def _location_blocks(config: str) -> dict[str, str]:
    """Return location names and bodies using nginx brace matching."""
    blocks: dict[str, str] = {}
    for match in re.finditer(r"^[ \t]*location([^{]+)\{", config, re.M):
        depth = 1
        end = match.end()
        while depth and end < len(config):
            depth += {"{": 1, "}": -1}.get(config[end], 0)
            end += 1
        blocks[match.group(1).strip()] = config[match.end() : end - 1]
    return blocks


def _venue_map_body(config: str) -> str:
    match = re.search(
        r"^map\s+\$request_uri\s+\$umrs_venue\s*\{(?P<body>.*?)^\}", config, re.M | re.S
    )
    assert match is not None
    return match.group("body")


def _venue_header_violations(umrs_blocks: dict[str, str]) -> list[str]:
    violations = []
    for name, body in umrs_blocks.items():
        values = re.findall(r"^\s*proxy_set_header\s+X-UMRS-Venue\s+([^;]+);", body, re.M)
        if values != ["$umrs_venue"]:
            violations.append(f"{name}: X-UMRS-Venue values {values!r}")
    return violations


def test_every_umrs_location_sets_the_venue_and_drops_the_client_header() -> None:
    config = _rendered_config()
    map_body = _venue_map_body(config)
    assert 'default "";' in map_body
    assert "(?<umrs_path_prefix>[^/]+)" in map_body
    assert "$umrs_path_prefix;" in map_body
    assert "$http_x_umrs_venue" not in config

    umrs_blocks = {
        name: body
        for name, body in _location_blocks(config).items()
        if re.search(r"^\s*proxy_pass\s+http://umrs(?:[;/]|\s)", body, re.M)
    }
    assert umrs_blocks, "no UMRS proxy locations found"

    violations = _venue_header_violations(umrs_blocks)
    assert not violations, "UMRS venue header coverage drifted:\n" + "\n".join(violations)
