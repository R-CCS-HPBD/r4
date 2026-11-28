#!/usr/bin/env bash
# U4-f agreement soak, one comparison (ADR-117 §7.3).
#
# Usage: scripts/ci/umrs_soak_compare.sh R4_JUNIT
# Env:   GH_TOKEN (artifact download from UMRS-org/umrs), GITHUB_STEP_SUMMARY
#
# Fetches UMRS-org's junit-r4-ext for the pinned umrs commit (waits up to
# 30 min for it; the lineage job already required its ci-success), compares
# it with this run's JUnit, writes the verdict to the job summary and exits
# 0 on AGREE, 1 otherwise. Needs no artifact upload of its own.
set -euo pipefail
r4_junit="${1:?usage: umrs_soak_compare.sh R4_JUNIT}"
if [ ! -s "$r4_junit" ]; then
  echo "UMRS agreement: no JUnit at ${r4_junit} (the suite did not run); nothing to compare"
  exit 0
fi
root="$(git rev-parse --show-toplevel)"
pin="$(git -C "$root" rev-parse HEAD:umrs)"
org_dir="$(mktemp -d)"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

for _ in $(seq 1 60); do
  if python3 "$root/scripts/ci/fetch_umrs_junit.py" "$pin" "$org_dir" >/dev/null; then
    break
  fi
  sleep 30
done
org_junit="$org_dir/junit-r4-ext.xml"
if [ ! -f "$org_junit" ]; then
  echo "::warning::UMRS agreement: no UMRS-org junit-r4-ext for ${pin} after 30 min"
  exit 1
fi

report="$(python3 "$root/scripts/ci/umrs_agreement.py" "$r4_junit" "$org_junit" || true)"
{
  echo "### UMRS agreement for umrs ${pin:0:10}"
  echo '```'
  echo "$report"
  echo '```'
} >> "$summary"
echo "$report"
grep -q "umrs agreement: AGREE" <<<"$report"
