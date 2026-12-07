# ADR-122: A user serves their own model on an HPC site, and limits who may call it

**Status:** Accepted (2026-12-04; maintainer: "users own model need to be able to be serving on hpc sites. at the same time accessibility boundary need to be able to be limited to be a user/project if allowed"; sub-decisions recorded by the agent under the 2026-09-24 delegation)
**Date:** 2026-12-04
**Relates to:**
- [ADR-078](078-endpoint-access-scopes.md) and [ADR-080](080-one-access-guard-shareable-resources.md) (amends ADR-078 D-1: the owning project is no longer always implicit).
- [ADR-109](109-vision-service-and-routed-endpoints-for-steps.md) and [ADR-110](110-self-service-step-images.md) (amends "user models run in the step, not as endpoints": the step route stays, an endpoint route is added; amendment 2 bounds the lifetime of ADR-109 D-4 trigger-started endpoints on a capped site).
- [ADR-112](112-user-hpc-accounts-gated-delegation.md) (D-2 unchanged: serving stays on the platform lane).
- [ADR-106](106-service-model-tier.md) (the shared service tier is untouched).

## Context

Since 2026-12-04 every front offers `user_account` ([Chapter 31](../user-manual/31-own-hpc-accounts.md)), so a person's workflow steps can run under their own login. Two questions followed from the maintainer: how is a service model still shared, and where does a user put a model of their own. Service models need no change: every endpoint runs on the platform lane (`umrs/src/umrs/orchestrator/remote_slurm_backend.py:412`, "Always the platform lane") and is reached through UMRS, never through the person's login. A user's own model does not work today, for four verified reasons.

1. **No place of one's own.** `POST /umrs/models/stage` and `/download` write to `/shared/users/{user}/models/{name}` (`umrs/src/umrs/api/models.py:998`, `:1764`), a path no connected cluster has. The fronts replace the default allow-list with operator directories; a pattern without `{owner_id}` admits user scope for any owner (`model_registry/store/path_validator.py:148-151`), so every user may register a path in the operator's directory and none has a root of their own. `storage.user_model_path` is empty on rccs, bdrt and octopus and is the operator's directory on ai4s.
2. **Staging runs in the wrong place.** Every download runs inside the UMRS server on the front host (`jobs/model_download.py`), not on the cluster that will serve the weights.
3. **Owner-only access is impossible.** `endpoint_scopes` always adds `project:<owning project>` (`orchestrator/endpoint_access.py:67-75`). Any member of the project routes to an endpoint that serves another member's user-scope model. Warm reuse runs before the model-scope check (`api/endpoints.py:3357` before `:3383`), so a same-project `endpoint up` of the same name returns that endpoint.
4. **Name resolution ignores the caller.** `_entry_from_store` looks a model up by name with an admin context and takes the first row by scope order (`api/endpoints.py:1480-1505`): a system model shadows a user model of the same name, and of two users' models with one name the second owner is refused.

Also verified: a non-admin may name another user as `owner_id` at registration (`api/models.py:904` with `acl.py:137-152`); the compute-node caller-roots gate exists only in the canonical wrapper, not in `umrs/deploy/ai4s/serve.slurm`.

## Decision

**D-1. An own model is a user-scope catalog entry under the owner's model root.** Each site declares `storage.user_model_root`, a template that must contain `{owner_id}` (for example `/data1/<group>/umrs_user_models/{owner_id}`). User scope is admitted only under the caller's own expansion of it. The placeholder-free operator patterns admit system scope, and user scope for admins only. A non-admin registers only as themselves.

**D-2. Staging runs on the cluster.** `r4 model stage hf:<repo>` submits a download job on the site, writing under the D-1 root: under the person's own login when the project is linked there (USER_WORK lane, ADR-112), else under the platform login. `r4 model register --path` keeps registering weights already in the root. The in-process download on the front is retired for remote sites.

**D-3. An own model is served as an endpoint.** `r4 endpoint up --model <own model>` is open to every registered user. It runs on the platform lane (ADR-112 D-2 stands: the gate has no serve verb and no forwarding), charged to the Slurm account recorded for the user, within a per-user cap on concurrent own-model endpoints and the site's TTL cap. The model directory is bound read-only; the caller-roots gate includes the D-1 root and is added to the ai4s serve script. Serving under the person's own login is not decided here; it needs a gate serve verb and a tunnel the person's login owns.

**D-4. The access base of an endpoint is `owner` or `project`.** The row records `access_base`. With `project` (rows without the key; today's rule) the owning project is implicit. With `owner` the implicit scope is `user:<owner_id>` and the owning project is not included. The stored ADR-078 `access` list adds to either base. An endpoint that serves a user-scope model starts with base `owner`; one that serves a project or system model starts with base `project`. The owner may widen (`--access project:<id>`, `user:<id>`, `circle:…`) or narrow (`r4 endpoint access <id> --owner-only`) at any time. A site may cap this with `scheduler.own_model_endpoints.widest_access` = `owner` | `project` | `any` (default `project`): above the cap, widening is refused. `system` stays admin-only. Lifecycle writes on an `owner`-base row belong to the owner or an admin, not to the project.

**D-5. Enforcement is fail-closed in the registry.** Project-keyed selection (`get`, `select_endpoint`, `list_all(project_id=…)` used for routing, model lists, warm reuse and step routing) never returns an `owner`-base row; such a row is reached only through the caller-aware path, which checks the D-4 list. Lifecycle and operator listings name the rows explicitly. The model-scope check precedes warm reuse. Name resolution prefers the caller's own user model, then the project's, then system.

### Why

The model catalog already says a user-scope model is "visible only to owner"; an endpoint that hands it to the whole project contradicts that. Making the registry skip `owner`-base rows by default means a routing path that nobody audited fails closed. Serving stays on the platform lane because the request path (UMRS proxy, site service key, platform-owned tunnel) cannot run under a person's login without a new gate verb, and the boundary the maintainer asked for is about who may call, not who submits.

## Consequences

- A user can bring a model to a site, serve it, and keep it to themselves or one project.
- The step route for user models (ADR-110) stays; this adds the endpoint route.
- Cost: every project-keyed consumer of the registry is touched once (about 25 call sites); a per-site directory must exist and be writable by the staging identity.
- NOT in scope: serving under the person's own login; user-supplied serving images (ADR-110 I2–I5); billing changes beyond the account already recorded.

## Alternatives Considered

- **Keep user models in steps only (ADR-109/110 as written)** — rejected by the maintainer's decision: an interactive or shared model needs an endpoint.
- **A `private` flag checked at each call site** — rejected: about 25 routing paths; one missed path leaks. D-5 inverts the default.
- **Serve under the person's login now** — rejected for this ADR: no forwarding through the gate, and the proxy authenticates with a site key.

## Rollout-status (2026-12-04)

**S1 landed 2026-12-04** (UMRS #187, merged `a1e74a78`, plus the test fix #189 `725df239`; wave ledger 462); S2–S6 open. What S1 settled beyond the slice text:

- An own model's endpoint starts owner-base. The owner widens it up to the site cap `scheduler.own_model_endpoints.widest_access` (`owner` | `project` | `any`, default `project`). An unreadable site file reads as `project`, an unknown value as `owner`, and admins are exempt. Under cap `project`, a `user:<id>` entry naming someone other than the owner counts as above the cap.
- Every row records `metadata.catalog_ref` (`user:<owner>`, `project:<p>` or `system`). Reuse and dedupe match on it, so another person's model of the same name is never reused. Rows from before S1 carry no `catalog_ref`: they serve a user model only to its owner, and the cap does not apply to them.
- A workflow run that needs the triggering user's own model starts the endpoint owner-base, not open to the project. The run's own steps reach it as that user.
- A `cleanup` job is admitted only for an endpoint the caller may manage (owner, or same verified project under `may_manage`), on both ZMQ and REST. This closed a hole in which a non-admin could remove any endpoint by job id.

Slices as planned: **S1** access base + registry fail-closed + scope check before warm reuse + caller-aware name resolution (D-4, D-5); **S2** `user_model_root`, validator, registration owner check (D-1); **S3** staging job on the cluster (D-2); **S4** per-user cap, caller-roots on ai4s, CLI flags and manual (D-3); **S5** live receipt on RIKYU: a normal user stages, serves owner-only, a project member is refused, then admitted after widening.

## Amendment 1 (2026-12-04): the execution-authority frame decides D-2 and D-3

**Maintainer, 2026-12-04:** UMRS is "now not a data pipeline" but the mechanism by which a researcher safely delegates their own HPC account to R4, as one consistent execution-authority model: *User Authorization → Cryptographic Delegation → Verified Workflow → HPC Execution → Auditable Usage*. Other open points were left to the agent.

Read against that frame, D-3 as first written is the wrong end state: a person's own model, staged and served under the platform login, is work that no one signed and that the person's site sees as someone else's. Decided:

- **D-3a (replaces the lane sentence of D-3).** The end state for an own-model endpoint in a linked project is the person's own login: a signed endpoint intent, checked by the person's gate, with its GPU time in the usage ledger (ADR-112 waves B–D; ADR-112's B2 deviation note says signed endpoints and the forwarder checks exist for a later wave that proposes them). That wave is slice **S6** here. Serving under the platform login remains for projects that are not linked, and is the only path until S6 lands; it is labelled as such to the user at `r4 endpoint up`.
- **D-2a.** Staging in a linked project runs only under the person's login, through the gate, as a signed intent that names the source repository and revision and the target directory under the D-1 root. Platform-login staging is for unlinked projects.
- **D-6 (new).** Every own-model act leaves an attributable record: who registered, staged, served and re-scoped, under which login, with which signed intent when one exists. The access boundary of D-4 and D-5 is unchanged: it governs who may *call*; the lane governs who *runs*.
- **Order.** S1 (access boundary) first, unchanged, because it closes an open exposure. Then S2, S3, S6, S4, S5.

## Amendment 2 (2026-12-04): a user's endpoint has a bounded serving window on a capped site

**Maintainer, 2026-12-04:** users must control how long their endpoints serve on RIKYU (ai4s); the decisions below were delegated and are recorded by the agent. D-3 said an endpoint runs "within the site's TTL cap"; no such cap existed. Verified at the umrs pin `97a5d086`: every endpoint job asks Slurm for the site `time_limit` (96 h on ai4s; `remote_slurm_backend.py`, sbatch builder); `ProvisionRequest.ttl_sec` has no maximum; `expires_at` counts from registration, not READY (`endpoint_registry.py`); the janitor adds 600 s whenever fewer than 120 s remain while the job lives (`janitor.py`, `_auto_extend_ttl`); and the trigger-time ensure of ADR-109 D-4 provisions with `ttl_sec=0`, which never expires. A user endpoint on ai4s therefore served until its 96 h walltime or a manual `r4 endpoint down`.

**D-7. Serving window.** Four flat `scheduler` keys (flat because the site loader drops unknown nested scheduler keys): `serve_default_sec`, `serve_max_sec`, `serve_load_margin_sec`, `serve_min_sec`. `serve_max_sec` = 0 (the default) means off, and the site behaves as before. On a site with `serve_max_sec > 0`, a provision by a non-admin caller resolves its window:

- the request's new optional `serve_sec`; else `ttl_sec` when it is neither 0 nor 3600 (3600 is the old client default and means "unset"); else `serve_default_sec`;
- a window below `serve_min_sec` is raised to `serve_min_sec`; a window above `serve_max_sec` is refused with 422, whose detail names the ceiling in seconds and the `--for` flag;
- `ttl_sec=0` (no expiry) resolves to the default window;
- the endpoint's metadata records `serve_sec`, `serve_ceiling_sec` (= `serve_max_sec`) and `hard_deadline: true`.

Admin callers and uncapped sites keep today's behaviour exactly, except for a request that names `serve_sec` (D-13).

**D-8. Walltime.** A hard-deadline endpoint asks Slurm for `--time = min(site time_limit, serve_ceiling_sec + serve_load_margin_sec)` and sends no `--time-min`. Slurm counts from job start, model load included; the margin keeps load time from eating the window a user can still extend into.

**D-9. The clock starts at READY.** On the first transition to READY (the first-READY branch of `update_status`, so a row that went DEGRADED first counts too), a hard-deadline row sets `expires_at = ready_at + serve_sec` and `metadata.serve_ceiling_at = ready_at + serve_ceiling_sec` (ISO-8601 UTC). Before READY nothing expires on the window, so a long queue costs the user nothing.

**D-10. At the deadline the endpoint stops.** The janitor never auto-extends a hard-deadline row. The normal TTL cleanup reaps it at `expires_at`: `backend.cleanup` cancels the Slurm job, the row is removed, and the log reason is `deadline`. A step in flight at that moment loses its endpoint and fails.

**D-11. Extend, up to the ceiling.** `POST /umrs/endpoints/{job_id}/extend` with `{"add_sec": <int > 0>}`. The guard is the one `down` and `stop` use: owner, project manager (on a `project`-base row) or admin; anyone else gets the existing constant refusal. 409 when the row has no `hard_deadline`, when it is co-served, or when `expires_at` already equals `serve_ceiling_at`. Otherwise the new `expires_at = min(expires_at + add_sec, serve_ceiling_at)`, and the answer is `200 {job_id, expires_at, serve_ceiling_at, serve_remaining_sec, granted_sec}`. The gateway passes the route through like `/used` and `down`.

**D-12. What users see.** Endpoint status and list payloads add `hard_deadline` (bool), `serve_remaining_sec` (int or null) and `serve_ceiling_at` (string or null). The CLI: `r4 endpoint up --model <m> --for 30m|2h|90s` (and the same `--for` on `r4 up`) sends `serve_sec`; `r4 endpoint extend <id> --by 30m`; `r4 endpoint status` and `list` show the time left and the ceiling. Durations take `s`, `m`, `h` or plain seconds. When `--for` was sent and the reply is an endpoint record without a deadline (a running endpoint the server reused), the client says the window was not applied and names `r4 endpoint down`.

**D-13. A named window is honoured on every site (maintainer, 2026-12-04, "option 1"; UMRS #195).** D-7 left `serve_sec` ignored for admins and on uncapped sites, so `--for 2h` on rccs, bdrt or octopus silently ran until `down`. Now a request that names `serve_sec` gets a hard deadline on every site and for every caller: the clock starts at READY (D-9), the janitor does not renew it (D-10), `extend` moves it (D-11). Where the site sets no `serve_max_sec`, the ceiling is the site's Slurm `time_limit` (30 days when the limit is 0, `UNLIMITED` or unset), with no load margin; a window above it is refused with 422. A request without `serve_sec` is unchanged: no default window and no minimum on an uncapped site or for an admin.

**Decisions delegated by the maintainer (2026-12-04), with reasons:**

1. **RIKYU (ai4s) values:** `serve_default_sec: 3600`, `serve_max_sec: 14400`, `serve_load_margin_sec: 1800`, `serve_min_sec: 300`. RIKYU charges per GPU-hour, so an hour by default and four at most bound what a forgotten endpoint costs; 30 minutes covers loading a large model; 5 minutes is the shortest window worth a Slurm job. All keys default to 0 (off), so rccs, bdrt and octopus are unchanged.
2. **Who runs and who pays.** Bounded user serving runs on the platform login and is charged to the user-store `slurm_account`, else the site `scheduler.account`: today's endpoint lane (D-3, ADR-112 D-2). This conflicts with ai4s allowing only `user_account` for work; it is accepted as a **known gap** until ADR-112 adds a serving lane on the person's own login (D-3a, S6).
3. **Admins are not capped** (no default window and no ceiling below the site limit; a window an admin names is honoured, D-13). Pools and rosters, the always-on service and decision models, keep the 96 h walltime. A cap on admins would stop them silently; the cost problem is ad-hoc user endpoints.
4. **Trigger-time ensure stays on.** The step endpoint ensure (ADR-109 D-4) keeps its `ttl_sec=0`; on a capped site that resolves to the default window, so a workflow-started endpoint is finite (1 h on RIKYU) and then stops. Turning ensure off for ai4s alone would need per-front environment plumbing, because `UMRS_STEP_ENDPOINT_ENSURE` is one process switch. This amends ADR-109 D-4 "Lifetime is unchanged": on a capped site a trigger-started endpoint ends at its window, not at the Slurm `--time`.
5. **Vision host legs are the maintainer's.** The aarch64 `umrs-vision` image, the SAM3 weights (gated licence and download) and staging them on the site. The RIKYU vision wrapper ships unselected until the site config names it.
6. **Deferred to a later slice:** idle stop (step traffic goes through the compute-node forwarder and never calls `mark_used`, so idle detection needs a hold from the workflow runner first), a GPU-hour ledger and budget for endpoints, and serving on the person's own login.

**Known gaps.** Platform-login charging until ADR-112 serves on the person's login (decision 2); no idle stop (decision 6); vision on RIKYU waits for the host legs (decision 5); a hard deadline can end an endpoint in the middle of a step (D-10).

**Rollout.** Code lands in UMRS (D-7 to D-11) and the r4 client (D-12) with this amendment; ai4s takes the values through its site config and a converge. Nothing is deployed by this amendment.

## Related

[Chapter 31](../user-manual/31-own-hpc-accounts.md); [Chapter 6](../user-manual/06-endpoints.md) (serving windows, amendment 2); wave ledger 2026-12-04 (457), (462).
