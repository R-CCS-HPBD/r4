# ADR-124: UMRS-owned MCP and curated skills for external agents

**Status:** Accepted (2026-12-06, maintainer: "good. please proceed" after reviewing the external-agent plan, including per-user stdio, curated built-ins and the D-66 split-schema recommendation). **Consolidated 2026-12-08** after the maintainer selected **“Consolidate upstream”**, retaining the existing native `umrs.agent_mcp` implementation instead of a second distribution.
**Date:** 2026-12-06; consolidation amendment 2026-12-08
**Relates to:** [ADR-105](105-umrs-agent-capability-layer.md) (one agent capability layer), [ADR-112](112-user-hpc-accounts-gated-delegation.md) (signing stays outside the agent), [ADR-117](117-umrs-one-branch-protocol-extension-own-cicd.md) (UMRS has no R4 dependency), ADR-030/035/059/104; gap rows D-66 and D-27.

## Context

ADR-105 S5 already supplies `r4-mcp platform`, but it is packaged with the R4 client. Other agents need a UMRS-owned distribution and portable procedures, without inheriting R4's session runtime or duplicating the capability catalog.

The maintainer selected per-user stdio first and curated, text-only skills first, then approved continuation through the standalone release tasks and interactive human commit. Hosted multi-user MCP and third-party skill publication remain separate decisions. The D-66 split was accepted before canonical OpenAPI regeneration: generic agents never set ADR-112 signing fields, while read-only response provenance stays intact.

## Decision

### D-1 One native UMRS client distribution

The existing `umrs` distribution owns `umrs-mcp` through `umrs/src/umrs/agent_mcp`; the candidate `umrs/agent-client/` distribution, second lockfile and MCP SDK runtime were removed before review. The native package contains the synchronous stdlib HTTP adapter, generated contract mirrors, curated skills, human workflow CLI and hermetic tests. It imports neither R4, `r4-contracts`, `r4-mcp`, `gateway`, nor UMRS server internals at runtime. It has no job store, scheduler, workflow registry, storage credential path or durable client state.

Production calls are:

```text
agent → per-user umrs-mcp stdio → HTTPS /gw/* → UMRS HTTP API
```

The operator CLI and internal Python functions are not the external-agent contract.

### D-2 One capability truth, multiple packaged mirrors

The existing ADR-105 allowlist and generated OpenAPI remain the only capability truth. Canonical generation lives in `umrs/src/umrs/agent_manifest.py` with canonical inputs/artifacts in `umrs/contracts/umrs-http/v1`. `umrs/tools/umrs_agent_manifest.py` is the standalone-check CLI and the parent `tools/umrs_agent_manifest.py` is a compatibility fan-out wrapper; parent, R4 MCP, native UMRS MCP and canonical contracts plus the allowlist are byte-exact. Neither packaged copy is edited independently.

The adapter preserves nested JSON Schema, rejects unknown/missing arguments before HTTP, escapes path segments, skips companion-only and multipart operations, and filters signing inputs defensively.

### D-3 Native synchronous MCP over per-user stdio

The existing UMRS newline-delimited JSON-RPC stdio server and synchronous `GatewayTransport` are retained; no second MCP SDK dependency or runtime stack is introduced. Runtime schemas come from the shared manifest projection with complete Draft 2020-12 argument validation. Stdio is the only first-release transport. Real subprocess stdio→loopback HTTP tests and interactive PTY→loopback HTTP commit proofs are required alongside unit/CI tests.

No unauthenticated shared SSE listener, shared token daemon, streamable-HTTP service or MCP Tasks implementation is introduced.

### D-4 Curated standard Agent Skills

The wheel retains the native resource paths `platform`, `workflows`, `knowledge`, and `compute`, with matching frontmatter names. They follow the Agent Skills directory/frontmatter format, use relative references, and are exported by `umrs-mcp skills export` without overwriting user data. The workflows skill carries its portable bundle reference; no parallel `umrs*` skill tree is introduced.

They teach procedures, not capability truth: discover schemas first; use live responses; preserve typed refusals and durable IDs; never duplicate uncertain submissions; use registered workflows and pre-staged inputs; never cross sites or reach a scheduler/store directly. R4 slash commands, placeholders, TUI events, site-specific defaults and R4-only `site=` handles do not belong in these skills.

Third-party publication, executable skill bundles and server-side test execution remain out of scope. The initial distribution does not depend on the internal/deprecated `/gw/skills` API.

### D-5 Safe by default; elevation is explicit

Only manifest rows whose risk is `safe` are exposed by default. `--allow-elevated` (or the explicit UMRS environment setting) includes existing `elevated` rows. Unknown or `privileged` risk is never enabled through this setting. This exposure filter is not authorization; gateway authentication and UMRS project/role/quota policy remain authoritative.

Existing native additions (`platform_guide`, `platform_health`, job events, workflow wait/upload/trigger, endpoint provisioning/stop and governed knowledge/MCP operations) retain their names and behavior; the native `model_get` name wraps the generated `model_details` schema. Review deduplication measured **32 safe tools by default / 43 with elevation**. The contract's companion-only `workflow_commit` and multipart `rag_upload` are never generic MCP tools. R4 native tools keep their approval ladder and site routing.

### D-6 Identity, site and uncertainty boundaries

One process serves one authenticated user and one configured gateway/site. `UMRS_GATEWAY_URL` is HTTPS except loopback development and rejects URL credentials. Authentication resolves through existing UMRS-native `--profile`/`UMRS_PROFILE`, `UMRS_API_KEY` or `UMRS_JWT` configuration; the token is hidden from reprs and schemas and is not a model argument. Upstream `umrs login` profile behavior and `/gw` versus direct `/umrs` prefix mapping remain intact. Separate sites require separate configured processes. There is no cross-site failover.

Transport failures are never automatically retried and HTTP redirects are returned as errors without being followed. A client must reconcile through safe reads before another mutation. Responses have an explicit character budget; oversized data becomes a typed bounded error rather than an unbounded model-context payload.

### D-7 D-66: split generic-agent and trusted-client schemas

Generic MCP agents never set `grant_id`, `intent`, `signature`, signing keys or equivalent authorization material. ADR-112 signing remains in a trusted human/client flow. Read-only response provenance is permitted after canonical schema reconciliation.

Canonical request projection and R4/native defensive filtering remove those request fields without modifying the full UMRS application schema. Cross-version comparison removes only `info.x-generated-with` and otherwise compares complete parsed documents, so schema properties and descriptions cannot drift silently. Response provenance fields remain in generated artifacts.

`workflow_commit` stays companion-only. On a project with `require_plan`, reading a plan is not execution approval. The agent may save the exact standalone plan envelope and ask its human operator to run `umrs-mcp workflow commit PLAN_FILE`. Only that interactive operator command can send the saved signed plan to the existing UMRS commit route after a full-digest confirmation; there is no MCP commit operation or approval database. TTY confirmation is a process boundary, **not human authentication** and not server-recorded approval: `auto: false` remains a caller assertion, so the bearer-token holder is ultimately governed by UMRS's server-side HMAC, identity, freshness and plan checks. Own-account `requires_intent` work stays exclusively in the ADR-112 trusted flow.

### D-8 Compatibility is earned before cutover

The pure manifest projection is shared in `umrs_protocol.agent_tools` (stdlib-only), so R4 and UMRS-native adapters cannot independently diverge on schemas/path splitting. R4 retains its existing tool names, descriptions, workflow policy ordering, CLI/configuration, residual tools, transport and result envelope; existing hand-written native R4 tools remain unchanged. R4 does not adopt the native adapter's safe risk ceiling, output budget or profile configuration, and protocol `None` preserves its legacy privileged-operation surface.

## Consequences

Other MCP agents can install a UMRS-owned package and use safe discovery/planning operations with curated procedures and no R4 installation. Elevated direct operations remain available only by explicit configuration where UMRS already authorizes them.

The package supports only interactive human commit of ordinary saved run plans; it does not provide agent-originated generic plan commit, approval IDs or a server-recorded human decision. Workstation-to-cluster script staging, multipart RAG upload, hosted multi-user MCP, automatic completion turns and third-party skill publication remain named follow-ups, not capabilities implied by a skill.

## Rollout-status

### A1–A2, 2026-12-06

- UMRS `agent-client/` added: `umrs-mcp`, stdio server, gateway/error envelopes, safe/elevated selection, bounded responses, skill export, four skills, contract mirrors and focused tests.
- Canonical UMRS ownership landed: full parsed-document comparison ignores only renderer metadata, request-only signing projection preserves response provenance, and parent/R4/standalone/canonical artifacts and allowlist are byte-exact.

### Integrated candidate release, 2026-12-07 (superseded distribution choice)

- The work was transferred onto current upstream and UMRS pins, preserving upstream ADR-120…123 and the reviewed December boundary disposition. This ADR became ADR-124.
- The 23-operation surface adds `agent_brief`, model list/details and endpoint list/status. Model visibility is filtered before merged pagination, grant rows stay authorized and de-duplicated, model enums are schema-constrained, endpoint served aliases fall back to catalog metadata, and R4's legacy all-lifecycle clients explicitly request `include_stopped=true`. Direct ZMQ model listing honors bounded pages and the >100-row direct lookup path.
- Both adapters share `umrs_protocol.agent_tools` (stdlib-only). R4 preserves its descriptions, policy ordering, CLI/configuration, residuals, legacy privileged exposure and result contracts; the standalone client keeps safe/elevated ceilings, JSON Schema checks, bounded envelopes and one-request uncertainty handling.
- The interactive human CLI validates complete signed baselines, rejects non-null grants and intent-only flows, renders the complete signed object and informational steps, requires exact full-digest confirmation, and commits only through the existing plan-verified API. Non-null grant IDs are forbidden, 5xx and post-dispatch interruption carry `plan_id` plus `outcome_unknown`, and no alternate execution or retry occurs.
- Focused evidence includes 134 standalone tests + 36 subtests (including real stdio→HTTP and real interactive PTY→HTTP), 262 root/R4 tests, 120 discovery tests, 356 protocol/R4/native tests, 170 protocol tests, 79 boundary/liveness tests and 201-row direct-ZMQ lookup coverage. Every official skill validator passes. Both wheels install together outside the repository with no R4/UMRS server package, and the UMRS required CI runs the same job with the contract and source-install suites green.
- `bash scripts/ci-lint-local.sh --files <all changed parent and UMRS paths>` completed with **ALL CHECKS PASSED (3 warnings)**: **14,545 passed, 476 skipped**, including the whole UMRS suite and all component/standalone lanes.
- Repository-side only; no commit, publication or deployment is implied.

### Native consolidation, 2026-12-08

- After upstream merged its own `umrs.agent_mcp`, the maintainer selected **Consolidate upstream**. The candidate `agent-client/` package, duplicate CLI, alternate MCP SDK server, separate lockfile and dedicated parent lane were removed before PR review. The final patch retains one `umrs` distribution, one `umrs-mcp` console script and one contract mirror destination.
- The 23-row canonical contract and shared stdlib projection now feed the existing native operations wrapper. Native paths remain `/umrs/...` until `GatewayTransport` applies its configured prefix. Reviewed native operations remain for job events, local guides/health, constrained workflow upload/wait, workflow alias, endpoint provisioning/stop, governed knowledge and registered MCP extensions.
- Focused native evidence: **187 passed**, including 86 human-commit tests, a real PTY→HTTP commit, native stdio discovery/tool calls to a loopback HTTP gateway, 32/43 inventory assertions, bounded typed envelopes, nested schema refusal, skill/export checks, native CI DAG and source-install contracts. The candidate's 14,545-test checkpoint remains historical; final gate and PR outcomes are recorded below and in ledger 495.
- The exact-tree UMRS gate completed **ALL CHECKS PASSED (1 warning)**: **15,097 passed, 489 skipped**. Independent adversarial review and fix verification ended with no blockers. Commits `1763f132` and `fe5ea369` merged through [UMRS-org/umrs#210](https://github.com/UMRS-org/umrs/pull/210) with fully green hosted CI/Security; canonical merge commit is `97a4bf4c`.
- The pointer gate then required the existing manifest wrapper to be executable. Mode-only follow-up `86530158` merged through [UMRS-org/umrs#211](https://github.com/UMRS-org/umrs/pull/211) with fully green hosted CI/Security; canonical merge commit is `f4a35593`, byte-identical to the locally gated tree. The parent pre-rebase changed-files gate and tracked pre-commit completed **ALL CHECKS PASSED (3 warnings)**; parent checkpoint `0d9c0cf0d` was rebased to `a40477163` on parent `a9e78dcc`, with the canonical UMRS pin. The final post-rebase gate completed **ALL CHECKS PASSED (3 warnings)**, including **15,097 UMRS tests passed/489 skipped**, and the lock check passed. The maintainer merged [mnagaso/r4#1116](https://github.com/mnagaso/r4/pull/1116) as `878e6a9a37fe8128bd0e3c308c7a27ca15543682`, whose tree matches refreshed `550d82751`. Exact-main CI and the v0.3.2 Japanese manual correction are tracked in the release plan; deployment/live parity remains separate. No approval database, generic MCP signing/commit inputs, multipart RAG upload, MCP Tasks, hosted listener, third-party skill publication or S6 code mode was added.
