# ADR-091: Local podman step lane for uploaded step code

**Status:** Accepted (2026-11-24, maintainer delegation "I accept all" with the dual-mode frame; decisions DEC-091, DEC-064-WD and DEC-064-VENUE of decisions-2026-11-24.md §2.3, written by the agent; number reserved by the stand-alone plan WS-09)
**Date:** 2026-11-24
**Relates to:**
- [ADR-074](074-uploaded-step-code-runs-sandboxed.md) (uploaded step code never runs in the UMRS trust domain): this ADR adds a third admitted lane under the same contract.
- [ADR-090](090-standalone-single-host-deployment.md) (stand-alone, Accepted 2026-11-24): profile P1 opts in.
- [ADR-075](075-one-work-engine-venue-is-user-choice.md): the venue addendum the stand-alone plan asked for is folded in here (D-6).
- [ADR-110](110-self-service-step-images.md) (step images), [ADR-112](112-user-hpc-accounts-gated-delegation.md) (gated delegation, the other uploaded-code path).
- Plan: stand-alone deployment plan WS-09, modified by decisions-2026-11-24 §3 item 4 (a new executor, not "admit `PodmanExecutor`").
- Gap row D-64; the workflow-upload policy (users upload their own workflows and run them on compute they are entitled to; the server never runs their code).

## Context

Verified on 2026-11-24 against the UMRS pin `a4ca841a`.

- **Uploaded code has two admitted lanes, both HPC.** `step_trust.uploaded_code_lane` (`umrs/src/umrs/server/step_trust.py:118`) returns an HPC lane (`HPC_LANES = {"slurm", "slurm-remote"}`, line 38) when `hpc_lane_available()` or `gated_lane_available()` holds; otherwise the ADR-074 transition switch `legacy_in_process` runs the code in the UMRS process, or the run is refused by name.
- **The staged contract exists for the remote Slurm lane.** `umrs/src/umrs/server/step_staging.py` stages inputs as files, the step gets no credential, and the server collects outputs under caps. `remote_slurm_step_executor.py` reads a JSON-only reply of at most 4 MiB, never a pickle (`REPLY_CAP_BYTES`, line 164).
- **The existing `PodmanExecutor` is not that contract.** It exchanges pickles through a `mkdtemp` workdir (`step_executor.py:596`), defaults to `--network=host` (`network: str = "host"`, line 547; `UMRS_STEP_PODMAN_NETWORK`, line 2112), and forwards the object-store endpoint and `AWS_REGION` so the step talks to S3 itself (lines 875–896). It is fit for platform-authored steps, not for uploaded code.
- **The workdir ignores the site.** `tempfile.mkdtemp(prefix="umrs-step-")` takes no root, so a containerised UMRS on podman-machine or a stand-alone host cannot give sibling containers an identical host/container path (ADR-090 D-7 measured the failure and the identical-path fix).
- **Stand-alone today.** The hardened profile sets `UMRS_STEP_EXECUTOR=podman` and refuses uploaded code by name; the dev profile runs it in-process with `legacy_in_process` (`deploy/standalone/README.md`, Profiles). A scientist on their own machine therefore cannot run their own uploaded workflow safely.

## Decision

**D-1 A new staged podman executor.** A podman executor built on the remote-slurm step contract (`umrs.server.step_staging`): the server stages in, the step gets files only and no credential, the server collects out under the existing caps. The step container runs with `--network=none`, `--cap-drop=ALL`, no-new-privileges, a read-only root, pids and memory limits and an image from the site's allow-list. The reply is JSON of at most 4 MiB; a pickle reply is refused.

**D-2 `PodmanExecutor` is not admitted for uploaded code.** It keeps serving platform-authored steps. Its pickle payload, host networking and direct object-store access are the reasons.

**D-3 Site opt-in.** A new site key `step_executor.uploaded_code_lane: podman` lets `uploaded_code_lane` choose the staged podman lane when no HPC lane is available. Without the key the behaviour is unchanged (HPC lane, `legacy_in_process` or refusal by name). An HPC lane, when available, still wins.

**D-4 Who opts in.** The stand-alone hardened site opts in. Hosted fronts do not: their uploaded code goes to the HPC lane (ADR-074, ADR-112).

**D-5 Workdir root (DEC-064-WD).** A new site knob `step_executor.workdir_root` / `UMRS_STEP_WORKDIR` is used by both podman executors instead of a bare `mkdtemp`. The stand-alone stack mounts an identical host/container path there and, in the hardened profile, the rootless podman socket.

*Note 2026-11-24 (S-D64-1, umrs `5b2dabce`):* the key `step_executor.workdir_root` was not new: the schema already carried it for the Slurm lanes (exported as `UMRS_SLURM_WORKDIR_ROOT`, a path the compute nodes see). It is now also exported as `UMRS_STEP_WORKDIR` when `kind: podman`, and only then, so a cluster path never reaches a local lane. `umrs.server.step_executor.step_workdir()` is the shared helper; `PodmanExecutor` uses it today, the staged executor (S-D64-2) reuses it. Unset keeps the system temp dir; a configured root that is not a directory refuses by name. *Review fix 2026-11-24 (umrs `e136c12b`):* the root must also be an absolute path; a relative one refuses by name too, since podman would read a relative `-v` source as a named volume.

*Note 2026-11-27 (S-D64-2, umrs branch `S-D64-2`):* D-1..D-3 are implemented. The executor is `umrs.server.podman_staged_step_executor.PodmanStagedStepExecutor`; its lane name is **`podman-staged`** (`step_trust.PODMAN_STAGED_LANE`), not `podman`, because `build_step_executor("podman")` keeps building `PodmanExecutor` (D-2). The site key is `step_executor.uploaded_code_lane: podman` (schema enum `""` / `podman`), exported as `UMRS_STEP_UPLOADED_CODE_LANE` together with `UMRS_STEP_MEMORY` / `UMRS_STEP_CPUS` (the container limits) and, when the step kind is not Slurm, `UMRS_STEP_WORKDIR`. Precedence in `uploaded_code_lane`: an available HPC lane, then the opt-in, then `legacy_in_process`, else refusal. The executor refuses every step without the opt-in, refuses a gated run (`hpcaccess.lane_not_gated`) and an image off the allow-list, stages in under the HPC lane's caps with a 1 GiB free-space floor, runs one `podman run` (the posture of D-1 plus `--unsetenv-all`, `--userns=keep-id`, `--pull=never`) with a scrubbed environment for the podman CLI itself, reads only `reply/output.json`, and walks `out/` without following links. It has no endpoint forwarder (`--network=none`): a step whose routing names an endpoint gets none on this lane, and GPU steps take only `gpu_form` `cdi` or `rocm`. The runner gives platform-template steps of a mixed run their own lane, as on the HPC lane. Open for S-D64-3: the stand-alone wiring (rootless socket, identical-path root, `--userns=keep-id` needs rootless podman).

*Note 2026-11-27 (S-D64-3, umrs branch `S-D64-3`):* the stand-alone wiring is in. `deploy/standalone/site.yaml` sets `uploaded_code_lane: podman` (both profiles); `standalone.sh` (`lib/steplane.sh`) exports the host's rootless podman socket (mounted at `/run/podman/podman.sock`, `CONTAINER_HOST`), an identical-path step root (`UMRS_STEP_WORKDIR`, default `$XDG_DATA_HOME/r4-standalone/steps`), the step image and the host user. The dev overlay no longer sets `legacy_in_process` (default `refuse`). One executor defect found on the way: a containerised UMRS is root in its own user namespace, so `--user=$(id -u)` was `--user=0:0`, which `--userns=keep-id` maps to a subordinate uid that can read none of the staged files (measured 2026-11-27: `Permission denied` on `in/`, `out/`). New env knob **`UMRS_STEP_USER`** (numeric `uid:gid`, default the server process's own; a malformed value refuses before staging) names the host user. The `umrs` service runs with `label=disable`, because an SELinux-confined container gets `EACCES` on the user's podman socket. Where the lane cannot work (Docker engine, rootful podman, no socket), `compose.steplane-off.yaml` clears the opt-in, so uploaded code is refused by name. Receipt (2026-11-27, Fedora, podman 5.8 rootless): the real executor ran two chained staged steps from inside the umrs image through the socket, and the workdirs were removed. The stack-level T2 is `tests/test_standalone_step_lane.py` in the podman nightly of `standalone-e2e.yaml`; its first green run is still to be recorded.

**D-6 No new venue (DEC-064-VENUE).** On a single host, `local` and `frontend` collapse onto the existing `frontend_podman` venue; there is no new venue implementation. This is the ADR-075 addendum the stand-alone plan asked for.

### Why

- Reusing the staged contract gives the local lane the same guarantees the HPC lane already has, with one set of caps and tests.
- Hardening `PodmanExecutor` in place would change platform-step behaviour on every front and still leave pickles and direct S3 access.
- An opt-in key keeps hosted fronts exactly as they are.

## Consequences

**Hosted service.** No change: fronts do not set `uploaded_code_lane`, so uploaded code still goes to the HPC lane or is refused. ADR-074's Slurm tests stay byte-identical (acceptance of S-D64-2). The workdir knob is available to platform steps but unset.

**Self-hosted.**
- **P1 stand-alone:** the hardened profile runs uploaded workflows in the staged podman lane on the scientist's own machine, with no network and no credential in the step. The dev profile stops setting `legacy_in_process` (slice S-D64-3).
- **P2 stand-alone + own HPC:** the site's own Slurm lane wins when configured; the podman lane covers steps when it is not.
- **P3 institutional front:** may opt in for a CPU-only front without HPC; the same refusal rules apply.

**Cost.** Rootless podman on one host is a weaker boundary than the front plus HPC (ADR-090 Consequences); `--network=none` and the dropped capabilities are what it relies on. macOS runs through podman machine with the identical-path mount; native Windows stays refused (ADR-090 D-7).

**Not in scope.** Retiring ADR-074's `legacy_in_process` switch everywhere (left open, decisions-2026-11-24 §4); GPU steps in this lane beyond what CDI already gives; offline stages (ii)/(iii) of ADR-090 D-9.

## Alternatives Considered

- **Admit the existing `PodmanExecutor` (plan WS-09 first draft)** — pickles, host networking and direct object-store access.
- **Keep refusing uploaded code on stand-alone** — leaves self-hosters with no supported way to run their own workflows.
- **`legacy_in_process` in the hardened profile** — runs user code in the UMRS trust domain (ADR-074).
- **A new `local` venue** — a second venue implementation for what `frontend_podman` already does on one host.

## Rollout slices

From decisions-2026-11-24 §5: **S-D64-1** (W1, workdir knob), **S-D64-2** (W2, the staged podman executor; `step_trust` admits `podman` on opt-in), **S-D64-3** (W3, stand-alone hardened: rootless socket, identical-path root, `uploaded_code_lane: podman`; dev overlay drops `legacy_in_process`), **S-D64-4** (W4, lifecycle conformance in the podman nightly of S-D62-3).

## Open legs

- **[H]/[M]** Live runs: Linux and macOS podman, and a CDI GPU run, of the podman step lane.
- The validator of slice S-D62-2 rejects `legacy_in_process` in hardened overlays.

## Related

- decisions-2026-11-24.md §2.3 DEC-091, DEC-064-WD, DEC-064-VENUE; §5.1 (the self-hosting critical path)
- standalone-deployment-plan-2026-10-08.md WS-09
- [ADR-074](074-uploaded-step-code-runs-sandboxed.md), [ADR-090](090-standalone-single-host-deployment.md)
