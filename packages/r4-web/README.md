# @r4/web — R4 Research Operations Web Console

Authenticated R4 web shell for the UMRS platform, served behind NGINX `/app/`.

## View honesty contract (FR-2)

(Home since 2026-10-19 — this definition moved here from the retired
`docs/development/web-ui-roadmap.md`, archived the same week. The code cites
it as "web-ui-roadmap FR-2" at `src/App.tsx` and `src/demo-mode.ts`.)

Every view renders from the shared Read API with the same honesty contract
as the TUI: each view is one of **empty / loading / stale / error /
degraded** at all times, never a mock row dressed as live data. A view
without live wiring is **hidden by default**; the demo projection exists
only as an explicit opt-in (`VITE_R4_WEB_DEMO=1`), and is labeled as such:
each of its four pages carries the notice "Demo data: the figures on this page
are examples, not your project." above its content, and its nav item ends in
"· demo" (`src/App.tsx`, `src/components/nav.ts`).

(2026-12-30: until today nothing on a demo page said so, and a default build
offered the four pages as "· till-live" nav items that printed this section's
operator instruction to the researcher. A default build now starts at *Home*,
which links to the pages that work, and does not offer the four pages.)


## Structure

```
packages/r4-web/
├── index.html            # Vite entry point
├── package.json
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.tsx           # React entry, AuthProvider wrapping
    ├── App.tsx            # Route definitions (placeholder pages)
    ├── index.css          # Global styles
    ├── auth/
    │   ├── AuthProvider.tsx  # Login state, context provider
    │   ├── authState.ts      # How each answer of the edge changes that state
    │   ├── session.ts        # Requests to the edge's /auth/session and /auth/logout
    │   └── index.ts
    ├── components/
    │   ├── Layout.tsx        # Sidebar (a drawer on narrow screens) + page area
    │   ├── keptPage.ts       # Whether a page is redrawn or kept when the person is known again
    │   ├── nav.ts            # The pages the sidebar and Home offer
    │   ├── ProjectPicker.tsx # The title bar's Project: a list of the person's projects
    │   ├── SessionNotice.tsx # Signed out, server unreachable, demo notice
    │   ├── Shell.tsx         # Title bar (title, Project) and the main area of a page
    │   ├── Tabs.tsx          # A row of tabs with arrow keys and a marked selection
    │   ├── useBusy.ts        # One request at a time for a button that stays focusable
    │   └── index.ts
    └── routes/
        └── index.ts
```

## Routes

(2026-11-13: this table listed five routes; `src/App.tsx` defines ten, and
four of them render only in demo mode. Corrected in ADR-115 S0. 2026-12-30:
Home, the three "not available yet" pages and the unknown-address page added.)

| Path | Component | When it renders |
|------|-----------|-------------|
| `/` | Home | default build: links, with a sentence each, to the pages that work |
| `/` | Overview | demo build only (`VITE_R4_WEB_DEMO=1`), under the demo notice |
| `/report` | Report | demo build only; otherwise "Report is not available yet." with a link to Home, and no nav item |
| `/artifacts` | Artifacts | demo build only; otherwise as `/report` |
| `/graph` | Graph | always rendered; the knowledge graph of the selected project |
| `/models` | Models | always rendered |
| `/jobs` | Jobs | always rendered |
| `/endpoints` | Endpoints | always rendered |
| `/assets` | Assets | always rendered |
| `/timeline` | Timeline | demo build only; otherwise as `/report` |
| `/media` | Media | always rendered; the nav item *Workflows* (run a workflow, open its outputs); tabs *Run and project bucket*, *This computer*, *Sources* |
| `/workflows` | (redirect) | always; goes to `/media` (2026-12-30: the nav names the page *Workflows*) |
| `/media/review` | MediaReview | always rendered; starts with a link back to the run (`/media?execution=<id>`) |
| `/local-input` | LocalInput | always rendered; the nav item *This computer* |
| `/publications` | Publications | always rendered |
| `/sessions` | Sessions | always rendered |
| `/signed-in` | SignedIn | where *Sign in* of an ended session comes back to, in its new tab: "go back to the tab you were working in" |
| anything else | NotFound | "There is no page at /app/…" (the address as the browser shows it) with a link to the first page |

The frame (`src/components/Layout.tsx`, rules in `src/index.css`): the pages are
a sidebar; the page you are on carries `aria-current="page"`. Up to 860 px wide
the sidebar is a drawer behind a *Menu* button (closes on a choice, Escape, a
click beside it, focus leaving it, and Sign out) and the page uses the full
width.

Keyboard (2026-12-30): the first stop of every page is *Skip to content*; a
page chosen from the sidebar takes the focus, so the next Tab is that page's
first control. The tabs of `/media` (`src/components/Tabs.tsx`) are one stop:
the arrow keys, Home and End choose a tab (not with a modifier held: Alt+Left
stays the browser's Back), and the selected one carries a bar and bold text. Controls inside a page that have no class of their own get the
console's dark look from `src/index.css`, not the browser's.

**Project** (`src/components/ProjectPicker.tsx`, in the title bar of every
page): a list of the person's projects from `GET /gw/projects` (owned rows and
memberships; asked without `X-Project-ID`, so a selected project that refuses
the person cannot hide the list). A saved project that is not in the list
stays selected, marked "(not in your projects)". When the list cannot be read
the project is typed and taken on Enter or on leaving the field; an empty
field is refused; the typed field stays a field from page to page while the
list is unavailable. Each change, one made by a link included, is said under
the field ("Showing project …") and the lists on screen are asked again
(`useLoad`, and `useProjectChange` in `src/components/useSelectedProject.ts`).
`/media` asks again for its recent runs and workflow names, and the plan, the
started run and the opened run of the earlier project leave the page; what
was typed for a new run stays.

**Graph** shows the selected project (it has no project field of its own; a
link `/graph?project=<id>` selects that project once). The canvas follows the
page width, and the graph is fitted to it with every node and label in view
(`src/companion/graphFit.ts`) until the person zooms (wheel, *Zoom in*, *Zoom
out*) or drags; *Fit* fits it again. Labels and lines keep their size on the screen at
any zoom. Each kind has its own colour, held apart from every other by a
minimum distance (`src/companion/graphFit.test.ts`). *Nodes as a list* under the frame gives the same nodes as text.

The list pages (2026-12-30: Jobs, Sessions, Models, Endpoints, Assets,
Publications) share a few parts, so that they read alike:

- **Status** (`src/components/Status.tsx`): one word per stage on every page
  (queued, starting, running, finished, ready, degraded, failed, stopped) with
  a mark beside it; the server's own value is the tooltip, and a value the
  console does not know is shown as received. `active` is one of those: the
  server says it of registered things in use, not of work that is running.
- **Dates** (`formatTime` in `src/companion/format.ts`, `Time` in `Status.tsx`):
  `2026-12-30 12:04 GMT+9`, in the reader's zone, from an ISO string or epoch
  seconds; the tooltip is the same moment in UTC.
- **A load that failed** (`describeFailure` in `format.ts`,
  `src/components/LoadError.tsx`): one sentence with the reason and the status
  number, *Retry*, and what the server said folded under *Details* (only the
  server's own `detail`: a companion throws `httpFailure(response)`, never a
  route name or its own transport wording). A proxy's HTML error page is never
  printed. Not here yet, failed, empty and rows are four displays
  (`src/components/useLoad.ts`). While *Retry* is asking, the box stays with
  the button `aria-disabled` and reading *Retrying…*, so focus is still on it
  if the load fails again; when the answer replaces the box, focus goes to the
  part of the page it was in (`main`, or the nearest `data-focus-after-load`).
- **Tables** sit in `.r4-table-wrap` and scroll inside their own box on a
  narrow screen; the page itself does not scroll sideways. What a row opens
  (a job's details) takes the width of that box, not of the table, and stays
  put while the table is scrolled sideways.
- A **job** opens to its details (its attempts from `GET /gw/jobs/{id}`). A job
  of a workflow run links to `/media?execution=<run id>`, which opens that
  run's outputs and logs; the list of recent runs names each run's job.
- **Archive session** asks once in a dialog of the page
  (`src/components/ConfirmDialog.tsx`), naming the session and saying that it
  cannot be undone; afterwards the detail closes and one line says what
  happened.

`/app/media` and `/app/media/review` came with ADR-115 D-10 (the one new route
[ADR-065](../../docs/adr/065-entry-point-console-surface-ladder.md) admits since
its 2026-11-13 amendment). The *Sources* tab (2026-12-24, ADR-131 D-7) connects
an external source, browses it and imports files through `/gw/sources`; a
credential typed there is sent once and not kept.

## Auth

(Corrected 2026-12-25: the console used to read the cookie in JavaScript and to
call `/auth/validate`; the cookie is HttpOnly and that location is internal.)

- The auth sidecar sets the session cookie, HttpOnly. The browser sends it with
  each same-origin request; the console never reads it.
- `GET /auth/session` tells who is signed in, `POST /auth/logout` ends the
  session (*Sign out*), and *Sign in* opens `/auth/web-login` with the way back
  to the page.
- Signed out, the page area shows "You are signed out" and *Sign in* instead of
  the page; nothing of a project stays on screen.
- A `/gw` request answered 401 makes the console ask `/auth/session` again (one
  question at a time). Only "no session" there ends the login: the page area
  then shows "Your session has ended" and *Sign in*. A project that refuses the
  caller is not a sign-out.
- An ended session keeps the page, hidden, with what was typed on it. *Sign in*
  then opens in a new tab and comes back to `/app/signed-in`; when the person
  returns to the first tab the console asks `/auth/session` again and shows the
  page: as it was if something was typed on it, loaded again otherwise (and
  always loaded again for a different person). A page shown as it was gets one
  line above it ("You are signed in again…"): its refused request was not sent
  again, so its button has to be pressed again. Until then the sidebar's pages
  are switched off (another page would replace the kept one), and an edge that
  does not answer leaves "Your session has ended" as it is.
- No clear answer from the edge is not shown as signed out: the page carries
  "Cannot reach the server, so your sign-in state is unknown." and *Retry*
  (busy while it asks; a page nothing was typed on is loaded again once the
  server answers). A busy *Retry* or *Sign out* is `aria-disabled`, not
  `disabled`, so it keeps keyboard focus.
  A sign-out the edge did not confirm says so next to the button, and the
  person stays shown as signed in.
- Development: a token in localStorage under `r4_jwt_token` is sent as a Bearer
  header, before the cookie. When the edge rejects it and the cookie is good, the
  console removes it.

## Development

```bash
cd packages/r4-web
bun run dev            # Dev server on :3000, proxies /gw/* → :8000
bun run build          # Production build → dist/
bun run preview        # Preview production build
```

## Browser tests

`e2e/` runs the built console in Chromium and Firefox: a video plays and seeks,
a replaced video stops the review, a review is saved, refusals are shown, and the login
state and logout work with an HttpOnly cookie. A small server of the test serves `dist/`
with the headers of `deploy/standalone/workspace.nginx.conf`; there is no UMRS.

```bash
bunx playwright install chromium firefox   # once
bun run build && bun run test:browser
```

`e2e/demo.pw.ts` makes its own demo build (`VITE_R4_WEB_DEMO=1`) in the
temporary directory and checks that none of its pages overflows sideways.

CI runs them in Playwright's container image (job `r4-web-browser`). To update
Playwright, change `@playwright/test` and the image digest in
`.github/workflows/ci.yaml` together; a test compares the two.

## NGINX Deployment

Served from NGINX under `/app/` prefix:

```nginx
location /app/ {
    alias /path/to/packages/r4-web/dist/;
    try_files $uri $uri/ /app/index.html;
}
```
