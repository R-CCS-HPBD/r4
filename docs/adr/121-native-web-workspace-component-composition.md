# ADR-121: Native R4 Web Workspace with replaceable assistant-ui components

**Status:** Accepted (2026-11-28, maintainer selected "Accept and start RW-1";
whole-Open-WebUI wrapping was rejected as excessive and assistant-ui was
selected as the component base.)
**Date:** 2026-11-28
**Relates to:**
- [ADR-119](119-console-view-contract-and-web-host.md) (amends UI-D3;
  keeps the view contract, existing venue/local bridge, SSE/POST,
  cookie auth and self-hosted static serving).
- [ADR-057](057-chat-turn-identity-and-durable-chat-authority.md) and
  [ADR-063](063-de-facto-answers-recorded.md) (the durable session journal is
  the authority; no assistant-ui persistence authority).
- [ADR-075](075-one-work-engine-venue-is-user-choice.md) (one work engine;
  starting work from another surface does not create another work root).
- [ADR-097](097-live-project-membership.md),
  [ADR-104](104-one-mode-one-permission-decision.md) and
  [ADR-105](105-umrs-agent-capability-layer.md) (identity, permission and
  plan/commit remain server-owned).
- [ADR-106](106-service-model-tier.md),
  [ADR-109](109-vision-service-and-routed-endpoints-for-steps.md), and
  [ADR-113](113-workflow-versions.md) (service-role and immutable-version
  coverage).
- [AGENTS.md](../../AGENTS.md) rule 10 and the CONSTITUTION ownership table
  (no second job store, scheduler or storage-credential path).
- Gap rows D-25 and D-30. This proposal changes no gap status.
- Execution detail and acceptance:
  R4 Web Workspace replan.

## Context

The 2026-11-28 maintainer direction supersedes the assumption that the current
visual `r4-app` base should simply be continued. The leading goals are access
to **all R4 service models** and genuinely manageable workflows, together
with a polished and secured browser application.

ADR-119 correctly kept the R4 journal, venue worker, view contract and browser
security outside a third-party application. Its selected web presentation
packages nonetheless leave R4 implementing low-level chat-interaction
machinery. Whole-product Open WebUI was then investigated as a possible base.
Pinned v0.13.5 (`926f826eaef6179c092a936eede6c7363e425975`) showed a second
user/chat/RBAC/tool system, a stateful backend, branding conditions, and
`localStorage.token` across 235 frontend files. Plugin routes serve standalone
pages but do not supply unified SPA extension. Full-product wrapping is thus
not a sound R4 foundation.

The useful middle ground is component composition. assistant-ui's
`ExternalStoreRuntime` explicitly lets the host own messages, persistence and
synchronization while callbacks invoke host behavior. Its current package is
MIT-licensed and React 19-compatible. This offers sophisticated chat rendering
without adopting an application backend. It does not provide R4's scientific
model/workflow semantics, security conformance or deployment acceptance.

## Decision

### D-1 — R4 Workspace is the product; third parties provide components only

The browser application is a native React 19 + TypeScript + Vite static SPA,
product-named **R4 Workspace**, in the existing `packages/r4-app` package.
Its shell is redesigned around current scientific work rather than extending
the old dashboard or Open WebUI. No Open WebUI code, service, image, user
store, chat database or branding is adopted.

The shell contains native modules for conversations, Model Services,
Workflows, Runs and Files. Model Services and Workflow Workbench are release
priorities, not a later panel after conversational polish.

### D-2 — assistant-ui is a replaceable presentation dependency

Use `useExternalStoreRuntime` behind a small module in
`packages/r4-app/src/chat/`. R4 state goes in; R4 commands come out. Do not
use assistant-cloud, its persistence service, a generic `LocalRuntime` model
loop, or a second browser thread store.

The adapter converts R4 Turns/Blocks into assistant-thread messages and
structured/custom parts. R4 Tasks, Asks and Artifacts retain their specific
renderers and deep links. A one-to-one flattening into text bubbles is not
acceptable when it loses operational meaning.

- `onNew`/queue invokes the existing idempotent R4 turn route.
- stop invokes the existing venue-stop verb, never a UI-only stop.
- edit/fork/reload/thread-import capabilities are enabled only when the exact
  R4 journal semantics exist. A library button is not evidence of support.
- tool parts are read-side projections. The client does not execute tools or
  treat `onAddToolResult` as a generic answer-to-approval path.
- attachments become UMRS-mediated resource references. No browser-created
  model URL or direct model-host upload is accepted.
- reconnect replays R4 snapshot + `Last-Event-ID`; assistant-ui resume UI is
  exposed only when a real R4 replay/checkpoint exists.
- thread-list operations use R4 sessions and stable R4 ids. State cannot leak
  across a session/site/identity/project switch.

This boundary must pass a replacement test before wider implementation: the
chat renderer can be removed while every R4 contract, workflow journey and
non-chat page still works. If it requires a persistent shadow history,
client-executed agent loop or fork, use source-owned presentational
components (for example AI Elements) instead. assistant-ui version 0.15.38 was
current when reviewed, but implementation pins the selected release and
transitive lock; it never tracks `main`.

### D-3 — Existing authorities and the shared view contract remain

ADR-119's six nouns and `@r4/console-core` reduction remain the client
projection. ADR-057/063 journal records and UMRS jobs/workflows/endpoints
remain durable truth. The full R4 venue worker (or the local bridge for
`r4 web`) remains the only agent runtime. assistant-ui receives updates from
the existing SSE stream; POST remains the command transport.

`@r4/console-ui` keeps R4-native Ask, Task and Artifact components for shared
reuse. It need not adopt assistant-ui for VS Code. Semantic parity is supplied
by the shared contract and tests, not by forcing every renderer to use one
component vendor.

No general web BFF, TypeScript agent, browser workflow state machine, second
scheduler, second journal or storage-credential path is introduced. Missing
owner contracts are added beside their current R4/UMRS owners.

### D-4 — Model Services uses a capability matrix, not chat aliases

Every model visible to the caller must be mapped to a specific browser
capability: venue chat, separately labelled raw-model playground, decision,
vision, OCR, embedding, reranking, endpoint lifecycle, or an explicitly
unsupported/degraded detail. The map is generated/reconciled with backend
registry capabilities and fails closed on an unknown admitted kind.

Invoke-model, choose-for-agent and manage-endpoint remain separate actions
with their existing authorization. Roles including `svc-chat`, `svc-fast`,
`svc-decision`, `svc-vision`, `svc-vision2`, `svc-ocr`, `svc-embed`,
`svc-rerank` and the roster's ASR capability receive appropriate interactions
rather than being forced through chat. Registry `model_type` (`llm`, `vlm`,
`embedding`, `reranker`, `ocr`, `vision`), `service_kind`, roster role and
external-provider protocol are distinct fields in the capability map. New
registry kinds cannot silently disappear. Responses shown to the browser drop
unreviewed internal locators and credentials. Where rerank/OCR/ASR lacks a
public owner-side invocation contract, RW work adds or explicitly binds the
correct typed route/workflow; it does not proxy a pretend chat request.

Release evidence covers each admitted capability family and wrong-project/
cross-user refusals. One successful `svc-chat` response is not model coverage.

### D-5 — Workflow Workbench covers the whole management lifecycle

R4 Workflow Workbench provides definitions/access, immutable SemVer and digest
selection, canonical validation, DAG preview, generated inputs, plan →
confirmation/commit, launch, executions/steps/attempts/logs, supported manual
gates/cancel, explicitly supported new-run/reproduce operations,
artifacts/download/provenance and links to the originating session. The
canonical workflow package and owner APIs remain the only schema and execution
authority. No ordinary-user `workflow retry` or admin-only generic job-retry
button is invented. Initial monitoring uses authoritative detail polling and
the terminal job-event cursor; no general workflow-execution SSE is claimed.
A bounded owner-side step-log/replay contract is prerequisite for any live-log
claim.

The release journey is an actual bounded workflow executed from a fresh
browser, including reconnect and real result retrieval. Authenticated health
or workflow-list canaries do not satisfy it. A visual DAG editor with a second
schema is outside the initial release.

### D-6 — Cookie auth, browser security and static P1/P2/P3 delivery remain

The SPA never reads or stores the R4 JWT. Same-origin cookie fetches, the
existing session/logout contract, `X-Project-ID` membership enforcement and
CSRF/Origin checks remain. There is no assistant-cloud identity. Sensitive
transcripts, credentials and execution records are not stored in localStorage,
IndexedDB, Cache Storage or a service-worker cache; only explicitly listed
non-sensitive layout preferences may persist.

Strict CSP, sanitized Markdown, no raw HTML by default, sandboxed untrusted
previews, no browser internal infrastructure route and executable cross-user,
expiry, revocation, storage, CSP and CSRF tests are required.

The same fingerprinted static artifact ships in P1 stand-alone, P2
stand-alone plus HPC and P3 institutional fronts. No Node/React server,
hosted identity, analytics, external font/CDN or runtime dependency download
is needed. P3 remains behind the existing Ansible-managed edge; live rollout
still needs its separately authorized ordered `check → apply` converge.

### D-7 — Design quality and accessibility are independently gated

The design is an *instrumented reading room*: a calm scientific surface with
one useful provenance-thread motif, restrained color/type, responsive density,
and one global site/project/navigation context. Assistant-ui does not decide
R4's information architecture. Empty/error/stale/degraded states, visible
focus, keyboard completion, reduced motion and small-screen routes are part
of the component, not later polish.

W3C ARIA APG behaviors, axe-core and Playwright screenshots are required for
combobox, disclosure, dialog, tabs, trees/grids and resizable regions. Browser
review occurs before broad shell rollout. No raw-component aesthetic or
"looks like Claude" claim substitutes for scientific workflow usability.

### D-8 — Cut-over is evidence-driven and reversible

New work is published at `/app/next/`; the current dashboard remains `/app/`
and later `/app/ops/` for one release. The adapter/design proof, actual model
and workflow journeys, cross-client journal behavior, security tests,
accessibility, static-build parity and independent reviews gate any
`/app/next/` → `/app/` flip. Removal is a separate dated decision.

The old visual Wave-5 work is paused and preserved as salvage. The shared
contract, venue transport and backend tests are reusable regardless of
presentation. React visual components are not merged merely because already
written. Non-UI decision-record lanes are unaffected.

### Why

The product needs a coherent scientific workbench, not a chat product with
scientific plugins approximated around its own data model. Component-level
composition obtains a modern chat interaction while keeping one execution,
identity and journal architecture. It also targets effort at the parts only
R4 can provide: capability-correct service models and full workflow
management.

## Consequences

- R4 owns its shell, native model/workflow interfaces and adapter maintenance.
- Chat implementation is smaller and more conventional, but assistant-ui
  upgrades, custom-part compatibility and bundle/dependency review become
  recurring work.
- The shared view contract stays useful and R4-specific Ask/Task/Artifact
  rendering remains necessary.
- Model and workflow acceptance is more expensive up front and cannot be
  replaced by visual demos or health canaries.
- There is no Open WebUI fork, application database, rebrand license phase or
  extra application runtime to maintain.
- **NOT in scope:** assistant-cloud, Open WebUI compatibility, multi-human
  collaborative chat, arbitrary client tools/MCP calls, direct BYOK/storage
  custody, a second workflow schema, or forced TUI/VS Code presentation
  changes.

## Alternatives Considered

- **Whole Open WebUI (stock, plugins or long-lived fork)** — duplicates
  identity/history/agent state, violates cookie-only storage by default, lacks
  supported whole-navigation extension, adds an application runtime and has
  branding conditions. Too much wrapping for R4's core.
- **Hand-write every chat control** — maximizes control but spends effort on
  carefully tested interaction machinery rather than R4's priorities; the old
  visual baseline is not continued for this reason.
- **Vercel AI Elements/source-owned primitives** — a strong fallback if the
  assistant-ui external-store adapter proves confining. It is presentation,
  not a reason to adopt Vercel's backend protocol or hosted platform.
- **Hosted ChatKit/SaaS workbench** — inappropriate control-plane and
  self-hosting dependencies.
- **Grow the old `packages/r4-web` dashboard** — retains the structural auth,
  shell and work-model problems.

## Rollout-status (2026-11-28)

Accepted with RW-1 authorization. RW-0 adds no product code, dependency,
image, deployment or gap-status change. Research: pinned Open WebUI source and official docs; assistant-ui
ExternalStore/thread-list/adapter docs and current MIT package metadata;
ARIA, OWASP, frontend-design and webapp-testing guidance. Next free ADR number
after this record is 122. Old visual Web Wave-5 lanes are paused and only
selectively salvaged. RW-1 (adapter and design proof) is authorized.

## Related

- [ADR-119](119-console-view-contract-and-web-host.md) — shared contract and
  existing secure web/venue architecture.
- R4 Web Workspace replan
  — information architecture, model/workflow matrices, tooling and waves.
- assistant-ui [ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store)
  and [thread-list adapters](https://www.assistant-ui.com/docs/integrations/persistence/thread-list-adapters).
