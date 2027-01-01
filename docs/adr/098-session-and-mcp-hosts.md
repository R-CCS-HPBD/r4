# ADR-098: Session and MCP hosts — one host runtime, inline or behind an outbound agent

**Status:** Accepted (2026-11-24, maintainer delegation "I accept all" with the dual-mode frame; decisions SH-D3…SH-D6 of decisions-2026-11-24.md §2.1, written by the agent)
**Date:** 2026-11-24
**Relates to:**
- [ADR-046](046-remote-session-credential-egress.md) Amendment 2 ("the API drives podman"): it becomes this ADR's `inline` mode.
- [ADR-045](045-hpc-venue-portability-contract.md) (`site.yaml` is the venue contract), [ADR-061](061-mini-rivault-sandbox-profiles.md) (sandbox profiles, MCP trust classes), [ADR-075](075-one-work-engine-venue-is-user-choice.md) (the user picks the venue).
- [ADR-097](097-live-project-membership.md) (live membership), [ADR-099](099-session-policy-and-quotas.md) (session policy; gains `placement.labels` and `mcp.max_instances`).
- [ADR-117](117-umrs-one-branch-protocol-extension-own-cicd.md) D-3 (core never imports the r4 extension).
- Plan: remote-session platform plan §2, §6, §9 (this ADR is its "ADR-098 Session hosts"), modified by decisions-2026-11-24 §3 item 3.
- Gap rows D-48 (CPU-only session hosts), D-49 (trusted MCP hosts), D-21, D-22 (MCP placement and executor).

## Context

Verified on 2026-11-24 against parent `9a168420` and the UMRS pin `a4ca841a`.

- **The API process drives podman.** A frontend session is provisioned by `FrontendPodmanProvisioner` (`umrs/packages/umrs-r4/src/umrs_r4/venues/frontend_podman.py`), called from `FrontendVenueService` (`venues/frontend_service.py`) inside the UMRS API container, against the front's rootless podman socket. The plan's §1.5 lists 14 couplings this creates (shared socket, identical paths, the `169.254.1.2` rail alias, local image builds, one host's address space).
  *(2026-11-24 note: slice SH-H0 extracted the pod and egress provisioning into core `umrs/src/umrs/hosts/inline.py` (`InlineHostRuntime`, the `inline` mode of D-3) behind the `umrs.hosts.HostRuntime` protocol; `FrontendPodmanProvisioner` is now that runtime plus the r4 worker spec (`r4_worker_spec`: image, command, `R4_*` env, companion rail path). Behaviour is unchanged, pinned by `umrs/tests/test_hosts_runtime_inline.py` (pending pointer bump). Provisioning happens on the durable job's claim in `umrs_r4/jobs/frontend_session_backend.py`, not in `FrontendVenueService._launch`.)*
- **Leases are bound to an IP.** The rail checks `request.client.host == lease.egress_ip` only when the IP check is on (`umrs_r4/api/_rail_identity.py:68`); rootless pasta and NAT defeat it, so it is off on the front.
- **Other hosts have grammar, not a rail.** `cpu:<host>` is in the venue grammar (`umrs_r4/api/companion_sessions.py:48`) and `cpu:`/`trusted:` hosts must be declared in `site.yaml` `extra.venues.cpu_hosts` / `trusted_hosts` (`umrs/src/umrs/shared/venue_placement.py:46-51`). Nothing runs a session or an MCP server on such a host.
- **The MCP executor is a tail.** `MCP_SERVER` jobs register an instance and probe its health; there is no launcher (`umrs/src/umrs/jobs/mcp_server.py`, class docstring). Its spec validator also drops `project_id` (`validate_mcp_server_spec`, line 27) and `_resolve` looks a server up by name alone (line 71), although migration `0140_mcp_servers_project_name.sql` made names unique per project. A job can therefore resolve another project's server of the same name. *(2026-11-24 note: fixed by slice SH-M1, umrs `3e0363b7` (pending pointer bump): the spec keeps `project_id` (`mcp_server.project_required` when absent, `mcp_server.project_mismatch` when it differs from the job's project) and every resolution goes through `umrs.mcp.project_scope.resolve_server_for_project`, which refuses another project's row like an absent one.)*
- **The plan's draft assumed our infrastructure.** It proposed an agent authenticated by mTLS from a platform internal CA, a mandatory sudo helper on dedicated hosts and a registry on umrs-front. The maintainer's frame for 2026-11-24 is that users must still be able to deploy their own R4 + UMRS on their own compute; each of those three would make a self-hoster run our PKI, have root, or depend on our front.

## Decision

**D-1 Control plane and data plane.** UMRS keeps jobs, leases, session policy, the journal, the inference proxy and audit. Sandboxes (session workers, MCP server instances) run on **hosts**. A host is any machine UMRS may place sandboxes on; the front is the first.

**D-2 One host runtime, in core.** `umrs.hosts.HostRuntime` (core UMRS) owns pod and egress provisioning. The r4 extension contributes only the worker spec (image, argv, mounts it needs). Core `umrs.hosts` imports nothing from `umrs_r4` (ADR-117 D-3).

**D-3 Two launch modes.**
- `inline` (default): the UMRS process calls `HostRuntime` on its own host. It is today's behaviour, and it stays permanent for single-node fronts and the stand-alone stack.
- `agent`: an outbound-only process, `umrs-hostd`, runs `HostRuntime` on another machine. It claims work, heartbeats, reports usage and executes stop/pause/drain intents over the existing HTTPS edge. The control plane never opens a connection to a host. (The plan's name `umrs-sessiond` is replaced: one agent serves the roles `session` and `mcp`.)

**D-4 Host registry.** A Postgres `hosts` table holds capacity, labels, isolation (D-7), state (`active`, `draining`, `down`) and the last heartbeat. The inline front registers itself, so placement has one code path in both modes. Missed heartbeats mark a host `down`; its sessions end as `host_lost`, their leases are revoked, and the user restores from the journal. Admin verbs: list, drain, undrain, remove.
  *(2026-11-27 note: slice SH-H1a implements D-4, pending pointer bump. The `hosts` table is keyed (venue, host_id) because sites share one database and every front's inline host is `local` (migration `umrs/src/umrs/migrations/0149_hosts.sql`, the number it took at the Wave 2 join; it also adds `companion_venue_sessions.host_id`, default `local`). `umrs.hosts.registry.HostRegistry` holds the transitions: re-registration keeps a drain and revives a down host, `placeable()` returns active hosts only, and refusals are typed `hosts.host_active`, `hosts.host_down`, `hosts.not_draining` and `hosts.not_found`. `umrs.hosts.janitor` heartbeats the process's own host before each site-scoped sweep, so a front never marks itself down. It marks stale hosts down by compare-and-set and ends every live session on a down host as `host_lost`, revoking its leases. Which sessions run on a host comes from the extension (`ExtensionContext.add_host_sessions`; the r4 provider is `umrs_r4/venues/host_sessions.py`). The admin CLI is `umrs-server admin host list|drain|undrain|remove` (`umrs/src/umrs/cli/admin/hosts.py`). `remove` refuses a draining host that still runs sessions (`hosts.host_busy`). The inline host reports empty isolation until SH-H2 measures it. Corrected 2026-11-27 (SH-H2): nothing measures it; the inline host reports what the site file declares under `extra.hosts.inline`, default `crun`/`squid-only` (see the D-9 note).)*

**D-5 Host identity without a platform CA.** An admin runs `umrs-server admin host enroll <name>`, which prints a one-time enrollment token. The host generates an ed25519 keypair and enrolls its public key with that token. It then authenticates with short-lived signed host tokens. mTLS is allowed as an extra layer, never required. A reused or expired token, or an unenrolled key, is refused.

**D-6 Host-bound leases.** A session lease is bound to the host id plus the session, not to an egress IP. The rail and the inference proxy verify the host token, then the lease; a lease presented from another host gets 403 `rail.host_mismatch`.
  *(2026-11-27 note: slice SH-H1b implements D-5 and D-6, pending pointer bump. `umrs/src/umrs/hosts/enroll.py` issues and redeems one-time tokens (SHA-256 stored, one use by compare-and-set, default one hour, at most a day; `enroll.token_used`, `enroll.token_expired`, `enroll.token_invalid`); `umrs/src/umrs/hosts/identity.py` holds the enrolled public keys (`host_keys`, migration `0150_host_identity.sql`, which also adds `secret_leases.host_id`, '' = the inline host) and verifies host tokens `umrs-host.v1.<payload>.<signature>` that the host signs itself (audience, site, at most 300 s, 30 s skew; `host_token_invalid`, `host_token_expired`, `host_unenrolled`). `lease_host_refusal` is the one binding rule: the worker rail (`umrs_r4/api/_rail_identity.py`) and the inference proxy (`umrs/src/umrs/infer_proxy/`) verify the `X-UMRS-Host-Token` header, then the lease; an agent-bound lease without a token is 401 `host_token_required`, with another host's token 403 `rail.host_mismatch` (new protocol family `rail`), and the egress-IP check applies to inline leases only. The admin verbs are `umrs-server admin host enroll|unenroll`; `remove` also forgets the key. The redeem HTTP route and the issuing of host-bound leases come with SH-H3, which owns `umrs/src/umrs/api/hosts.py`.)*

**D-7 Isolation tiers, reported, not assumed** (plan M-2: *helper optional*). Each host reports `isolation: {runtime: crun|runsc, egress: nft|squid-only}`. The `nft` tier needs a narrow privileged helper; a host without one reports `squid-only`. ADR-099 policy and the project's `data_class` decide where a session may land: a sensitive project lands only on `egress=nft` hosts or on a front tier the site declares, else it is refused by name.

**D-8 Images are site configuration** (plan M-3). `images.registry` and `images.require_signature` live in the site file. Hosted default: a `registry:2` behind the gateway, signatures required. Self-hosted default: the public release images by digest, or a `podman load` bundle. Hosts never build images.

**D-9 Placement.** The user picks the venue class (`frontend`); placement picks the host: policy resources → required labels and isolation floor → least-loaded active host. `cpu:<host>` stays an admin or project pin, validated against `site.yaml` **and** the registry. A pin to an undeclared, draining or down host is refused (`venue.host_unavailable`); it is never re-placed on the front. No eligible host → typed 503 `venue.no_host`.
  *(2026-11-27 note: slice SH-H2 implements D-7's floor and D-9, pending pointer bump. Placement is core `umrs/src/umrs/hosts/placement.py` (pure): role and launch mode, reported `capacity` (`cpus`, `memory_gb`, `max_sessions`; an unreported key is no limit) → the policy's `placement.labels` and, for a `data_class=sensitive` project, `isolation.egress == "nft"` or `isolation.tier == "sensitive"` on an `inline` host (the "front tier the site declares"; an agent host cannot declare it) → fewest live sessions, then host id. A host reporting nothing is `crun`/`squid-only`. The wire codes are in the venue family: `companionvenue.host_unavailable` (409) and `companionvenue.no_host` (503); "venue.*" above names the same refusals. Only `inline` hosts are placed until SH-H3 adds the agent mode, so a pin to an agent host is `host_unavailable` (reason `launch_mode`). `FrontendVenueService._reserve_and_submit` places under the venue start lock, after the ADR-062 source gate, and writes the placed `host_id` into the session job's spec; the routes wire the Postgres registry and a live-sessions-per-host map (`umrs_r4/quotas/host_load.py`). The start route passes the session's `cpu:<host>` venue as the pin (until now it answered 400 "frontend rail") and refuses the start when that venue cannot be read. The inline host registers the site's declared profile from `site.yaml` `extra.hosts.inline.{labels,capacity,isolation}`. Behaviour change: a sensitive project's remote session on a front that declares neither a sensitive tier nor `nft` egress is now refused with `companionvenue.no_host`. Tests: `umrs/tests/test_hosts_placement.py`.)*

**D-10 MCP hosts.** The same agent with role `mcp`; no second launcher and no inbound MCP URL.
- `MCP_SERVER` gets a real executor on `HostRuntime`: inline on the front for placement `frontend`, through the agent for `trusted:<host>`.
- The server manifest is validated fail-closed; egress and mounts are exactly as declared; an instance's death is a named failed attempt.
- A `trusted-host-only` server refuses a registered direct URL; its traffic goes UMRS `/gw/mcp` → agent channel, so hardware never leaves its host.
- Resolution is always by (project_id, name | id).
- A stand-alone UMRS container without podman access answers `mcp.executor_unavailable` and keeps the local Hatch lane.
- ADR-099 gains `mcp.max_instances`.

**D-11 The project-scope defect is fixed first.** The MCP job spec keeps `project_id` and resolution refuses servers not visible to that project (slice SH-M1), before any executor launches anything.

### Host contract

| Requirement | Inline front (hosted or self-hosted) | Agent host (hosted fleet or an institution's own machine) |
|---|---|---|
| OS | Linux, cgroup v2 with `cpu`/`memory`/`pids` delegated (else limits are refused by name) | same |
| Runtime | rootless podman, crun | rootless podman; crun or runsc |
| Account | the front's service account (today) | a dedicated unprivileged account |
| Network | local | outbound HTTPS to the UMRS edge only |
| Identity | implicit (the UMRS process) | enrolled ed25519 key, short-lived host tokens (D-5) |
| Egress tier | `squid-only` unless the site declares otherwise | `nft` with the optional helper, else `squid-only` (D-7) |
| Images | by digest from the site's `images.registry` or a loaded bundle (D-8) | same |
| Install | part of the front | user systemd unit; the hosted fleet uses an Ansible `session_host` role template |

### Why

- An outbound agent with an enrolled key works the same on our fleet and on an institution's machines, with their own admin CLI and no PKI. A platform CA (plan option) would make every self-hoster run one.
- SSH push or an inbound worker channel needs inbound control, which the plan forbids.
- Keeping `inline` as a mode, not a legacy path, means a single host never pays for the agent.
- Placement through the registry for the front too removes a second code path that would drift.

## Consequences

**Hosted service (our fleet, a P3 instance).** The fronts keep running sessions inline until an agent host is enrolled; then placement spreads sessions by label and load. Leases stop depending on IP checks. The registry and signing key are owner legs. Trusted MCP hosts become possible without exposing an MCP URL.

**Self-hosted.**
- **P1 stand-alone:** no change in behaviour. The inline front registers itself as the only host. Without podman access, MCP instances answer `mcp.executor_unavailable` and the local Hatch lane stays.
- **P2 stand-alone + own HPC:** as P1; HPC work stays on the step lane, not on session hosts.
- **P3 institutional front:** the institution enrolls its own CPU or hardware hosts with its own `umrs-server admin host enroll`, uses its own registry or the public digests, and decides whether to install the `nft` helper.

**Cost.** A new component (`umrs-hostd`) to keep small and outbound-only; a hosts table and janitor; one more token type to review. Without the helper, a dedicated host is no safer than the front, and the policy says so instead of pretending.

**Not in scope.** Resuming a session on another host after `host_lost` (plan RS-5); SSE streaming (plan E-2); migrating the static default-MCP systemd unit to `MCP_SERVER` instances; chat-level pause (ADR-065 stands).

## Alternatives Considered

- **API drives the front's podman only** — keeps every coupling and gives D-48/D-49 no path.
- **Agent with mTLS from a platform internal CA (plan text)** — every self-hoster would have to run a PKI.
- **SSH push from the control plane** — needs inbound control to hosts.
- **Mandatory sudo helper** — excludes self-hosters without root; the tier is reported instead (D-7).
- **Registry fixed on umrs-front** — a core dependency on our infrastructure; the registry is site config (D-8).
- **A second launcher for MCP** — two runtimes to secure; the `mcp` role shares the agent.

## Rollout slices

From decisions-2026-11-24 §5, in dependency order: **SH-M1** (W1, D-11), **SH-H0** (W1, extract inline `HostRuntime`, zero behaviour change; waits on wave-374 RS0-C1), **SH-H1a** (W2, registry, heartbeat, janitor, admin list/drain/remove), **SH-M2** (W2, front-end MCP executor), **SH-H1b** (W3, enrollment, host tokens, host-bound leases), **SH-H2** (W3, placement and typed refusals), **SH-H3** (W4, `umrs-hostd` agent, `session_host` role template, runbook), **SH-M3** (W5, trusted-host MCP tunnel and `/gw/mcp` broker branch).

*2026-12-25:* SH-H3's code is in UMRS (#385 claim, report and stop; #394 `umrs-hostd`; #395 session wiring; #407 the three run together, the host token at the sidecar, repeatable claims, `report_timeout`), behind `UMRS_HOST_AGENT_API_ENABLED`, off by default. Not done: the `session_host` role template, the systemd user unit, and any run on real podman.

## Open legs

- **[H]** cgroup delegation and a dedicated session account on each host; the runsc/nft helper sudo rule where wanted; the mcp-trusted image and its cgroups; host enrollment on real machines.
- **[H]** The image signing key, the first `registry:2` deploy, publishing digests and signatures in the public release.
- **[H]/[M]** Live receipts: D-48 first declared CPU host; D-49 first hardware MCP round trip.
- Every converge carrying these slices is owner-dispatched (check, then apply).

## Related

- decisions-2026-11-24.md §2.1 SH-D3…SH-D6, §3 item 3, §4, §5
- remote-session-platform-plan-2026-10-22.md
- [ADR-046](046-remote-session-credential-egress.md), [ADR-061](061-mini-rivault-sandbox-profiles.md), [ADR-099](099-session-policy-and-quotas.md)
