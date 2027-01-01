# @r4/app

The R4 web app: the chat-first single-page app of the
console overhaul plan,
section 5 (MVP), decisions UI-D3 to UI-D7. Lane UX-W2.

**Status (2026-11-27): MVP implemented, not yet served.** The wiring
(`App.tsx`, `hooks.ts`, `env.ts`), the strict CSP (`csp.ts`), the six task
modules (ux-w2-01..06) and every test are in; `bun run check` runs every
suite unconditionally, and CI runs it in the `r4-app` job. Not yet done:
the gateway location for `/app/next/` (lane UX-V5) and the open points
below.

## What it does (plan section 5, MVP)

- Sign-in state from `GET /auth/session` (the gateway sidecar, or `r4 web`);
  Sign out (`POST /auth/logout`). The account bar says things in the
  user's words: the project under the visible label "Project", the time
  left as "Signed in · 7 h left", the access rule as a plain phrase (the
  exact rule is its title). The bar is one row at every width: a long
  name is cut with an ellipsis and, below 68rem, the access phrase is
  left out. On narrow screens the user's name, the access phrase, the
  time left and Sign out are in a menu under the name (a press on its
  text leaves it open), and the drawer's button reads "Menu". Only the
  end of the sign-in adds a line, for its notice.
- The first screen says what R4 is for and offers example requests; an
  example starts a conversation with its words in the message box, unsent
  (`lib/type-ahead.ts` keeps them when the conversation cannot be
  started: they are shown as "Your request is kept" in a line above the
  page's heading, and another example pressed next replaces them, while
  typed text always stays). Where the list is beside the page its New conversation button
  is the only one; on narrow screens the page has it. The signed-out gate
  says what the service is and which account to use.
- Colours: the app follows the system's scheme. `src/theme-light.css`
  replaces the colour tokens of `packages/r4-design/tokens.css` under
  `prefers-color-scheme: light` (these values belong in that package's
  `tokens.json` once it has a light palette); no page has colours of its
  own. One look per button role, for Workflows, Media review and Model
  Services too (`src/app.css`): default, primary (filled), danger.
- Left sidebar: New conversation, conversations grouped Needs you /
  Working / Recent with the pending question; a drawer on narrow screens
  (the whole width on a phone, a column over the dimmed page on a tablet).
- Centre: the Thread (about 48rem), rows from the core's `renderLines`, the
  sticky live line with Stop (`aria-live="polite"`), the composer with a
  Send button, the model and the mode as labelled text (they are facts,
  not controls) and queue-while-working (queued messages are headed
  "Queued" and each can be edited or removed). The rows are laid out in the
  number of columns that really fit: the Thread's content box over the
  measured width of one character of its font (`lib/measure.ts`), so no row
  is wider than its box at any width. The Thread follows new output while
  the reader is at its end (`lib/follow.ts`).
- A command that did not go through is never silent (`lib/outcome.ts`,
  `outbox.ts`, `components/SendAlert.tsx`): an alert above the composer (or
  in the Activity panel) says in one sentence what failed, with Retry or
  Sign in and the server's words as a detail. A message that was not sent
  is back in the composer, or kept on the alert when the user typed on;
  a pane shows every notice that still holds such a message, and the latest
  other one beside them. New conversation that fails says so where it was pressed
  (the home page, or the drawer, which then stays open). A control that
  takes itself away (Retry, Put back, Dismiss, Retry now, a Task's Stop)
  hands the focus to the message box or to the panel's Close button.
  A 401, or a passed expiry, shows "sign-in ended" and Sign in in the bar,
  until the server accepts a command again. The app keeps nothing in
  browser storage, so while the composer or a notice holds unsent text Sign
  in opens the sign-in page in a new tab (`AppEnv.open`) and this page
  stays; with nothing typed, or when the browser opens no tab, the sign-in
  page replaces this one. Known limit: a draft is still lost by a reload or
  by leaving the conversation.
- The list of conversations (`components/Sidebar.tsx`, `lib/sidebar.ts`):
  one word, "conversation", for the thing (a conversation without a title
  is "New conversation"). Its states are four different displays: being
  loaded, not loaded ("The list of conversations could not be loaded." with
  Retry, the server's words under Details; after Retry by keyboard the
  focus goes to the first row; when the sign-in ended it says "Sign in
  again to see your conversations." with Sign in instead, and is read
  again once the server accepts the user), empty, and rows. A row is as
  wide as the sidebar: title, counts and pending question are one line
  each, cut with an ellipsis, and Archive keeps its own column. Archive
  asks once in the row, with the whole title, before anything is sent
  (Cancel has the focus; Escape cancels); afterwards a line says what was
  archived until dismissed, and the conversation is under "Archived" at the
  end of the list (open only; a filter looks there too, and its heading
  is then plain text, not a toggle). An Archive that failed says what to
  do by the server's status: "Try Archive again" only for no answer or a
  5xx; 404, 405 and 501 say the server cannot archive (the hosted route is
  planned, contracts/web/v1). There is no route
  that restores an archived conversation, so no Undo is offered. So that a
  conversation that waits for the user is under "Needs you" with its
  question before it is opened, the newest three conversations the server
  lists as `ongoing` are looked at in the background, one after the other
  (`lib/peek.ts`, `hooks.ts` `useBackgroundFollow`): each one's stream is
  opened, read until its state arrived and closed again, when the list is
  read and every 30 s while the page is visible. No stream is held for
  it, so a tab at rest holds one stream at most (a browser gives one
  origin six connections over HTTP/1.1: held streams used them up with two
  tabs, and nothing could be sent). Known limits: what a look found stays
  until the next look; an older ongoing conversation is marked only once
  opened; the server's list has no "needs you" field. A row that moves to
  another group while it has the focus keeps it.
- A session that is not on screen yet says which of four things holds
  (`lib/thread.ts` `threadPhase`): loading, server unreachable (retrying),
  could not be loaded, not found. Only a session whose snapshot arrived has
  a composer that accepts text, a title and a sidebar row of its own.
- A turn that failed at the model (rate limit, model error, timeout) has
  "Send the message again" and a link to Model Services under it; however
  often it is clicked, one message goes out.
- A Thread row is a button only when activating it does something
  (`lib/activate.ts`): a block opens in place, a run goes to its Task's
  Thread, a file opens the tool call that wrote it.
- Keys and commands (`lib/keys.ts`, `lib/commands.ts`): `?` on the page or
  in the empty message box, and the Keys button, open the Keys overlay
  (every key and command that works here; while it is open no key reaches
  the page behind it, and Escape closes it wherever the focus is); Ctrl+K or ⌘K puts the focus in the conversation filter; Alt+T
  opens or closes Activity (Ctrl+T too where the browser passes it on: most
  keep it for a new tab); `/` goes to the message box, where a slash lists
  the commands (`/help`, `/new`, `/conversations`, `/activity`, `/models`,
  `/workflows`, `/media`, `/stop`). Enter runs the command typed in full or marked in
  the list; one `/word` that is no command is not sent and not run as its
  nearest match: it stays in the box with "did you mean", and the line
  under the box says what Enter does with it. Esc Esc stops the
  answer, from the message box and from the page; the first Esc says so.
- Pages beside the conversations (UX review 2026-12-30, slice 7): the
  navigation lists Model Services, Workflows and Media review. Model
  Services says in plain words whether each model can be used, why not, and
  what to do (`models/display.ts` is the only place that turns the
  inventory's codes into words; the codes stay under "Technical details").
  A finished run links to its outputs (`media/run/<id>`: Media review with
  that run loaded). A link to the classic console's review page is built
  from the deployed base (`<classic>/media/review` when this app is at
  `<classic>/next/`), says that it leaves this app, and is not offered
  where no classic console is beside the app (`media/review.ts`).
- Focus: New conversation and opening a conversation put the focus in the message
  box (an open Ask card takes it instead; after a touch only New conversation
  does). What is typed between the press and the moment the box is there
  is kept, shown in a line under the account bar while it is kept
  (Backspace corrects it) and put into the box (`lib/type-ahead.ts`); when
  New conversation fails it goes into the message box on screen or, where there is
  none, waits for the next conversation that is opened. New conversation asks the
  server once however often it is pressed meanwhile. Stop gives the focus
  to the message box; Escape on the drawer that Ctrl+K opened gives it back
  to where it was; the account bar starts with a skip link to the message box or the
  page's content; every shell control has a two-pixel focus mark.
- Asks: console-ui's Ask card above the composer; never a modal. The card takes
  the focus unless a message is being typed (then a line under it says how
  to answer); when it goes away the focus returns to where it was taken
  from, else to the message box (`lib/ask-focus.ts`).
- Right panel on demand: Activity (the Task tree); a Task's Thread with its
  breadcrumb beside the conversation. On narrow screens the panel takes the
  conversation's place; it closes by its Close button ("Back to
  conversation"), by Escape (also while no control has the focus), and by
  going to the session (breadcrumb, drawer, Back); the layout is followed
  through a resize. While the drawer is open over the panel, Escape closes
  the drawer and leaves the panel. In the tree, Escape first clears a typed filter. A Task
  of a workflow run names the run and links to its page (run and outputs);
  its breadcrumb and run line stay at the top of its Thread (a row brought
  into view stops below them); an empty Task
  Thread says so (a Task that waits for an answer shows its Ask card
  instead).
- New conversation creates the session (`POST /sessions`) and starts its venue
  (`POST /sessions/{sid}/venue/start`); reconnect is the SSE transport's
  `Last-Event-ID`.
- Deep links `<base>s/<sid>` and `<base>s/<sid>/t/<taskId>`.
- `detail: limited` is said in a notice line.

## Stack

React 19, TypeScript, Vite 6, Vitest + jsdom. Shared code comes from
`@r4/console-ui` and `@r4/console-core` by relative path through
`src/ui.ts` only (no workspace link yet); `vite.config.ts` dedupes React and
`tsconfig.json` maps the shared package's `react` types to this package's
copy. Styles: `packages/r4-design/tokens.css`, console-ui's `console.css`,
`src/app.css`.

## Modules

| File | Task | Content |
|---|---|---|
| `src/types.ts`, `src/ui.ts` | lane | Seam types and constants; the one door to the shared packages |
| `src/lib/route.ts` | ux-w2-01 | Deep links: path ⇄ Route under the base |
| `src/lib/auth.ts`, `src/components/AccountBar.tsx` | ux-w2-02 | `/auth/session` of both servers → AuthSession; expiry, project chip, headers |
| `src/lib/api.ts` | ux-w2-03 | `loadAuth`, `logout`, `listSessions`, error text |
| `src/lib/sidebar.ts`, `src/components/Sidebar.tsx` | ux-w2-04 | Followed sessions + the server list → groups; the sidebar |
| `src/lib/peek.ts` | UX review 2026-12-30 | Looks at listed conversations one at a time, holding no stream |
| `src/lib/thread.ts`, `src/components/ThreadPane.tsx` | ux-w2-05 | Thread rows, live line, Ask, crumbs; the pane |
| `src/lib/effects.ts` | ux-w2-06 | Composer / Task tree effects → actions; create; document title; when the Activity panel is open |
| `src/lib/measure.ts`, `src/lib/follow.ts`, `src/lib/activate.ts` | UX review 2026-12-30 | Columns from the measured box and character; following new output; what a Thread row does when activated |
| `src/lib/outcome.ts`, `src/outbox.ts`, `src/components/SendAlert.tsx` | UX review 2026-12-30 | A failed command → one sentence, its next step, the unsent text; the hook every command goes out through; the alert |
| `src/lib/keys.ts`, `src/lib/commands.ts`, `src/lib/page-keys.ts`, `src/lib/type-ahead.ts`, `src/components/KeysOverlay.tsx`, `src/components/CommandMenu.tsx` | UX review 2026-12-30 | The page's keys and the Keys overlay's list; the message box's commands, their list and "did you mean"; the document key listener, where the focus goes on arrival, and the keys kept until the message box is there |
| `src/App.tsx`, `src/hooks.ts`, `src/env.ts`, `src/main.tsx` | lane | Wiring over the modules |
| `csp.ts`, `vite.config.ts`, `scripts/check-dist.mjs` | lane | Strict CSP in the built page and its check |

## Serving

- **Base.** Built for `/app/next/` (plan section 6, until the flip). Build
  with `R4_APP_BASE=/app/ bun run build` for `r4 web --static <dist>`, which
  serves under `/app/`. The router reads the same base at run time.
- **SPA fallback.** Every path under the base that is not a file must answer
  `index.html` (deep links). `r4 web` already does; the gateway location
  for `/app/next/` must (lane UX-V5).
- **CSP.** The build puts a strict policy in a `<meta>` tag
  (`script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, no inline
  code); `bun run build` fails when the built page breaks it. A meta tag
  cannot carry `frame-ancestors`: the server sends
  `Content-Security-Policy: frame-ancestors 'none'` (or the whole policy,
  `cspValue()` of `csp.ts`) as a header.
- **Cookie only.** The app never reads or stores a token; every request is
  same-origin with the cookie, and `X-Project-ID` is sent on fetches.
  `EventSource` cannot send a header: the op stream relies on the cookie's
  project (see Open points).

## Tests

```bash
bun install --frozen-lockfile
bun run check            # typecheck, all tests, build + CSP check
bunx vitest run tests/lib/route.test.ts
```

`tests/app/app.test.tsx` drives the whole app over doubles of fetch and
EventSource (sign-in gate, deep links, stream, Ask, composer, New conversation, Task
panel, Sign out).

`bun run test:e2e` (Playwright) starts two servers: the dev server on 3001
for the dev-only design proof (`tests/e2e/workspace-proof.spec.ts`), and the
production build under `vite preview` on 3002 for the real app
(`tests/e2e/activity.spec.ts`: no text ends outside the Thread or the
Activity panel at 375, 768 and 1440 px, the Thread follows, the panel can be
left, a row opened by key keeps the focus). When another session on the
same machine uses those ports, set `R4_APP_E2E_DEV_PORT` and
`R4_APP_E2E_PORT`. The run builds into `node_modules/.r4-app-e2e/dist`, not
into `dist/`. The real-app spec answers every `/auth` and `/gw` request inside the
browser; it needs the build because a development build (React StrictMode)
aborts the app's own requests.

## Open points

- **Stream project header.** `EventSource` sends no `X-Project-ID`; the
  hosted stream must take the project from the cookie session or accept a
  query parameter (UMRS side, after UX-V2).
- **Task Stop.** A Task Thread's Stop sends `task.verb stop`, which no
  server serves yet (`planned` in contracts/web/v1). The 501 is reported in
  the Activity panel and the button is then not offered again until the
  page reloads. The live line's `esc esc stop` hint is the core's text and
  still shows in a Task's Thread.
- **Quota advice.** The hint under a rate-limited turn is the server's own
  text (`r4/src/r4/companion/quota_notice.py`): it still names `/quota`,
  which this app does not have.
- **Gateway serving (UX-V5).** The `/app/next/` location needs the SPA
  fallback, the `frame-ancestors 'none'` header, and `/auth/session` +
  `/auth/logout` locations to the sidecar.
