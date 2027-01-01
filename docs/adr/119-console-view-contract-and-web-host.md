# ADR-119: One console view contract, a rewritten terminal shell and a web host

**Status:** Accepted (2026-11-24, maintainer delegation: "i think TUI needs overwhole level changing", then "or create from scratch is necessary"; the sub-decisions UI-D1…UI-D10 were written by the agent in the console overhaul plan §4 and are recorded here unchanged in substance, with three additions of this ADR that the plan does not contain, each marked "addition of this ADR" where it stands; nothing landed yet, lane UX-C1 first)
**Date:** 2026-11-24
**Relates to:**
- [ADR-065](065-entry-point-console-surface-ladder.md) (amends its decision 3: the web app becomes a third host of the console contract; decisions 1, 2, 4 and 5 are kept).
- [ADR-103](103-vscode-console-parity.md) (the VS Code extension as second host; its webview and its parity matrix move onto the contract of this ADR, UI-D8).
- [ADR-104](104-one-mode-one-permission-decision.md) (one mode `chat|plan|autopilot`; Shift+Tab stays the mode cycle).
- [ADR-057](057-chat-turn-identity-and-durable-chat-authority.md) D-6 (the session journal row is the authority; the view contract is a projection of it).
- [ADR-046](046-remote-session-credential-egress.md) (the front-end venue session a web user's agent loop runs in).
- [ADR-115](115-project-media-browser.md) D-10 (the `/app/media` route; coordination in UI-D3).
- [AGENTS.md](../../AGENTS.md) rule 10 and the CONSTITUTION ownership table (no second job store, scheduler or storage-credential path).
- Plan: ui-overhaul-plan-2026-11-24.md (design §2, contract §3, lanes §7); deploy profiles P1–P3: decisions-2026-11-24.md §1.
- Gap rows D-25 and D-30 in [R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md).

## Context

The maintainer's brief of 2026-11-24: "we need to complete tui and web ui. currently we have no web ui yet, and tui has a lot of rooms to be upgraded. redundant panes, not simple indication of messages/thinkings etc. subagent works/workflows are hard to follow from users." The product frame is binding: R4 + UMRS is a hosted service **and** must stay self-hostable on the user's own compute (profiles P1 stand-alone, P2 stand-alone + own HPC, P3 institutional front).

ADR-065 made the console the entry point and demoted the web console; ADR-103 took the VS Code extension off the demoted list. A chat-capable web app is a new host of the console, which ADR-065 decision 3 forbids as written, so AGENTS.md rule 10 requires this ADR before any web or new-shell code.

Verified on 2026-11-24 at `f3d3bfb2d` (plan branch on `origin/main` `b335f0b8a`, UMRS pin `a2f53c18`):

- **The console's defects are structural.** `packages/r4-tui-v3/src/components/chat.tsx` is 1,847 lines, `src/keymap/index.ts` 1,066, `src/stores/index.ts` 4,024; `src/routes/` holds ten route files that share one side slot (`src/layout/shell.tsx`, `src/layout/detail-pane.tsx`). `src/commands/slash.ts` (3,069 lines) is gate-frozen.
- **Lineage is stored but never drawn.** `src/stores/agent-runtime.ts` keeps `parentSessionId` and `parentAgentId` per agent row.
- **There is no web chat.** `packages/r4-web` has nine views (five live: Graph, Models, Jobs, Endpoints, Assets; four mock: Overview, Report, Timeline, Artifacts), no test file, and an auth layer that cannot work: `src/auth/AuthProvider.tsx` reads `r4_jwt` from `document.cookie`, while the sidecar sets that cookie `httponly=True` (`gateway/sidecar/main.py`, the `POST /auth/web-login` handler).
- **Real chat UI exists in the VS Code webview** (`vscode-extension/webview-ui/src/components/{Transcript,MessageBubble,Composer,AskCards,SessionList}.tsx`), tied to VS Code by `src/lib/acp-bridge.ts` (87 lines).
- **The gateway has no WebSocket path.** No file under `gateway/nginx/` handles `Upgrade`. `location /gw/companion/` exists in `gateway/nginx/conf.d/server.conf`, and the umrs-r4 extension serves the owner routes under `/umrs/companion/sessions` (`companion_sessions.py`, `companion_chat_approvals.py`, `companion_venue.py`, `companion_venue_parity.py`). No route there streams events today.
- **A remote session is lossy.** `r4/src/r4/venue_worker.py` sends text plus at most 12 tool lines (`_TOOL_ACTIVITY_CAP = 12`).
- **Stand-alone ships no web UI.** `deploy/standalone/compose.yaml` has no `r4-web` or `/app/` entry. Two `app.conf.j2` templates exist (`deploy/ansible/roles/r4_web/templates/`, `gateway/nginx/templates/`).
- **None of the new homes exists yet:** `packages/r4-console-core`, `packages/r4-console-ui`, `packages/r4-app`, `contracts/view/`, `packages/r4-tui-v3/src/shell2/`.

Not re-verified here, taken from the plan's audits: the PTY screen measurements (about 16 of 44 rows of chrome), the count of kept files (roughly 240–260 of about 360) and the Apache hop in front of the hosted fronts.

What a contributor might otherwise do by accident: grow `packages/r4-web` into a second chat client with its own state and vocabulary; add a server-side "web chat service" (a second scheduler and store); patch the per-view keymap and pane model one more time; let the three clients name the same object three ways.

## Decision

**One model, three clients.** The terminal console, the web app and the VS Code view are three renderers of one versioned view contract. Layout is a property of the client; meaning is not. The sub-decisions keep the plan's ids (UI-D1…UI-D10) so lanes and rollout blocks cite one numbering.

### The view contract (v1)

**Home.** A new package `packages/r4-console-core` (`@r4/console-core`): pure TypeScript with no Solid, OpenTUI, Bun or Node imports, enforced by lint. Wire schemas live in `contracts/view/v1/*.schema.json` beside `contracts/bridge/v1`, with generated TypeScript and Python types. The schema is frozen as v1 only after the reducer has replayed the rich fixture (lane UX-C3).

**Six nouns.**

| Noun | What it is |
|---|---|
| Session | one conversation: project, title, venue, model, mode (`chat`, `plan`, `autopilot`), state (`idle`, `working`, `needs_you`, `error`), context use, `detail: full \| limited` |
| Turn | one user message and everything done for it: ordered Blocks, status (`running`, `done`, `failed`, `stopped`), usage. A Turn may belong to a Task (`taskId`), so a child's stream has the same shape as the session's |
| Block | one typed part of a Turn: `context`, `thinking`, `text`, `tool`, `plan`, `task`, `ask`, `artifact`, `notice`, `error`; with a state (`running`, `ok`, `failed`, `blocked`, `waiting`, `stopped`) and, for errors, a typed kind (`rate_limit`, `auth`, `model`, `timeout`, `tool`, `policy`, `bridge_exit`) |
| Task | one running thing: kind `agent`, `teamup`, `role`, `loop`, `iteration`, `workflow`, `step`, `job`; state (`queued`, `running`, `waiting`, `sleeping`, `done`, `failed`, `stopped`); a `steerable` flag; one tree keyed by session, then parent |
| Ask | one decision waiting for the user: `approval`, `question`, `plan`; state (`open`, `answered`, `expired`); it belongs to a Session and optionally a Task and a Block |
| Artifact | one produced object: `file`, `diff`, `table`, `figure`, `log`, `citation`, `dag`, `terminal` |

The kinds and state values above are the plan §3.1 as of commit `f3d3bfb2d` and are binding from this ADR on; a later edit of the plan file does not change them, an amendment here does. The remaining field lists (ids, timestamps, usage, tool and error details, refs) are in the plan §3.1 at that commit; the JSON schemas become the binding text when UX-C3 freezes them.

**Ops.** Every op is `{ v: 1, sid, seq, at, op, … }` with a per-session monotonic `seq`: `session.snapshot`, `session.patch`, `turn.open`, `turn.close`, `block.add`, `block.patch`, `block.close`, `task.upsert`, `ask.open`, `ask.resolve`, `artifact.add`.

**Reducer rules (normative).**

1. An op whose `seq` is not greater than the last applied one is ignored.
2. A gap in `seq` marks the session stale; the client asks for a snapshot. *Addition of this ADR (agent decision under the delegation; the plan names `stale` without giving it a home):* `stale` is a client-side flag in the reducer's per-session state, beside the last applied `seq`. It is not a value of `Session.state` and never travels on the wire. Ops that arrive while the flag is set are not applied; the next `session.snapshot` replaces the session state, sets the last applied `seq` and clears the flag.
3. An unknown op is ignored. An unknown block or task kind renders as a dim notice row. A client never crashes on a newer server.
4. Selectors and row-text builders are exported from the core, so the three clients print the same strings. `renderLines(state, width)` is a pure text renderer used by the terminal's plain mode and by golden files shared with the web tests.
5. Verbs are not in the contract. Each client derives them from `(kind, state, steerable)`.

**What the contract does not own.**

- **Durable truth.** The session journal row stays the authority (ADR-057 D-6). Ops are a live projection of it.
- **Commands.** The contract is read-side only. Sending a turn, answering an Ask and stopping a Task use the existing verbs: bridge RPC locally, the existing owner routes under `/gw/companion/sessions/…` remotely.
- **Inventory.** Library and Compute pages read the existing platform routes.

**Where ops are emitted.** Phase 1 changes no server: `project()` in the core maps today's bridge events and RPC results to ops inside the client process; a remote session maps the worker's lossy projection to text and tool blocks and says `detail: limited`. Phase 2 is native: the bridge emits `view_op` lines beside its existing events, and the venue worker posts op batches that UMRS (umrs-r4 extension) serves as a stream (UI-D5). A contract test requires `project()` and native emission to give identical reducer state for the same fixture. `project()` is deleted when every venue emits natively.

**Rule 10 boundary.** The server keeps a bounded in-process ring of ops per session for stream resume. The ring is not a table and not a store; a reconnect past it gets a `session.snapshot` built from the journal row. A persisted op log needs its own ADR.

### UI-D1 — the terminal shell is rewritten, in the same package

A from-scratch shell at `packages/r4-tui-v3/src/shell2/`, selected by `r4 console --shell next` or `R4_TUI_SHELL=next`. Not a rework in place, and not a new TUI package.

- **Kept:** `src/bridge/*`, `src/adapters/*`, `src/tabs/registry.ts` (the per-session runtime), the domain stores (`teams`, `loops`, `umrs-workflow`, `science`, `knowledge`), the pure `src/lib` modules, `src/ui/{MarkdownBlock,DiffBlock,TableBlock,StyledTextView}.tsx`, `src/terminal/*`, `src/themes`, `src/keymap/key-claims.ts`, the PTY driver and fixture bridge, and the renderer-free tests.
- **Dropped at removal:** `src/components/chat.tsx`, `src/routes/*`, `src/layout/*`, the binding table in `src/keymap/index.ts`, `src/components/list-overlay.tsx`, `src/components/mgmt-card.tsx`, the detail overlays, the research demo components, and the shell fields and chat slices of `src/stores/index.ts`.
- **Constraint:** `src/commands/slash.ts` is never forked or edited. shell2 calls it and supplies its own sinks for pane-open and notice calls.
- **Screen rules the shell must hold** (design in the plan §2): one transcript column where a Turn is one block; fixed chrome of 3 rows idle and 4 busy; an attention summary (`N running · M need you`) on every screen at every width; failures never folded and named by type, with "bridge failed" said only for `bridge_exit`; UI state (mode changes, toggles, navigation) never enters the conversation; shape plus word, never colour alone; no bare-letter verbs outside an open menu or an open Ask; nothing opens by itself.

### UI-D2 — what the current console loses

Panes become three things: the Thread, Tasks (one tree, one row grammar) and one Artifact viewer.

| Today | Fate |
|---|---|
| Panes `work`, `tasks`; overlays `team-detail`, `workflow-exec`, `workflow-def`, `endpoint-detail`, `agent-detail`, `subagent-inspector` | Tasks: a node in the tree, entered like a Thread, or an artifact |
| Pane `research` and its demo components; pane `loop` ("Workflow builder (demo)"); pane `dashboard` | Removed, not ported. `/loop` keeps the live research-loop verbs; health is `/status` |
| Pane `logs` and the Activity tray | Removed; notifications and events become one `log` artifact (`/log`) |
| Pane `sessions` | The Ctrl+K Sessions inbox (Needs you / Working / Recent) |
| Panes `infrastructure`, `knowledge`, `catalog`; `list-overlay.tsx` | One generic picker: Library and Compute. The second job-retry path is removed |
| Pane `settings` | Kept as a page for preferences, connection and rules |
| Panes `codeview`, `term` | Artifact viewers |
| `tool-approval-overlay.tsx`, `ask-user-overlay.tsx` | Dock cards above the composer; no focus steal; Esc never rejects without confirmation |
| Tab strip, F1–F7 pane keys, per-view letter tables, palette "Open pane" rows, slash navigation verbs | Removed. A removed key or verb prints a toast naming its replacement for one release; slash navigation verbs never create a user message |
| Setup overlays (connect wizard, venue and source pickers, web access, rewind, tour, quit, …) | Mounted unchanged at first |

The full table is the plan §4 UI-D2. A verb-level fate table (every verb of every view and overlay marked keep, move or drop) is an acceptance item of lane UX-S8 and gates the default flip.

### UI-D3 — the web shell is rewritten as two new packages

`packages/r4-console-ui` (shared React 19 components: blocks, Ask card, Task tree, session list, composer; a `Transport` interface) and `packages/r4-app` (the Vite SPA), seeded from the VS Code webview and styled from `packages/r4-design/tokens.css`.

- **Kept from `packages/r4-web`:** the five live views, re-housed under Library and Compute; the `r4_web` Ansible role; the `/app/` location; the CI job name.
- **Dropped:** its Layout and Shell, `AuthProvider`, the four mock views, the hard-coded project.
- **ADR-115 coordination:** lane MB-S3 (media Outputs pane and review player) builds its pane in `packages/r4-app` if UX-W2 has merged when it starts; otherwise it lands in `packages/r4-web`, stays at `/app/ops/`, and is ported by UX-W6. ADR-115 D-10's rule (every action has a CLI verb; the view keeps no job store, review database or credential) holds in either home.

### UI-D4 — where a web user's agent loop runs

In the **existing server-side venue session** (`r4 venue worker` in the front-end podman venue) for hosted and self-hosted servers, and in the **user's local bridge** for a laptop with no UMRS (`r4 web`). Never in the browser (it cannot hold tools or credentials) and never in a new chat service (a second scheduler and store, AGENTS.md rule 10).

The venue lacks two things, which lanes UX-V2 and UX-V4 add: session create from a browser and a live stream. Where the venue is not enabled, the web app refuses by name (`venue.not_enabled`) and offers `r4 web`. Model sources are the site source and the sources the user already pushed from the CLI; others are explained, not silently missing.

### UI-D5 — streaming transport

**SSE for ops, POST for commands**, on every browser path including `r4 web`. Not polling, not WebSocket.

- UMRS (umrs-r4) serves `GET /umrs/companion/sessions/{sid}/events` with the op `seq` as the event id and `Last-Event-ID` resume, proxied at `/gw/companion/sessions/{sid}/events`.
- A dedicated nginx location for the stream: buffering off, a heartbeat comment every 15 s, a connection limit per user (not per IP).
- `r4 web` serves the same route shapes from a small local HTTP server over the local bridge, so there is one browser transport.
- Lane UX-V2 must check how many API worker processes a front runs and add Postgres `NOTIFY` fan-out if there is more than one.

### UI-D6 — web auth and session model

Cookie-only. The SPA never reads or stores the token.

- Two new sidecar routes: `GET /auth/session` (user, admin flag, project, memberships, membership mode, expiry) and `POST /auth/logout` (same-origin checked).
- Every request carries `X-Project-ID`. In token membership mode the project switcher is disabled and the reason is shown (ADR-097).
- `Secure` is required when the request arrived over https. Strict CSP (`script-src 'self'`); markdown is sanitized, no raw HTML.
- `/auth/web-login` (token paste) stays as the bootstrap login because it needs no IdP, which P1 requires. A device-style approve flow is a later slice; an IdP flow replaces the form where an IdP is connected.
- `r4 web` binds 127.0.0.1 and exchanges a one-time launch token in the URL for a cookie.

### UI-D7 — how the web app is served

| Profile | Serving |
|---|---|
| Hosted, P3 | static build copied by the `r4_web` Ansible role, served by the gateway nginx behind `auth_request`; at `/app/next/` until the flip, then `/app/`, with the old dashboard at `/app/ops/` for one release |
| Self-hosted, P1/P2 | the built SPA baked into the gateway-nginx image (multi-stage build) and mounted by `deploy/standalone/compose.yaml`; one `app.conf` source for Ansible and compose, the second template is removed |
| Laptop | `r4 web` |

### UI-D8 — VS Code

The webview is reworked onto `r4-console-ui` and the core reducer; its own store and message vocabulary are retired. The extension host repoints its relative imports of `packages/r4-tui-v3/src/lib` to the core. The Task tree is a native TreeView driven by the same projection (ADR-103 D-5). The ADR-103 parity matrix becomes a contract-coverage matrix: which Block, Task and Ask kinds each client renders. `missing_max` in `vscode-extension/parity/console-parity.json` does not rise during the change.

### UI-D9 — stores during the overlap

The classic shell keeps `src/stores/index.ts` untouched. shell2 uses the core reducer, a small navigation store, and its own session runtime that subscribes to the bridge client directly. The `teams`, `loops` and `umrs-workflow` stores are read through a projection to `task.upsert` and are rewritten only after removal. Agent rows are keyed by session in shell2 state.

### UI-D10 — governance and cut-over

This ADR is the record UI-D10 asks for. It comes before any shell2 or web code; ADR-065 decision 3 and ADR-103 carry dated notes; gap rows D-25 and D-30 carry dated notes.

**Cut-over (four stages).** *Addition of this ADR (agent decision under the delegation, not in the plan):* a stage is entered only by a dated rollout block here.

| Stage | Terminal | Web |
|---|---|---|
| 1. Flag | `--shell next` / `R4_TUI_SHELL=next`; classic is the default and receives only the four safe fixes of lane UX-Q1 and security fixes | `/app/next/`; the old dashboard stays at `/app/` |
| 2. Parity | every PTY journey has a shell2 twin or a "dropped" row in the fate table; both shells run in the PTY tier | Playwright suite green on the stand-alone stack |
| 3. Flip | shell2 is the default after the maintainer's try-out; `--shell classic` remains for one release with a removal notice; the PTY tier becomes a required CI job | `/app/` serves the new app; the old dashboard moves to `/app/ops/` for one release |
| 4. Removal | the UI-D1 drop list, the classic flag and the lib shims are deleted; `src/shell2` is renamed `src/shell`; baselines shrink | the `packages/r4-web` shell is deleted; `project()` is deleted once every venue emits natively |

### Why

- **One contract** is the only option that makes the web a second renderer instead of a second client, and it fixes the lossy remote session at its source. It is also why the three clients cannot drift in vocabulary, the class of problem ADR-065 was written against.
- **Rewrite, not rework.** The defects are in the model (a flat message list with no turn object, one side slot for every view, a per-view letter keymap). The previous stabilization cycle took 102 fixes on that model without changing it. A new package instead of a new entry point would duplicate the Bun/OpenTUI/Solid toolchain; the boundary worth having is the core package.
- **The venue, not a chat service.** It already exists with queue, approvals, questions, pause and stop over HTTP, and it keeps one scheduler and one store.
- **SSE.** The gateway has no `Upgrade` handling and an Apache hop sits in front of hosted fronts; SSE passes both and keeps the cookie and same-origin rule unchanged. `Last-Event-ID` gives resume without new machinery.
- **A static SPA.** A server-rendered app adds a runtime every self-hoster must run; every profile already has the nginx.
- **Token paste stays.** It is the only browser login that needs no IdP, so it is the only one P1 can rely on.

## Consequences

**Hosted service (P3).** No behaviour changes until a stage of the cut-over is entered. The stream location, the two sidecar routes and `/app/next/` reach a front only through a staged converge (check, then apply), which is the maintainer's leg, as is the live SSE check through the Apache hop before UX-W2 rolls out.

**Self-hosted (P1, P2).** The web app ships in the stand-alone image with no hosted domain, registry, CA or IdP. Until the venue is enabled on stand-alone (stand-alone plan WS-08/WS-09) the web app refuses by name and `r4 web` gives a full-detail local web UI. The terminal console is a client and is identical in every profile.

**Both.**

- ADR-065's ladder now reads: the console is the entry point; the VS Code extension (ADR-103) and the web app (this ADR) are hosts of the same contract. The CLI stays the scripting surface. The Python REPL and Jupyter magics stay demoted. The old dashboard `packages/r4-web` stays demoted until stage 4 removes its shell; it gets no new features except what ADR-115 D-10 admits.
- *Addition of this ADR (agent decision under the delegation, not in the plan):* a PR that adds a user-visible object to one client without a noun, kind or op in the contract needs an amendment here. This does not change ADR-065 decision 1 or its review question "console first?".
- About seven waves of work (plan §7). Roughly 100–118 UI test files are replaced by reducer tests, text goldens and PTY journeys.
- Two shells live side by side for several waves on one CI runner; text goldens carry most of the weight and the PTY tier is required only at the flip.
- The contract is a single point of failure. It is frozen only after replay, and unknown kinds degrade to a notice.

**NOT in scope.**

- A persisted op log, or any second session store.
- Chat-level pause or resume (ADR-065 decision 4 stands).
- Bring-your-own-key sealing in the browser: it touches the storage-credential path and needs its own ADR note first.
- The choice of hosted login (device-style approve flow or an IdP).
- Steering a child Task from the web; file upload; the media Outputs pane (ADR-115).

## Alternatives Considered

- **Rework `packages/r4-tui-v3` in place** — cheaper per PR, open-ended in total; it keeps the model that causes the defects.
- **A from-scratch shell in a new TUI package** — duplicates the toolchain and the kept bridge, adapters and libs.
- **Transcript-first or mission-control as the base concept** — each won one judge's lens and lost another. Their screens are grafted (single column and dock from the first; one tree, propagated needs-you badge and Ctrl+G from the second), but neither makes the web a second renderer.
- **Grow `packages/r4-web`** — no chat state, no tests and an auth layer that cannot work.
- **A server-rendered web app** — a new server runtime for every self-hoster.
- **The agent loop in the browser** — cannot hold tools or credentials.
- **A new server-side chat service** — a second scheduler and store.
- **WebSocket** — needs `Upgrade` handling the gateway and the Apache hop do not have; a second transport beside the existing HTTP verbs.
- **Polling** — no resume point, and latency that hides thinking and tool rows.
- **Verbs carried in the contract** — couples server releases to client menus; the judges' correction keeps them client-side.

## Left open for the maintainer

1. Hosted login: the device-style approve flow, or an IdP connection. Credential and IdP legs are the maintainer's.
2. Bring-your-own-key on the web (needs an ADR note).
3. Tasks docking between 120 and 159 columns: drawer by default; decide after the try-out, before the flip.
4. Which release carries `--shell classic` and `/app/ops/`, and so the date of stage 4.
5. Legs only the maintainer runs: the staged converges for UX-V5 and UX-FLIP, the live SSE check through the Apache hop, the UMRS-org merges for UX-V2, the try-out sign-off that gates the flip.

## Rollout-status (2026-11-24)

Docs only (lane UX-ADR, plan §7 wave 0). No code, no schema, no deploy.

- View contract: open (UX-C1 core package, UX-C3 freeze). `packages/r4-console-core` and `contracts/view/` do not exist. (2026-11-26: both exist; lane UX-C3 froze v1 as `contracts/view/v1/view.schema.json`, which is now the binding text for the field lists. Five optional fields were added at the freeze; they are listed with their date in the plan §3.1.)
- UI-D1, UI-D2, UI-D9: open (UX-S1…UX-S8). `packages/r4-tui-v3/src/shell2/` does not exist; cut-over stage 0 (before the flag).
- UI-D3: open (UX-W1, UX-W2). UI-D4, UI-D5: open (UX-V1, UX-V2, UX-V4, UX-V5). UI-D6: open (UX-V3). UI-D7: open (UX-V5, UX-W4). UI-D8: open (UX-X1, UX-W5).
- UI-D10: landed with this record: dated notes on ADR-065 and ADR-103, on gap rows D-25 and D-30, and the index row.

## Rollout-status (2026-11-28, web presentation replan)

The maintainer reopened the web presentation decision, rejected wrapping the
whole Open WebUI product as excessive, and accepted assistant-ui as the
component base. [ADR-121](121-native-web-workspace-component-composition.md)
amends UI-D3: a native R4 Workspace uses assistant-ui only through an external
store adapter. The shared contract, venue/local runtime, SSE/POST transport,
cookie-only identity and static self-hosting decisions here remain.
UX-W2/UX-W4/UX-W6 and the uncommitted visual Wave-5 implementation are paused;
backend and test salvage remains reusable. RW-1 is authorized; deployment
remains a separate maintainer leg.

Source recheck for this dated note corrects the stale 2026-11-24 rollout block:
UX-V1/V2/V3 and UX-W1/W2/W3 now have code. However `r4-app` is not mounted by
current nginx/Ansible/Compose, `/auth/session` and `/auth/logout` are not
proxied, stand-alone P1/P2 has no hosted web package, remote venue snapshots
remain `detail: limited` because UX-V4 has not landed, and UX-V5/W4 packaging
is open. Those are implementation facts, not deployment or acceptance claims.

## Rollout-status (2026-12-24, stand-alone `/app/`)

- The stand-alone gateway image builds `packages/r4-web` and serves it at
  `/app/` behind `auth_request`; `packages/r4-app` stays at `/app/next/`.
  The Context line "Stand-alone ships no web UI" and the 2026-11-28 "no hosted
  web package" describe the tree before this. This is not stage 3 of the
  cut-over: `/app/` serves the old dashboard, as it does on a front.
- The second template, `gateway/nginx/templates/app.conf.j2`, is removed.
- UI-D7's "one `app.conf` source for Ansible and compose" is not done: the role
  template and `deploy/standalone/workspace.nginx.conf` are still two files. A
  test compares their security headers for `/app/` and `/app/next/`.
- Open: a Playwright test on the stand-alone stack.

## Related

- [ADR-121](121-native-web-workspace-component-composition.md) — proposed web presentation successor
- [ADR-065](065-entry-point-console-surface-ladder.md) — amended (dated note there)
- [ADR-103](103-vscode-console-parity.md) — dated note for UI-D8
- [ADR-104](104-one-mode-one-permission-decision.md), [ADR-057](057-chat-turn-identity-and-durable-chat-authority.md), [ADR-046](046-remote-session-credential-egress.md), [ADR-097](097-live-project-membership.md), [ADR-115](115-project-media-browser.md)
- Console overhaul plan — design, mockups, key map, lanes
- Decisions 2026-11-24 — deploy profiles, SH-D1, MB-ORIGIN, MB-S3
