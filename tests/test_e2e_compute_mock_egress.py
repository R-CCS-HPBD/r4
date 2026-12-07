"""The parent E2E compute mock inherits the gateway's egress policy."""

from pathlib import Path

import yaml


def test_e2e_compute_mock_exports_proxy_env():
    compose_path = Path(__file__).resolve().parents[1] / "docker-compose.e2e.yaml"
    compose = yaml.safe_load(compose_path.read_text())
    env = compose["services"]["compute-mock"]["environment"]
    assert "HTTP_PROXY=http://gateway:8080" in env
    assert "HTTPS_PROXY=http://gateway:8080" in env
    assert any(item.startswith("NO_PROXY=") and "gateway" in item for item in env)
