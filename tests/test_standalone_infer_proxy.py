"""S-D37-4: the stand-alone edge can reach its inference proxy.

The proxy is a core service, but it is not a host-facing service. It uses a
dedicated internal stand-alone bridge for the gateway hop, publishes no port,
and nginx reaches it through the same ``UMRS_INFER_HOST``/``UMRS_INFER_PORT``
settings used by the hosted fronts. The compose assertions read compose.yaml
directly, so they need no Docker, Podman, or credentials. The bootstrap
assertions use an isolated temporary secrets file and generated test keys,
never a checkout or operator secret.
"""

import base64
import os
import shlex
import subprocess
from pathlib import Path

import yaml
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import x25519

ROOT = Path(__file__).resolve().parents[1]
STANDALONE = ROOT / "deploy" / "standalone"
SCRIPT = STANDALONE / "standalone.sh"


def _compose() -> dict:
    return yaml.safe_load((STANDALONE / "compose.yaml").read_text())


def _bootstrap_secrets(secrets: Path) -> subprocess.CompletedProcess[str]:
    command = (
        f"source {shlex.quote(str(SCRIPT))}; "
        f"SECRETS={shlex.quote(str(secrets))}; "
        'if [[ -f "$SECRETS" ]]; then add_missing_secrets; '
        "else (umask 077; write_secrets); fi"
    )
    return subprocess.run(
        ["bash", "-c", command],
        env={"PATH": os.environ["PATH"], "HOME": str(secrets.parent)},
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def _secret_values(secrets: Path) -> dict[str, str]:
    return dict(
        line.split("=", 1)
        for line in secrets.read_text().splitlines()
        if line and not line.startswith("#")
    )


def test_infer_proxy_is_on_private_network_and_has_no_published_port():
    compose = _compose()
    proxy = compose["services"]["umrs-infer"]

    assert proxy["command"] == ["python", "-m", "umrs.infer_proxy"]
    assert proxy["networks"] == ["standalone-net", "standalone-infer"]
    network = compose["networks"]["standalone-infer"]
    assert network["driver"] == "bridge"
    assert network["internal"] is True
    # The shared control-plane network must retain external/HPC/provider
    # egress; only the gateway-to-proxy network is internal.
    assert compose["networks"]["standalone-net"].get("internal", False) is False
    assert "ports" not in proxy
    assert "expose" not in proxy
    assert proxy.get("network_mode") != "host"


def test_gateway_receives_the_infer_upstream_settings():
    gateway = _compose()["services"]["gateway-nginx"]
    environment = gateway["environment"]

    assert "standalone-net" in gateway["networks"]
    assert "standalone-infer" in gateway["networks"]
    assert environment["UMRS_INFER_HOST"] == "${UMRS_INFER_HOST:-umrs-infer}"
    assert environment["UMRS_INFER_PORT"] == "${UMRS_INFER_PORT:-8443}"


def test_api_advertises_the_infer_proxy_it_runs():
    services = _compose()["services"]
    api_host = services["umrs"]["environment"]["UMRS_INFER_HOST"]
    gateway_host = services["gateway-nginx"]["environment"]["UMRS_INFER_HOST"]

    assert api_host == gateway_host == "${UMRS_INFER_HOST:-umrs-infer}"


def test_base_env_supplies_the_infer_upstream_defaults():
    settings = dict(
        line.split("=", 1)
        for line in (STANDALONE / "env" / "base.env").read_text().splitlines()
        if line.startswith("UMRS_INFER_")
    )

    assert settings["UMRS_INFER_HOST"] == "umrs-infer"
    assert settings["UMRS_INFER_PORT"] == "8443"


def test_infer_proxy_uses_the_standalone_database_and_empty_institutional_default():
    proxy = _compose()["services"]["umrs-infer"]
    environment = proxy["environment"]

    assert environment["UMRS_INFER_HOST"] == "0.0.0.0"
    assert environment["UMRS_INFER_PORT"] == "${UMRS_INFER_PORT:-8443}"
    assert environment["UMRS_SECRET_BROKER_BACKEND"] == "pg"
    assert environment["UMRS_REGISTRY_READ_ONLY"] == "1"
    assert environment["DB_HOST"] == "postgres"
    assert environment["UMRS_JOBS_DB"] == "${POSTGRES_DB:-umrs}"
    assert (
        environment["UMRS_INSTITUTIONAL_PROVIDER_HOSTS"] == "${UMRS_INSTITUTIONAL_PROVIDER_HOSTS-}"
    )


def test_bootstrap_generates_a_matching_persistent_recipient_keypair(tmp_path):
    secrets = tmp_path / ".env.secrets"
    result = _bootstrap_secrets(secrets)
    assert result.returncode == 0, result.stderr
    first = _secret_values(secrets)

    private_bytes = base64.b64decode(first["UMRS_UNSEAL_PRIVKEY_B64"], validate=True)
    public_bytes = base64.b64decode(first["UMRS_SEAL_PUBKEY_B64"], validate=True)
    assert len(private_bytes) == len(public_bytes) == 32
    private_key = x25519.X25519PrivateKey.from_private_bytes(private_bytes)
    derived_public = private_key.public_key().public_bytes(
        serialization.Encoding.Raw,
        serialization.PublicFormat.Raw,
    )
    assert derived_public == public_bytes

    # An existing installation gains the pair once, then retains every secret.
    result = _bootstrap_secrets(secrets)
    assert result.returncode == 0, result.stderr
    assert _secret_values(secrets) == first

    example = (STANDALONE / "env" / "secrets.env.example").read_text()
    assert "UMRS_SEAL_PUBKEY_B64=\n" in example
    assert "UMRS_UNSEAL_PRIVKEY_B64=\n" in example


def test_bootstrap_refuses_an_unpaired_recipient_key(tmp_path):
    secrets = tmp_path / ".env.secrets"
    secrets.write_text("UMRS_SEAL_PUBKEY_B64=only-public-half\n")

    result = _bootstrap_secrets(secrets)

    assert result.returncode != 0
    assert "must be kept together" in result.stderr
    assert "UMRS_UNSEAL_PRIVKEY_B64" not in secrets.read_text()
