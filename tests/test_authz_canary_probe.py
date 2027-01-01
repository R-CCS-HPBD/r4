"""Tests for the authz canary probe runner."""

from __future__ import annotations

import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import pytest

from tools.authz_canary_probe import (
    ENV_IDENTITY,
    ProbeResult,
    _cross_scope_verdict,
    _substitute,
    _verdict,
    load_canaries,
    main,
    run_probes,
    validate_canary_data,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CANARIES = REPO_ROOT / "tools" / "authz_canaries.yaml"


def _probe(**overrides: object) -> dict:
    row: dict[str, object] = {
        "id": "x",
        "path": "/gw/x",
        "expect_denied": True,
    }
    row.update(overrides)
    return row


class TestFileValidation:
    def test_default_canaries_validate(self) -> None:
        data, errors = load_canaries(DEFAULT_CANARIES)
        assert errors == []
        assert data is not None
        assert validate_canary_data(data) == []
        assert len(data["probes"]) >= 10

    def test_missing_fields_fail(self) -> None:
        findings = validate_canary_data({"probes": [{"id": "x"}]})
        assert any(f.code == "probe-fields" for f in findings)

    def test_duplicate_ids_fail(self) -> None:
        findings = validate_canary_data({"probes": [_probe(), _probe(path="/gw/y")]})
        assert any(f.code == "probe-id" for f in findings)

    def test_non_gw_path_still_allowed_but_must_start_slash(self) -> None:
        assert validate_canary_data({"probes": [_probe(path="rel")]})
        assert not validate_canary_data({"probes": [_probe(path="/ok")]})

    def test_only_expect_denied_supported(self) -> None:
        findings = validate_canary_data({"probes": [_probe(expect_denied=False)]})
        assert any(f.code == "probe-expect" for f in findings)

    def test_issue826_and_827_probes_target_live_gateway_families(self) -> None:
        data, errors = load_canaries(DEFAULT_CANARIES)
        assert errors == []
        assert data is not None
        paths = {probe["id"]: probe["path"] for probe in data["probes"]}
        assert {
            "hpc-accounts": "/gw/sites/me/hpc",
            "scope-tokens": "/gw/scopes",
            "infer-workstation-leases": "/gw/infer/leases",
        }.items() <= paths.items()


class TestVerdictLogic:
    def test_deny_statuses_pass(self) -> None:
        assert _verdict(401, b"")[0] == "pass"
        assert _verdict(403, b"")[0] == "pass"

    def test_503_denied_by_unavailability(self) -> None:
        assert _verdict(503, b"")[0] == "pass"

    def test_2xx_with_payload_fails(self) -> None:
        verdict, detail = _verdict(200, b'{"data": 1}')
        assert verdict == "fail"
        assert "leak" in detail

    def test_2xx_empty_body_warns(self) -> None:
        assert _verdict(200, b"")[0] == "warn"

    def test_transport_error_warns(self) -> None:
        assert _verdict(None, b"Connection refused")[0] == "warn"

    def test_unexpected_4xx_warns(self) -> None:
        assert _verdict(404, b"")[0] == "warn"


class TestLiveProbeRunner:
    def test_run_probes_maps_status_to_results(self) -> None:
        probes = [
            _probe(id="a", path="/gw/a"),
            _probe(id="b", path="/gw/b"),
            _probe(id="c", path="/gw/c"),
        ]

        with patch("tools.authz_canary_probe._fire") as fire:
            fire.side_effect = [(401, b""), (200, b'{"x": 1}'), (None, b"timeout")]
            results = run_probes("https://gw.test", probes, timeout=1)

        assert [r.verdict for r in results] == ["pass", "fail", "warn"]
        assert results[1].status == 200

    def test_gateway_url_normalization(self) -> None:
        with patch("tools.authz_canary_probe._fire") as fire:
            fire.return_value = (401, b"")
            run_probes("https://gw.test/", [_probe()], timeout=1)
        assert fire.call_args[0][0] == "https://gw.test/gw/x"


class TestCrossScopeProbes:
    def test_default_file_has_cross_scope_probes(self) -> None:
        data, errors = load_canaries(DEFAULT_CANARIES)
        assert errors == []
        cross = [p for p in data["probes"] if p.get("authenticated")]
        assert len(cross) >= 3

    def test_missing_identity_env_skips_probe(self) -> None:
        probes = [
            {
                "id": "cross",
                "path": "/gw/assets",
                "expect_denied": True,
                "authenticated": True,
                "forbidden_projects": "p2",
            }
        ]
        with patch.dict("os.environ", {}, clear=True):
            results = run_probes("https://gw.test", probes, timeout=1)
        assert results[0].verdict == "skip"

    def test_authenticated_cross_scope_2xx_payload_fails(self) -> None:
        env = dict.fromkeys(ENV_IDENTITY) | {
            "CANARY_IDENTITY_USER": "u",
            "CANARY_IDENTITY_PROJECT": "a",
            "CANARY_IDENTITY_TOKEN": "t",
        }
        probes = [
            {
                "id": "cross",
                "path": "/gw/assets",
                "expect_denied": True,
                "authenticated": True,
                "forbidden_projects": "p2",
            }
        ]
        with (
            patch.dict("os.environ", env, clear=True),
            patch("tools.authz_canary_probe._fire", return_value=(200, b'{"rows":[{}]}')),
        ):
            results = run_probes("https://gw.test", probes, timeout=1)
        assert results[0].verdict == "fail"

    def test_authenticated_cross_scope_denied_passes(self) -> None:
        for status in (401, 403, 404):
            assert _cross_scope_verdict(status, b"", {})[0] == "pass"

    def test_substitute_expands_env(self) -> None:
        with patch.dict("os.environ", {"CANARY_PROJECT_B": "p2"}):
            assert _substitute("/gw/x?id=${CANARY_PROJECT_B}") == "/gw/x?id=p2"


class TestMain:
    def test_offline_default_file_returns_0(self, capsys) -> None:
        assert main([]) == 0
        assert "canaries valid" in capsys.readouterr().out

    def test_bad_file_returns_2(self, tmp_path, capsys) -> None:
        _ = capsys  # fixture named for pytest
        assert main(["--canaries", str(tmp_path / "nope.yaml")]) == 2

    def test_live_fail_returns_1(self, capsys) -> None:
        _ = capsys  # fixture named for pytest
        with patch("tools.authz_canary_probe._fire", return_value=(200, b'{"leak": 1}')):
            assert main(["--gateway", "https://gw.test"]) == 1

    def test_live_all_denied_returns_0(self, capsys) -> None:
        with patch("tools.authz_canary_probe._fire", return_value=(401, b"")):
            assert main(["--gateway", "https://gw.test"]) == 0
        assert "OK:" in capsys.readouterr().out


def test_probe_result_format_stable() -> None:
    r = ProbeResult(id="x", path="/gw/x", status=401, verdict="pass", detail="denied")
    assert "[pass]" in r.format() and "401" in r.format()


MEDIA_KEY = "videos/run 1&2.mp4"
# The body of nginx's own 503 (@error5xx in gateway/nginx/conf.d/server.conf).
MEMBERSHIP_MODE = "503:media.membership_mode_required"


def _run_authz_canary(
    tmp_path: Path,
    *,
    owner_manifest_status: str = "200",
    other_lookup_status: str = "403",
    media: tuple[str, str, str] | None = None,
    media_fixture: str = f"canary-media\n{MEDIA_KEY}\n",
    absent: str = "",
) -> subprocess.CompletedProcess[str]:
    """Run the script with a fake curl. ``media`` is what the playable route
    answers the owner, the other user and an anonymous caller, each as
    ``status`` or ``status:code``; None leaves its fixture out. ``absent``
    names one file to take away."""
    token_dir = tmp_path / "tokens"
    token_dir.mkdir()
    (token_dir / "canary.token").write_text("owner-test-token\n")
    (token_dir / "canary.upload-other.token").write_text("other-test-token\n")
    (token_dir / "canary.upload-manifest").write_text("ul-canary\ncanary-bucket\nroot\n")
    if media is not None:
        (token_dir / "canary.media-fixture").write_text(media_fixture)
    if absent:
        (token_dir / absent).unlink()
    owner_media, other_media, anonymous_media = media or ("404", "404", "404")
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    fake_curl = fake_bin / "curl"
    fake_curl.write_text(
        """#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CURL_LOG"
case "$*" in
  *"/health/backend"*) printf '200' ;;
  *"/gw/media/playable"*)
    case "$*" in
      *"Bearer owner-test-token"*) answer="$MEDIA_OWNER" ;;
      *"Bearer other-test-token"*) answer="$MEDIA_OTHER" ;;
      *"Accept: application/json"*) answer="$MEDIA_ANONYMOUS" ;;
      *) answer=302 ;;
    esac
    printf 'HTTP/1.1 %s\r\n\r\n{"code": "%s"}\n%s' \\
      "${answer%%:*}" "${answer#*:}" "${answer%%:*}" ;;
  *"/gw/uploads/manifests/ul-canary"*)
    case "$*" in
      *"Bearer owner-test-token"*) printf '@OWNER_MANIFEST@' ;;
      *) printf '404' ;;
    esac ;;
  *"/gw/uploads/lookup"*)
    case "$*" in
      *"Bearer owner-test-token"*) printf '200' ;;
      *) printf '@OTHER_LOOKUP@' ;;
    esac ;;
  *"/gw/workflows"*) printf '{"workflows":[]}' ;;
  *) printf '404' ;;
esac
""".replace("@OWNER_MANIFEST@", owner_manifest_status).replace(
            "@OTHER_LOOKUP@", other_lookup_status
        )
    )
    fake_curl.chmod(0o755)

    class _Edge(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
            self.send_response(404)
            self.end_headers()

        def log_message(self, *_args: object) -> None:
            return

    server = HTTPServer(("127.0.0.1", 0), _Edge)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    env = {
        "PATH": f"{fake_bin}:{os.environ['PATH']}",
        "HOME": str(tmp_path),
        "CLUSTERS": "canary",
        "STRICT": "1",
        "TOKEN_DIR": str(token_dir),
        "BASE": f"http://127.0.0.1:{server.server_port}",
        "CANARY_LOG": str(tmp_path / "canary.jsonl"),
        "CURL_LOG": str(tmp_path / "curl.log"),
        "TIMEOUT_S": "2",
        "MEDIA_OWNER": owner_media,
        "MEDIA_OTHER": other_media,
        "MEDIA_ANONYMOUS": anonymous_media,
    }
    try:
        return subprocess.run(
            ["bash", str(REPO_ROOT / "scripts" / "e2e-canary.sh")],
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_upload_canary_checks_owner_allow_and_other_user_deny(tmp_path: Path) -> None:
    result = _run_authz_canary(tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert '"canary":"upload-authz-ok"' in result.stdout
    requests = (tmp_path / "curl.log").read_text()
    assert "/gw/uploads/manifests/ul-canary" in requests
    assert "/gw/uploads/lookup" in requests
    assert requests.count("Bearer other-test-token") == 2


def test_upload_canary_fails_when_another_user_can_lookup(tmp_path: Path) -> None:
    result = _run_authz_canary(tmp_path, other_lookup_status="200")

    assert result.returncode == 1, result.stdout + result.stderr
    assert '"canary":"upload-authz-failed"' in result.stdout
    assert "CANARY GATE FAILED: canary" in result.stdout


def test_upload_canary_fails_when_owner_cannot_read_manifest(tmp_path: Path) -> None:
    result = _run_authz_canary(tmp_path, owner_manifest_status="404")

    assert result.returncode == 1, result.stdout + result.stderr
    assert '"canary":"upload-authz-failed"' in result.stdout
    assert "CANARY GATE FAILED: canary" in result.stdout


def _media_authz(tmp_path: Path) -> dict[str, object]:
    line = (tmp_path / "canary.jsonl").read_text().splitlines()[-1]
    result: dict[str, object] = json.loads(line)["media_authz"]
    return result


def test_media_canary_checks_owner_other_user_and_anonymous(tmp_path: Path) -> None:
    result = _run_authz_canary(tmp_path, media=("200", "404", "401"))

    assert result.returncode == 0, result.stdout + result.stderr
    assert _media_authz(tmp_path) == {
        "canary": "media-authz-ok",
        "owner": 200,
        "other": 404,
        "anonymous": 401,
    }
    assert "media authz not proven" not in result.stdout
    requests = (tmp_path / "curl.log").read_text()
    assert requests.count("/gw/media/playable") == 3
    assert requests.count("--data-urlencode bucket=canary-media") == 3
    assert requests.count(f"--data-urlencode key={MEDIA_KEY}") == 3
    assert MEDIA_KEY not in result.stdout


@pytest.mark.parametrize(
    "media",
    [
        ("200", "200", "401"),  # another user reads the owner's media
        ("200", "403", "401"),  # the refusal tells that the bucket exists
        ("200", "404", "200"),  # anonymous access
        ("404", "404", "401"),  # the owner is locked out, or no edge route
        ("503", "503", "401"),  # an outage is not the membership mode
        (MEMBERSHIP_MODE, "200", "401"),
        (MEMBERSHIP_MODE, MEMBERSHIP_MODE, "200"),
        ("000", "000", "000"),
    ],
)
def test_media_canary_fails_on_any_other_answer(
    tmp_path: Path, media: tuple[str, str, str]
) -> None:
    result = _run_authz_canary(tmp_path, media=media)

    assert result.returncode == 1, result.stdout + result.stderr
    assert _media_authz(tmp_path)["canary"] == "media-authz-failed"
    assert "CANARY GATE FAILED: canary" in result.stdout


def test_media_canary_names_the_token_membership_mode(tmp_path: Path) -> None:
    result = _run_authz_canary(tmp_path, media=(MEMBERSHIP_MODE, MEMBERSHIP_MODE, "401"))

    assert result.returncode == 0, result.stdout + result.stderr
    assert _media_authz(tmp_path)["canary"] == "media-authz-membership-mode-required"
    assert "media authz not proven on canary" in result.stdout


@pytest.mark.parametrize("absent", ["canary.media-fixture", "canary.upload-other.token"])
def test_media_canary_names_what_is_not_provisioned(tmp_path: Path, absent: str) -> None:
    result = _run_authz_canary(tmp_path, media=("200", "404", "401"), absent=absent)

    assert result.returncode == 0, result.stdout + result.stderr
    assert _media_authz(tmp_path) == {"canary": "media-authz-not-provisioned", "missing": absent}
    assert "media authz not proven on canary" in result.stdout
    assert "/gw/media/playable" not in (tmp_path / "curl.log").read_text()


@pytest.mark.parametrize("fixture", ["canary-media\n", "Not A Bucket\nkey.mp4\n"])
def test_media_canary_fails_on_a_bad_fixture(tmp_path: Path, fixture: str) -> None:
    result = _run_authz_canary(tmp_path, media=("200", "404", "401"), media_fixture=fixture)

    assert result.returncode == 1, result.stdout + result.stderr
    assert _media_authz(tmp_path)["detail"] == "invalid media fixture"


def test_media_row_is_checked_by_an_anonymous_probe() -> None:
    from tools.enforcement_matrix_validator import DEFAULT_MATRIX_PATH, load_matrix

    data, _errors = load_canaries(DEFAULT_CANARIES)
    matrix = load_matrix(DEFAULT_MATRIX_PATH).matrix
    assert data is not None and matrix is not None
    rows = {row["path_prefix"]: row for row in matrix["rows"]}
    probes = {probe["id"]: probe for probe in data["probes"]}
    probe = probes[rows["/umrs/media"]["verified_by"]]
    assert probe["path"].startswith("/gw/media/playable?")
    assert not probe.get("authenticated")
