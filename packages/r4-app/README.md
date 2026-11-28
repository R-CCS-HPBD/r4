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
  Sign out (`POST /auth/logout`); the expiry in the bar.
- Left sidebar: project (read-only; the reason is shown in token mode), New
  chat, sessions grouped Needs you / Working / Recent with the pending
  question; a drawer on narrow screens.
- Centre: the Thread (about 48rem), rows from the core's `renderLines`, the
  sticky live line with Stop (`aria-live="polite"`), the composer with model
  and mode chips and queue-while-working.
- Asks: console-ui's Ask card above the composer; never a modal.
- Right panel on demand: Activity (the Task tree); a Task's Thread with its
  breadcrumb beside the conversation.
- New chat creates the session (`POST /sessions`) and starts its venue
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
| `src/lib/thread.ts`, `src/components/ThreadPane.tsx` | ux-w2-05 | Thread rows, live line, Ask, crumbs; the pane |
| `src/lib/effects.ts` | ux-w2-06 | Composer / Task tree effects → actions; create; document title |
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
EventSource (sign-in gate, deep links, stream, Ask, composer, New chat, Task
panel, Sign out).

## Open points

- **Stream project header.** `EventSource` sends no `X-Project-ID`; the
  hosted stream must take the project from the cookie session or accept a
  query parameter (UMRS side, after UX-V2).
- **Task Stop.** A Task Thread's Stop sends `task.verb stop`, which no
  server serves yet (`planned` in contracts/web/v1).
- **Gateway serving (UX-V5).** The `/app/next/` location needs the SPA
  fallback, the `frame-ancestors 'none'` header, and `/auth/session` +
  `/auth/logout` locations to the sidecar.
