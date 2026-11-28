# shellcheck shell=bash
# `./r4-local check --tutorial` (2026-11-23): is this machine ready for the
# R4 + UMRS tutorial (docs/tutorial/, Parts 1 and 2)? One PASS/WARN/FAIL
# table that an attendee can send as it is (prework steps 4-5).
#
# READ-ONLY: it never installs, pulls, writes a config or starts a service.
# The eikonal tests run with no bytecode and no pytest cache, so they leave
# the checkout as it was. WARN never fails the check (the ISC Bulletin has a
# synthetic fallback, numba has a NumPy one); any FAIL makes it exit 1.
#
# Every check prints one line, "STATUS<TAB>NAME<TAB>DETAIL", so a test can
# call one check with stubs and read its verdict.
#
# Needs: lib/common.sh, lib/host.sh (free_disk_gb), lib/model.sh
# (model_size_gb, context_holds, native_context_fix), lib/client.sh
# (REPO_ROOT, r4_bin, SOURCE_NAME), and from standalone.sh: cfg_get,
# model_host, native_context, cmd_doctor, compose, detect_engine, load_env,
# profile_args.

# The console needs this bun (Makefile BUN_MIN; a test pins the two).
TUTORIAL_BUN_MIN="1.3.14"
# What `/context` shows on the stand-alone stack (env/base.env
# OLLAMA_CONTEXT_LENGTH); the labs and the facilitator guide expect it.
TUTORIAL_CONTEXT=32768
# Room for the labs' outputs beside the model weights.
TUTORIAL_DISK_HEADROOM_GB=5
# The FDSN event service fetch_isc_picks.py calls (not the home page): -f
# makes an HTTP error page count as unreachable (tutorial dry run 2026-11-23).
TUTORIAL_ISC_URL="https://www.isc.ac.uk/fdsnws/event/1/"
# Python packages the labs import in the client venv; numba is optional.
TUTORIAL_PY_REQUIRED="numpy matplotlib pandas pytest"
TUTORIAL_PY_OPTIONAL="numba"
TUTORIAL_PY_FIX="uv pip install --python .venv/bin/python matplotlib pandas numba"
# Files the hands-on labs open: the eikonal task, the knowledge pack, the
# skills (built-in analysis, the prepared residual-report), the instruction
# files Lab 1.4 D extends, the Hatch MCP recipe (Lab 1.4 E) and the Part 2
# workflow bundle.
TUTORIAL_LAB_FILES="docs/tutorial/tasks/eikonal/test_eikonal.py
docs/tutorial/tasks/eikonal/fetch_isc_picks.py
docs/tutorial/data/knowledge-pack/en
docs/tutorial/data/skills/residual-report/SKILL.md
r4/src/r4/companion/builtin/analysis/SKILL.md
R4.md
AGENTS.md
CLAUDE.md
mcp-servers/hatch-registry/registry.json
mcp-servers/hatch-registry/packages/platform-tools/hatch.json
docs/tutorial/workflows/seismic-wf/workflow.json"

tc_line() { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }

# The client venv's interpreter (next to r4_bin, so R4_BIN moves both).
tc_python() { printf '%s/python' "$(dirname "$(r4_bin)")"; }

# 0 when version A >= version B (dotted numbers; bash 3.2, no sort -V).
version_at_least() {
  local a b i x y
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    x="${a[i]:-0}"; y="${b[i]:-0}"
    x="${x%%[!0-9]*}"; y="${y%%[!0-9]*}"
    (( ${x:-0} > ${y:-0} )) && return 0
    (( ${x:-0} < ${y:-0} )) && return 1
  done
  return 0
}

# "reranker on (<dir>)" or "reranker off": the doctor passes either way, so
# the row must not claim a reranker answered (tutorial dry run 2026-11-23).
tc_reranker_state() {
  local model; model="$(cfg_get UMRS_RAG_RERANKER_MODEL)"
  if [[ -n "$model" ]]; then printf 'reranker on (%s)' "$(basename "$model")"; else printf 'reranker off'; fi
}

tc_doctor() {
  if ( cmd_doctor ) >/dev/null 2>&1; then
    tc_line PASS "stack doctor" "gateway and umrs answer; $(tc_reranker_state)"
  else
    tc_line FAIL "stack doctor" "run ./r4-local doctor to see which probe fails"
  fi
}

# What `r4 console` would run (plan_console_launch): PASS on the release
# binary, or on this checkout's source when checkout_blocker() has nothing
# against it. console_available() is not enough: it is true without
# node_modules or with an old bun, and `r4 console` then fails to start.
TC_CONSOLE_PY='import sys
from r4._cli.console import checkout_blocker, plan_console_launch
kind, path, _ = plan_console_launch()
if kind == "binary":
    print("release binary %s" % path); sys.exit(0)
if path is None:
    print("no Console v3 source found"); sys.exit(1)
why = checkout_blocker(path)
print(why or "bun + this checkout"); sys.exit(1 if why else 0)'

# The fix for a checkout_blocker() text.
tc_console_fix() {
  case "$1" in
    *node_modules*) printf 'make tui-deps' ;;
    *older*) printf 'bun upgrade, then make tui-deps' ;;
    *) printf 'install bun >= %s then: make tui-deps   (or: r4 tui install)' "$TUTORIAL_BUN_MIN" ;;
  esac
}

tc_console() {
  local py out; py="$(tc_python)"
  if [[ ! -x "$py" ]]; then
    tc_line FAIL "console (TUI)" "no client at ${py}: ./r4-local up installs it"; return 0
  fi
  if out="$("$py" -c "$TC_CONSOLE_PY" 2>/dev/null)"; then
    tc_line PASS "console (TUI)" "${out:-ready}"
  else
    out="${out:-the console check did not run}"
    tc_line FAIL "console (TUI)" "${out}: $(tc_console_fix "$out")"
  fi
}

tc_find_bun() {
  command -v bun 2>/dev/null && return 0
  [[ -x "${HOME}/.bun/bin/bun" ]] && printf '%s' "${HOME}/.bun/bin/bun"
  return 0
}

tc_bun() {
  local bun ver
  bun="$(tc_find_bun)"
  if [[ -z "$bun" ]]; then
    tc_line WARN "bun" "not found; the console needs bun >= ${TUTORIAL_BUN_MIN} or the release binary (r4 tui install)"; return 0
  fi
  ver="$("$bun" --version 2>/dev/null | head -1)"
  if version_at_least "${ver:-0}" "$TUTORIAL_BUN_MIN"; then
    tc_line PASS "bun" "${ver} (>= ${TUTORIAL_BUN_MIN})"
  else
    tc_line FAIL "bun" "${ver:-unknown} < ${TUTORIAL_BUN_MIN}: bun upgrade, then make tui-deps"
  fi
}

# The modules of "$@" that do not import in the client venv, space-separated.
tc_missing_modules() {
  # shellcheck disable=SC2016  # Python source, not shell
  "$(tc_python)" -c 'import importlib, sys
bad = []
for name in sys.argv[1:]:
    try:
        importlib.import_module(name)
    except Exception:
        bad.append(name)
print(" ".join(bad))' "$@" 2>/dev/null || printf '%s' "$*"
}

tc_python_packages() {
  local missing optional
  # shellcheck disable=SC2086  # word lists on purpose
  missing="$(tc_missing_modules $TUTORIAL_PY_REQUIRED)"
  # shellcheck disable=SC2086
  optional="$(tc_missing_modules $TUTORIAL_PY_OPTIONAL)"
  if [[ -n "$missing" ]]; then
    tc_line FAIL "lab Python packages" "missing ${missing}${optional:+ (and optional ${optional})}: ${TUTORIAL_PY_FIX}"
  elif [[ -n "$optional" ]]; then
    tc_line WARN "lab Python packages" "no ${optional} (optional, Lab 1.3 has a NumPy way): ${TUTORIAL_PY_FIX}"
  else
    tc_line PASS "lab Python packages" "${TUTORIAL_PY_REQUIRED} ${TUTORIAL_PY_OPTIONAL}"
  fi
}

# The eikonal acceptance tests with the slow reference solver, as Lab 1.3
# runs them; no __pycache__ and no .pytest_cache are written. A failure
# names its cause: the lab packages when numpy/pytest do not import (the
# usual one: prework step 5 skipped), else pytest's first error line.
TUTORIAL_EIKONAL_MODULES="numpy pytest"
TUTORIAL_EIKONAL_RERUN="cd docs/tutorial/tasks/eikonal && ../../../../.venv/bin/python -m pytest test_eikonal.py"
tc_eikonal() {
  local dir="${REPO_ROOT}/docs/tutorial/tasks/eikonal" py out
  py="$(tc_python)"
  if out="$(cd "$dir" && env -u EIKONAL_IMPL PYTHONDONTWRITEBYTECODE=1 \
      "$py" -m pytest -q -p no:cacheprovider test_eikonal.py 2>&1)"; then
    tc_line PASS "eikonal tests" "$(printf '%s\n' "$out" | tail -1 | tr -d '=' | sed 's/^ *//;s/ *$//')"
  else
    tc_line FAIL "eikonal tests" "$(tc_eikonal_cause "$out")"
  fi
}

# The FAIL detail of tc_eikonal for the pytest output "$1".
tc_eikonal_cause() {
  local missing error
  # shellcheck disable=SC2086  # word list on purpose
  missing="$(tc_missing_modules $TUTORIAL_EIKONAL_MODULES)"
  if [[ -n "$missing" ]]; then
    printf 'needs the lab packages (%s missing): %s' "$missing" "$TUTORIAL_PY_FIX"; return 0
  fi
  error="$(printf '%s\n' "$1" | sed -n 's/^E  *//p' | head -1)"
  printf '%s%s' "${error:+${error}: }" "$TUTORIAL_EIKONAL_RERUN"
}

tc_isc() {
  if curl -sfI -m 10 -o /dev/null "$TUTORIAL_ISC_URL" 2>/dev/null; then
    tc_line PASS "ISC Bulletin reachable" "$TUTORIAL_ISC_URL"
  else
    tc_line WARN "ISC Bulletin reachable" "no answer from ${TUTORIAL_ISC_URL}; Lab 1.1 then uses the synthetic event"
  fi
}

# Room for the labs and for the model Lab 1.1 pulls (TUTORIAL_LAB_MODEL,
# docs/tutorial/en/01-part1-labs.md) unless it already is the chat model:
# FAIL under the headroom, WARN under that model's size plus it.
TUTORIAL_LAB_MODEL="llama3.2:3b"
tc_disk() {
  local free size=0 need
  free="$(free_disk_gb "$REPO_ROOT")"
  [[ "$(cfg_get STANDALONE_CHAT_MODEL)" == "$TUTORIAL_LAB_MODEL" ]] \
    || size="$(model_size_gb "$TUTORIAL_LAB_MODEL")"
  need=$(( ${size:-5} + TUTORIAL_DISK_HEADROOM_GB ))
  if (( free < TUTORIAL_DISK_HEADROOM_GB )); then
    tc_line FAIL "free disk" "${free} GB < ${TUTORIAL_DISK_HEADROOM_GB} GB for the labs' outputs"
  elif (( free < need )); then
    tc_line WARN "free disk" "${free} GB: Lab 1.1 pulls ${TUTORIAL_LAB_MODEL} (~${size} GB), which would not fit with ${TUTORIAL_DISK_HEADROOM_GB} GB to spare"
  else
    tc_line PASS "free disk" "${free} GB (>= ${need} GB: ${TUTORIAL_LAB_MODEL} ~${size} GB + ${TUTORIAL_DISK_HEADROOM_GB} GB)"
  fi
}

# The window the model is served with, as /context will show it. Needs
# load_env (compose) for the container ollama.
tc_context() {
  local want served
  want="$(cfg_get OLLAMA_CONTEXT_LENGTH)"; want="${want:-$TUTORIAL_CONTEXT}"
  if [[ "$want" != "$TUTORIAL_CONTEXT" ]]; then
    tc_line WARN "served context window" "OLLAMA_CONTEXT_LENGTH=${want}; the labs expect /context to show ${TUTORIAL_CONTEXT}"; return 0
  fi
  served="$(tc_served_context)"
  if context_holds "$served" "$TUTORIAL_CONTEXT"; then
    tc_line PASS "served context window" "${served} tokens (/context shows ${TUTORIAL_CONTEXT})"
  else
    tc_line FAIL "served context window" "$(tc_context_failure "$served")"
  fi
}

# The FAIL detail. Nothing served from the container host means the models
# container does not answer (a stopped stack), not an old setting.
tc_context_failure() {
  if [[ -z "$1" && "$(model_host)" != native ]]; then
    printf 'the models container is not running: ./r4-local up'; return 0
  fi
  printf '%s < %s: %s' "${1:-unknown}" "$TUTORIAL_CONTEXT" "$(tc_context_fix)"
}

# The window actually served: `ollama ps` in the models container (its
# CONTEXT column for the chat model, what R4 budgets from), else the
# container's OLLAMA_CONTEXT_LENGTH while the model is not loaded (a
# Modelfile num_ctx overrides that setting; tutorial dry run 2026-11-23).
tc_served_context() {
  local model served
  model="$(cfg_get STANDALONE_CHAT_MODEL)"
  if [[ "$(model_host)" == native ]]; then
    native_context "$model"; return 0
  fi
  served="$(compose exec -T models ollama ps 2>/dev/null | tc_ps_context "$model")"
  if [[ -n "$served" ]]; then printf '%s\n' "$served"; return 0; fi
  compose exec -T models printenv OLLAMA_CONTEXT_LENGTH 2>/dev/null || true
}

# The CONTEXT column of `ollama ps` (stdin) for model "$1" (the first row
# when "$1" is empty); empty without such a column or row. Columns are
# separated by two or more spaces ("100% CPU" holds one).
tc_ps_context() {
  awk -F '  +' -v want="$1" '
    NR == 1 { for (i = 1; i <= NF; i++) if ($i == "CONTEXT") col = i; next }
    col && (want == "" || $1 == want) && $col ~ /^[0-9]+$/ { print $col; exit }'
}

tc_context_fix() {
  if [[ "$(model_host)" == native ]]; then
    native_context_fix "$(uname -s)" "$TUTORIAL_CONTEXT" | head -1
  else
    printf './r4-local up (the models container runs with an old setting)'
  fi
}

tc_lab_files() {
  local rel missing=""
  while IFS= read -r rel; do
    [[ -e "${REPO_ROOT}/${rel}" ]] || missing="${missing}${missing:+ }${rel}"
  done <<<"$TUTORIAL_LAB_FILES"
  if [[ -n "$missing" ]]; then
    tc_line FAIL "lab files" "missing ${missing}: git pull && git submodule update --init umrs"
  else
    tc_line PASS "lab files" "eikonal task, knowledge pack, skills, R4.md/AGENTS.md/CLAUDE.md, Hatch recipe, seismic-wf"
  fi
}

# Each check in its own subshell: a die inside one (no engine, no stack)
# becomes that row's FAIL instead of ending the table.
tc_run() {
  local name="$1"; shift
  ( "$@" ) 2>/dev/null || tc_line FAIL "$name" "the check stopped (see ./r4-local doctor)"
}

tc_stack_context() { detect_engine; load_env >/dev/null 2>&1; profile_args; tc_context; }

tc_all_rows() {
  tc_run "stack doctor" tc_doctor
  tc_run "console (TUI)" tc_console
  tc_run "bun" tc_bun
  tc_run "lab Python packages" tc_python_packages
  tc_run "eikonal tests" tc_eikonal
  tc_run "ISC Bulletin reachable" tc_isc
  tc_run "free disk" tc_disk
  tc_run "served context window" tc_stack_context
  tc_run "lab files" tc_lab_files
}

# Rows on stdin; prints the table, returns 1 when any row is FAIL.
tc_render() {
  local status name detail fails=0
  printf '%-5s  %-24s %s\n' STATUS CHECK DETAIL
  while IFS=$'\t' read -r status name detail; do
    printf '%-5s  %-24s %s\n' "$status" "$name" "$detail"
    [[ "$status" == FAIL ]] && fails=$((fails + 1))
  done
  if (( fails )); then
    printf '\n%s check(s) FAIL. Send this table to the tutorial support channel.\n' "$fails"
    return 1
  fi
  printf '\nReady for the tutorial (WARN rows are optional).\n'
}

cmd_check() {
  [[ "${1:-}" == --tutorial ]] || die "usage: standalone.sh check --tutorial   (./r4-local check --tutorial)"
  tc_all_rows | tc_render
}
