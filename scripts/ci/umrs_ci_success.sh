#!/usr/bin/env bash
# The umrs pin must carry a green `ci-success` check on UMRS-org/umrs
# (U4, ADR-117 §7.3): UMRS-org's own CI is the umrs verdict r4 reads.
#
# Usage: scripts/ci/umrs_ci_success.sh <sha> [max_wait_seconds]
# Env:   GH_TOKEN (any token; UMRS-org/umrs is public), POLL_SECONDS (30)
#
# Waits while the check is queued or running (UMRS-org's run may still be
# going when an r4 PR is pushed), then exits 0 on success and 1 otherwise,
# naming the state and the fix.
set -euo pipefail
sha="${1:?usage: umrs_ci_success.sh <sha> [max_wait_seconds]}"
max_wait="${2:-1200}"
poll="${POLL_SECONDS:-30}"
api="repos/UMRS-org/umrs/commits/${sha}/check-runs?check_name=ci-success"

state() {  # prints "<status> <conclusion>" of the newest ci-success run, or "none -"
  if command -v gh >/dev/null 2>&1; then
    gh api "$api" --jq '.check_runs | sort_by(.started_at) | last
      | if . == null then "none -" else "\(.status) \(.conclusion // "-")" end'
    return
  fi
  # no gh on the runner: the same query over curl
  curl -fsS -H "Authorization: Bearer ${GH_TOKEN:-}" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/${api}" | python3 -c '
import json, sys
runs = sorted(json.load(sys.stdin).get("check_runs", []), key=lambda r: r.get("started_at") or "")
last = runs[-1] if runs else None
print("none -" if last is None else "%s %s" % (last["status"], last.get("conclusion") or "-"))'
}

waited=0
while :; do
  read -r status conclusion < <(state)
  if [ "$status" = completed ] || [ "$waited" -ge "$max_wait" ]; then
    break
  fi
  echo "ci-success on ${sha:0:10}: ${status}; waiting (${waited}/${max_wait} s)"
  sleep "$poll"
  waited=$((waited + poll))
done

if [ "$status" = completed ] && [ "$conclusion" = success ]; then
  echo "umrs pin ${sha} has a green ci-success on UMRS-org/umrs"
  exit 0
fi
echo "::error title=umrs pin without a green ci-success::UMRS-org/umrs ci-success on ${sha} is ${status}/${conclusion}. Pin a umrs commit whose UMRS-org CI passed (https://github.com/UMRS-org/umrs/commit/${sha}/checks), or re-run that CI."
exit 1
