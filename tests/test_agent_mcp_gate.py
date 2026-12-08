"""The parent gate uses native UMRS CI, never a second agent distribution."""

from pathlib import Path

import yaml

ROOT = Path(__file__).parents[1]
GATE = ROOT / "scripts" / "ci-lint-local.sh"
UMRS_CI = ROOT / "umrs" / ".github" / "workflows" / "ci.yml"


def test_parent_gate_has_no_standalone_agent_distribution_or_mcp_runtime_lane():
    text = GATE.read_text(encoding="utf-8")
    for stale in (
        "umrs/agent-client",
        "HAS_AGENT_CLIENT",
        "UMRS_AGENT_CLIENT_VENV",
        "uv run --locked --project umrs/agent-client",
    ):
        assert stale not in text
    assert "Native agent MCP tests and skill validation" in text


def test_discovery_still_reads_submodule_changes_and_untracked_sources():
    text = GATE.read_text(encoding="utf-8")
    assert "git -C umrs ls-files --others --exclude-standard" in text
    assert '[[ "$f" =~ ^umrs/ ]] && HAS_UMRS=1' in text
    assert text.index("git -C umrs ls-files --others") < text.index("TOTAL_CHANGED=")


def test_explicit_submodule_pointer_is_not_filtered_out_as_a_non_file():
    text = GATE.read_text(encoding="utf-8")
    categorize = text.split("categorize_file() {", 1)[1].split("}", 1)[0]
    assert '[ -e "$f" ] || return 0' in categorize
    assert '[[ "$f" =~ ^umrs/ ]] && HAS_UMRS=1' in text


def test_explicit_submodule_pointer_enables_umrs_tests_outside_python_scan():
    text = GATE.read_text(encoding="utf-8")
    detection = text.split("HAS_R4=0; HAS_GW=0; HAS_MCP=0; HAS_UMRS=0", 1)[1]
    detection = detection.split("# Native agent MCP tests", 1)[0]
    assert 'for f in ${CHANGED_ALL[@]+"${CHANGED_ALL[@]}"}; do' in detection
    assert '[[ "$f" =~ ^umrs(/|$) ]] && HAS_UMRS=1' in detection


def test_native_umrs_ci_validates_every_curated_skill_and_required_lane():
    workflow = yaml.safe_load(UMRS_CI.read_text(encoding="utf-8"))
    job = workflow["jobs"]["agent-mcp"]
    commands = "\n".join(step.get("run", "") for step in job["steps"])
    assert "for skill in platform workflows knowledge compute" in commands
    assert "agentskills" in commands
    assert "agent-mcp" in workflow["jobs"]["ci-success"]["needs"]


def test_opt_in_local_skill_validation_uses_the_reference_cli():
    text = GATE.read_text(encoding="utf-8")
    assert 'if [ "${UMRS_AGENT_NATIVE_SKILLS:-0}" = 1 ]; then' in text
    assert 'agentskills validate "umrs/src/umrs/agent_mcp/skills/$skill"' in text
