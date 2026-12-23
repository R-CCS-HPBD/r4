# ADR-128: UMRS client and R4 separation

**Status:** Accepted (2026-12-17, explicit maintainer approvals; implementation pending); B2 accepted 2026-12-18 as D-6; D-2 revised 2026-12-18 (relay and direct transfer, chosen by site policy)
**Date:** 2026-12-17
**Relates to:** ADR-059 (dual transport), ADR-061 (sandbox), ADR-074 (step execution), ADR-115 (intake), ADR-117 (extension boundary), ADR-124 (native client), ADR-127 (one loop); CONSTITUTION §§1.1, 1.3, 1.6, 2, 6.

## Context

The maintainer approved A1 (mini-RiVault means the model sandbox), A2 and A4
(bucket status and data-ready over HTTPS), A5 (direct presigned upload), B4
(result contract, with details delegated), C5 (shared client), and C7 (optional
loop add-on). A6 follows B1. UMRS PRs #224 and #225 are merged per the
maintainer's report; this is not evidence that the HTTPS work is implemented.
B2 was requested as a proposal only. Acceptance of this record does not
approve that proposal or imply completion of any runtime migration.
*(2026-12-18: B2 is now approved, see D-6. After the meeting, A5 covers two
transfer modes chosen by site policy, see D-2.)*

Code inspected on 2026-12-17 at UMRS `089a356b`:

- `umrs/src/umrs/client/client.py` supplies request transport; `r4/src/r4/client.py`
  supplies higher-level operations. The shared SDK is not complete.
- `umrs/src/umrs/server/commands/process_objects.py` creates pipeline tasks;
  HTTPS must reuse processing and existing UMRS job authority.
- `umrs/src/umrs/server/workflow_runner.py` fills `StepContext.input_keys`
  from `_collect_upstream_keys`; root steps have no predecessors. ShellStep
  can read source keys, but the generator must connect declared inputs through
  `umrs/src/umrs/server/step_staging.py` to execution.
- `umrs/src/umrs/api/files.py` guards quota and protected prefixes;
  `umrs/src/umrs/api/intake_uploads.py` supplies the existing intake lane.
- `umrs/src/umrs/server/http_sidecar.py` mounts and rehydrates loops. More than
  ten knowledge/API/server/job modules reference loop components, including
  `umrs/src/umrs/server/durable_job_runtime.py`. Extraction requires stages.

## Decision

### D-1. UMRS works without R4; names and pipeline interfaces (A1, A2, A4, A6)

UMRS owns model execution, accounts, projects, authorization, quotas, storage,
models, workflows, durable jobs and scheduling. R4 remains an optional agent
client, with its optional R4 session add-on. mini-RiVault names the sandbox
in which models run; terminology changes do not relax sandbox policy.

A2 exposes project-authorized bucket status over HTTPS. A4 accepts a bucket
and object references with declared sizes and hashes, verifies them, and
invokes the existing processing path. It returns a stable request ID linked
to the existing UMRS job identity. Retries of data-ready must not duplicate
indexing, quota charges or ingest events. Existing pipeline task details may
remain subordinate progress records, never a second job authority. HTTPS
and ZeroMQ use the same underlying operations. ZeroMQ is retained, including
its authentication and fail-closed security. A6 connects the pipeline to the
model registry only after B1 defines the model contract.

### D-2. Two data paths, chosen by site policy, authorized and accounted by UMRS (A5)

*Revised 2026-12-18, after the meeting with the UMRS co-maintainers. The
maintainer: "both A. S3 direct file upload/download B. upload/download through
UMRS server should be supported by the code, and selectionable by deployment
site policy." The first text of this decision (2026-12-17) made direct upload
the only target and replaced the relay.*

UMRS supports two ways to move file bytes, for uploads and for downloads:

- **Relay:** the bytes pass through UMRS, over HTTPS through the gateway or
  over ZeroMQ, and UMRS reads and writes the store. R4 and the `umrs` HTTPS
  client already work this way.
- **Direct:** the client moves the bytes to or from the object store with
  short-lived HTTPS capabilities that UMRS issues. The bytes do not pass
  through UMRS.

Each site's configuration names the modes it allows and its default. A site
without the setting allows relay only. Direct needs an object store the
clients can reach, URLs signed for the host the clients use, and a gateway
rule for query-signed URLs. The server names the mode in its answer and the
client follows it. Where a site allows both, a client may ask for relay when
it cannot reach the store. A request for a mode the site does not allow is
refused, never silently switched.

Both modes share one upload record and one set of rules. Only the byte path
differs. UMRS authenticates, checks the current project authorization and the
bucket and key, and reserves quota before any bytes move. Store secrets are
never delivered to or retained by clients in either mode. The per-user store
key file (gap D-16) is neither mode; it is retired as the two modes land.

Direct capabilities are object-specific PUT, upload-ID/part-specific native S3
multipart PUT and, for downloads, object-specific GET of an object the user
may read. There is no list, delete or arbitrary-prefix access. UMRS owns
multipart initiation, completion and abort, and rechecks authorization when
completing or renewing an upload. Signed URLs are bearer capabilities and must
not enter logs or durable manifests. In relay mode UMRS writes the bytes
itself and can compute their SHA-256 while it writes; the resumable intake
lane (ADR-115) carries large relay uploads.

Use the existing intake lane and project-store resolver. Reserve expected
bytes before issuing capabilities or accepting relay bytes; bound uploads and
concurrent reservations against quota. Reconcile actual stored sizes on
completion, release abandoned or expired reservations, and abort/clean
incomplete multipart uploads. Reject size or integrity mismatches before
publication. Idempotency is scoped to the authenticated project and upload
identity, with the object version or ETag frozen so a later overwrite cannot
satisfy an earlier completion.

A4 data-ready verifies object existence and size and records attribution,
provenance and cataloguing through existing UMRS services, in both modes. A
client SHA-256 is untrusted until verified by a trusted server-side operation;
an ETag, including a multipart ETag, is not a verified SHA-256. Only verified
matching content may skip upload. Verification failure must not publish ready
data. Completion retries return the same result and trigger processing at most
once through durable idempotency. Explicit input batches retain their existing
no-double-trigger semantics.

Protected prefixes retain their existing policy in both modes: clients cannot
write server-owned run outputs or bypass create-only review records. Downloads
follow the same site policy: relay streams through UMRS's existing authorized
download route; direct uses an object-scoped GET capability. Gateway changes
must be specific authenticated control routes, with project checks and
existing cookie-origin protections; this is no blanket auth bypass. Direct
byte transfer does not move storage authority to R4.

### D-3. One result manifest, native files (B4; delegated detail chosen here)

The common result contract is a versioned manifest attached to the existing
UMRS execution/job and attempt. It contains `schema_version`, project,
job/attempt and execution identifiers, model ID/version and script/image
identities where applicable, input references and output entries. Each
output entry names its native bucket/key, immutable version or ETag, byte
size, media type, role and checksum with verification state. Failures and
partial output are explicit, derived from the authoritative UMRS job state.

Workflow and pipeline outputs remain in their native locations. The manifest
references them; it does not copy them into a new common folder or create a
second job/result database. Existing UMRS persistence and artifact metadata
carry the manifest reference. Reads reapply project/object authorization;
no credentials or presigned URLs are persisted in it. CLI and Python clients
consume the same contract. A local download is an explicit user operation,
not a second durable result store. Concrete API/schema implementation remains
pending.

### D-4. One narrow shared client surface (C5)

The `umrs` distribution supplies the shared CLI/Python client that R4 also
uses. Define a tested public export allowlist limited to client modules and
protocol types. R4 must not import or transitively load UMRS server, routers,
job backends, scheduler, database or storage implementations, require server
extras or start services. UMRS core never imports R4; gateway/contracts fences
remain. Prove client-only installation and model use without R4, then migrate
run/follow/results, models, jobs, workflows, serving and login in compatible
groups. The generic HTTP transport is not a completed SDK.

### D-5. One optional loop engine (C7)

Move the existing engine into the optional R4 session add-on via ADR-117's
extension seam. Keep one engine, one UMRS scheduler and one UMRS durable job
store. The add-on uses UMRS identity, quotas, approvals and provenance; it
never schedules cluster work independently. Reuse/migrate existing loop
persistence under one owner, without dual writes.

Inventory the more-than-ten importers and existing extension, extract neutral
contracts needed by core, then migrate consumers in small groups. Compatibility
forwarders target the single implementation. Make router/job/startup registration
conditional. Test core model execution without the add-on and loop operation
with it before removing old imports. Preserve in-flight identity, cancel/retry,
budgets, approvals and recovery; define draining/state migration before cutover.
Absent add-on operations return a typed unavailable result. Generic research
sessions/approvals may remain core; ADR-127's single loop/team-plan direction
survives.

### D-6. A registered script runs as a generated one-step workflow (B2, accepted 2026-12-18)

*2026-12-18: the maintainer approved B2 as proposed ("yes"), with the server
creating the workflow and the model files copied in from a bucket folder. This
section replaces the B2 proposal of 2026-12-17.*

1. **The server makes the workflow.** UMRS builds a one-step workflow from a
   `science` model entry (B1) and stores it as a normal, immutable workflow
   version. The run uses the existing workflow trigger, job store, lanes,
   status and result manifest (D-3). No new runner, scheduler or job type.
   The same entry gives the same version, and the client starts exactly the
   version named in the reply, never "the highest".
2. **Model files come from a bucket folder**, `models/<name>/<digest>/`, that
   holds the script and the model files. The existing staging copies it in
   read-only before the step. No host path is mounted and the sandbox rules
   do not change. A `science` entry must therefore be able to name a bucket
   folder; today it names a path. A mount for larger models needs its own
   decision.
3. **Inputs come through a run parameter** that lists the files of this run
   (`stage_inputs.params`), so a run never reads the files of another run. A
   first step has no predecessor: a test proves that a non-empty input
   reaches the script.
4. **The script gets three folders:** `UMRS_MODEL_DIR` and `UMRS_INPUTS_DIR`
   (read-only) and `UMRS_OUTPUTS_DIR`. They are built from the staging
   manifest, because the place of the staged files differs between lanes. An
   output pattern that matches no file fails the run by name.
5. **The step is a new platform template, classified as uploaded code**
   (ADR-074 D-1). It runs only on a staged lane and refuses to run in the
   server process. It checks the SHA-256 of the script. `ShellStep` stays as
   it is, because the workflow importers depend on it.
6. **Image:** the platform step image, or one that an administrator approved.
   No network and no installation during a run.
7. **Rights:** who may upload a workflow on a site may register a script
   model there. Who may use the entry and read its bucket may run it. The
   server checks this for every request. No new right is added. A normal
   upload with a name that starts with `model.` is refused.

Users type `umrs model run NAME --data … --download …`, or make the same call
from the Python client. Both use the shared client (D-4).

**Known limits of the first version:** 32 GiB for model and input together and
8 GiB for one file, copied again for every run; libraries outside the platform
image need an administrator (until step B6); a run that must be signed for a
person's own HPC account needs `r4` until step C3; a failed script leaves only
its error text. The first real example model decides whether these limits are
enough. If it is larger, item 2 is decided again.

### Rules superseded, narrowly

These accepted replacements require coordinated enforcement changes before
runtime rollout. Dated policy annotations record the accepted target; runtime guards are unchanged.

| Existing rule | Replacement scope |
|---|---|
| CONSTITUTION §2: "NEVER expose presigned S3 URLs to external clients"; §1.3 prohibitions on exposing/talking directly to a bucket; §2's rationale "storage is written only through UMRS" | D-2 permits object-scoped direct upload and download capabilities, only on sites whose policy allows direct transfer. UMRS still controls storage and never hands out store secrets. No general bucket access is added. |
| ADR-115 D-5: "Resumable intake through UMRS, no presign", including removal of the presign-part route | D-2 keeps the relay through UMRS as one of two modes and adds direct native multipart upload under UMRS control where a site allows it; integrity, quota, provenance and protected-prefix requirements apply to both. *(2026-12-18: the relay is no longer replaced.)* |
| CONSTITUTION §1.1 `r4` NEVER imports `umrs`, and §6's corresponding forbidden import; mutation-safety instructions' blanket wire-only cross-package rule | D-4 permits only the tested public client surface. The UMRS server boundary, gateway fence and no reverse dependency remain. |
| ADR-117 D-5 revised in its 2026-11-13 U3a rollout: "hosted engine loops are core"; CONSTITUTION §1.6's placement in UMRS core | D-5 moves that engine to the optional add-on in stages. The single-engine rule and UMRS scheduling/job authority survive; this does not authorize wholesale removal of core research sessions or approvals. |
| CONSTITUTION §1.3: R4 owns "project and workflow authoring" | D-6: UMRS may generate the one-step workflow of a registered script model. All other workflow authoring stays with R4. |
| Development instructions' "Client uploads" invariant and onboarding's core-hosted-loop guidance | Follow D-2 and D-5 after their coordinated migration; neither is a blanket security exemption. |

### D-7. The parent links to UMRS `devel` (2026-12-18)

*The maintainer decided on 2026-12-18: "umrs development keep using devel till i request to merge into umrs:main" and "r4 should be linked to umrs:devel".*

1. UMRS work lands through pull requests into `UMRS-org/umrs` `devel`. Only the maintainer merges `devel` into `main`, when they ask for it.
2. The parent's `umrs` pin points at a commit on `devel`; `.gitmodules` names branch `devel`. `scripts/check-umrs-lineage.sh` (pre-push hook) accepts a pin on `devel` or `main`.
3. UMRS CI runs on pushes to `devel` too (UMRS #250), so a `devel` commit carries the `ci-success` that CI's lineage job requires.
4. Deployment is unchanged: the host and login-node syncs fetch the recorded commit by sha, whatever branch it is on.
5. This replaces, for the time it lasts, ADR-117's rule that the parent pins only commits on UMRS `main`.

## Consequences

Users can run models through UMRS alone, while R4 reuses the same client.
Direct transfer keeps large file bodies off the API where a site allows it;
relay keeps working where clients cannot reach the store. Both need
reservation, integrity and completion recovery work, and the code and tests
carry two byte paths. Native result references
avoid copying large data. Loop extraction and client packaging are staged
boundary changes, not renames. No authorization weakening, ZeroMQ removal,
second scheduler or second job store is permitted.

## Rollout-status (2026-12-17)

**Unimplemented:** accepted direction, implementation pending. A2's upstream PRs #224/#225 are
reported merged and approved by the maintainer; the inspected UMRS baseline
above predates them. A2/A4 HTTPS completion is not claimed. B2 is a proposal,
B4 details are selected under delegation, and A6 waits for B1.
*(2026-12-18: B2 accepted as D-6; no B2 code exists yet. The B1 entry, the B4
manifest and the one-command workflow run are merged into UMRS `devel` through
UMRS #231, #230 and #232, not into `main`.)*
*(2026-12-18, after the meeting: D-2 revised to two transfer modes chosen by
site policy. No code for the site setting or the shared upload record exists
yet; relay uploads and downloads exist without them.)*

The Constitution and instruction annotations, target upload sequence and gap
addendum record the same direction. The implementation progress table
tracks the first changes and dispatch prerequisites. No gap row is closed by
this record. Old runtime guards remain active until the approved narrow
changes pass their tests.

Required implementation evidence, in each transfer mode: denied cross-project
uploads, reservation races/expiry, multipart abort/resume, hash mismatch and
replay-safe data-ready; a site that allows one mode refuses the other;
protected-prefix refusal; first-step input staging; a generated step refused
outside a staged lane; one manifest across CLI
and Python; client-only dependency closure; and core startup/model execution
without the add-on plus loop recovery with it installed. No live or deployment
verification is claimed.


## Alternatives considered

- Separate minimal R4 fork: rejected because completing UMRS and sharing its
  client API avoids maintaining two implementations of model operations.
- Keep all uploads proxied through UMRS: preserves the current accounting
  point but puts large file bodies through the API; direct upload retains
  that authority through reservations and completion checks. *(2026-12-18:
  no longer rejected: it is the relay mode of D-2, chosen per site.)*
- Copy the loop into an add-on while keeping a core engine: rejected because
  it creates duplicate implementations and recovery ownership.
