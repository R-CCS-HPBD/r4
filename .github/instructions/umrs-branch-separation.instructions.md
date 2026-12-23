---
description: Canonical UMRS main branch and submodule discipline after ADR-117
applyTo: '**'
---

# UMRS branch policy: one canonical `main`

Updated 2026-11-27 after ADR-117 U5/U6. This replaces the former
`main`/`ai4s-platform` separation. The old `ai4s-platform` branch is archived
at `bd53fb08`; it is not a development or deployment input.

## Current contract

*2026-12-18 (maintainer, [ADR-128](../../docs/adr/128-umrs-client-and-r4-separation.md) D-7): UMRS work lands on `UMRS-org/umrs` `devel`, and the parent links to `devel` commits until the maintainer asks for the merge of `devel` into `main`. Where this file says `main` for landing or pinning, read `devel`; a pin on `main` still passes the lineage check.*

*2026-12-18, later ([ADR-126](../../docs/adr/126-unattended-development-line.md) D-26): the autodev line merges every ready `devel` pull request of a trusted author once its checks pass. Open a UMRS pull request **as a draft and keep it one while it is reviewed**; marking it ready means "land it when green". A reviewer's change request or the `needs-maintainer` label holds a ready one; a change under `.github/` or of a CI gate input needs the `autodev:land` label; nothing lands into `main` this way.*


- `UMRS-org/umrs` `main` is the single UMRS development head.
- `.gitmodules` names `git@github.com:UMRS-org/umrs.git`, branch `devel` (2026-12-18).
- Work happens on a short-lived feature branch in `umrs/`, passes the UMRS
  gates and lands through a PR to `UMRS-org/umrs` `main`.
- The superproject's submodule pointer is the only deploy pin. After the UMRS
  PR merges, update the parent pointer to the merged `main` commit and run
  `bash scripts/ci-lint-local.sh --umrs-changed` (new UMRS files first need
  `git -C umrs add -N <paths>`).
- Use `git submodule update --init --recursive` to materialize the pin. Do not
  substitute a branch head for the recorded commit.
- The converge and login-node code sync fetch canonical `UMRS-org/umrs` `main`
  directly. The old fork mirror and retired integration branch are not needed.
- Contributors without UMRS-org push rights fork UMRS, push their feature
  branch there and open a PR to canonical `main`; no fork mirror is required
  for ordinary development or deployment.

## Mandatory rules

### 1. Never shadow module-level constants

Forbidden:

```python
DEFAULT_FOO = "bar"
DEFAULT_FOO = None
```

Use separate names for independent settings, or one explicit conditional
override in one place.

### 2. Validate configuration resolution after merges

When a merge touches `umrs/src/umrs/shared/config.py` or
`umrs/src/umrs/shared/connection_profiles.py`, run:

```bash
cd umrs
PYTHONPATH=src python3 -c "
from umrs.shared.config import get_current_connection_profile_file
assert get_current_connection_profile_file() == 'current_connection_profile'
print('Config resolution OK')
"
PYTHONPATH=src python3 -m pytest tests/test_connection_profiles.py tests/test_config_resolution.py -v
```

Then run the changed-files gate from the superproject root:

```bash
bash scripts/ci-lint-local.sh --umrs-changed
```

The regression coverage is `umrs/tests/test_config_resolution.py`
(`TestConfigResolution` plus `TestModelStagingRoot`). Extend that file rather
than adding a second configuration-resolution suite.

### 3. Pointer and prose order

Commit and land the UMRS change first. The parent pointer lands next, with or
before the plan, ADR rollout note, gap row and ledger entry it makes true.
Parent `main` may only pin a commit on canonical UMRS `main`. (2026-12-06:
the parent pre-push lineage hook enforces the stronger form for every pushed
parent branch too — an unmerged UMRS PR-head pin is refused with "land … on
UMRS-org/umrs main through its PR, then repin the parent". Do not bypass it;
push the parent only after the canonical UMRS merge and repin.)

### 4. Deployment validation

After an authorized Ansible converge, validate configuration resolution from
the deployed UMRS checkout without editing it:

```bash
cd umrs
PYTHONPATH=src python3 -c "
from umrs.shared.config import get_current_connection_profile_file
assert get_current_connection_profile_file() == 'current_connection_profile'
print('Config OK')
"
umrs profile use <profile-name>
umrs info
```

A profile switch must not raise `IsADirectoryError`. `umrs info` should name
the selected profile and its gateway URL; an umrs-front profile reports direct
mode, not a client-side SSH tunnel.

## Related documentation

- [ADR-010 — original UMRS submodule branch policy, amended by ADR-117](../../docs/adr/010-umrs-submodule-branch-policy.md)
- [ADR-117 — one UMRS branch](../../docs/adr/117-umrs-one-branch-protocol-extension-own-cicd.md)
- [developer.md §2](../../docs/onboarding/developer.md)
- deployment operations
- [CI harness rule](ci-harness.instructions.md)
- [mutation safety rules](mutation-safety.instructions.md)
