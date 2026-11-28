# ADR-062 amendment (2026-11-24): public providers through the deployment's proxy; no packaged institution

**Status:** Accepted (2026-11-24, maintainer delegation "I accept all" with the dual-mode frame; decisions DEC-037 and DEC-062-SITE of decisions-2026-11-24.md §2.3, written by the agent). This is ADR-062 amendment 2.
**Amends:** [ADR-062](062-model-locality-data-class.md) Decision 1 (`non_sensitive`: public providers "only through the front-end proxy") and [amendment 2026-10-15](062-amendment-2026-10-15-institutional-and-local.md) Decision 2 (the packaged institutional default)
**Relates to:** ADR-046 (keys never reach sandboxes or workstations), ADR-090 (stand-alone), ADR-097 (live membership), DEC-063 (one gated registry resolver), gap rows D-37, D-63

## Context

Verified on 2026-11-24 against parent `9a168420` and the UMRS pin `a4ca841a`.

- **The workstation dials public providers itself.** ADR-062 says public providers are reached only through the front-end proxy, but a workstation session calls them directly with the user's own key; amendment 1 left that open (its Consequences, gap D-37).
- **`umrs-infer` already gates sandboxes.** It checks a session lease per request (`umrs/src/umrs/infer_proxy/leases.py`: token, expiry, revocation, session id, egress IP, source), refuses a public-kind source for a sensitive project, applies a path policy per provider kind and logs usage (`infer_proxy/app.py`). It has no lease kind for a workstation.
- **The stand-alone graph has no proxy.** `deploy/standalone/compose.yaml` defines no `umrs-infer` service.
- **A local `sbatch` fallback remains.** `r4/src/r4/companion/tools.py` falls back to a local `sbatch` when the durable path is unavailable (line 1323), so R4 can still talk to a scheduler. *(2026-11-24, S-D37-1 verification: the block was already unreachable — the durable helper returned `None` only in armed sessions, which refuse first — so no submit ever reached it; it is now deleted and `hpc_submit` returns the nothing-submitted error naming the hosted or own UMRS.)*
- **The institution list is packaged in r4.** `r4/src/r4/source_locality.py:43` ships `PACKAGED_INSTITUTIONAL_HOSTS = {"api.rikyu.r-ccs.riken.jp"}`, and the stand-alone compose defaults `UMRS_INSTITUTIONAL_PROVIDER_HOSTS` to the same host (line 122). UMRS core already defaults to empty (`umrs/src/umrs/shared/project_data_class.py:44`, removed in U3 S6e).

## Decision

1. **Public providers through the deployment's `umrs-infer` (DEC-037, hybrid).** For a platform-bound project, public-provider calls go through the deployment's `umrs-infer` on a new short-lived lease of `kind=workstation`. That lease path applies the class gate, the path policy, the quota (typed 429) and the usage log, and the provider key is unsealed server-side; inbound client credentials are stripped. A server advertises the capability in connect-info as `public_via_proxy`; r4 uses the proxy only when it is advertised.
2. **Direct dial survives in two cases only.** A local-only project (no platform) dials directly, labelled as such. Against a server without `public_via_proxy`, r4 dials directly with a one-time deprecation notice.
3. **Every profile has the proxy.** The stand-alone graph gains `umrs-infer` and the `/gw/infer` edge route, so P1, P2 and P3 all have it.
4. **R4 never talks to a scheduler.** The local-`sbatch` fallback in `companion/tools.py` is removed; the error names the hosted or own-UMRS path (P1/P2). A self-hoster with a cluster uses P2.
5. **No packaged institution (DEC-062-SITE).** The packaged institutional default becomes empty in r4 and in the stand-alone compose (UMRS core already is). RIKEN fronts carry the list in r4-ops inventory; r4 uses the list stored from connect-info at login. With no list, an institution's endpoint counts as public: a sensitive project is refused, never leaked.

This replaces the earlier idea of site LiteLLM public deployments for this case: there is one proxy, `umrs-infer`.

## Consequences

**Hosted service.** Provider keys for platform-bound projects stop living on workstations once a front advertises `public_via_proxy`; usage and quotas are server-side. The r4-ops inventory edit for `umrs_front_institutional_provider_hosts` must land **before** the empty-default slice merges, or sensitive RIKEN projects lose Rikyu (refused by name, not leaked).

**Self-hosted.**
- **P1 stand-alone:** gains `umrs-infer`; a non-sensitive project's public calls go through it. No institution is trusted unless the user lists one.
- **P2:** as P1; cluster work goes through UMRS's step lane, never a local `sbatch`.
- **P3 institutional front:** declares its own institution list in its site configuration; nothing RIKEN-specific is inherited.

**Cost.** A workstation lease kind and an edge route to review; an extra hop for public calls; older servers keep the direct path with a notice for one transition.

**Not in scope.** Removing `UMRS_AGENT_LITELLM_URL` (a gated, deprecated exception under DEC-063 until an inventory check allows removal).

## Alternatives Considered

- **Keep direct dial for non-sensitive projects** — keys on workstations, no server-side quota or usage, and ADR-062 Decision 1 stays untrue.
- **Proxy only (no direct dial at all)** — breaks local-only use and every older server at once.
- **Site LiteLLM public deployments** — a second proxy beside `umrs-infer`.
- **Keep the packaged RIKEN default** — every self-hosted deployment would trust an institution it does not belong to.

## Rollout slices

From decisions-2026-11-24 §5: **S-D37-1** (W1, local `sbatch` fallback removed), **S-D37-2** (W2, client-boundary pins), **S-062-1** (W2, empty institutional default in UMRS and the stand-alone compose; after the [H] inventory leg), **S-D37-3** (W3, workstation lease and `/gw/infer` relay), **S-062-2** (W3, r4 packaged list empty), **S-D37-4** (W4, stand-alone gains `umrs-infer`), **S-D37-5** (W4, r4 routes through `/gw/infer` when advertised).

## Implementation note (2026-11-27, S-D37-3)

The workstation lease and the relay exist in code; nothing is deployed and `public_via_proxy` is not advertised yet (S-D37-4/S-D37-5 and the converge below).

- **Minting:** `POST /umrs/infer/leases` (edge `/gw/infer/leases`, behind `auth_request`) in `umrs/src/umrs/api/infer_leases.py`. Owner = the verified caller (never a body field, admins included); project through `writable_project_for`; sources named by the caller's own sealed-source names; a public source is refused (403, `source_class_refused`) unless the project reads `non_sensitive` or the host is on the site's institutional allowlist. TTL 60–3600 s (default 900), lifetime capped at issue so a renewal cannot stretch it, no egress IP. `DELETE /umrs/infer/leases/{id}` revokes the caller's own. The kind is stored as `secret_leases.tier = 'workstation'` (no migration).
- **Relay:** the edge `location /gw/infer/` (`gateway/nginx/conf.d/server.conf`) has no `auth_request` (the lease token is the credential), rewrites every request to `umrs-infer` `/w/<session_id>/...` (the sandbox route `/s/` is unreachable from the edge) and blanks the forwarding and identity headers. `umrs-infer` (`umrs/src/umrs/infer_proxy/app.py`, `leases.py`) admits only a workstation lease on `/w/` and refuses one on `/s/` (`lease_kind_mismatch`); on `/w/` the lease must name its owner and project and carry a lifetime cap of at most 3600 s (`lease_too_long` otherwise: the generic `/umrs/secrets/lease` API can mint `tier=workstation` with a longer or no cap), the source must be the lease owner's own row (`source_not_owned`), the class gate fails closed (an unknown class refuses), the site source is not served, quota and the usage row apply as on `/s/`, and inbound credential headers, edge headers and credential-shaped query parameters are stripped before the provider key is injected.
- **Gateway wiring:** `upstream umrs_infer` in `gateway/nginx/nginx.conf` reads `UMRS_INFER_HOST`/`UMRS_INFER_PORT`; with no `UMRS_INFER_HOST`, the entrypoint points it at a unix socket path nothing creates (not a loopback TCP port, which a host-networked gateway shares with the host), so nginx starts and `/gw/infer/` answers 503 `infer_relay_unavailable`. A front enables the relay by setting both for its gateway container and putting it on a network that reaches `umrs-infer` (the converge leg below).
- **Not covered:** source grants (a workstation lease uses the caller's own sources only); a per-owner cap on live workstation leases; a canary row in `tools/authz_canaries.yaml` (that file's chain is MB-S2b → MB-S5).

## Open legs

- **[H]** r4-ops inventory `umrs_front_institutional_provider_hosts` for the RIKEN fronts, before S-062-1 merges.
- **[H]/[M]** The S-D37-3 edge-route converge (each front's gateway container gets `UMRS_INFER_HOST`/`UMRS_INFER_PORT` and a network path to `umrs-infer`); live hosted, local and institutional routing receipts (D-63/D-37).
