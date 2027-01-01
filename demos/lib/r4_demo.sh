#!/usr/bin/env bash

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    echo "source this file from a demo script" >&2
    exit 1
fi

R4_DEMO_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
R4_DEMOS_DIR="$(cd "$R4_DEMO_LIB_DIR/.." && pwd)"
R4_DEMO_STATE_DIR="${R4_DEMO_STATE_DIR:-${R4_DEMOS_DIR}/.state}"
R4_DEMO_ENDPOINT_FILE="${R4_DEMO_STATE_DIR}/endpoint_id"

DEMO_STEP=0
DEMO_AUTO=0
DEMO_PROJECT_ID=""
DEMO_MODEL_NAME=""
DEMO_ENDPOINT_ID=""
DEMO_MCP_SRC=""
DEMO_PROJECT_DATA_SRC=""
DEMO_RAG_INDEX_SRC=""
DEMO_ENDPOINT_ARGS=()
DEMO_FAILURES=()
# How long a demo waits for a run it started (workflow, loop, job, vision task).
DEMO_WAIT_SEC="${R4_DEMO_WAIT_SEC:-1800}"

mkdir -p "$R4_DEMO_STATE_DIR"

demo_die() {
    echo "ERROR: $*" >&2
    exit 1
}

demo_info() {
    echo "[INFO] $*"
}

demo_ok() {
    echo "[OK] $*"
}

demo_note() {
    echo "[NOTE] $*"
}

# Record a failure and go on; the demo then exits 1 at its end.
demo_fail() {
    DEMO_FAILURES+=("$*")
    echo "[FAIL] $*"
}

# Say why a run was not started when that is expected on this venue.
demo_skip() {
    echo "[SKIP] $*"
}

# Runs when a demo exits (set in demo_init).
demo_report_failures() {
    local exit_code=$?
    if [[ ${#DEMO_FAILURES[@]} -gt 0 ]]; then
        echo
        echo "This demo failed:"
        printf '  - %s\n' "${DEMO_FAILURES[@]}"
        [[ $exit_code -ne 0 ]] || exit_code=1
    fi
    exit "$exit_code"
}

demo_header() {
    local title="$1"
    local subtitle="$2"
    echo
    echo "======================================================================"
    echo "$title"
    echo "======================================================================"
    echo "$subtitle"
    echo
}

demo_step() {
    DEMO_STEP=$((DEMO_STEP + 1))
    echo
    echo "[$DEMO_STEP] $1"
    echo
}

demo_cmd() {
    printf '+ '
    printf '%q ' "$@"
    printf '\n'
    "$@"
}

demo_try_cmd() {
    printf '+ '
    printf '%q ' "$@"
    printf '\n'

    if "$@"; then
        return 0
    else
        local exit_code=$?
        demo_note "Command failed with exit code $exit_code. Continuing so the rest of the demo can still show the real r4 flow."
        return 0
    fi
}

# Like demo_try_cmd, but the demo fails at its end when the command fails.
demo_must_cmd() {
    printf '+ '
    printf '%q ' "$@"
    printf '\n'
    local exit_code=0
    "$@" || exit_code=$?
    [[ $exit_code -eq 0 ]] || demo_fail "'$(basename "$1") $(basename "${2:-}") ${3:-}' failed with exit code $exit_code."
}

# Start a run and wait for its end: demo_run_and_wait KIND COMMAND...
# KIND is workflow, loop, job or vision. A refused start, a failed run and a
# run that is not over in time all make the demo fail.
demo_run_and_wait() {
    local kind="$1" output run_id run_ids exit_code=0
    shift
    printf '+ '
    printf '%q ' "$@"
    printf '\n'
    output="$("$@" 2>&1)" || exit_code=$?
    printf '%s\n' "$output"
    if [[ $exit_code -ne 0 ]]; then
        demo_refused "$kind" "$output"
        return 0
    fi
    run_ids="$(demo_run_ids "$kind" "$output")"
    if [[ -z "$run_ids" ]]; then
        demo_fail "The $kind was started, but the answer names no id to follow."
    fi
    for run_id in $run_ids; do
        demo_wait_run "$kind" "$run_id"
    done
}

# A start that the platform refused. A venue without a vision endpoint is
# expected (see 09_vision_inference/README.md); everything else is a failure.
demo_refused() {
    local reason
    reason="$(grep -m1 -iE 'error|failed|refused' <<<"$2" || awk 'NF {line = $0} END {print line}' <<<"$2")"
    if [[ "$1" == "vision" && "$2" == *"No ready vision endpoint"* ]]; then
        demo_skip "This venue has no ready vision endpoint."
    else
        demo_fail "The $1 was not started: $reason"
    fi
}

demo_run_ids() {
    local pattern
    case "$1" in
        workflow) pattern='wf-[0-9a-f]{6,}' ;;
        loop) pattern='loop-[0-9a-f]{6,}' ;;
        job) pattern='job-[0-9a-f]{6,}' ;;
        vision) sed -n 's/^Task submitted: \([^ (]*\)$/\1/p' <<<"$2"; return 0 ;;
    esac
    { grep -oE "$pattern" <<<"$2" || true; } | awk '!seen[$0]++'
}

# The command that shows one run, in DEMO_STATUS_CMD.
demo_status_command() {
    case "$1" in
        workflow) DEMO_STATUS_CMD=(r4 workflow status "$2") ;;
        loop) DEMO_STATUS_CMD=(r4 project loop status "$2") ;;
        job) DEMO_STATUS_CMD=(r4 job describe "$2") ;;
        vision) DEMO_STATUS_CMD=(r4 vision status "$2") ;;
    esac
}

demo_wait_run() {
    local kind="$1" run_id="$2" state deadline=$((SECONDS + DEMO_WAIT_SEC))
    demo_status_command "$kind" "$run_id"
    demo_info "Waiting for $kind $run_id (at most ${DEMO_WAIT_SEC}s)"
    while true; do
        state="$({ "${DEMO_STATUS_CMD[@]}" --json 2>/dev/null || true; } |
            python3 "$R4_DEMO_LIB_DIR/run_state.py" "$kind")"
        [[ "$state" == running* && $SECONDS -lt $deadline ]] || break
        sleep 5
    done
    demo_show_run "$kind" "$run_id" "$state"
    case "$state" in
        ok*) demo_ok "The $kind $run_id ended: ${state#ok }" ;;
        failed*) demo_fail "The $kind $run_id ended ${state#failed }" ;;
        *) demo_fail "The $kind $run_id was not over after ${DEMO_WAIT_SEC}s (last state: ${state#running }). It goes on; see '${DEMO_STATUS_CMD[*]}'. R4_DEMO_WAIT_SEC sets the limit." ;;
    esac
}

# Show the steps of a workflow or the rounds of a loop, and a workflow's errors.
demo_show_run() {
    [[ "$1" == "workflow" || "$1" == "loop" ]] || return 0
    demo_try_cmd "${DEMO_STATUS_CMD[@]}"
    if [[ "$1" == "workflow" && "$3" == failed* ]]; then
        demo_try_cmd r4 workflow errors "$2"
    fi
}

# The Python next to r4: another python3 may not have the r4 package.
demo_r4_python() {
    local python
    python="$(python3 -c 'import os, sys; print(os.path.dirname(os.path.realpath(sys.argv[1])))' \
        "$(command -v r4)")/python3"
    [[ -x "$python" ]] || python="python3"
    printf '%s\n' "$python"
}

demo_pause() {
    if [[ "$DEMO_AUTO" -eq 1 ]]; then
        return 0
    fi
    echo
    read -r -p "Press Enter to continue..." _unused
}

demo_scratch_project() {
    printf '%s-scratch\n' "$DEMO_PROJECT_ID"
}

demo_init() {
    DEMO_STEP=0
    DEMO_AUTO=0
    trap demo_report_failures EXIT
    for arg in "$@"; do
        if [[ "$arg" == "--auto" ]]; then
            DEMO_AUTO=1
        fi
    done

    command -v r4 >/dev/null 2>&1 || demo_die "r4 is not installed or not on PATH."
    command -v python3 >/dev/null 2>&1 || demo_die "python3 is required for demo helpers."

    # Auto-detect the active profile so demos use the JWT-configured profile
    # instead of defaulting to the (possibly unauthenticated) "default" profile.
    if [[ -z "${R4_PROFILE:-}" ]]; then
        local detected
        detected="$(demo_config_value 'Profile')"
        if [[ -n "$detected" && "$detected" != "(not set)" ]]; then
            export R4_PROFILE="$detected"
            demo_note "Auto-detected profile: $detected"
        fi
    fi
}

demo_config_value() {
    local key="$1"
    r4 config show 2>/dev/null | awk -F': ' -v key="$key" '$1 ~ key {print $2; exit}'
}

available_demo_models_json() {
    local output
    if ! output="$(r4 model list --json --limit 100 2>&1)"; then
        return 1
    fi
    printf '%s\n' "$output"
}

model_is_available() {
    local model="$1"
    [[ -n "$model" ]] || return 1

    local models_json
    if ! models_json="$(available_demo_models_json)"; then
        return 1
    fi

    python3 -c '
import json
import sys

target = sys.argv[1]
try:
    models = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)
for item in models:
    if item.get("type") != "llm":
        continue
    if item.get("status") not in (None, "", "available"):
        continue
    if item.get("name") == target:
        sys.exit(0)
sys.exit(1)
' "$model" <<<"$models_json" 2>/dev/null
}

pick_first_available_model() {
    local models_json
    if ! models_json="$(available_demo_models_json)"; then
        return 1
    fi

    python3 -c '
import json
import sys

try:
    models = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)
for item in models:
    if item.get("type") != "llm":
        continue
    if item.get("status") not in (None, "", "available"):
        continue
    name = item.get("name")
    if name:
        print(name)
        break
' <<<"$models_json" 2>/dev/null
}

resolve_demo_project() {
    local project="${R4_DEMO_PROJECT:-}"
    if [[ -z "$project" ]]; then
        project="$(demo_config_value 'Project')"
    fi
    if [[ -z "$project" || "$project" == "(not set)" ]]; then
        project="demo-project"
    fi
    DEMO_PROJECT_ID="$project"
}

resolve_demo_model() {
    local model="${R4_DEMO_MODEL:-}"
    if [[ -z "$model" ]]; then
        model="$(demo_config_value 'Model')"
    fi
    if [[ "$model" == "(not set)" ]]; then
        model=""
    fi
    if [[ -n "$model" ]] && ! model_is_available "$model"; then
        demo_note "Configured model '$model' is not currently available; selecting a registered model instead."
        model=""
    fi
    if [[ -z "$model" ]]; then
        if ! model="$(pick_first_available_model)"; then
            model=""
        fi
    fi
    # Model registry is projected-scoped: a freshly-created demo project has a
    # narrow view, which previously killed every demo at this point. Fallback:
    # consult already-READY inference endpoints from `r4 endpoint list` and use
    # one of their models before giving up.
    if [[ -z "$model" ]]; then
        model="$(pick_first_ready_endpoint_model || true)"
    fi
    [[ -n "$model" ]] || demo_die "Unable to resolve a demo model. Set R4_DEMO_MODEL or start the Gateway/tunnel so 'r4 model list --json' succeeds."
    DEMO_MODEL_NAME="$model"
}

pick_first_ready_endpoint_model() {
    local output
    if ! output="$(r4 endpoint list --json 2>/dev/null)"; then
        return 1
    fi
    python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)
rows = data if isinstance(data, list) else data.get("endpoints") or []
for item in rows:
    if not isinstance(item, dict):
        continue
    if str(item.get("status") or "").lower() != "ready":
        continue
    name = item.get("model") or item.get("model_id")
    if name:
        print(name)
        break
' <<<"$output" 2>/dev/null
}

# True when the venue has a ready LLM endpoint the step router can use (a row
# with status ready/active/running whose model_type is llm or unset). Demos 06
# and 07 run an all-LLM workflow; without one, nightly demo runs failed with
# "routing failed … no matching active endpoint" (2026-10-30).
demo_has_ready_llm_endpoint() {
    local output
    if ! output="$(r4 endpoint list --json 2>/dev/null)"; then
        return 1
    fi
    python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)
rows = data if isinstance(data, list) else data.get("endpoints") or []
usable = {"ready", "active", "running"}
for item in rows:
    if not isinstance(item, dict):
        continue
    status = str(item.get("status") or "").lower()
    kind = str(item.get("model_type") or "llm").lower()
    if status in usable and kind == "llm":
        sys.exit(0)
sys.exit(1)
' <<<"$output" 2>/dev/null
}

ensure_demo_project() {
    resolve_demo_project
    if ! r4 project switch "$DEMO_PROJECT_ID" >/dev/null 2>&1; then
        demo_cmd r4 project create "$DEMO_PROJECT_ID" --name "R4 Demo Project"
    fi
    demo_cmd r4 project switch "$DEMO_PROJECT_ID"
    demo_cmd r4 config context --project "$DEMO_PROJECT_ID"
}

load_demo_endpoint_id() {
    if [[ -f "$R4_DEMO_ENDPOINT_FILE" ]]; then
        tr -d '\n' < "$R4_DEMO_ENDPOINT_FILE"
    fi
}

save_demo_endpoint_id() {
    printf '%s\n' "$1" > "$R4_DEMO_ENDPOINT_FILE"
}

clear_demo_endpoint_id() {
    rm -f "$R4_DEMO_ENDPOINT_FILE"
}

prepare_demo_endpoint_mounts() {
        local mount_root="${R4_DEMO_MOUNT_ROOT:-${R4_DEMO_STATE_DIR}/mounts}"
        DEMO_MCP_SRC="${R4_DEMO_MCP_SRC:-${mount_root}/mcp/demo-tools}"
        DEMO_PROJECT_DATA_SRC="${R4_DEMO_PROJECT_DATA_SRC:-${mount_root}/project-data}"
        DEMO_RAG_INDEX_SRC="${R4_DEMO_RAG_INDEX_SRC:-${mount_root}/rag-index}"

        mkdir -p "$DEMO_MCP_SRC" "$DEMO_PROJECT_DATA_SRC" "$DEMO_RAG_INDEX_SRC"

        cat > "${DEMO_MCP_SRC}/config.json" <<'JSON'
{
    "name": "r4-demo-mounted-tools",
    "version": "0.1.0",
    "capabilities": {
        "tools": ["summarize_mount"],
        "tool_capabilities": {
            "summarize_mount": ["READ_LOCAL_FILE"]
        },
        "egress": {
            "domains": ["api.example.com"],
            "protocols": ["https"]
        }
    },
    "tool_descriptions": {
        "summarize_mount": "Summarize the demo project data mounted into mini-RiVault."
    },
    "tool_schemas": {
        "summarize_mount": {
            "type": "object",
            "properties": {
                "topic": {
                    "type": "string",
                    "description": "Optional topic to emphasize in the summary."
                }
            }
        }
    },
    "entry_point": "python3 run_tool.py",
    "sandbox": {
        "network": "egress_guard",
        "filesystem": "read_only",
        "max_memory_mb": 256,
        "max_runtime_sec": 10
    }
}
JSON

        cat > "${DEMO_MCP_SRC}/run_tool.py" <<'PY'
from __future__ import annotations

import json
import sys

payload = json.load(sys.stdin)
arguments = payload.get("arguments", {}) if isinstance(payload, dict) else {}
topic = arguments.get("topic") or "mini-RiVault mounts"
print(json.dumps({
        "topic": topic,
        "summary": "The demo endpoint mounted MCP tools, project data, and a RAG index into mini-RiVault.",
}))
PY

        cat > "${DEMO_PROJECT_DATA_SRC}/demo-corpus.txt" <<'TEXT'
R4 demo project corpus.

This data directory is mounted read-only at /project inside mini-RiVault so
RAG services and custom MCP tools can inspect project-scoped data without
giving the Gateway or r4 client ownership of retrieval execution.
TEXT

        cat > "${DEMO_RAG_INDEX_SRC}/manifest.json" <<'JSON'
{
    "name": "r4-demo-rag-index",
    "description": "Placeholder pre-built RAG index mounted at /rag-index for the endpoint mount demo.",
    "documents": ["demo-corpus.txt"]
}
JSON
}

build_demo_endpoint_args() {
        DEMO_ENDPOINT_ARGS=()
        if [[ "${R4_DEMO_ENDPOINT_MOUNTS:-1}" = "0" ]]; then
                return 0
        fi

        prepare_demo_endpoint_mounts
        DEMO_ENDPOINT_ARGS+=(
                --tier "${R4_DEMO_ENDPOINT_TIER:-project}"
                --mount-mcp "${DEMO_MCP_SRC}:/mcp-servers/demo-tools"
                --mount-data "${DEMO_PROJECT_DATA_SRC}:/project"
                --mount-rag "${DEMO_RAG_INDEX_SRC}:/rag-index"
        )
        if [[ -n "${R4_DEMO_EGRESS_DOMAINS:-api.example.com}" ]]; then
                DEMO_ENDPOINT_ARGS+=(--egress-domains "${R4_DEMO_EGRESS_DOMAINS:-api.example.com}")
        fi
}

describe_demo_endpoint_mounts() {
        if [[ "${R4_DEMO_ENDPOINT_MOUNTS:-1}" = "0" ]]; then
                demo_note "Endpoint mount demo is disabled with R4_DEMO_ENDPOINT_MOUNTS=0."
                return 0
        fi
        prepare_demo_endpoint_mounts
        demo_info "MCP mount: ${DEMO_MCP_SRC} -> /mcp-servers/demo-tools"
        demo_info "Project data mount: ${DEMO_PROJECT_DATA_SRC} -> /project"
        demo_info "RAG index mount: ${DEMO_RAG_INDEX_SRC} -> /rag-index"
        demo_info "Egress domains: ${R4_DEMO_EGRESS_DOMAINS:-api.example.com}"
}

endpoint_status_is_active() {
    local instance_id="$1"
    [[ -n "$instance_id" ]] || return 1

    local status
    status="$(r4 endpoint status "$instance_id" --json 2>/dev/null | python3 -c '
import json
import sys

try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)
print((payload.get("status") or "").strip().lower())
')" || return 1

    case "$status" in
        failed|stopped|terminated|cancelled|"")
            return 1
            ;;
        *)
            return 0
            ;;
    esac
}

discover_demo_endpoint() {
    local discovered
    discovered="$(r4 endpoint list --json 2>/dev/null | python3 -c '
import json
import sys

try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit(1)

for endpoint in payload.get("endpoints", []):
    status = (endpoint.get("status") or "").strip().lower()
    if status in {"failed", "stopped", "terminated", "cancelled"}:
        continue
    instance_id = endpoint.get("instance_id")
    if instance_id:
        print(instance_id)
        break
')" || return 1

    [[ -n "$discovered" ]] || return 1
    if endpoint_status_is_active "$discovered"; then
        DEMO_ENDPOINT_ID="$discovered"
        save_demo_endpoint_id "$DEMO_ENDPOINT_ID"
        return 0
    fi
    return 1
}

load_active_demo_endpoint() {
    local recorded
    recorded="$(load_demo_endpoint_id || true)"
    if endpoint_status_is_active "$recorded"; then
        DEMO_ENDPOINT_ID="$recorded"
        return 0
    fi
    discover_demo_endpoint
}

ensure_demo_endpoint() {
    if load_active_demo_endpoint; then
        demo_ok "Reusing endpoint $DEMO_ENDPOINT_ID"
        return 0
    fi

    resolve_demo_model
    demo_note "No active endpoint found. Provisioning model '$DEMO_MODEL_NAME'."
    build_demo_endpoint_args
    printf '+ '
    printf '%q ' r4 endpoint up --model "$DEMO_MODEL_NAME" "${DEMO_ENDPOINT_ARGS[@]}" --wait --json
    printf '\n'

    local response
    response="$(r4 endpoint up --model "$DEMO_MODEL_NAME" "${DEMO_ENDPOINT_ARGS[@]}" --wait --json)"
    printf '%s\n' "$response"

    DEMO_ENDPOINT_ID="$(printf '%s' "$response" | python3 -c '
import json
import sys

payload = json.load(sys.stdin)
print(payload.get("instance_id", ""))
')"
    [[ -n "$DEMO_ENDPOINT_ID" ]] || demo_die "Endpoint provisioning returned no instance_id."

    save_demo_endpoint_id "$DEMO_ENDPOINT_ID"
    demo_ok "Provisioned endpoint $DEMO_ENDPOINT_ID"
}

stop_demo_endpoint() {
    if ! load_active_demo_endpoint; then
        demo_note "No active endpoint recorded for the demo suite."
        return 0
    fi

    demo_cmd r4 endpoint down "$DEMO_ENDPOINT_ID"
    clear_demo_endpoint_id
    demo_ok "Stopped endpoint $DEMO_ENDPOINT_ID"
}