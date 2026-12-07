# ADR-123: A workflow step says how its model endpoint is started, how long it serves, and when it stops

**Status:** Accepted (2026-12-05; maintainer, 2026-12-04: "please propose the best as a datapipeline+preprocess gate", then "good plan" for the per-step policy with `keep: run` and `after_gate` defaults, "some times user's workflow has multiple steps requiring different model servings. can this case be supported?", and "users need to see the workflow status as cli command and tui both, to see the workflow composition with serving status for serving steps")
**Date:** 2026-12-05
**Relates to:**
- [ADR-109](109-vision-service-and-routed-endpoints-for-steps.md) D-4 (trigger-time ensure): amended. The ensure keeps its role and gains a per-step policy; "Not in scope: stop_with_run" is lifted.
- [ADR-122](122-own-model-serving-and-owner-access.md) amendment 2 (serving windows; D-13 `--for` on every site): every endpoint a run starts gets a finite window; amendment 2 decision 4 is qualified and decision 6's "a hold from the runner" is `keep: run` here.
- [ADR-112](112-user-hpc-accounts-gated-delegation.md): the policy never applies on `user_account` (gated) lanes; endpoint steps stay refused there.
- [ADR-113](113-workflow-versions.md) D-4: run-time overrides are pinned on the run like other parameters.
- [ADR-106](106-service-model-tier.md) D-3: the relay stays the one owner of service-replica lifetime; this ADR never starts, tags, leases or stops a service replica.
- [ADR-104](104-one-mode-one-permission-decision.md): D-7's agent-session rule.

## Context

Today the trigger-time ensure (ADR-109 D-4) starts every endpoint a run's steps need at run start, with `ttl_sec=0`: on a capped site that is the site's default window, elsewhere the endpoint serves until `r4 endpoint down` or the Slurm walltime. It never stops with the run. For a data pipeline (ingest → quality gate → vision model → language model → report) that has three costs: every model starts before the gate has checked the data, so a rejected input still spends GPU hours; every model starts at once, so later models idle while earlier steps run and a three-model run can exceed a per-user quota; and nothing stops when the run ends. Verified while designing (UMRS `b0692c03`): the ensure runs the provision inside `asyncio.run`, which cancels the provision's own finalize task when it returns, so a run-started endpoint is not followed to READY until a restart reconciles it.

## Decision

**D-1. A step may carry an `endpoint` block.**

```yaml
- name: segment
  depends_on: [qc]
  requires: [vision]
  model: sam3.1
  endpoint:
    serve: 2h            # the endpoint's window (serve_sec); s, m, h, d or seconds
    start: after_gate    # at_trigger | after_gate | before_step
    lead: 10m            # before_step only
    keep: run            # run | window
    variant: fp16        # optional; the endpoint key is (model, variant)
```

Unknown keys, `lead` without `before_step`, a block on a gate step and malformed durations are refused at upload, naming the step. Workflows without the block keep today's routing, except D-3 and D-6.

**D-2. One endpoint per (model, variant) per run; consumers merge.** Steps that use the same key share one endpoint. Over all of a run's consumers of a key: the longest `serve` wins, `keep: window` wins over `run`, the longest `lead` wins. A step whose `serve` differs from the merged value gets a lint warning. Different keys are independent, so parallel branches start their own models.

**D-3. Every endpoint a run starts has a finite window.** `serve` is sent as `serve_sec` (a hard deadline from READY on every site, ADR-122 D-13). Without it: the site's `scheduler.run_endpoint_default_sec`, else `serve_default_sec`, else 4 h. A policy value above a capped site's ceiling is clamped with a note in the trigger echo; an explicit `--serve-for` above it is refused at trigger (422). Such an endpoint's walltime is its window plus `scheduler.run_endpoint_extend_headroom_sec` (1 h default), not the site's whole time limit.

**D-4. Start modes, per consumer.** Default: `after_gate` when the consumer has a gate step upstream, else `at_trigger` (maintainer). `at_trigger`: before the first wave, as today. `after_gate`: when every gate upstream of the consumer has passed; a rejected gate starts nothing. `before_step`: when the wave holding the consumer's latest predecessor starts and its upstream gates have passed (`lead` is recorded; v1 gives at most the predecessor's run time as lead). A step that reaches routing with its key not yet started starts it then and waits for it (catch-up).

**D-5. `keep: run` (default, maintainer) stops the endpoint after the run's last consumer of it.** The runner records interest (a lease per run, physical endpoint and dispatch); the janitor stops an endpoint through `service.deprovision` only when all hold: this feature started it for this run (attributed provision, owner matches), it has no lease from the same project, nothing is in flight, it has been idle for `run_release_linger_sec` (300 s), and it is neither a service replica nor a co-served row. The release and lease state live in their own row-locked table (`endpoint_run_release`, `endpoint_run_lease`), not in endpoint metadata, which is written whole. `keep: window` leaves the endpoint to its window. A run never stops an endpoint it did not start; a person who reuses a run-started endpoint (`up` warm reuse) adopts it, and `r4 endpoint keep <id>` (owner or admin) does the same.

**D-6. Provision finalize runs on the server's loop.** The ensure submits through a bridge to the server's main event loop, so the finalize task that follows a provision to READY survives the ensure call.

**D-7. Overrides at run time.** `r4 workflow run|trigger --serve-for D --keep-endpoints` send one reserved parameter, `endpoint_overrides`; it survives durable re-dispatch and is pinned on the run. A run started from an agent session may carry it only when the session's permission mode allows endpoint provisioning (ADR-104).

**D-8. What users see.** The trigger echo lists the plan (model, variant, serve, keep, start, notes). `GET /workflows/executions/{id}` and ZMQ status carry an allowlisted `serving` projection (v1), computed by the server as the run's own user in the run's own project (never widened for an admin reader):
- per endpoint, keyed `e1..` and stable across polls: its origin (started, reused, planned, refused, external, gone, unknown), what the run's user may see of it (full, shared, hidden), status, hard deadline and remaining window, keep and its source, and release state (`pending`, `releasing`). No host, port, URL or backend id; error text is redacted and capped.
- per step: its endpoint key and phase (routed, routing_error, gave_up, waiting with wait facts, not_run, deferred with the gates it waits for, planned).
- A missing key means an older server; `{"v":1,"unavailable":"record_not_in_memory"|"error"}` says the view could not be built; an empty block means no serving steps, and clients print nothing new.

`r4 workflow status` draws the step graph with a serving badge per serving step and a serving table; the classic TUI workflow overlay and the shell2 Graph viewer show the same badges. One golden file, `contracts/workflow-serving/v1/cases.json`, fixes the wording of both formatters (Python and TS).

## Consequences

- A gated pipeline spends no GPU time on input its gate rejects, and each model serves only while its steps need it.
- Existing workflows change in two ways: endpoints they start get a finite window (D-3), and with the `keep: run` default they are stopped after the run instead of serving on. A person who wants an endpoint to outlive a run says `keep: window`, passes `--keep-endpoints`, or runs `r4 endpoint keep`.
- A long manual gate holds a run's leases; the finite window bounds that.

**Known gaps.** Cross-project consumers of a shared run-started endpoint are best-effort; the plan quote does not price serving time; `lead` v1 semantics (D-4); `scheduler.run_endpoint_max_per_user` (a cap on concurrent run-started endpoints) is off by default.

## Implementation notes (2026-12-05: where the build departed from the text above, recorded per slice)

- **Reuse floor (S1).** An existing endpoint is reused for a run only when at least 90% of the requested window is left; otherwise a fresh one is started.
- **Keep route (S2).** A 409 keeps the `endpoints.conflict` code and carries its reason as the message's first token (`not_run_started: …`), so the protocol wire vectors are unchanged. A caller who may not manage the endpoint gets 404 before any other check, so another project cannot learn that an id exists.
- **Release (S2).** The janitor pass claims a row, marks it draining, then calls `service.deprovision`; a store error in a listing shows `release: null` and does not fail the listing.
- **Plan (S3).** A key fires once per run with the policy merged over all of its consumers; catch-up fires again only a key that is not fired and not in flight ("not fired": the ensure refused or failed, raised, or the interest lease answered releasing). A service answer always counts as fired, so the relay is asked at most once per run. `model`-only steps start `at_trigger` with no lease and no catch-up. `before_step` with no predecessor fires at run start. A step that pins nothing among several candidates is tracked under the joined candidate names and starts nothing, as before.
- **Residual (S3).** If a step of one key is routed to a physical endpoint only another key maps to, and that key's last consumer finishes while the step still runs, the run's lease drops under it; the janitor's in-flight and linger guards and the finite window bound this. `lead` stays v1 (stored, not timed).
- **Serving view (S5).** `deferred` (a step whose start condition does not hold yet) and origin `unknown` (a lookup that failed) were added to D-8's lists; a run that only its durable job knows (after a server restart) answers `record_not_in_memory` until a later slice recovers it.

## Rollout

| Slice | What | Where | State |
|---|---|---|---|
| S1 | schema and validation, serve, variant key, attribution, finite windows, main-loop finalize, trigger echo | UMRS | merged (UMRS #196) |
| S2 | `keep: run` release, leases, `POST /endpoints/{id}/keep`, janitor pass | UMRS + route inventory | merged in UMRS (#197); route inventory row with the parent pin |
| S3 | start modes and the per-run endpoint plan | UMRS | merged (UMRS #198) |
| S4 | client flags (`--serve-for`, `--keep-endpoints`), `r4 endpoint keep`, contracts, manual en+ja | parent | landed 2026-12-05 (ledger 473; server half already at UMRS `ee5d5ebd`) |
| S5 | serving status: server projection (UMRS #199), `r4 workflow status`, classic TUI, shell2 | UMRS + parent | server merged (UMRS #199); clients in the parent (PR #1093) |

The parent's UMRS pin moves to these commits at the r4-ops #5 cutover (the O-3 config migration); until then live servers run none of S1–S5, and the S5 clients print what they printed before.
