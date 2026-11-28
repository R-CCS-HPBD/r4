#!/usr/bin/env bash
# r4-worker.sh — shim over `r4 worker run` (ADR-120 D-6).
#
# The script was the first worker (2026-11-26). The command replaced it:
# `r4 worker run` runs ONE bounded task as a headless agent turn on a chosen
# model, in its own worktree, and writes a measured report. This file only
# keeps the old call shape working and goes away in ADR-120 slice W3.
#
# Usage:
#   scripts/dev/r4-worker.sh <task-id> <task-file> [--model M] [--source S]
#       [--base REF] [--validate "cmd"] [--timeout SEC] [--sandbox on|off]
#
# What changed against the script it replaces:
#   - the record is <repo>/.r4/workers/<task-id>/ (was .r4-workers/); --out is gone
#   - the worktree is <repo>/.r4/worktrees/w-<task-id> on branch r4/w-<task-id>
#   - --base defaults to your current state (was origin/main); pass --base origin/main
#   - the worker's session is in your session list (set R4_COMPANION_DB to keep it apart)
#   - exit codes: 0 done, 1 turn failed, 2 not started, 3 validation failed, 124 timeout
#
# Read the result with `r4 worker report <task-id> --json`. Manual:
# docs/user-manual/13-cli-reference.md, "Workers".
set -u
[ $# -ge 2 ] || { sed -n 2,21p "$0" >&2; exit 2; }
R4="${R4_BIN:-}"
if [ -z "$R4" ]; then
  REPO="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO=""
  R4="$REPO/.venv/bin/r4"
  [ -x "$R4" ] || R4="$(command -v r4)" || { echo "r4 not found (set R4_BIN)" >&2; exit 2; }
fi
exec "$R4" worker run --id "$1" --task-file "$2" "${@:3}"
