# ADR-139: Agent–HPC execution boundary — actor, agent and approver, bound plans, evidenced lifecycle

**Status:** Proposed
**Date:** 2026-12-26
**Relates to:** ADR-002 (Job/Attempt), ADR-004 (execution authority), ADR-105 D-4/D-10 (plan→commit, receipt), ADR-112 (gated delegation), ADR-124 (external agents), ADR-128 (UMRS without R4), ADR-137 (site tokens, own-account-only); gap rows D-06, D-07, D-12, D-27, D-37, D-55, D-66, D-68

## Context

UMRS already has signed workflow plans (`umrs/src/umrs/workflow_plans.py`),
signed script plans (`umrs/src/umrs/api/job_plans.py`), a job receipt route
(`umrs/src/umrs/api/job_receipt.py`), gated user-account delegation (ADR-112),
site tokens (ADR-137), and external-agent access (ADR-124). These are necessary
but not sufficient: a client-supplied session id is not an authorization
principal, a plan digest is not standalone authority, and a cancellation HTTP
200 is not proof that a Slurm allocation ended.

The boundary must be composed, not rebuilt. R4 is one optional client
(ADR-128); UMRS is the only execution and policy authority; the HPC center
remains the final admission and enforcement authority.

Multi-node GPU execution is a **mandatory workflow capability** for this
boundary. It is not a requirement that every small workflow allocate multiple
nodes: a workflow that requests multiple nodes must be representable, planned,
authorized, executed, monitored, cancelled, and receipted as one coherent
allocation. The current workflow resource contract is not yet that contract:
`ResourceSpec` in `umrs/src/umrs/pipeline_sdk/workflow.py:132-169` exposes GPU,
CPU, memory, timeout, partition and reservation fields, but no node/rank
topology. The staged Slurm directive builder in
`umrs/src/umrs/server/slurm_step_executor.py:728-769` has no node/topology
fields, and the remote lane filters partitions by `routing_hints.gpu_count`
(`umrs/src/umrs/server/remote_slurm_step_executor.py:656-677`). Endpoint
`serving` has separate `node_count` and `parallel_strategy` fields
(`umrs/src/umrs/api/endpoints.py:1265-1325`); that is not evidence of workflow
multi-node support.

## Decision

### D-1 Three identities, three roles

- **Actor:** the canonical human `sub` and site `aud` from the verified ADR-137
  site token, plus live project membership. This is the authorization identity.
- **Agent:** the R4 session/origin id or per-user external-MCP instance.
  Attribution/correlation metadata only; never an independent principal and
  never proof of human intent. A client-supplied session header is unverified
  unless UMRS issued or bound it.
- **Approver:** the authenticated human recorded by UMRS for a specific plan
  digest. `auto:false`, a rendered card, or an agent assertion is not approver
  evidence. An agent cannot approve its own sensitive action.
- On gated user-account lanes, the SSHSIG signer must match the enrolled
  account owner; a project admin's control-plane approval never substitutes for
  that user's HPC delegation.

### D-2 Compose credentials; issue no new HPC bearer credential

ADR-137 site tokens authenticate API calls only. ADR-112 intents/grants remain
the only user-HPC delegation mechanism. Signing keys stay outside the agent; no
agent signing, enrolment, link, rotate, or grant-issuance tool is added. No
direct R4/agent access to Slurm, signing keys, S3, Postgres, or model servers.

### D-3 One immutable execution plan, no new plan store

Retain ADR-105's pure, expiring HMAC plan and `plan_id` idempotency. The signed
canonical resolution covers actor, project, site, lane, workflow name/version
and `source_sha256` (or script identity), validated parameters, frozen input
manifest, code/file/image digests, partition/account, resource/wall/GPU bounds,
expiry, and applicable delegation identity. Do not persist plans as
`JobStatus.PLANNED` rows and do not add a client-side plan store. The existing
script plan covers path and arguments, not script contents; content-bound
script execution is a later gated capability.

For a multi-node GPU workflow step, the plan additionally binds the resolved
node count, GPUs per node, ranks per node/world size, launcher, allocation
policy, and per-step resource ceilings. `total_gpus = node_count ×
gpus_per_node` and `world_size = node_count × ranks_per_node` are calculated by
UMRS, not supplied as independent agent assertions. Legacy `gpu_count` remains
valid for single-node steps; ambiguous legacy multi-node requests are refused.

### D-4 Commit is a fresh authorization decision

On first commit, UMRS reverifies token class/audience, actor/project, plan HMAC
and expiry, live membership, immutable source/input digests, lane and HPC mode,
account enrolment/allocation, quotas/budgets, trusted images, and approval/grant
scope. A human approval is one digest, one approver, one expiry, one
consumption. Unattended commit requires both project auto-commit policy and, on
gated lanes, a valid bounded grant. Revalidation failure returns a typed refusal
with no identity or lane fallback. A repeated commit of a consumed `plan_id`
returns the original job; new work requires a new plan. Bind the UMRS plan
digest and the gated intent/grant execution hash so a delegation for one
resolved execution cannot authorize another.

### D-5 Lifecycle and cancellation are evidence

Correlate JobStore, workflow execution record, durable notifications, and the
gate hash-chain using `plan_id`, job/attempt/execution ids and agent session.
Distinguish `committed → queued → running → succeeded|failed|lost` and
independently `cancel_requested → cancel_acknowledged → cancelled`. A
cancellation HTTP 200 means requested, not scheduler-confirmed termination.
Record requester, actor/agent, reason, timestamps, scheduler id and witness.
Endpoint stopping follows the same rule.

A multi-node workflow step is one logical Attempt and one Slurm allocation
spanning its requested nodes, not one independent job per rank. Retry creates a
new Attempt and allocation; adoption must never create a duplicate allocation.
Rank 0 writes the canonical step reply, all ranks must terminate successfully,
and cancellation must cover the whole allocation with a scheduler witness.

### D-6 One receipt, extended not replaced

Extend ADR-105 D-10's receipt with actor/agent/approver, plan and workflow
digests, image/model/data references, resource request and observed usage,
terminal state and cancellation evidence, output hashes, and policy/audit ids.
For multi-node GPU steps include requested/allocated nodes, GPUs per node and
total GPUs, ranks/world size, launcher, allocation id, and measured usage. R4
renders this; it does not synthesize its own execution truth. Public receipts
expose counts and identifiers, not unnecessary cluster hostnames.

### D-7 Capability is advertised, not inferred

The capability manifest exposes per-site support: single-node, arrays,
multi-node, MPI, cancel verification, queue estimate, accounting receipt. R4
and external agents discover capability from UMRS, not from a generic “HPC”
label. Multi-node GPU support is a release-blocking capability for the workflow
lane, with an explicit per-site refusal when a site cannot provide it.

### D-8 Multi-node execution is constrained by site policy

The executor uses site profiles for SBATCH node/task/GPU spelling, GPU request
style, whole-node/exclusive behavior, Singularity/Apptainer or an approved
runtime, `srun`/MPI launcher, shared-filesystem or replicated staging, and
interconnect/rendezvous settings. Agents cannot supply arbitrary SBATCH text or
launcher shell fragments. Allocation-local east-west networking is an explicit
policy: no Internet access by default, no platform credentials in the step, no
unrestricted control-plane access, and no implicit `--network=host` exception.

## Why

A secure agent–HPC layer needs independently testable identity, delegation,
plan binding, lifecycle evidence, and resource topology. Adding more agent
tools without those contracts would make the security and capability claims
less reliable. Multi-node GPU work cannot be safely retrofitted as an
unvalidated SBATCH string or inferred from endpoint-serving fields.

## Consequences

- R4 becomes thinner on infrastructure and stronger on plan preview/diff,
  approval, timeline, and provenance.
- Every mutating execution path needs a plan or an explicitly documented
  exception.
- Security claims require negative tests and live receipts, not code reading
  alone.
- Multi-node GPU workflow support requires coordinated UMRS schema, planner,
  executor, accounting, receipt, and client changes; a client-only implementation
  is not sufficient.

## Alternatives Considered

- **New `ExecutionPlan`/`ExecutionReceipt` stores:** rejected; duplicates
  ADR-105/ADR-002.
- **Agent-scoped bearer tokens as a new HPC credential:** rejected; composes
  ADR-137/ADR-112 instead.
- **Client-side permission mode as the security boundary:** rejected; UX only.
- **One Slurm job per rank:** rejected; it breaks allocation, retry, cancellation,
  and accounting semantics.
- **Defer multi-node GPU workflows behind a generic future tier:** rejected by
  the maintainer's 2026-12-26 requirement; it is P0 workflow work.

## Rollout-status (2026-12-26)

- D-1 to D-8: proposed; no implementation or live execution claim is made by
  this record.
- Current-state evidence for the workflow resource and executor gap is recorded
  in Context with file:line references.
- Implementation order and acceptance tests:
  agent-hpc-boundary-plan-2026-12-26.md.
- Live HPC proof, deployment, credential operations, and production policy
  changes remain maintainer actions.

## Rollout-status (2026-12-30)

Repo-side only; nothing ran on a cluster or a live server, nothing is deployed.

- **D-3, D-4 (plan and commit):** the workflow plan signs the step topology and the delegation (site, access mode, charged account, the covering standing grant, the login under the person's own account); the first commit admits the signed grant or refuses. An agent's plan commits with a person's digest-bound approval, or with `auto` when the project's auto-commit threshold admits it. A reproduce of a run is new work and is refused under `require_plan`. The workflow plan makes the budget check the dispatch makes; only steps on an HPC lane are counted, and a typed step is priced as its whole allocation. Open: the plan digest in the gate's signed run spec (gate version 6, ADR-112 amendment of 2026-12-30), step image digests, a topology through the person's gate.
- **D-1:** the answer to a workflow gate is the person's; R4 marks the route, and the assistant's tool sends it as theirs only after their yes on the approval card.
- **D-5:** a cancel is recorded as `cancel_requested`, `cancel_acknowledged` or `cancelled`, with requester, times, scheduler id and witness; `cancelled` needs an accepted scancel and an accounting state CANCELLED, or work that never reached a scheduler. Both cancel answers and the `job.cancelled` event carry `cancel_state`; R4 says how far the cancel got. Open: nothing advances a record after the answer; the gated lane writes none; the receipt does not show it.
- **D-6:** failure messages of server-rendered job scripts name a node by index; the run manifest records and serves no host name. Open: the receipt's attribution and allocation evidence; the gate-rendered script (gate version 6); Slurm's own lines in the error tail.

## Rollout-status (2026-12-31)

Repo-side only; nothing ran on a cluster or a live server, nothing is deployed.

- **D-6 (receipt):** the job receipt carries `attribution` (actor, session, approver, plan id) and `cancellation` (the stored cancel record). An approver and a plan id are shown only for a job a plan commit provably started: a `workflow_run` under a plan id key, or a script job that carries the commit's seal (an HMAC under the server key over project, user, plan id, stamped attribution and planned spec), and only until an explicit retry or reproduce starts it again. What is not shown is null with a warning that names the cause. A server without `UMRS_SECRET_KEY` signs per process, so its script jobs lose their shown approver at a restart. Script jobs committed before this date show none.
- **D-4:** a direct job create cannot carry an approver, a seal or an actor claim, and cannot use a plan id as its idempotency key; a commit adopts an existing row only when its spec equals the planned one.
- **D-5:** the attempt monitor asks accounting again, once a minute, about cancels the scheduler accepted in the last 24 hours and moves their records on; the read of one job and the status of a run carry `cancel_state`; ACP and the console say how far a cancel got.
- Later the same day (round 5):
  - **D-3:** the plan signs `step_images`, per step the image reference as the runner resolves it and the digests the site's own file records for it (null when none); another reference or digest at commit is stale, and an image the run would refuse is refused at plan. The run does not check the signed digest against what it loads.
  - **D-4:** the budget check that plan and dispatch share counts every attempt a step's retry policy allows. A capped project's workflow with retries is therefore refused at trigger when its worst case exceeds the budget, where it started before.
  - **D-6:** a typed step's Slurm job carries an allocation record (the signed topology, the node and GPU counts accounting reports, whether they match; counts only), filled when the job ends; a step's error loses the node names of Slurm's own lines and the configured login hosts before it is stored. R4's surfaces show the receipt's two sections, and `hpc_submit` names its session.
- Later again the same day (UMRS #846, #847):
  - **D-3:** a run a plan commit started carries the plan's signed `step_images` on its durable job (a server-written key). The staged Slurm job, single pod and each rank, compares the id of the image it loaded with the id signed for the node's architecture before any step code runs, and ends when they differ or when no signed id covers the architecture; the step is not retried. A plan that signed a null digest and a direct trigger run as before. The podman staged lane and the local sbatch lane load no archive and are not covered.
  - **D-5, D-6:** the step lane's reaper keeps the final state of a cancelled step job that its settle thread no longer recorded (after a restart, or when the settle wait gave up), by the cancel record's own rule. The receipt of a cancelled workflow run lists the cancel record of each of its step jobs (`step_cancellations`); the records outlast a restart only where the server has a database, and the receipt says when they cannot be read.
- Open: the signed image check on the podman staged lane; allocation evidence while a job runs and in the run manifest; R4 showing `step_cancellations`; the gate-rendered script (gate version 6, ADR-141 lane).

## Related

- [ADR-105](105-umrs-agent-capability-layer.md)
- [ADR-112](112-user-hpc-accounts-gated-delegation.md)
- [ADR-124](124-umrs-external-agent-client.md)
- [ADR-128](128-umrs-client-and-r4-separation.md)
- ADR-137
- Autodev standing objectives
