# ADR-088: UMRS Security Watch — AI triage beside deterministic enforcement

**Status:** Accepted (2026-10-08; agent decisions under maintainer delegation, see the Decisions block in the rollout status)
**Date:** 2026-10-08
**Relates to:** ADR-076 (decision model: evidence, never permission), ADR-062 (model locality / data class), ADR-039 (untrusted-content taint), ADR-061 (sandbox profiles), ADR-074 (sandboxed step code), ADR-080 / ADR-086 (access guard, circles), ADR-046 (remote-session credentials), ADR-060 (topology); gap row **D-61** (new), D-52 (observability), D-57; STATE `SEC-20260925-001`; dgx-spark-fleet-plan-2026-10-08.md

## Context

The maintainer asked on 2026-10-08 for "a security enforcement AI agent for
UMRS services". They chose the shape on the same day: an out-of-band watch
first, then an inline admission reviewer.

What is true today (verified 2026-10-08 against parent `6ad5ee5b` / umrs `e9127d09`):

- **Enforcement is deterministic and spread across the boundary.**
  - Edge JWT (`auth_request`, `gateway/sidecar/main.py`, table `gateway_audit_log`).
  - ZeroMQ session-CURVE + ZAP (`umrs/src/umrs/core/session_curve_provider.py`).
  - EgressGuard (ADR-040).
  - Sandbox profiles (ADR-061) and the step lane's refusals (ADR-074).
  - The access guard (ADR-080/086) and MCP trust classes.
  - The knowledge decision gate (`umrs/src/umrs/api/_knowledge_mutation_guard.py`, ADR-050).
  - The registration-time recipe/skill scanner (`umrs/src/umrs/security/scanner.py`).
    (dated note 2026-10-19, cleanup C-3b(iv): nothing under umrs `src`
    calls `RecipeScanner`/`SkillScanner`, so this lever exists as code but
    fires nowhere — the r4-contracts client-side pre-flight scan is the
    only one wired; recorded on gap row D-61.)
- **The structured audit stream is thin.** `emit_audit` (`umrs/src/umrs/api/audit_events.py`, schema v1, persisted by `audit_store.py` into Postgres `audit_events`) has 28 call sites. They cover `endpoint.*`, `governance.*`, `*.access_changed`, `mcp.registered/unregistered`, `rag.upload` and `knowledge.export.raw`. Several kinds of event never reach it: auth failures, ZeroMQ session mints and revocations, egress denials, MCP call-time trust refusals, step-lane refusals and scanner findings. They live only in process logs, which Promtail ships to Loki on umrs-front (`deploy/ansible/roles/front_end/tasks/observability.yaml`), if at all.
- **Containment levers already exist as code, but nothing calls them from a detection.**
  - `SessionCurveProvider.revoke` / `revoke_user`
  - `SecretBroker.revoke_lease` (`jobs/secret_broker.py`)
  - `tenants.suspend`
  - `companion_trust` revoke
  - `grants` revoke
  - `scheduler.triggers.disable`
  - endpoint access change (`PUT …/access`) and deprovision
- **No component watches the stream.** Grafana alerting is the only signal path, and no security rules are defined in the repo. `SEC-20260925-001` (uploaded step code reached the server process, found by a human review) is the kind of finding nothing would have raised by itself.
- **In-site models now exist.** Bespoke-Nimble-9B serves fast typed judgments (ADR-076; benchmark p50 about 230 ms), and the GB10 fleet plan proposes an always-on in-site chat model. Audit data is sensitive by default, so only in-site models may read it (ADR-062).

Three forces shape the decision:
- A national-facility platform needs detection and a fast response, not only prevention.
- An AI component in the enforcement path would make availability and integrity depend on a model that can be prompt-injected through the very logs it reads.
- An agent with admin levers is a new high-value identity to protect.

Without a decision, a contributor could put a model in front of requests (latency, availability coupling, injection) or give an agent broad admin rights.

## Decision

**D-1 Ownership and placement.** Security Watch is a UMRS service.
- Its rule engine, triage planner and response planner are a foundation module, `umrs/src/umrs/security_watch/` (no `umrs.api` / `umrs.server` imports).
- Its executor runs beside the janitor and the endpoint relay in the server lifespan, or as a separate process in the `cpu-agent` sandbox profile on the front-end.
- Today there is one instance per venue server; it moves to the hub when D-47 converges.
- R4 and the edge carry no watch logic. R4 shows incidents and approvals through the existing surfaces.

**D-2 Enforcement stays deterministic; the watch is monotone.**
- No request waits on the watch, and its absence or failure changes no admission decision.
- Its outputs may only **add** restriction: notify, contain, or hold for a human. It never loosens a policy, reverses a revocation, approves, or lowers the severity a rule assigned.
- Its failure mode is "watch degraded" (one notification), never blocked traffic.

**D-3 Telemetry first.** No detector is written for an event the audit stream does not carry.
- New `emit_audit` families:
  - `auth.failed` (edge and UMRS)
  - `zmq.session_minted` / `zmq.session_revoked`
  - `egress.denied`
  - `mcp.invoke_refused`
  - `step.refused`
  - `scanner.finding`
  - `export.*`
  - `admin.*` (role, quota and `access → system` changes)
- Every watch action emits `security.*`.
- The watch reads the stream (`audit_events`, `gateway_audit_log`, and Loki for process logs) through a **read-only** database role.

**D-4 Detection pipeline: rules, then triage, then investigation.**
1. **Rules (the floor).** A versioned policy file (`security_watch/rules/*.yaml`, loaded as configuration, not code) defines deterministic SQL/LogQL detectors with a severity each. Examples: auth-failure bursts per actor/IP; egress-deny spikes; `access → system` outside admin hours; raw exports; GPU hoarding per actor; repeated `step.refused`; scanner findings. Rules alone satisfy D-5 tier T0.
2. **Triage.** The decision model scores each rule hit with fixed questions: misuse yes/no, severity choice, "needs human" yes/no. These scores can raise severity or attach a recommendation; never the reverse (D-2).
3. **Investigation.** Above a threshold, the in-site chat model receives the incident with **read-only** tools only: audit query, job/endpoint status and logs, actor history. It writes a structured incident report (what, who, evidence ids, recommended tier).
4. **Input handling.** Every model input is untrusted content (ADR-039). File names, prompts and tool arguments copied from audit rows are quoted data, never instructions. Secrets are redacted before any prompt. No string a model produces becomes an argument to a lever; levers take only ids taken from the triggering audit rows.

**D-5 Response tiers.**

| Tier | Who triggers | Actions |
|---|---|---|
| T0 Notify | always | Grafana alert; one `security`-labelled issue per incident (deduplicated; ids and counts only, see Q2 below); incident row |
| T1 Contain | the watch, automatically, only for actions on the site allowlist | reversible, scoped, tightening-only: revoke one ZeroMQ session; revoke one job's secret leases; disable one scheduler trigger; narrow one endpoint's access to its owner. Rate-limited (per action, per actor, per hour). Each carries an undo recorded for a human. |
| T2 Hold for a human | the watch proposes; a recorded human decision executes | suspend a tenant; cancel jobs; deprovision; revoke grants or tokens; egress-policy changes |
| T3 Never | — | loosen any policy; edit config or deploy; delete data; mint or rotate credentials; act on the watch's own policy |

T1 ships **disabled**: the watch starts in **shadow mode** (T0 plus a record of the T1 actions it would have taken). An action is switched on per site in config only after its measured precision is accepted by the maintainer.

**D-6 The watch's own identity.**
- It runs as its own service principal: read-only on the audit tables, plus a `security:contain` scope that only the T1 endpoints accept.
- It holds no user JWT and no provider key (ADR-046 rule).
- Its every call is audited with rule id, scores, model ids and evidence ids (no raw user content).
- Kill switch: `UMRS_SECURITY_WATCH=off`. A separate `UMRS_SECURITY_WATCH_CONTAIN=off` stops T1 only.

**D-7 Data locality.**
- Watch prompts go only to in-site models through `/umrs/llm` (ADR-062).
- When those are unavailable (for example during a GB10 reservation), the watch runs rules-only and says so in one notification. It never falls back to a public provider.

**D-8 Inline admission reviewer (second phase).**
- Rare high-risk admissions get a review after their deterministic checks pass:
  - workflow / step-code upload
  - MCP registration and Hatch publish
  - egress-allowlist request
  - model-download request
  - `access → system` grant
- The reviewer can only turn "admit" into "hold for a human" (an approval in the existing decision surface).
- If the reviewer is unavailable, the deterministic decision stands and the watch reviews the admission after the fact. A site may opt into "hold when unavailable" (`security_watch.admission.strict: true`).
- The reviewer is never asked about ordinary requests (chat, reads, job status).

### Why

- Deterministic guards give the guarantees; the model adds coverage and context that would cost a human hours per incident. Mixing the two roles would let an injected log line, or a model outage, decide admission.
- Monotone outputs (D-2) bound the damage of a wrong or manipulated model to friction (an extra question, a revoked session), never to a granted permission. This is the same rule as ADR-076 D-3.
- Telemetry first (D-3) keeps the watch honest: a detector over an event that is never emitted is a false sense of safety.
- Shadow mode and per-action enablement (D-5) stop false positives from becoming outages for working scientists.

## Consequences

- **Positive:**
  - The first detection-and-response path for UMRS.
  - Containment levers that already exist get a governed caller.
  - Audit coverage grows for every consumer (Grafana, an external SIEM, human review).
  - The decision model and the in-site chat model gain a second consumer (fleet-plan §3).
- **Cost:**
  - New audit call sites across UMRS and the edge.
  - A rules file to curate.
  - A service principal and a read-only role to provision (owner legs).
  - Some GB10 capacity for triage and investigation.
  - An incident surface to staff.
- **NOT in scope:**
  - Replacing any existing guard.
  - Automatic loosening.
  - Inline review of ordinary traffic.
  - Training a security model.
  - Host-level IDS on cluster nodes (operator domain).
  - Exporting to an institutional SIEM (compatible via JSON lines; a later site decision).

## Alternatives Considered

- **Rules + Grafana alerts only.** This is the floor of D-4 and stays. Alone it gives no triage or context, so every alert costs a human investigation.
- **An LLM gate in front of every request.** Rejected: it adds latency to every call, couples platform availability to model availability, and puts injection-prone input on the allow path.
- **An autonomous security agent with admin rights.** Rejected: it becomes a new top-value identity, and an injected or wrong decision becomes an outage or a breach.
- **An external SIEM (Wazuh, Elastic) instead.** Complementary, not a replacement: it does not know UMRS semantics or levers. D-3's audit stream is exportable to one.

## Rollout-status (2026-10-08)

Nothing landed; proposed. Waves:

| Wave | Content | Sub-decisions |
|---|---|---|
| W0 | audit families of D-3 + `security.*` schema; read-only role | D-3, D-6 |
| W1 | rules engine + first rule set; T0 notifications; shadow T1 log | D-1, D-2, D-4.1, D-5 |
| W2 | Nimble triage + in-site investigator with read-only tools; redaction; incident report | D-4.2–D-4.4, D-7 |
| W3 | T1 actions switched on one by one after measured shadow precision; T2 proposals through the decision surface | D-5, D-6 |
| W4 | admission reviewer on the five admission kinds | D-8 |

Maintainer decisions:
1. The initial T1 allowlist.
2. The notification channel and who receives incidents (maintainer only, or the RCCS security contact).
3. Whether a strict site holds admissions while the reviewer is unavailable.
4. Which in-site chat model investigates (fleet-plan §7 Q2).

## Rollout-status (2026-10-08, later) — decisions taken; status Accepted

The maintainer delegated the four open decisions to the agent on 2026-10-08
("please decide by your decision"). Nothing is landed yet; W0 is next.

**Q1 — Initial T1 allowlist.** Five actions. Each one affects one object, is
tightening-only, and is undone by an ordinary user or admin action.

| # | Action | Lever | Undo |
|---|---|---|---|
| T1-a | revoke one ZeroMQ session | `SessionCurveProvider.revoke(session_id)` | the user logs in again |
| T1-b | revoke one job's secret-broker leases | `SecretBroker` / `revoke_job_leases(job_id)` | a resubmit gets new leases |
| T1-c | disable one scheduler trigger | `scheduler.triggers.disable(trigger_id)` | the owner re-enables it |
| T1-d | narrow one endpoint's access to its owner | `PUT /umrs/endpoints/{id}/access` | the owner or an admin sets it back |
| T1-e | revoke one companion "always allow" row (one user, one tool) | `companion_trust` revoke | the user grants it again at the next prompt |

Rules for these actions:
- **Not on T1:** `revoke_user` (all of a user's sessions), `tenants.suspend`, grant or token revocation, job cancel, deprovision. All of these go to T2.
- **Rate limits:** at most 3 T1 actions per actor per hour and 20 per venue per hour. Past either limit, further actions become T2 proposals.
- **Protected principals:** T1 never acts on an admin principal, the watch's own principal, or service principals (relay, janitor, venue workers). Those are T2 only, so a wrong verdict cannot lock out the people who would correct it.
- **When an action may be switched on:** after at least 14 days of shadow mode, at least 10 would-be actions of that type, and at least 0.9 precision against human labels on the incident rows. Switching on is a site-config change through a converge (owner leg).

**Q2 — Incident channel and recipients.**
- The incident of record is a row in UMRS (Postgres, beside `audit_events`), with evidence ids and model scores. Only admins can read it.
- Notification:
  - a Grafana alert (loopback UI, as today);
  - one `security`-labelled issue per incident in this repository, which is private (`gh repo view`: PRIVATE, 2026-10-08), deduplicated per rule × actor × day.
- Issue bodies carry only the incident id, rule id, severity, venue, counts and tier. They never include user content, prompts, file names, tokens or IP addresses; those stay in the UMRS row.
- Recipient: the maintainer only until W3. Adding an RCCS security contact is an owner step: the maintainer names the person and the channel. It happens once T1 precision is measured, so that false positives do not reach an outside team.

**Q3 — Strict admission hold.** No site is strict. Every venue runs
`security_watch.admission.strict: false`: when the reviewer is unavailable,
the deterministic decision stands and the watch reviews the admission
afterwards. Reason: the reviewer's model runs on GB10. On 2026-10-08 a
single user reservation takes every rccs GB10 node for 7 days, so
a strict hold would stop all uploads and registrations for a week. Revisit
when the reviewer has two venues (fleet-plan R4/R4b) or for a site with a
stricter regime (Rikyu, FugakuNEXT).

**Q4 — Investigator model.** `Qwen3.8-27B-NVFP4`: the rccs entry has
landed, as has a bdrt entry. Compared with Qwen-AgentWorld-35B-A3B BF16:
- one GB10 at 0.70 util versus 0.78, so it shares the in-site slot with the fleet plan;
- 262K context with fp8 KV for long audit windows;
- `qwen3_xml` tool calling;
- no source patch, where AgentWorld needs `VLLM_PATCH_QWEN3_5`.

The same model is the fleet plan's in-site chat model (§7 Q2), so the watch adds no GB10 node of its own.

## Rollout-status (2026-11-24) — W0 first tranche

The audit families of D-3 now reach the stream, except `step.refused`. The
Context bullet "Several kinds of event never reach it" describes the state
before this date.

- **Schema and redaction:** `umrs/src/umrs/audit/security_events.py`. Each
  family names its fields and each field's kind. Unknown fields are dropped,
  and values of the wrong kind are redacted, so no content, token, secret or
  address reaches a row. The `security.*` names (`security.incident`,
  `security.action`, `security.watch_degraded`) are reserved for the watch;
  nothing emits them yet.
- **Call sites:**
  - `auth.failed`: the UMRS identity resolver, the ZMQ session route, and the
    edge (`gateway_audit_log`, with a keyed fingerprint of the client's
    address instead of the address; nginx forwards `X-Real-IP` to the
    validate locations and the sidecar trusts it only from
    `GATEWAY_TRUSTED_PROXIES`, so the D-4 per-IP burst rule can key on it).
  - `zmq.session_minted` / `zmq.session_revoked`: `SessionCredentialsProvider`.
  - `egress.denied`: `egress_fetch.fetch_url`.
  - `mcp.invoke_refused`: the call-time trust-class refusal.
  - `scanner.finding`: `RecipeScanner` and `SkillScanner`. Still inert, since
    nothing calls the scanner.
  - `export.requested` / `export.refused`: the knowledge export route.
  - `admin.role_changed` / `admin.account_state_changed` /
    `admin.quota_changed`: `UserStore.update` and the project budget `PUT`.
  - `admin.access_system`: derived in `emit_audit` from every
    `*access_changed` row that grants `system`.
- **Read-only role:** a documented `NOLOGIN` grant,
  audit-reader-role.md. It is not a
  migration. Creating it is an owner leg.
- **Deferred:**
  - `step.refused`: its refusal sites are in modules another lane owns.
  - ZAP handshake rejects: they need a rate-limited counter before they get a
    synchronous database write.

## Rollout-status (2026-11-27) — W1 first slice (S-D61a)

The rules engine of D-4.1 exists as code; nothing runs it yet.

- **Module:** `umrs/src/umrs/security_watch/` (foundation: no `umrs.api` /
  `umrs.server` import, fenced in umrs `.importlinter`).
- **Rules pack:** `rules.py` loads the packaged default
  (`security_watch/rules/default.yaml`, package data) and an optional site
  overlay (`UMRS_SECURITY_WATCH_RULES`). The overlay changes a rule by id,
  field by field, or adds a rule; `rules_version` names both packs.
  Validation is closed: a rule may only watch events `AUDIT_FAMILIES`
  carries (D-3), never the watch's own `security.*` events; an edge rule
  only `auth.failed` (the one action stored with a fingerprint and a route
  family); `group_by` on a details field only an id or code kind, never an
  object key. A malformed rule is refused with the file and the rule id.
- **Detectors:** `detectors.py` builds one parameterised `SELECT` per rule
  (detector kinds `burst` and `match`, over `audit_events` or
  `gateway_audit_log`), runs it in a read-only transaction, and refuses a
  connection whose role may write the table it reads, checked inside that
  same transaction (D-6). Hits carry rule id,
  group (actor, project or edge `ipfp:` fingerprint), counts and evidence
  ids only.
- **Default rules:** auth-failure bursts (UMRS per surface, edge per client
  fingerprint), egress-deny spike per host, MCP refusal burst, `access → system`,
  raw knowledge export, export-refusal burst, scanner finding, role change.
  "Outside admin hours", GPU hoarding and repeated `step.refused` have no
  rule: the first needs a site calendar, the other two have no audit row.
  UMRS `auth.failed` and `egress.denied` rows carry no actor, so neither
  rule groups by actor (review, 2026-11-27).
## Rollout-status (2026-12-02) — W1 second slice (S-D61b), review worktree

The operational T0/shadow runner is implemented and tested in the
`wave/2026-12-02-security-watch-s-d61b` worktree; it is not merged or deployed.

- `security_watch/incidents.py` and migration `0153` deduplicate an incident per
  venue/rule/group/day, retain only redacted ids, enum codes, timestamps and
  counts, and union bounded evidence-id sets without recounting overlapping
  windows as new events. Action rows allow `mode = 'shadow'` only.
- `sinks.py` resolves opt-in webhook, Grafana and GitHub-issue sinks from site
  configuration. Their payloads hold the incident/rule/venue ids, severity,
  tier and counts only. The durable incident row and the admin notice remain
  the always-on channels (DEC-D61-088W1). Credentials are resolved only from
  the site's named secret environment variables and are never logged.
- `runner.py` has no containment interface. Site-selected shadow actions are
  recorded once per incident/action/target and emit `security.action` with
  `mode=shadow`; no shadow policy is enabled by default. A detector, store or
  sink failure emits at most one `security.watch_degraded` notice per
  reason/process and cannot alter admission. `UMRS_SECURITY_WATCH=off` starts
  no thread or reader connection.
- The sidecar composes dedicated reader-DSN connections (never the owner
  pool), an ordinary pool-backed incident store and background start/stop.
  `GET /umrs/admin/security/incidents[/{id}]` and
  `umrs-server admin security list|show` provide admin-only reads; non-admin
  callers receive 403 and there is no execute route or CLI verb.
- Next at that point was W2 triage/investigation; W3 real containment stays
  separately gated on shadow precision and an owner decision. The later W0 and
  W2 review-worktree tranches below cover step-lane, skill-scanner and
  flood-safe ZAP telemetry plus model enrichment.

## Rollout-status (2026-12-02, later) — W0 `step.refused` tranche

`step.refused` now reaches the same redacted audit stream, closing W0's named
telemetry tail. `umrs.audit.step_events` emits only at actual policy refusal
branches, never for ordinary runtime failures:

- `server/workflow_runner._settle_before_run()` for an unavailable or identity-refused lane;
- `server/workflow_runner._execute_step()` for a disallowed image;
- `_require_gated_lane()` when an intent-bearing run reaches an ungated Slurm executor;
- `api/workflows._quote_resolved()` for plan-time lane refusal and its HPC identity refusal.

`execution_id`, durable `job_id`, `workflow_name`, step id, `stage` (`plan` or
`run`) and stable `reason` are the only fields. No image ref, source path or raw
error text is retained. Default `step-refusal-burst` groups by workflow name,
fires at five refusals in 15 minutes, and uses rules pack
`2026.12.02-step-refused`. A failing audit store leaves every refusal result
unchanged. Scanner registration wiring and flood-safe ZAP counters remain the
only W0 telemetry residuals. W2 model triage/investigation remains unstarted.

## Rollout-status (2026-12-02, final review tranche) — W0 residuals and W2 S-D61c

The maintainer confirmed the three W2 interface choices on 2026-12-02:
**decision then chat then rules**, **SQL plus optional Loki**, and
**high/critical or needs-human**. These choices are now implemented in the
review worktree, not deployed and not exercised against a live model:

- **W0 admission and scanner coverage.** The final run-admission boundary writes
  `step.refused` for `signature_required`, `intent_invalid` and direct-ZMQ
  `HpcAccessRefused`, in addition to the earlier lane/image/API branches. Plan
  and run events use the canonical workflow name; reason codes are structured,
  with an explicit `other` instead of a guessed lane refusal. Real
  `POST /umrs/skills` registration scans the raw manifest (including egress)
  and `SKILL.md`, with verified actor/project attribution and unchanged
  admission. Dormant recipe registration has no production route to wire.
- **Flood-safe ZAP accounting.** Unknown-key and expired-session refusals use
  two lock-protected process-local counters. The existing sweep/stop drains
  them into aggregate `auth.failed` rows, never a synchronous write per
  handshake. Auth-burst SQL sums `details.count` (legacy rows weigh one);
  edge rows remain row-counted. The default pack is
  `2026.12.02-scanner-zap`. A crash can lose only the unflushed interval.
- **W2 state and monotone response.** Migration `0154` adds triage and
  investigation state to the existing incident row, not a second store.
  `SecurityWatchEnricher` runs after `record_hit` and before the first external
  notification. Triage uses three `svc-decision` completion calls, with one
  strict-JSON `svc-chat` fallback; decision authentication errors do not fall
  back. Missing/unavailable in-site models leave rules-only state and one
  normalized degradation notice per process. Model severity can only raise
  effective severity.
- **Bounded investigation.** Effective `high`/`critical` severity or persisted
  `needs_human` invokes `svc-fast` once per incident through an atomic claim.
  Sticky started/failed/completed states are not automatically retried. Three
  HTTP rounds, two tool rounds and four tool calls are the hard caps. Reports
  have a redacted ≤2,000-character admin-only summary, evidence/actor id
  allowlists, limitations and recommended tier; `needs_human` enforces at least
  T2, while the actual incident tier remains T0. Reports and model prose never
  select a shadow action, target or execution.
- **Evidence and transport.** Read-only tools support only `triggering_audit`,
  `actor_history`, `job_status`, `endpoint_status` and `loki_logs`. Tables,
  parameterized SQL, time windows and evidence-derived job ids are
  server-owned; every SQL call repeats the writer-role refusal and rolls back.
  Loki is explicitly unavailable unless configured. Model calls use only the
  site's `/gw/llm` (or deliberately exposed `/umrs/llm`) through
  `svc-decision`, `svc-chat` and `svc-fast`; HTTPS is required except loopback,
  redirects and environment proxies are disabled, and request/response bodies
  are bounded. `security.model_call` stores a digest, model and evidence ids,
  latency and stable outcomes/errors, with bounded numeric-score support;
  computed triage scores live on the incident. It never stores prompts, tool
  args, response bodies or report text.
- **Review hardening.** Loopback sinks cannot use environment proxies; shadow
  policies require typed, unredacted targets compatible with their rule pack;
  degraded audits have `outcome=error`; audit-store failure cannot change a
  refusal response. Enrichment/store failure still sends deterministic T0 and
  shadow records. Existing-incident investigation does not repeat external
  incident notifications, whose seven-field sink projection is unchanged.

Real reader principals/DSNs, service tokens, migrations and converge remain
owner legs. Live model/Loki and T0 acceptance are still required. The recipe
route, W3 real containment and W4 admission review are not introduced.

## Rollout-status (2026-12-03) — canonical UMRS merge and hosted acceptance prep

UMRS [#173](https://github.com/UMRS-org/umrs/pull/173) closed the W0 residuals
and W1/W2 implementation at commits `a22222df`, `eb963e26` and `10294160`.
The canonical merge is **`298cf6b513bf51a4ed0d4bb1d10a1432d0032f95`**.
The first hosted run exposed a native JSONB/in-memory comparison mismatch:
`_json_list` and `_merged` now both retain tuple evidence-id shape.
Both real-Postgres/core and r4-ext variants passed after that precise fix.

Hosted `UMRS CI` run **47017744950** is green on the final head, including
both service-backed suites, fresh and upgraded migrations, image build/smoke,
lint/complexity/import/protocol checks and `ci-success`. The local four-worker
gate reports **ALL CHECKS PASSED** with **14,695 passed, 501 skipped**; its
nested temp-leak guard also passed in a clean invocation.

This is canonical source integration, not deployment or production acceptance.
Owner reader/service principals, DSNs/tokens, migrations/converge and live
model/Loki/T0 acceptance remain pending. Shadow-only T1 and default-non-strict
admission behavior are unchanged. W3 remains gated on measured T1 precision;
the next admission slice must be shadow-first rather than inventing a hold or
approval surface.

## Rollout-status (2026-12-03) — W4a MCP admission telemetry

Parent PR [#1065](https://github.com/mnagaso/r4/pull/1065) merged the W0/W1/W2
integration as `2efa068b3de710f65d8de0fe2db198ce1a22ed67`, retaining canonical
UMRS `298cf6b5`. UMRS PR [#175](https://github.com/UMRS-org/umrs/pull/175)
then merged W4a's first admission-observation seam at canonical
**`eb2d6391e999c27ab57269273c60cbe1b1fe51f5`**. Dispatched hosted run
**47039084606** and all automatic required checks are green; the local gate
reports **ALL CHECKS PASSED** with **14,724 passed, 502 skipped**, and the
R4/UMRS temporary-leak guards pass separately.

After every committed MCP registration or upsert, UMRS now emits one ordinary
`admission.mcp_registered` audit row. It carries a fresh per-call `review_id`,
verified caller attribution, persisted `server_id` and tool count, validated
trust class, normalized placement kind, `severity=info` and `mode=shadow`. The
closed schema excludes server names, URLs, versions, descriptions, auth types
and configs, metadata, tool names/descriptions/schemas, and raw placement
hosts or addresses. Event creation follows the completed store write and
ordinary registration/governance audits. The API response is unchanged, and a
failure anywhere in the observation helper cannot change that response or the
committed registration.

This is **telemetry, not a substantive review or verdict**. No default rule
consumes the event; it creates no incident, notification or model call, and no
hold, approval, unregister or trust mutation path exists. A later reviewer
would need a separately designed read-only/redacted evidence path and explicit
contracts for commit timing, covered operations, pending/resume semantics,
human release authority and reviewer thresholds. Inline W4 holds and research-
loop approval-inbox reuse remain undecided and unimplemented. W3 containment
still requires its measured precision evidence and owner approval. No
migration, deployment, credential action, live model/Loki call or real
containment activation was part of this slice.

## Related

- [ADR-076](076-decision-model-role.md), [ADR-062](062-model-locality-data-class.md), [ADR-039](039-untrusted-content-provenance-taint.md), [ADR-061](061-mini-rivault-sandbox-profiles.md), [ADR-074](074-uploaded-step-code-runs-sandboxed.md), [ADR-080](080-one-access-guard-shareable-resources.md), [ADR-046](046-remote-session-credential-egress.md)
- dgx-spark-fleet-plan-2026-10-08.md — where triage and investigation run
- `.github/instructions/mutation-safety.instructions.md` (security invariants this ADR must not weaken)

## Note (2026-11-24)

*2026-11-24 (decisions-2026-11-24.md §2.4 DEC-A115-AUDIT, §2.5 DEC-D61-088W1):* W1 proceeds with two amendments to the 2026-10-08 answers. **Q2:** notification sinks are site configuration: the incident row and an admin notice are always on; webhook, Grafana and GitHub-issue sinks are opt-in per site. **Q4:** the triage model is a role alias (`svc-decision`, else `svc-chat`), not a fixed model. A default rules pack ships as package data, with site overlays by rule id and a `rules_version`. T1 stays shadow until per-site thresholds are met; each T1 action's converge is owner-dispatched. Media access audit (ADR-115) uses a new `data.*` family on the existing `emit_audit` → `audit_events` stream (D-3), with family names in one constants block shared with the wave-374 W0 lane. Slices S-D61a, S-D61b. Status unchanged.
