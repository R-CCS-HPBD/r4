# ADR-141: Site check-up and typed builds — measured HPC capability, toolchain trials without an agent shell

**Status:** Accepted (2026-12-29, maintainer: "go with this. please proceed"; not built)
**Date:** 2026-12-29
**Relates to:** ADR-139 D-7 (capability is advertised) and D-8 (site profiles), ADR-112 (own-account gate), ADR-109 (partition choice), ADR-107 (code/config split), ADR-105 D-4 (plan → commit), ADR-074 (staged step lane), ADR-135 D-3 (sites come from UMRS)

## Context

HPC systems differ in scheduler, partitions and limits, CPU instruction
sets, GPUs, compilers, MPI libraries, environment modules, container
runtimes and filesystems. A user needs those facts to compile and run code
well, and an agent needs them to propose parameters a site will accept.

Checked in the code on 2026-12-29:

- Every site fact UMRS holds is typed by hand in `site.yaml` and its
  `partition_profiles` (`umrs/src/umrs/orchestrator/site_config.py`).
  Nothing is measured from a cluster and nothing stores a measured value.
- The login-node helper of the step lane
  (`umrs/deploy/_common/umrs_step_helper.py`) has a closed set of verbs and
  runs `sbatch`, `squeue`, `sacct`, `scancel` only. No code reads partition
  limits, CPU features, GPU models, modules, compilers or MPI.
- A client sees three values per site (`GET /umrs/sites/me`: scheduler
  kind, staged lane, GPU yes or no). An agent learns a valid partition or
  limit only when a plan is refused.
- ADR-139 D-7 names seven execution flags a site advertises. It names no
  hardware, software or limit, no route and no way to obtain the facts, and
  no code implements it.
- No platform path compiles user code on a cluster: a workflow step runs in
  a container with no compiler and no network; a script job is opaque to
  UMRS.

Users also tune a code by trying several compilers and libraries. Doing
that through an agent's shell on the login node is what this platform
exists to avoid (ADR-139 D-2: no direct agent access to a scheduler).

## Decision

### D-1 Two kinds of site fact, kept apart

- **Declared** facts are the operator's policy: what a job may ask of a
  partition (`partition_profiles`, ADR-139 D-8). They stay hand-written.
- **Measured** facts say what the system has. A measured fact never grants
  anything: it does not widen a declared limit, open a lane, or choose a
  rank network. It informs a choice, and it shows where a declared profile
  disagrees with the cluster.

A request beyond the declared policy is refused as before, whatever was
measured.

### D-2 The check-up: UMRS measures a site with fixed commands

UMRS owns the check-up (CONSTITUTION ownership table: site facts and
scheduling are UMRS's). It has two parts:

1. **Login-node survey**, one fixed helper verb: the scheduler and its
   version, each partition with its limits, node counts, generic resources
   and features, the module system and the module names it offers, the
   compilers, MPI launchers and container runtimes found, and the type and
   free space of the filesystems the site names.
2. **Compute-node survey**, one short job of a fixed template per
   partition: CPU model, instruction sets, cores and memory, GPU model,
   count, memory and driver, interconnect, node-local scratch.

Rules for both, as for the existing helper verbs:

- The commands and their arguments are fixed in the code. No caller, agent
  or site record supplies command text.
- Names and versions only: no file contents, no environment values, no
  hostnames of nodes in what is served.
- Every command has a timeout; every answer is capped and checked field by
  field; a row that does not parse is dropped and counted.
- Standard library only on the cluster side.
- The survey sees what the surveying account sees. It does not ask the
  scheduler for hidden partitions: the record is served to every verified
  caller (added 2026-12-29 with slice 1).

Rules for the compute-node survey (added 2026-12-29 with slice 2):

- Only the partitions the site's profile declares are surveyed, at most 16
  in one round, one node each. A partition the login survey measured but
  the profile does not declare gets no job: a measured fact never grants
  (D-1), and a job on an undeclared partition would be the first use of it.
- The job asks for what the lane itself would ask on that partition
  (account, generic resources), for two minutes. It runs under the service
  account only; at a site with only the own-account lane the entry reads
  not measured.
- The collector is a second fixed file beside the helper, for Python 3.6
  and later. It reports the instruction sets of a fixed list, the
  interconnect driver of a fixed list, and node-local scratch as `/tmp`
  only. No device name, serial, address or path is in its answer. A node
  without a usable Python is reported as such; nothing else is tried.

A site without a scheduler UMRS drives is surveyed by nothing: the record
format is scheduler-neutral, the first collector is Slurm.

### D-3 One dated capability record per site, served by UMRS

UMRS keeps one capability record per site: the measured facts, when each
part was measured, by which collector version, and a digest. An earlier
record is replaced, not merged. A survey that could not read the
partitions replaces nothing: the check-up is refused and the earlier record
is kept (added 2026-12-29 with slice 1). The compute part has one entry per
declared partition: measured, pending, or not measured with a reason. A
reason that says nothing about the partition itself (the job stayed queued,
ran out of time, the login node did not answer, the round was interrupted,
the partition was down) keeps the facts measured earlier and notes the
attempt; a reason that does (the job was refused or failed, the answer was
unreadable, no Python) clears them (added 2026-12-29 with slice 2). The record of a real site is site data: it
enters neither repository (ADR-107).

UMRS serves the record on one route beside `GET /umrs/sites/me`, together
with the execution flags of ADR-139 D-7 (which become fields of the same
manifest). R4 and external agents read it there. They never measure a site
themselves and never infer a capability from a label.

### D-4 When a check-up runs

- At first setup of a site and whenever the operator asks.
- On a schedule the site sets (default: none).
- Never on an agent's request alone: an agent may read the record and may
  say it looks stale; a person or the operator starts a check-up.

A check-up answers at once with the login part and the compute entries
pending; the jobs run after it, and the record is read again for their
results. One round runs per site at a time, the next not sooner than ten
minutes after the last began. A server restart resumes the jobs already
submitted and submits none (added 2026-12-29 with slice 2).

A record older than the site's stated age is served with a stale mark, not
withheld.

### D-5 What R4 does with it

R4 shows the record (`r4 hpc`), gives it to the agent as a tool result and a
bounded prompt block (plain tokens only, as for site names today), checks a
workflow's or a job's parameters against the measured limits before a plan
is asked for, and names the limit when a plan is refused. R4 stores no
second copy as authority.

Rules for the R4 side (added 2026-12-30 with slice 3a):

- R4 treats every served value as text from a cluster: it rebuilds each one
  against its own patterns and closed sets, and shows nothing as served
  (a person may ask for the body as served in a terminal; the agent may not).
- Absence is never a fact. A value that was not measured, is pending, stale,
  dropped or not listed is shown as unknown, not as zero or "none"; a flag
  that is not stated is unknown, not false; a GPU count comes only from the
  scheduler's listing, never from what the survey job was given.
- The check-up is started from R4 by a person at a terminal
  (`r4 hpc checkup`). The client refuses it for the agent, marks the request
  so the site refuses it too, and the shell fence asks for the plain
  spellings. The fence cannot read every indirection of a shell: a process
  that removes its own agent mark acts as the person, as it can for the
  other person-only commands. The site's own refusal is the control.
- The agent tool's result counts as untrusted text for later tool calls.
  The prompt block holds short names, whole numbers, dates and fixed words
  only, and can be turned off for sessions whose output becomes commits
  (`R4_SITE_CAPABILITY_BLOCK=off`).
- The parameter check gives warnings only; UMRS and the declared profile
  refuse (D-1). It is built after the view (slice 3b).
- The check reads the values UMRS's own plan answer states; R4 parses no
  scheduler arguments. It compares only like with like: the partition, the
  CPUs of one attempt against all the CPUs of the partition, a GPU asked of
  a partition whose complete listing names none, and for a workflow the
  declared flags for more than one node and for MPI. The planned time is not
  compared (the plan states the time of every array task together). With a
  refusal R4 gives no measured value, only the sentence that the refusal is
  the site's policy: "names the limit when a plan is refused" above is
  narrowed to that, so a measured value is never read as the allowed limit
  (added 2026-12-30 with slice 3b).

Rules for the drift report (added 2026-12-30 with slice 6):

- The report sets the declared profile beside the measured record and
  changes nothing: the declared profile stays the policy (D-1). It is
  computed when it is read and nothing of it is stored, since the
  declaration changes with a converge and not with a check-up.
- It is read by a site admin in person (`r4 hpc drift`,
  `GET /umrs/sites/me/capabilities/drift`). The declared limits are public
  only at own-account sites, so the report is not part of the record, the
  agent has no tool for it, and the site refuses an agent-marked or scoped
  request as it does for the check-up.
- Eight comparisons, each like with like: a declared partition that a
  complete listing does not hold; the step lane's time limit against the
  partition's listed maximum; a GPU asked where the listing names none; a
  per-node GPU count (of the declared type when one is declared); a
  declared GPU type the listing does not name; the nodes a step may span
  against the nodes listed; the effective architecture and GPU vendor
  against the surveyed node.
- Each comparison of each partition is a finding, agreed, or unknown with
  one reason from a closed set. An incomplete listing, a pending or failed
  survey, an unreadable value and a missing profile entry are unknown,
  never agreement. An unreadable declaration and a store that does not
  answer are said as such, never as "no check-up" or "no drift".
- Not compared: CPUs and memory per node (the listing states the minimum
  of a node group, so the check of slice 3b on CPUs is against a lower
  bound too), GPU memory, the gate's override block, and a value the
  loader filled by default is not told apart from a written one (the
  sentence says "effective"). The keys of the partition profiles are
  always taken as declared names.
- R4 re-checks every value, also the relation a finding claims (a "time
  above the maximum" whose numbers do not say so is dropped and counted),
  and writes its own sentences.

### D-6 Optimisation trials are jobs, not a shell

Trying compilers and libraries is user work, done at any time, not part of
the check-up. It runs as a typed **build job**:

- The request names the source (an uploaded tree, by digest), a toolchain
  chosen from the site's record (module names, compiler, MPI), flags, and
  the build command.
- UMRS checks each module name against the record and writes the job
  script itself. The agent supplies no scheduler text (ADR-139 D-8).
- The job runs on a compute node. It returns the built artefact by digest,
  the build log, and a build receipt: the exact toolchain versions, the
  flags, and the CPU it was built on.
- A later run or benchmark job names the artefact by digest.

Trying several toolchains is a sweep over those parameters: one plan, one
approval, one bound for the whole set (ADR-105 D-4), one table of results.
What was fastest for a code is recorded in the user's project, not in the
site's record.

### D-7 Native builds run under the person's own account only

A build runs the user's build system on the host, with the site's modules.
That is arbitrary code outside the step container. It therefore runs only
through the person's gate (ADR-112), under their own account and their own
file permissions. It never runs under the shared service account, whose
files the build could read.

A site with no own-account path has no build job until an isolation answer
exists for it.

### D-8 What is not decided here

- Per-account limits (a person's partitions and QOS limits): a later gate
  verb and a gate version.
- Systems where code must be cross-compiled on the login node.
- Interactive debugging.
- Schedulers other than Slurm: the record admits them, no collector does.

## Why

- A site that is described by hand is described once and drifts. A
  measured record costs one command and shows the drift.
- Keeping measured facts from granting anything keeps the operator's policy
  the only authority, so a wrong measurement cannot open a lane.
- A build job loses nothing a user needs for tuning and removes what makes
  an agent's shell dangerous: wandering the filesystem, work on the login
  node, and anything outside a planned, bounded, recorded job.

## Consequences

- The helper gains one verb, and with it the helper's allow-list grows by
  the read-only commands of the survey.
- UMRS gains one record, one route, and (for D-6) one job type on the
  own-account lane.
- A check-up on a real cluster is a live action on a host: the operator or
  the maintainer starts it. The development line builds and tests it
  against fakes.
- A module list can be long; the record caps it and says how many names
  were left out.
- Build jobs spend the person's allocation; a sweep can spend much of it.
  The plan states the bound before anything runs.

## Alternatives Considered

- **Let the agent use SSH for discovery and builds:** fastest to offer,
  and the direct scheduler access ADR-139 D-2 refuses; rejected.
- **Allow toolchain trials only during the check-up:** tuning is done per
  code, long after setup; rejected.
- **Infer capability in the client from a site name or a template:** the
  three hard-coded hardware profiles in R4 are that, and they are wrong for
  any other system; rejected (ADR-139 D-7).
- **Let measured facts fill the partition profile:** removes the operator's
  statement of policy, and `step_rank_network` must never be implied;
  rejected.
- **Build inside the step container with the site's module tree mounted:**
  the container has no compiler and is read-only by design, and a host
  module tree rarely works inside another userland; not chosen now.
- **Native builds under the service account:** the build could read that
  account's files; rejected until an isolation answer exists.

## Implementation slices

| Slice | State | Evidence |
|---|---|---|
| 1. Record format, login-node survey verb, store, route | done in code (2026-12-29), not run on a cluster | UMRS #601 (`c8f25e7e`): helper verb `survey`, `server/site_checkup.py`, `server/site_capability_store.py`, migration `0186_site_capabilities.sql`, `GET /umrs/sites/me/capabilities`, `POST /umrs/sites/me/checkup`. Against fakes, a Linux container and a Postgres 16 container. The flags are served; `mpi`, `arrays`, `queue_estimate` and `accounting_receipt` are false today |
| 2. Compute-node survey job per partition | done in code (2026-12-29), not run on a cluster | UMRS #624 (`86b3c803`): helper verb `survey-job`, collector `deploy/_common/umrs_node_survey.py`, record format 2, `server/site_checkup_round.py`, migration `0187`, boot hook |
| 3a. R4 view, agent tool and prompt block | done in code (2026-12-30), not run against a real site | r4 #5251: `r4 hpc capabilities`, `r4 hpc checkup`, `r4/site_record.py`, tool `hpc_capabilities`, block `<hpc_capabilities>` |
| 3b. Parameter check before a plan (warnings only) | done in code (2026-12-30), not run against a real site | r4 #5260: `r4/site_limits.py`, `site_check` on `job_plan` and `workflow_plan`, stderr lines of `r4 job plan` |
| 3c. TUI `/hpc` | done in code (2026-12-30) | r4 #5260: `packages/r4-tui-v3/src/commands/hpc-command.ts` |
| 4a. The survey measures build isolation per partition | done in code (2026-12-30), not run on a cluster | UMRS #745 (`73137bfd`): collector `slurm-node/2`, part `isolation` (`bwrap`, `unshare`) in the compute facts; r4: the line in `r4 hpc capabilities --partition` |
| 4b. Typed build job on the own-account lane, build receipt | built, not run on a cluster | Gate version 6 (UMRS #805, #820); `r4 hpc build`, the build block of `r4 job receipt`. Rollout is the maintainer's (amendment 2026-12-30) |
| 5. Toolchain sweep and its result table | built, not run on a cluster | UMRS #848; `r4 hpc sweep`, `r4 hpc sweep show`. No gate change (note of 2026-12-31 below) |
| 6. Drift report: declared profile against the measured record | done in code (2026-12-30), not run against a real site | UMRS #645: `server/site_drift.py`, `GET /umrs/sites/me/capabilities/drift` (admin in person); r4: `r4 hpc drift`, `r4/site_drift.py` |

## Amendment (2026-12-30): a native build is isolated from the person's trust files; gate version 6

**Authority:** maintainer, 2026-12-30, on the three questions put that day about slice 4: "please proceed with your recommendations".

- **D-7 gains a precondition: isolation.** The person's own account is not enough. A build runs the user's build system under that account, so without more it can rewrite the gate, `allowed_signers` and the `authorized_keys` line in the person's home: the trust root of ADR-112 D-3, which ADR-112 D-5 promises never changes without the person's signature. One signed build could then stand in for every later signature.
  - The gate therefore starts a build only inside an unprivileged mount namespace of its own (bubblewrap where the node has it, else util-linux `unshare`), in which the person's home is not visible. The build sees the source tree (read-only), a build directory and an output directory of the job, and the system and module trees read-only. `~/.umrs`, `~/.ssh` and the rest of the home are absent.
  - **Fail closed.** The compute-node survey (D-2) measures per partition whether such a namespace can be made, and the record carries it as a flag. A partition without it has no build job. The job script checks again when it starts and stops with a fixed message before any user command runs.
  - The first sentence of the last paragraph of D-7 now reads: a site with no own-account path, or no partition that passes the isolation check, has no build job.
- **D-6: the build is a signed message of its own.** Every field named in D-6 (source digest, module names, compiler, MPI, flags, build command) is signed by the person; the gate composes the job script from its own template and from these fields only, as for a run (ADR-112 D-5).
- **Gate version 6, one release.** A new gate version makes every person enrol again, so the pending gate changes ship together:
  - the build message and the isolation above;
  - the UMRS plan digest in the signed run spec, recorded in the gate's log, so a delegation made for one plan cannot start another (ADR-139 D-4, last sentence);
  - failure messages of the gate's job script name a node by its index in the allocation, not by host name (ADR-139 D-6);
  - the typed topology of a step in the signed step, if it is ready by then (ADR-139 D-3); it does not hold the release back.
- **Rollout is the maintainer's act**, in this order: a public r4 release that can enrol with version 6; then, site by site, one coordinated redeploy of the helper and the server. From that moment own-account runs on the site stop for each person until they run `r4 hpc add` again. Nothing in this repository deploys it.
- **Not decided:** whether a build may reach the network; per-account limits (D-8 is unchanged).

**Alternative considered:** accept a build without isolation and detect tampering afterwards (the server checks signatures of the gate files, a lock re-verifies them before the next run). Rejected: detection after the fact leaves a window in which the changed gate already acts, and the files to check are in the home the build can write.

## Amendment (2026-12-31): sites that cannot survey; compilers that modules provide

**Authority:** maintainer, 2026-12-31, on the question put that day about sites that run only under people's own accounts: "go with your recommendation".

- **A site that cannot survey its compute nodes.** The compute-node survey (D-2) runs under the service account. A site that runs only under people's own accounts has none, so its record can never hold the isolation flag, and the rule of 2026-12-30 would leave it without any build job. At such a site a build is planned on the site profile's declaration alone (`build.isolation`, set by the operator); the job script's own check when it starts is then the control, and it stops with a fixed message before any of the person's commands if no namespace can be made. Everywhere else the rule of 2026-12-30 stands: no measured flag, no build.
- **A measurement always decides.** Where a record holds the flag for the partition, it decides at every site: a build is planned only if a tool the profile declares was measured to work. A declaration never overrides a measured no. This keeps D-1: the record narrows, it never grants; what grants is the operator's profile and the person's signature.
- **Compilers that modules provide.** The login survey lists the tools on the bare PATH and cannot see inside modules. A build that loads no module must name compilers the survey found. A build that loads modules may name any compiler of the gate's closed list; the modules themselves must be in the record, and the job stops at its first stage when the compiler is not there.

**Alternative considered:** a survey sent through an administrator's own gate as a further signed message. Not taken now: it adds a fourth message type to gate version 6 for a fact the job checks itself when it starts. It can be added later without changing the rule above, since a measurement already decides wherever one exists.

## Implementation note (2026-12-31): how the sweep of D-6 is built

D-6 says of a sweep: one plan, one approval, one bound for the whole set, one table of results. It is built on gate version 6 without a further gate change, so nobody enrols again for it:

- **One plan.** A sweep is 2 to 16 variants of one base build; a variant replaces modules, compilers, flags or defines. Each variant passes every check of a single build, and one refusal refuses the whole sweep.
- **One approval, several signatures.** R4 shows one card (what every build shares once, then only what differs per variant) and asks once. It then signs one ordinary build message per variant; the gate sees ordinary builds. A signing key that asks for a touch or a passphrase asks once per variant. Nothing is sent unless every message was signed, and the server queues nothing unless every member passes the build commit's own check.
- **One bound.** The plan states builds × CPUs × seconds each as CPU-seconds in total before anything runs, and R4 computes the same number itself from the messages it is about to sign.
- **One table, in the project.** The sweep record belongs to the person's project and holds ids only. Its table is read from the build receipts and keeps their three classes apart (signed, recorded by UMRS, reported by the job). **Nothing is ranked:** build time is not the speed of the built code. "What was fastest" (D-6, last sentence) needs a run of the built artefacts and is not built here.

## Related

- [ADR-139](139-agent-hpc-execution-boundary.md): D-7 is extended by D-3 here; D-8's site profiles stay the policy.
- [ADR-112](112-user-hpc-accounts-gated-delegation.md): the gate a build job runs through.
- [ADR-107](107-code-ops-repository-split.md): where a real site's record may not go.
