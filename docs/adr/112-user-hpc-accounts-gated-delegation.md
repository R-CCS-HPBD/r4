# ADR-112: User-registered HPC accounts through gated delegation; declared access modes with no identity fallback

**Status:** Accepted (2026-11-08, maintainer on the investigation's recommendations G-1…G-8: "sounds good. please make a detailed plan for realizing this, then proceed")
**Date:** 2026-11-08
**Relates to:**
- ADR-069 (identity mapping per target; its Slurm half is replaced here, D-1, D-2)
- ADR-022 §5 (HPC credential custody: "UMRS-mediated per-user delegation", no broker)
- ADR-060 (one hub per institution; this makes holding many users' accounts in one hub safe)
- ADR-074 (sandboxed step code; D-6 is extended to the payload direction, D-6 here)
- ADR-110 D-8 (user step images need a non-operator step identity; a gated lane is one way to meet it)
- ADR-097 (live membership: links check it)
- ADR-104 (agent permission ladder: signing is outside it)
- CONSTITUTION §1.3 (R4 never talks to a scheduler)
- gap rows D-55 (re-opened) and D-68 (new)

## Context

Verified at parent `b747f279`, umrs `2f678503`. Evidence is in the investigation §1 and the plan §1.

- **Every job on every site runs under one person's login.**
  - Each site declares `slurm_delegation: per_user_ssh`. The per-user path logs in with a key that no longer exists: the shared delegation keys were destroyed on 2026-10-24.
  - It then falls back, with only a warning, to the site's single login (`orchestrator/remote_slurm_backend.py:215-216,236-249`). That login is a personal account of the operator (`<operator-account>`).
  - Cancel, status, cleanup, `hpc_script`, cluster loops and the staged step lane never tried per-user identity at all.
  - The staged step lanes run any verified user's uploaded code there. Nothing in the lane checks a user or a project.
- **National centres forbid this.** They tie each account to one screened person, for export-control reasons, and forbid third-party use (Fugaku Rules Art. 6.5; the 2025-06-12 briefing calls one SSH key registered across users "unauthorized account sharing"). Many users also hold their own accounts at several sites and want to use them from one UMRS account, in one workflow.
- **Storing users' real credentials does not solve it.** A server that uses a secret unattended can always be made to use it by whoever controls the server. Encryption at rest, the sealed envelope (`security/seal.py`), an HSM or an enclave each narrow copying, but not use.
- **What the prior-art survey found** (survey):
  - none of 13 gateways checks a user-signed job spec at the resource;
  - every one lets a central service or an operator-held key act as the user;
  - OpenSSH's own signature format, forced commands and capability-style caveats are each long in production.
- **The staged payload is code.**
  - The server pickles `{entrypoint, config, ctx}` and the worker imports the named entrypoint (`server/remote_slurm_step_executor.py:704-736`).
  - The batch script sources a `venue.sh` from an operator-updated checkout (`server/slurm_step_executor.py:803-826`).
  - Wrapping today's lane would therefore leave the operator able to run code as the user.

## Decision

**D-1. Declared access modes; no identity fallback.**
- Each site declares `scheduler.hpc_access` with:
  - `operator`;
  - `modes_allowed` ⊆ {`service_account`, `user_account`};
  - `default_mode`;
  - a `service_account` block (`login`, `personal`, `consent_ref`, `allowed_projects`);
  - a `user_account` block (`methods`).
- The loader parses the block explicitly and refuses invalid values.
- A lane that cannot be served under its resolved identity is refused with a typed `hpcaccess.*` code. **No lane ever retries under another identity.**
- `slurm_delegation: per_user_ssh` and the shared-key enrolment are retired. ADR-069's service-connection default and per-user-SSH mode are replaced.

**D-2. Two lane classes, one resolver.**
- `resolve_hpc_identity(site, lane, user, verified project, is_admin)` serves every lane that reaches a cluster.
- **Platform lanes** run only under the site's platform login, never under a user's identity. Their job environments carry operator secrets. They are: endpoints and serving, the service relay, tunnels, janitor, reaper and health.
- **User-work lanes** resolve per person and project: staged steps, `hpc_script`, cluster loops, and later user batch jobs.
- On a `service_account` site whose `consent_ref` is empty (the interim state of every site today), user work runs only for admins and for `allowed_projects`.
- Every attempt records its access mode, login, Slurm account and lane.

**D-3. User accounts through gated delegation.**
- A user registers a site account once.
- UMRS generates a per-person, per-site **transport key** and keeps the private half on the server, outside the database.
- The user installs a **gate** in their own HPC home and one `authorized_keys` line that pins the transport key: `restrict,command="<gate> --site <id>",from="<front>"`.
- The gate runs a job only on a request signed with the user's **signing key**:
  - the key is dedicated, held on the user's machine, never forwarded, and a FIDO2 `sk-` key with a PIN where possible;
  - the request is either an **intent** (one run) or a **grant** (bounded unattended work).
- The claim is about **authority, not secrecy**: UMRS stores nothing that can act as the user without the user's signature. The transport key's secrecy is defence in depth.

**D-4. Signatures and encoding.**
- **Signing.** OpenSSH SSHSIG (`ssh-keygen -Y sign/verify`), with one namespace per message type (`umrs-intent-v1`, `umrs-grant-v1`, `umrs-control-v1`, each `@<platform domain>`). They are listed in `allowed_signers namespaces=` and passed on every verify.
- **Flags.** The gate reads the `sk-` flags byte itself and requires user presence, plus user verification where configured. `ssh-keygen -Y verify` does not check them.
- **JSON.** Messages are strict canonical JSON:
  - the producer uses sorted keys, compact separators and restricted I-JSON values;
  - the verifier rejects duplicate keys, NaN and Infinity, and any input whose re-encoding differs from the received bytes;
  - signatures cover the exact bytes.
- **Replay.** Replay is keyed on the nonce or the intent hash, with `O_EXCL` nonce files in the user's HPC home. Grant counters are updated under `flock` and charged at submit.
- **Libraries.** The gate is one stdlib-only file. It lives in `r4-contracts` (already stdlib-only), so the gate, UMRS and r4 share one implementation of the encoding.

**D-5. What the gate enforces.**
- It composes the batch script from its own template and from signed fields only:
  - no caller script, `--wrap`, `--array`, `--dependency` or caller paths;
  - `env -i`;
  - `sbatch --export=NONE`;
  - `venue.sh` logic inlined in the gate.
- It writes the step payload as JSON from signed fields. The entrypoint comes from the signed workflow manifest.
- It accepts only an exhaustive signed file manifest, and seals the workdir at submit.
- It pins the image ID as a literal and keeps archives in a gate-owned directory. The batch script re-checks digests when the job starts.
- It offers the model-endpoint forwarder only for an endpoint named in the signed request.
- Its unsigned verbs (`hello`, `probe`, staging `put`, status, tail, collect, cancel) act only on gate-created workdirs and on jobs in its own log.
- Its log is hash-chained, and its head is witnessed by r4.
- It has no verb that changes the gate, `allowed_signers` or `authorized_keys` without the user's signature.

**D-6. No pickle on the gated path.** ADR-074 D-6 ("the server never unpickles step-controlled bytes") gains its mirror image: on a gated lane, step code never unpickles server-supplied bytes. Pool and ZMQ worker modes are unchanged.

**D-7. Registration verified by the site.**
- A site account becomes `active` only after the server has reached the gate.
- The `probe` verb must be refused by the gate itself, not by a site `ForceCommand`.
- The site's own report of the login and the Slurm associations is stored as `verified_*`.
- A project may be linked to an allocation only if the user is a live member of the project (ADR-097) and the site lists that allocation for the user.
- Links are re-verified periodically and suspended when the allocation disappears.

**D-8. R4's role.**
- `r4 hpc add` installs the gate over the user's own SSH session, interactively. `r4 hpc` signs intents and grants with the user's key.
- r4 still never submits to, queries or holds credentials for a scheduler (CONSTITUTION §1.3): UMRS composes and owns every job. This is the same boundary as D-37.
- Signing is outside the agent:
  - the command refuses in a companion shell and without a TTY;
  - it is fenced as never-auto;
  - the key requires a touch or a confirmation.
- r4 computes the code-manifest digests itself, from an export of the exact workflow version. It never signs a digest it has only been told.

**D-9. Accounting.**
- Jobs under `user_account` are charged to the user's own allocation and attributed by the centre's own accounting.
- UMRS keeps an append-only usage ledger: person, project, site, login, account, intent or grant, Slurm job id, resources. It is written in two phases around submit and reconciled from `sacct` through the gate's `usage` verb.
- `project_budgets.max_gpu_hours` is enforced before submit, and no grant may exceed what remains.

**D-10. Honest wording.**
- User-facing text says: "UMRS stores nothing that can act as you without your signature. Under a standing permission you give, UMRS chooses the data your approved workflows run on."
- It also states the residuals:
  - outputs that pass through UMRS are visible to its operators;
  - the same team publishes r4 and the gate.
- It never says "UMRS cannot read your credentials" or "cannot run anything you did not approve" without that qualifier.

## Amendment (2026-12-02): dynamic project admission, bounded project creation

The maintainer decided that maintaining each new project in four deployment
lists is the wrong control. All four current personal-service-account fronts
(`rccs-front`, `ai4s-front`, `bdrt-front`, `octopus-front`) now declare
`allowed_projects: ["*", "default"]`.

- `*` is a reserved entry meaning every **verified** project, including one
  created after the last deployment. It is not general glob matching.
- The unverified/default bucket (`None`, `""` and `"default"`) still needs the
  separate literal `default` entry. An empty list remains admins-only when
  `consent_ref` is empty, and all existing consent precedence is unchanged.
- Admin bypass, `user_account` enrolment precedence and project-to-allocation
  links are unchanged. Platform lanes are unaffected. A missing uploaded-code
  helper lane (notably bdrt's service-account lane) remains missing: project
  admission is not lane activation, GPU enablement or centre consent.
- Artifact and bucket authorization is independent; wildcard admission does
  not grant a result download, and it does not bypass per-endpoint access lists.
- This deliberately widens the interim G-8 exposure to every project on each
  site's personal operator login and allocation. Project-creation growth is
  bounded instead by ADR-051 D-1a: five active owned projects per account
  across the shared platform (0 = uncapped), including admin mint-on-behalf.

**Rollout:** the resolver sentinel and all four site files are updated
repo-side with regression tests. The active-project cap is implemented at the
central writer with shared-`users`-registry aliases, fail-closed unknown or
conflicting identities and **10 passing quota tests** (nine fake-store cases
plus one real-PostgreSQL race). The real-database case alternates aliases when
the account record exists on only one front and also probes transitive
conflicts through both usernames and the subject.
UMRS PR #172 subsequently merged as `e4fc71eec47347eb92ebfc9b47f6552c208c9ced`.
The parent pointer is committed separately as `c6855fdde`, targeting canonical
PR #174 merge `fd070a2575ccb487f6c35b1f4420708bd4e1f28e`, which contains #172
and fixes inherited shared-config fleet literals. Parent #1064 subsequently
merged as `ff04a64501b09b3a837772ba7061241588a7eef0`. Check 47030415259 did
not deploy: its static r4-app mirror required unavailable runner `rsync`.
The native checksum/mode mirror in #1068 fixed that check; all four stages
subsequently applied with strict canaries green. Centre-consent and the
authorized live first-user workflow/download receipt remain open.
Incoming gate v4 changed only six expected-version assertions, preserving the
legacy configuration and execution compatibility evidence.

### Why

- **D-1 and D-2:** a silent fallback is how the platform came to run everyone's work under one person's account without anyone deciding it. Naming the mode and refusing by name makes the state visible. Pinning platform lanes stops operator secrets from reaching users' jobs.
- **D-3 to D-6:** these are the only way found to let a central service act for users while they are offline without becoming their custodian. Every other surveyed system either holds usable credentials (Tapis, Airavata, HTCondor credmon, Slurm JWT proxies) or runs whatever the service sends (Tower Agent). Each part is mature: OpenSSH signatures, forced commands, caveats. The gate is small and readable, and the user installs it.
- **D-7:** "users register their own accounts" must not mean "users type in what they hold". The site is the source of truth.
- **D-8:** this keeps the R4/UMRS boundary that D-37 restored.
- **D-9:** user-owned allocations make attribution native. That is simpler than per-person accounting inside a shared account.
- **D-10:** the earlier draft's claim failed an adversarial review. The wording is part of the decision because centres and users will rely on it.

## Consequences

- **Positive.**
  - An honest identity on every attempt.
  - Users run under their own accounts and allocations at sites that agree.
  - One UMRS account reaches many HPC accounts.
  - The platform no longer depends on one person's personal logins for user work.
  - It meets ADR-110 D-8's second bullet for sites where the gated lane runs, which unblocks self-service images there after a lane receipt.
  - Centres get a request they can evaluate: a restricted key that carries only signed requests.
- **Costs.**
  - Five implementation waves (plan §0).
  - A rebuild of the platform step image for the JSON payload.
  - A new gate file to maintain and release with a signed manifest.
  - Users need a signing key, ideally a FIDO2 key, and OpenSSH ≥ 8.1 on the login node.
  - Until centres answer, the interim `allowed_projects` lists limit who can run user work on personal-login sites.
- **NOT in scope:**
  - Fugaku, which forbids third-party use today;
  - centre APIs (`site_api`), until offered;
  - `client_relay`, which keeps the AM design and is built only for an OTP-only site;
  - non-Slurm schedulers;
  - merging the four servers into one process (MS W4);
  - protecting data placed in UMRS from its operators.

## Alternatives Considered

- **Store users' SSH keys or passwords, encrypted (`held_key`).** Rejected. The operator can always use what the server can use. This is prohibited at Fugaku-, CSCS- and JSC-style centres.
- **Keep one service account per site with UMRS-side accounting.** Kept only as a declared mode with written consent (`consent_ref`). It is not the default: most national centres forbid it, and it hides who did what from the centre.
- **A user-run agent on the login node with signed specs (`user_agent`).** It has the same trust argument as the gate, but needs a resident process that many centres restrict. It remains an option for sites without `authorized_keys`.
- **`client_relay` (lend the user's agent per session).** It holds nothing, but cannot work while the user is offline. While the relay is open, the operator can use the key for anything it reaches. Kept for OTP-only sites.
- **Centre-issued short-lived credentials (CA certificates, Slurm JWT, opkssh, Vault).** Whoever holds or mints them acts as the user. Used only where the centre runs the service and the user holds the token.
- **A capability-token library (Biscuit, macaroons, UCAN).** No stdlib implementation can run in the gate, and macaroons' symmetric root key would let the operator mint. Biscuit is the reserve format if delegation becomes multi-hop.
- **An enclave or HSM for server-held keys.** These stop copying, not use, and keep the code publisher trusted. A vTPM transport key stays an optional hardening.

## Rollout-status (2026-11-08)

- Decision accepted.
- The plan is gated-delegation-plan-2026-11-08.md:
  - wave A covers D-1 and D-2;
  - B1 covers D-3, D-4 and D-7;
  - B2 covers D-5, D-6 and D-8;
  - C covers grants (D-3, D-4);
  - D covers D-9;
  - E covers release integrity and the first non-maintainer user.
- Nothing is implemented yet.
- User documentation: [chapter 31](../user-manual/31-own-hpc-accounts.md).

## Rollout-status (2026-11-08, waves B1 and B2)

**Wave B1 (D-3, D-4, D-7): landed repo-side, not merged, not deployed.** It is stacked on wave A; evidence is wave-ledger entry (247).
- **The gate** is one stdlib-only Python file in `r4-contracts` (`r4_contracts/hpc_gate.py`), tested on Python 3.9 and 3.11. It is both the forced command and the shared encoding (D-4): strict canonical JSON, an SSHSIG parse with the `sk-` presence and verification flags checked by the gate, `ssh-keygen -Y verify` per namespace, `O_EXCL` nonces, a 60 s session deadline and a hash-chained log. Its verbs are `hello`, `probe` and the signed `revoke` and `rotate`.
  *(2026-11-14, ADR-117 U2.0b: the gate's source of truth is now `umrs/protocol/src/umrs_protocol/hpc_gate.py`; `r4_contracts.hpc_gate` is a module alias of it. The installed bytes and sha256 `771d9c91…abf3c` are unchanged.)*
- **The server** keeps site accounts and project-to-allocation links in two new tables keyed on the venue, generates the per-person transport keys outside the database (at most two per person and site), and reaches the gate with only that key offered. An account becomes `active` only after the gate itself refused `probe` and answered `hello` with the expected login, site, gate hash and OpenSSH version (D-7). A link needs live project membership and an allocation the site itself reported.
- **r4** has `r4 hpc add / verify / status / link / unlink / revoke / rotate`. The signing key is dedicated and file-based, never handed to an agent; account commands refuse in the companion shell and without a terminal, and the server refuses requests an agent marked as its own (D-8).
- **One site offers `user_account`** in its configuration (the first test site); its default mode is unchanged. Nothing runs under a user's account in B1.
- **Deferred to B2:** a server route that carries signed controls to the gate, and r4 witnessing the gate's log head.

**Wave B2 (D-5, D-6, D-8): in progress.** Built in lanes against the binding wire contract in plan §5 B2.0. What it delivers:
- **Intents.** `r4 workflow trigger <name> --site <site>` asks the site for a proposed intent, recomputes the code manifest, step graph and step configuration from its own export of the exact workflow version, refuses with a diff on any mismatch, shows the run, and signs one intent for one workflow run at one site (D-8).
- **The gate runs steps** (gate version `"2"`). It composes the batch script from its own template, the signed intent and a site profile that the user installed and reviewed (`~/.umrs/gate/site.json`); it writes the step input as JSON, seals the workdir, keeps one `O_EXCL` nonce per (intent, step), and submits with `--export=NONE` under a cleaned environment (D-5).
- **No pickle on the gated path (D-6).** The step worker gains a JSON input mode; the platform step image is relabelled for it and must be rebuilt and re-staged.
- **The server** resolves user work to `user_account` when the person has an active account and an active link for the verified project, refuses other user-work lanes there by name (`hpcaccess.lane_not_gated`) rather than running them under the platform login, stores the signed intent with the run, and drives each step through the person's gate. The reaper, janitor and account cascade reach gated jobs through the same gate.

**Amendment to D-5 (2026-11-08, plan §5 B2.0).** Two phrases of D-5 are superseded by the binding wire contract:
- *"keeps archives in a gate-owned directory"*: the gate reads image archives from a directory named in the site profile, which the operator may own. Only content counts: the gate checks each archive's sha256 and image id at submit, and the job copies the archive to a private file, hashes that copy and loads the same copy, so the operator can supply an archive but cannot swap it.
- *"staging `put`"*: there is no unsigned `put`. The gate writes every staged file itself from one tar stream (`stage-in`), accepts only regular files under `src/` and `in/blobs/<sha256>`, and checks them against the signed manifest at submit.

Also superseded: the plan's earlier wording that r4 takes image ids from an allow-list shipped with r4. r4 shows each image's reference and id to the user before signing; the signed release manifest of wave E pins them.

**Review fixes and deviations (2026-11-08, plan §5 B2.0 "fixer amendments").**
- **Ancestors.** The gate and the job script now check every ancestor of each path they trust, not only the final directory: the Slurm directories and tools, the work directory, the venue, storage, network and runtime directories, and the workdir. Each ancestor must be one that only root or the person's login can change. When the node gives no runtime directory, the job keeps its runtime directory below its own venue root.
- **Lanes.** A run under the person's account never reaches a lane without a gated path. A local `sbatch` lane refuses with `hpcaccess.lane_not_gated`.
- **Run ids.** The server issues each run id from a server-only key, so no person can choose another run's id.
- **Plan approval.** In a project that requires plan approval, a signed intent counts as the explicit approval.
- **D-10.** The text before signing says exactly what is pinned.
- **Deviation: endpoints.** B2 proposes no model endpoint. A step that would read one is refused at proposal (`endpoint_not_supported`), before anything runs. Signed endpoints, the forwarder and their checks are in place for a later wave that proposes them.
- **Deviation: partition caps.** Per-partition caps in the published profile come from the site-wide step-lane values. The site's `user_account.profile` block can override them.
- **Deviation: step name.** The gate reserves the step name `intent`.

**Not done yet.** B2 is not merged or deployed. D-8's second bullet of ADR-110 is met on a site only after a gated lane receipt there; the first receipt (one step under the maintainer's own login through the gate) is a maintainer leg after a staged converge with the rebuilt step image. Grants (wave C) and the usage ledger (wave D) are not started.

## Rollout-status (2026-11-09, waves C and D)

**Waves C (grants; D-3, D-4, D-10) and D (ledger and audit; D-9, D-5's witnessed log): implemented on `wave/gated-cd-grants-ledger`, merged in #829 at `e7cc6d45` and deployed at `34be4f31` on all fronts with strict canaries passing.** Both are built as one change, stacked on B2, in lanes against the binding wire contract in plan §6 "C/D.0", including the critic's amendments K1–K20 of 2026-11-09. The earlier lines that waves C and D are "not started" are superseded by this block. What the contract delivers:
- **Grants (gate version `"3"`).** A grant is signed with namespace `umrs-grant-v1@<domain>`, names one site, and binds the login, the allocations, the projects, exact workflow versions (code-manifest digest, step-graph-and-configuration digest, and each workflow's own parameter names), the images, a JSON-Schema subset for parameters, an input rule (`listed`, `chained` or `any`), caps (jobs, GPU-hours, core-hours, concurrent steps), a window of at most 30 days and `delegable: false`. For each run, the server composes a run spec, which is an unsigned B2 intent body. At every step the gate checks grant ∩ run spec and reserves the step's cost against counters in the user's HPC home under `flock`. New gate verbs are `grant-check` and the signed control `grant-cancel`.
- **Server.** Migration `0137_hpc_grants` adds a mirror table; the gate's state stays authoritative. Admission uses a named grant, or the one covering grant, and refuses `signature_required` otherwise; it never falls back (D-1). Loops keep the grant they were started under. New errors are `hpcaccess.grant_invalid`, `grant_not_found`, `budget_exceeded` and `ledger_unavailable`.
- **Ledger (D-9).** Migration `0138_hpc_usage_ledger` adds an append-only table (a trigger refuses UPDATE and DELETE) and a current-row view. It is written in two phases around every user-work submit, in both access modes, and settled through the gate's `usage` verb or `sacct`; a timer recovers what a crash left open. Reports come from `r4 hpc usage`, a per-project route and `umrs-server admin site-accounts usage`.
- **Witness (D-5).** `hello` returns a checkpoint of the gate log in the C2SP tlog-checkpoint text form. `r4 hpc status --witness` also covers grant entries, counts jobs against each grant's cap, and compares the server's view of the log head; a fork is reported loudly and blocks signing.

**Refinements of the decision text** (the contract makes these precise; none changes a decision):
- **D-4, "charged at submit".** The gate *reserves* at submit the most a step can cost: its walltime rounded up to whole minutes, as Slurm enforces it, and the whole node on an exclusive partition. It *settles* from `sacct` after the job ends, charging the actual measured allocation, including CPU/GPU over-allocation above the reservation. A job `sacct` never reports is charged its reservation once its deadline guarantees it ended. Counters are integer seconds. They are guarded by a separate lock file, because the counters file is replaced by rename, and `sacct` never runs under that lock.
- **D-3, revocation ids.** The `grant_id` is the revocation id. `grant-cancel` is a signed control relayed by the server. If the relay fails in transport, the server still stops using the grant and marks the gate's record `pending`. The gate keeps a cancel for 400 days, longer than any grant. The server's account revoke ends a person's grants in its mirror. Because that revoke destroys only the transport key, the gate learns of it through an epoch file: the signed `revoke` writes it, and so does `r4 hpc add` when it re-enrols a revoked account. Grants issued before the epoch refuse.
- **D-9, "no grant may exceed what remains".** This is checked when a grant is stored. A grant reserves no budget. The budget binds at each step's pending ledger write, under an advisory lock, and the admission check is advisory. `project_budgets` has no period and no venue key, so the budget is lifetime and summed across all venues of the shared database. It is compared in integer GPU-seconds.
- **D-9, who sees usage.** Members see their own rows and the project totals. Owners see other members' rows without the columns that identify those members' HPC accounts and audit trails. Platform admins see everything.
- **D-10, wording under a grant.** Every grant summary carries the first D-10 sentence, both residuals, and an explicit list of what UMRS still decides (when to run, parameter values within bounds, the data by the input rule, each step's resources within the installed site profile) and what it cannot do. The sentence "UMRS chooses the data your approved workflows run on" is shown verbatim for `any`, and in a scoped form for `chained`.
- **D-8.** While a witness fork is recorded, r4 refuses to sign intents, grants and `rotate`, but still signs `grant-cancel` and `revoke`, the controls that take authority away.

**Merged and deployed; personal-grant acceptance remains.** Waves C and D merged in #829 at `e7cc6d45` and deployed at `34be4f31` on all fronts with strict canaries passing (ledger 264). A grant still counts as working on a site only after a gate-v3 grant-backed lane receipt there. Wave E (release integrity, the first non-maintainer user) is not started.

## C/D implementation and hardening status (2026-11-09, final repo-side review)

This block supersedes the earlier "B1/B2 not merged" and "C/D in progress" status wording without changing the Accepted decision. **A and B1 are merged (#808/#811). B2 and the explicit default-project rule are merged through #815 at `31471aa8`; #820 and #817 are also merged. C and D are implemented on `wave/gated-cd-grants-ledger`, merged in #829 at `e7cc6d45` and deployed at `34be4f31` on all fronts with strict canaries passing.** The prerequisites #810, #820 and #817 do not constitute C/D acceptance.

The implementation carries the contract's grant mirror (migration `0137_hpc_grants`), gate v3 verification and counters, append-only usage ledger (migration `0138_hpc_usage_ledger`), two-phase submit accounting, all-venue lifetime budgets, reports and witness. Review hardened it in the following ways, which are part of D-3, D-4, D-5, D-8 and D-9 rather than a new decision or second authority:
- **Role separation.** `images` allows a step image; `trusted_images` independently allows the helper/posture image, and every helper must also be listed in `images`. No fallback may substitute a step image for the helper. Legacy single-image grants stay readable and cancellable; an older multi-image grant without explicit roles must be revoked and reissued.
- **Signing destination and direction.** A local site record binds its physical SSH destination and venue. Re-enrolment cannot redirect one signer to another physical gate, and two site records cannot sign for one venue, because that would create two independently charged authorities for the same signature scope. Cancelling or revoking under the existing record remains available. These operations refuse different destinations, never choose a new route on their own.
- **Cancellation and witness evidence, not acknowledgement by assertion.** A relayed cancel completes only after its claimed entry is found at that exact head of the chain read over the person's SSH. Otherwise `grant-cancel --direct [--ssh HOST]` can submit the fresh signed control directly and require the gate's receipt. An unverified answer exits nonzero and names the pending or unconfirmed mirror. `r4 hpc usage --witness [--ssh HOST]` independently compares the returned ledger rows with gate submits and settlement charges; a broken chain, missing submit, missing row or under-reported charge is a failure.
- **Atomic, replay-safe settlement.** Scheduler observation happens outside the grant lock. Terminal counter changes and the fixed-form hash-chain receipt converge idempotently after either a log or counter write failure; retry keeps one charge and one receipt. A charge whose accounting record has vanished is bounded by its reservation after its deadline proves it ended. Cancellation and settlement do not cancel a running job.
- **One canonical scheduler owner.** A fresh executor dispatch has an opaque id, distinct from the Slurm integer attempt. The earliest append-only scheduler-job association remains the owner, with an advisory job lock closing the first-association race. Repeated settlement by the live lane and the recovery sweep therefore charges once. Recovery names include the job, person, project and attempt, and active run specs are not evicted merely because another parallel run refreshed the cache.
- **Exclusive-node and service budget closure.** Gate K4 (`hpc_gate.grant_cost`) binds rounded Slurm walltime and, on an exclusive partition, the whole node rather than the bare request. Gated steps, remote and local service steps, `hpc_script`, cluster loops and research-loop admission use their real pricing inputs. Missing or malformed required pricing becomes `hpcaccess.ledger_unavailable`; incomplete GPU estimates cannot pass a capped project. The whole-run service check is advisory, while each pending write remains binding. The script estimate is derived from `sbatch_args`, not by reading a user's script.
- **Report and audit correctness.** Current-row reads use base-table latest-row logic rather than globally materializing the append history in binding paths. Report row pages are bounded by `limit`, but totals cover all matching current rows with the same venue, person, project and time filters; public responses retain the same fields and privacy rules.

Verified repository evidence is a consolidated full `bash scripts/ci-lint-local.sh` reporting **ALL CHECKS PASSED (3 warnings)**, full UMRS **11,843 passed / 327 skipped**, gate HPC **718 passed / 1 skipped**, isolated real pg15 **136 passed** (including migration, concurrency and canonical-settlement cases), and the full UMRS changed-files gate reporting **PASSED**. Earlier fail-before suites exercised direction/role substitution, cancellation and settlement evidence, K4 underpricing, scheduler races and recovery holes.

**Rollout remains open.** There is no C/D production deployment and no live grant-backed Slurm receipt. Staged converge `check` then `apply`, gate-v3 installation and any needed per-site re-enrolment remain maintainer actions. A site does not count as having accepted this wave until the first non-maintainer grant-backed run has a direct-verified cancel and usage-witness receipt. Older multi-image grants also need reissue before continued use. Wave E release integrity and complete first-non-maintainer acceptance are not started.

## Rollout-status (2026-11-10, wave E repo-side)

Wave E's release-integrity mechanisms are implemented repo-side on `wave/hpc-e-release-integrity`, pending review/merge and a real signed release. The manifest is exactly `{gate_version, sha256, min_client, expires}` in the existing strict canonical JSON encoding, with integer Unix expiry and R4's existing release/prerelease version grammar. The detached SSHSIG uses `umrs-release-v1@<domain>` and the existing OpenSSH verification and FIDO UP/UV checks. R4 requires an explicit pinned public identity, rejects wrong identities/namespaces/domains, non-FIDO signatures, non-canonical or malformed manifests, old clients, gate downgrades, expiry and local/live-hello hash mismatches by name. The gate source itself did not change, so this wave does not require an otherwise unmotivated gate-version bump.

The production release public identity is deliberately not present in the repository. No production key was generated, read or used, and no production manifest, public attestation or public push exists. All cryptographic regression keys are explicitly synthetic and ephemeral. The manifest and signature are explicit release-mode selections. `R4_HPC_RELEASE_TRUST` may name the trust file; when it is unset, R4 uses `${XDG_CONFIG_HOME:-$HOME/.config}/r4/hpc/release-trust.json`, with the environment path taking precedence. The default file alone does not activate release mode. Any configured release verification with a missing or partial pin fails closed with `release_key_unpinned`, and an active release check without a trustworthy recorded enrollment domain fails with `release_domain_unknown`. If **none** of the three environment variables is configured, the pre-wave-E flow remains as a documented legacy compatibility envelope: `r4 hpc add` says authenticity was not checked, and the old hash comparison remains only a warning. Configuring any path removes that envelope and makes every artifact and the enrollment domain mandatory. The independent review's `--live --json`, `--witness --live` and enrollment-domain findings now have fail-first regressions: JSON performs the real hello check, the combined options are refused with exit 2, and active verification cannot omit or invent the recorded domain. A second recheck is still outstanding. The next review's fail-before cases also prove that otherwise-valid signed releases cannot make rollback or same-length log substitution succeed: text and JSON both reuse the existing `live_fork()` verdict, with JSON reporting `witness_fork.reason` and exiting 1 after the release/domain checks pass.

The `Gate Release Integrity` workflow and `scripts/check_gate_release_reproducible.py` build the R4 wheel twice and extract the gate from two R4-contracts wheel builds under one `SOURCE_DATE_EPOCH`, comparing SHA-256 without signing, uploading, attesting or publishing. The runbook is GATED_DELEGATION.md; the R-CCS and rccs/bdrt/octopus documents are explicitly unsent consent drafts with no `consent_ref`.

**D-68 stays Partial.** A maintainer must hold/sign with the dedicated FIDO release identity, publish the public verification pin through an authenticated channel and perform the real release legs. First non-maintainer registration, grant-backed run, direct-verified cancel and usage witness remain blocked on actual operator consent and live evidence. No first user or centre agreement is asserted.

## Rollout-status reconciliation (2026-11-11)

This block supersedes the contradictory statement in the 2026-11-09 final repo-side review that "There is no C/D production deployment", and the earlier rollout lines it qualifies; it does not change the Accepted design. Waves C and D merged in #829 at `e7cc6d45` and deployed at `34be4f31` on all fronts with strict canaries passing. The C/D badge, session slices S2.1–S2.3 and child sessions S1–S5 are deployed at `0e56634e` on all fronts. Wave E's release-integrity mechanisms are repo-side verified, not a signed production release: there is still no production release public pin or signed production manifest, and no operator consent or production user acceptance is asserted. First non-maintainer centre-consented registration, grant-backed run, direct-verified cancel and usage witness remain unproven. Gate-v3 checks/re-enrolment and remote-console receipts remain open, and older multi-image grants without `trusted_images` must be revoked and reissued. Fugaku remains outside ADR-112's current scope; third-party account use is prohibited, and no blanket Fugaku support or authorization follows from these deployments.

## Rollout-status (2026-12-02, O-2/four-front candidate)

**UMRS #171/#174 are merged canonically through `fd070a2575ccb487f6c35b1f4420708bd4e1f28e`; R4 #1062 merged as `29ce4e60045d3361f4a4583b6499e6c45fc6757f`, while the r4-ops candidate is not committed or deployed.** Their changes prepare `r4 hpc add` for all four fronts with `default_mode: service_account`; Octopus remains registration-only until its runtime lane exists. Gate v4 adds a validated optional `slurm.conf_server` to the user-reviewed profile and propagates it to registration `hello` and subsequent Slurm commands. It accepts no SSH `SetEnv` and no unsigned scheduler-controller field. A read-only AI4S probe confirmed that config discovery fails without the variable and returns the site's associations with it. Association query failure is a named scheduler error rather than pretending there are no allocations; an older gate with no `sacctmgr` on PATH retains its legacy empty-association behavior, and pre-profile gates remain readable for inspection/cancellation.

Existing installations must install the v4 bytes and matching profile together after rollout. The grant minimum remains v3. No signed production release, first non-maintainer registration, grant-backed run, direct-cancel/witness receipt or operator-consent acceptance is claimed. D-68 remains Partial; the live rollout and its receipts are maintainer legs.

## Rollout-status (2026-12-04, AI4S personal-only user work; recorded 2026-12-05)

**The maintainer decided that no one may use AI4S's shared HPC account as a fallback for user work, admins included.** UMRS #185 (`46d1fe0f24d9e5ecbd830c384430cd12d3f3315f`) set `modes_allowed: [user_account]` and `default_mode: user_account` for AI4S. Every user-work request needs an active personal enrolment and project-allocation link; otherwise it fails with `hpcaccess.not_enrolled` or `hpcaccess.allocation_not_linked`. Platform and model-serving lanes are unchanged, as are rccs, bdrt and octopus. This is a per-site application of D-1 and D-2, not a design change.

**Exception (2026-12-04, maintainer, UMRS #190 / parent #1086):** the one named project `demo-commons` runs unlinked user work under the site's platform identity, so the system demo account works on AI4S. Every other AI4S project stays personal-only, and an active personal link always wins. Both changes are in UMRS `97a5d086` and were deployed in ledger 464; from the O-3 cutover the rule lives in the private r4-ops AI4S profile. The parent PR that first recorded the decision (#1080) was closed without merging on 2026-12-05, because its pin was older than main's; this note replaces it.

## Rollout-status (2026-12-22, RIKYU gated runs)

**Personal registration works on AI4S/RIKYU; gated runs there did not.** A second UMRS account registered live (`r4 hpc add`, `link`, `status --live`, `revoke`). Runs were blocked by: no step image on any front since the 2026-12-08 rollout (a pin behind main's tip switched the login-node sync off); an image directory only one project can read; a 200 GiB free-space floor against a 50 GB home; and `podman run --init` on nodes without `catatonit`.

- **Gate v5** (UMRS) drops `--init` only where the node has no init binary; the rest of the posture is unchanged. Client and server must ship the same gate, so v5 needs a new r4 release and `r4 hpc add` again.
- **Deployment:** login nodes are pinned to the deployed commit; `umrs_front_<cluster>_gated_image_archive_dir` holds the image for other logins; the r4-ops site profile sets the floor and the caps.
- **Evidence:** on RIKYU, with the r4-ops profile, a scratch home and a throwaway key, gate v4 failed (job 629946, `lookup init binary`) and v5 passed mkwd to collect-out with a CUDA compile and a GPU run (jobs 629905, 629931). Not through the UMRS server. D-68 stays Partial.

**2026-12-22, when the registration is asked for.** [ADR-135](135-one-login-sites-and-model-sources.md) D-4 offers this same
registration at the first run that needs it. The procedure, the keys, the gate and the rule that only the person runs it do not change.

## Related

- [ADR-069](069-identity-mapping-per-target.md): its Slurm decision is replaced by D-1 and D-2. Its S3 and k8s sections stand.
- [ADR-074](074-uploaded-step-code-runs-sandboxed.md): D-6 here extends its D-6.
- [ADR-110](110-self-service-step-images.md): D-8 there is met per site by a gated lane receipt.
- [ADR-060](060-topology-one-umrs-hub.md), [ADR-097](097-live-project-membership.md), [ADR-104](104-one-mode-one-permission-decision.md)
- Investigation, survey and plan (linked above). User manual chapter 31.

## Amendment (2026-12-23): user work on hosted sites uses user accounts only

**Authority:** maintainer, 2026-12-23, on ending shared-account use: "yes". Record: ADR-137 D-13 to D-18.

- On a hosted site `modes_allowed` becomes `[user_account]` and `allowed_projects` becomes empty, for ordinary users, administrators and demos. This ends the 2026-12-02 wildcard admission.
- Platform lanes keep the site's platform login (D-2 is unchanged).
- `hpc_script` and cluster-hosted loops have no gated form and end on hosted sites.
- The switch is made site by site, after a signed run through the server and enrolment there. Until then the list is narrowed; where no project uses it, it is emptied at once (ADR-137 D-18 as amended 2026-12-24).
- The `service_account` mode stays in the code for a stand-alone installation.

## Amendment (2026-12-30): what gate version 6 adds to D-5

**Authority:** maintainer, 2026-12-30: "please proceed with your recommendations". Record: [ADR-141](141-site-checkup-and-typed-builds.md), amendment of the same day; [ADR-139](139-agent-hpc-execution-boundary.md) D-4 and D-6.

- **A build message.** Beside an intent and a grant the gate accepts a signed build (ADR-141 D-6). It composes the build's job script from its own template and from signed fields only.
- **A build never sees the trust files.** The gate starts the build's commands only inside an unprivileged mount namespace in which the person's home, with the gate, `allowed_signers` and `authorized_keys`, is not visible. Where the node cannot make one, the job stops before any user command. This keeps the last line of D-5 true for code that is not in a step container.
- **The run spec names the plan.** A signed run spec carries the UMRS plan digest it was made for; the gate writes it to its log.
- **No host names in failure messages** of the job script; a node is named by its index.
- **Rollout:** version 6 replaces version 5 on a site in one redeploy; every person enrols again (`r4 hpc add`). The maintainer does it, after a public r4 release that can enrol with version 6.
