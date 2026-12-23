#!/usr/bin/env bash
# Release plan P0-2 (2026-09-24): the parent's umrs pin must be reachable on
# the CANONICAL remote (UMRS-org/umrs@main, ADR-117 U6) — CI fetches it
# from there. A fork-only push turned every CI run red on 2026-09-24.
#
# 2026-12-18 (maintainer, ADR-128 D-7): the parent links to UMRS `devel`; a
# pin on `devel` or on `main` is accepted. UMRS CI runs on pushes to both, so
# either carries the ci-success that CI's lineage job asks for.
#
# Usage: scripts/check-umrs-lineage.sh [<parent-rev>]   (default: HEAD)
# Exit 0 when the pin is on upstream/devel or upstream/main; 1 with the fix
# otherwise.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
rev="${1:-HEAD}"
pin="$(git -C "$root" rev-parse "${rev}:umrs")"
# The umrs repo's own git, never the parent's: git exports GIT_DIR to hooks
# run from a linked worktree, and `git -C umrs` would then read the parent's
# remotes ("no 'upstream' remote", 2026-10-04).
umrs_git() { env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_COMMON_DIR git -C "$root/umrs" "$@"; }
if ! umrs_git remote get-url upstream >/dev/null 2>&1; then
  echo "lineage: umrs has no 'upstream' remote; add it with: git -C umrs remote add upstream https://github.com/UMRS-org/umrs.git" >&2
  exit 1
fi
for branch in devel main; do
  umrs_git fetch -q upstream "+refs/heads/${branch}:refs/remotes/upstream/${branch}" 2>/dev/null || continue
  if umrs_git merge-base --is-ancestor "$pin" "upstream/${branch}" 2>/dev/null; then
    echo "lineage: umrs pin ${pin:0:8} is on UMRS-org ${branch}"
    exit 0
  fi
done
cat >&2 <<MSG
lineage: umrs pin ${pin:0:8} is on neither UMRS-org/umrs devel nor main — CI cannot use it.
  fix: land ${pin} on UMRS-org/umrs devel through its PR, then repin the parent
MSG
exit 1
