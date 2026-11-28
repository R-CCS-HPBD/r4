# shell2 commands

Lane UX-S6c of the console overhaul plan (UI-D1 constraint, UI-D2 fate table, section 2.7 keys). Started 2026-11-27.

Slash commands and the palette over the frozen `src/commands/slash.ts`, which shell2 calls and never edits; the setup overlays of the classic shell mounted unchanged; the command output page. The `?` help page is in [`../help/`](../help/), the removed-key toasts and the key-override migration in [`../keymap/`](../keymap/).

## Enter on a `/line`

```
composer ──/line──▶ port.ts ──navigation verb──▶ route (Tasks, Sessions, help, palette, quit, page, toast)
                       │
                       ├──/path …──▶ the message path (prose)
                       │
                       └──command──▶ classic.ts: actions.dispatchSlashFromChat (pickers, then dispatchSlashCommand)
                                         │ notices, cards        ─▶ sinks.ts ─▶ output.ts ─▶ toast, or the output page
                                         │ openPane, list overlay ─▶ sinks.ts ─▶ routes.ts ─▶ route
                                         │ follow-ups, a draft   ─▶ sinks.ts ─▶ the session runtime, the composer
                                         └ bridge calls          ─▶ getCompanionBridge() ─▶ shell2's own bridge
```

1. **Navigation verbs** (`routes.ts`, `VERB_ROUTES`) are resolved before the frozen code is called, so they write nothing anywhere: no message, no transcript row (the lane's acceptance). A verb with arguments (`/loop stop L1`, `/sessions resume x`) is a command. A page of lane UX-S6a that is not mounted (`openPage` absent or false) lets the typed line through to the dispatcher, as before. Two verbs route with an argument: `/run <name>[@<version>]` (the run form of lane UX-S6a, the route's `target`) and `/workflow graph <id>` (route `graph`: the DAG viewer of lane UX-S6b through `openGraph`; a bare `/workflow graph` is Tasks).
2. **Every other command** goes to the classic chat entry as typed. What it prints is gathered while it runs (`OutputCollector`) and shown when it answers: one line of at most 72 characters is a toast, more is the output page (a text page over the Thread: arrows and PgUp/PgDn scroll, Esc closes). A notice that comes later (a long job) is shown by the same rule. An error the dispatcher printed is not toasted twice.
3. **A line that starts with `/` but is not a command** (`/home/me/data.csv has what columns?`) is a message.

| Verb | Goes to |
|---|---|
| `/tasks /work /workflows /team /bg /loop`, `/workflow graph` | Tasks (^T) |
| `/workflow graph <id>` | the run's DAG viewer (UX-S6b) |
| `/sessions` | Sessions (^K) |
| `/settings` | Settings page (UX-S6a) |
| `/library /knowledge /catalog` | the Library (UX-S6a) |
| `/compute /infra` | Compute (UX-S6a) |
| `/run`, `/run <name>[@<version>]` | the workflow list; that workflow's run form (UX-S6a) |
| `/models`, `/project /projects` | the model list, the project list (UX-S6a) |
| `/overview /dashboard /status` | the status page (UX-S6a) |
| `/logs /log` | the log (UX-S6a) |
| `/research` | toast: research loops are Tasks |
| `/codeview`, `/term /terminal` | toast: artifact viewers (UX-S6b) |
| `/help /keys` | the help page |
| `/palette` | the palette |
| `/quit /exit` | quit |

The classic panes and list overlays the frozen code (or the palette's "Open pane" rows) opens map the same way (`PANE_ROUTES`, `LIST_ROUTES`).

## The sinks (`sinks.ts`)

`installSinks` replaces these classic `actions` and nothing else: `sendSystemNotice`, `upsertSystemNotice`, `upsertExchangeNotice`, `sendMgmtCard` (the classic card formatters of `lib/mgmt-card-format.ts`, never a JSON dump), `sendErrorCard`, `notify`, `openPane`, `openListOverlay`, `openHelp`, `toggleHelp`, `requestQuit`, `sendFollowUps`, `setPendingChatDraft`, `askBtw` (folded into the queue, plan UI-D2). `dispatchSlashFromChat` keeps its classic body: the pickers it opens call the dispatcher back through it.

## Loading (`classic.ts`)

The classic store, `slash.ts` and the overlays load on the first `/` typed (the port's `suggest`), a command, or Ctrl+P; never on mount. Loading imports the store, installs the sinks, then registers shell2's bridge as the companion bridge provider. The order matters: the store registers its own tab provider when it loads, and a tab runtime starts a second bridge. With no bridge (offline) the provider is a rail that refuses every call by name. The store is one per process: the provider and the sinks read the console that loaded it last (`current`).

## The setup overlays (`classic-overlays.tsx`, `overlays.tsx`)

Mounted unchanged beside `ShellLayout`, each on its store flag: palette, slash picker, venue picker, remote source picker, web access, search-server offer, start research, connect wizard, rewind, citation preview, tour. While one is open the composer is not focused, the overlay's own input has the keys, and Esc is the classic modal sweep (`closeModalOverlays`, never the turn). The quit dialog is not mounted: quitting is shell2's (Ctrl+C twice, `/quit`).

## Keys this lane adds

| Key | Action |
|---|---|
| `?` on an empty composer, F1 | the help page: the keys of what has the focus first, then the global table, then where each navigation verb goes. Esc, `?` or F1 closes it |
| Ctrl+P | the palette (the classic one, unchanged) |
| Up, Down, PgUp, PgDn, Home, End | scroll the help or output page |
| Ctrl+T, Ctrl+G, Ctrl+O, Ctrl+P, Ctrl+K | on a page: close it and do their job |
| F2–F7, F9, F12, Ctrl+Shift+H, Alt+T, Alt+W, Ctrl+Q | removed: a toast names the replacement (one release) |

Saved key overrides (`<config home>/v3-keymap.json`, `lib/keymap-config.ts`) are migrated by action name: `palette.open`, `help.toggle`, `transcript.verbose.toggle`, `todos.toggle`, `space.goto.tasks`, `tab.new/next/prev` keep their chord for palette, help, detail, Tasks, Tasks and Sessions. A kept chord must carry Ctrl or Alt or be a function key, and must not be a chord shell2 uses for another job (another action's default, Ctrl+C, Ctrl+R, Ctrl+E, Ctrl+J, Alt+Enter, Ctrl+Enter): a saved `?`, Tab or Esc would take a key the composer, the Tasks list or the Ask card types with. A chord equal to its action's default is no override. Every other override is dropped; one toast at start says how many and why. *Corrected 2026-11-27 (UX-S6c review): plain-key overrides were kept and took the key from the composer, and a Sessions chord did nothing.*

The text page shows untrusted text (a workflow name, a server's error): its lines, title and footer toast pass the core's `safeText`, so no control character reaches the terminal.

## The seam with the app

`app.tsx` mounts the layer at one place: `createCommandLayer(host)` gives the composer's `slash` port, `keyboard(key)` (first while the Sessions page is closed: `used`, `overlay` or `none`; Ctrl+P and F1 from every layer), `globalKey(chord)` (first in `viewKey`), `screen(frame)` (the page over the Thread), `hasKeys()` (the composer's focus) and `Overlays`. `Shell2Props.commandHost` replaces parts of the host: tests pass a stand-in classic loader; the app passes `openPage` (lane UX-S6a) and `openGraph` (lane UX-S6b) since the wave-4 join.

## Not here yet

| Missing | Lane |
|---|---|
| `/workflow graph <id>` and `/bg` select their node in Tasks: Tasks opens, the selection needs a `SideController` call | UX-S4 follow-up |
| `!command` (`onShell`) | not assigned |
| Restyling the mounted overlays | after the flip |

## Tests

```bash
bun test tests/shell2-commands
```

`frozen.test.ts` runs the real `slash.ts` and store on a stand-in rail; `provider.test.ts` loads the store inside `loadClassic` (as the console does) and checks the first bridge call is shell2's; `app.test.tsx` mounts `Shell2App` with a stand-in classic loader.
