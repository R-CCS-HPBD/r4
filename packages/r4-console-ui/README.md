# @r4/console-ui

The shared React components of the R4 web app (`packages/r4-app`, lane
UX-W2) and the VS Code webview (lane UX-W5): thread rows, the Ask card, the
Task tree, the session list, the composer, and the `Transport` seam.
Lane UX-W1 of the console overhaul plan
(sections 2.2–2.7, 3, 5 and UI-D3/UI-D5).

**Status (2026-11-27): implemented, not mounted.** Every module is written
(tasks w1-01 … w1-08, reviewed at integration) and `bun run check` passes
the whole suite, the shared-golden acceptance included. Nothing mounts the
components yet: the web app (UX-W2, `packages/r4-app`) and the VS Code
webview (UX-W5) do. Open points for those lanes:

- **Server routes.** *Settled at the web join (2026-11-27):* the client
  follows the hosted routes; see [Routes](#routes).
- **Queue owner.** The Composer queues on the client (`queued` effect,
  `takeQueued` when a turn closes). If the owner queues instead, the mount
  turns `queued` into `turn.send` and drops `takeQueued`; taking a queued
  message back then needs a server command.
- **Stream epoch.** After an owner restart a snapshot may carry a lower seq.
  Over SSE this is settled at the web join: the event id carries the epoch
  and the server sends `event: reset`, which the store turns into
  `expectSnapshot`. The postMessage transport has no epoch yet (UX-W5).

## Stack

React 19 (as `packages/r4-web` and the webview already use, and as plan
UI-D3 names), TypeScript, Vitest with jsdom. No other runtime dependency.
The core (`packages/r4-console-core`) is imported by relative path through
`src/core.ts` only: this package renders the core's rows and strings and
derives none of its own.

## Modules

| File | Task | Content |
|---|---|---|
| `src/types.ts` | design | Commands, `Transport`, stream handlers, the store, keys, every model type |
| `src/core.ts` | design | The one import of the core (view, render, tasks) |
| `src/tokens.ts` | design | Core style and state names → CSS classes → `--r4-*` tokens |
| `src/hooks.ts` | design | `useConsoleState(store, sid)` |
| `src/transport/routes.ts`, `sse.ts` | w1-01 | SSE for ops, POST for commands (gateway and `r4 web`) |
| `src/transport/post-message.ts` | w1-02 | The webview channel (VS Code host) |
| `src/model/ask-card.ts`, `components/AskCard.tsx` | w1-03 | Digits, arrows + Enter (no letter answers); no option is marked until the user marks one, so Enter on a fresh card answers nothing and says so (task D-25); a standing grant (always, autopilot, auto-approve) is marked, then confirmed; a note is a labelled field opened by a button, and is sent only with an answer the user marked (Tab only moves the focus, never the mark: the options are one Tab stop); Esc asks before reject, with buttons (a numbered, labelled `No` option refuses at once by its digit or a click: the label is its own confirmation; Esc is an unlabelled key, so it asks); in the note stage Enter sends from a choice as from the field; a key just after the card appeared is not an answer; the card names its keys; the focus never falls to the page when a focused button of the card goes away |
| `src/model/composer.ts`, `components/Composer.tsx` | w1-04 | Enter sends or queues, Up takes back, history, Esc Esc stops (2 s window; the first Esc says that one more stops; with `pageEscape` an Escape on the page counts too); a Send / Queue / Run button and a line that say what Enter does with the text now (`composerIntent`); queued messages under a "Queued" heading, each with Edit and Remove; with `commands`, a text that is one `/word` is the mount's command (`command` effect) or is not sent and stays in the input (`no-command` effect), never the nearest match; the input is as high as its text, up to eight lines (`field-sizing: content` in `styles/console.css`) |
| `src/model/sessions.ts`, `components/SessionList.tsx` | w1-05 | Needs you / Working / Recent with counts and the pending question |
| `src/model/tasks.ts`, `components/TaskTree.tsx` | w1-06 | The core's task rows as a tree; Enter or a digit on a Needs you row opens the Ask's card (the tree never answers), Enter enters; Esc clears a filter (and a clear button), then leaves |
| `src/model/rows.ts`, `components/RowsView.tsx`, `styles/console.css` | w1-07 | Core rows in the DOM; safe links; a row is a button only when the mount can act on it (`canActivate`); the stylesheet |
| `src/model/store.ts` | w1-08 | Ops folded by the core reducer; resync on a gap |

## Transport

`Transport` is the one seam to whoever owns the session. Two
implementations:

- **SSE + POST** (`createSseTransport`): `GET {base}/sessions/{sid}/events`
  and one POST per command, `base` `/gw/companion` for the gateway and for
  `r4 web` alike. The server side is lanes UX-V2 (UMRS, behind the gateway)
  and UX-W3 (`r4 web`).
- **postMessage** (`createPostMessageTransport`): the `r4.view.*` and
  `r4.command*` messages of `src/types.ts`, for the VS Code host (UX-W5).

Commands are semantic (`turn.send`, `ask.answer`, `task.verb`, ...); an Ask
is answered by its view id, and the owner maps the id to its bridge call.

## Routes

The binding table is [contracts/web/v1/routes.json](../../contracts/web/v1/README.md)
(web join, 2026-11-27): the hosted UMRS routes win, `r4 web` serves the same
paths, and `tests/transport/contract.test.ts` and
`r4/tests/test_web_route_contract.py` read that one file.

| Command | Route (relative to `base`) | Body |
|---|---|---|
| `turn.send` | `POST /sessions/{sid}/queue` | `{action: "append", content}` |
| `turn.stop` | `POST /sessions/{sid}/venue/stop` | `{}` |
| `venue.start` | `POST /sessions/{sid}/venue/start` | `{}` |
| `ask.answer` / `ask.reject`, approval | `POST /sessions/{sid}/approvals/{aid}/decision` | `{decision}` (`reject` for a reject) |
| `ask.answer` / `ask.reject`, question | `POST /sessions/{sid}/questions/{qid}/answer` | `{answer}` (`null` dismisses) |
| `task.verb` | `POST /sessions/{sid}/tasks/{tid}/{verb}` (planned: 501 in `r4 web`, not hosted) | `{}` |
| `session.create` | `POST /sessions` | `{name?, project?}` |
| `session.resync` | no POST: the stream reopens without a resume id | |

The stream: each op is an unnamed event `id: <epoch>:<seq>`; the first
connect resumes with `?last_event_id=<seq>`, a reconnect with the browser's
own `Last-Event-ID`. `event: reset` calls `handlers.reset` (the store's
`expectSnapshot`), `event: end` closes the subscription. A command with no
route (a message to a Task, a plan-gate Ask) answers `NO_ROUTE` without a
fetch. A hosted session made by `session.create` runs once the mount sends
`venue.start`.

## Tests

```bash
bun install --frozen-lockfile
bun run typecheck
bun run test                                   # all
bunx vitest run tests/model/ask-card.test.ts   # one file
```

`tests/components/goldens.test.tsx` is the plan's web acceptance: the five
states of section 2.3, drawn by `RowsView` in jsdom, read exactly as the
core's text goldens (`packages/r4-console-core/tests/golden/thread`) at 80,
120 and 180 columns and at the PTY sizes. `tests/package.test.ts` checks
that no VS Code theme variable is used and that only `src/core.ts` imports
the core.
