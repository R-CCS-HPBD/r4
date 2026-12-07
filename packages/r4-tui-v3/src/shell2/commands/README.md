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
| `/tasks /work /workflows /team /bg /loop` | Tasks (^T) |
| `/workflow graph <id>`, `/workflow graph`, Alt+W | the run's DAG viewer (UX-S6b); no id: the newest run (`openRun("")`) |
| `/sessions`, `/tab` | Sessions (^K) |
| `/new`, `/tab new`, Ctrl+N | a new session (`CommandHost.newSession`; absent: Sessions and a hint) |
| `/tab <anything else>` | toast: tabs are sessions (^K lists them, ^N starts one) |
| `/sessions resume <id>`, `/resume <id>` | `CommandHost.resume(id)`; absent: the frozen code, as before |
| `/undo`, `/rewind`, Esc Esc on an idle, empty composer | `CommandHost.undo()`, `rewind()`; absent: the frozen code |
| `/settings` | Settings page (UX-S6a) |
| `/library /catalog` | the Library (UX-S6a) |
| `/compute /infra /endpoint /endpoints` | Compute (UX-S6a) |
| `/run`, `/run <name>[@<version>]` | the workflow list; that workflow's run form (UX-S6a) |
| `/models`, `/project /projects` | the model list, the project list (UX-S6a) |
| `/overview /dashboard /status /health` | the status page (UX-S6a); `/health <args>` is the frozen command |
| `/logs /log` | the log (UX-S6a) |
| `/connect`, `/source` (`/sources`) | the classic connect menu and sources list, mounted (`CLASSIC_LIST_KINDS`; 2026-12-04, lane L1) |
| `/research` | toast: research loops are Tasks |
| `/codeview`, `/term /terminal` | toast: artifact viewers (UX-S6b) |
| `/help /keys /h /?`, `/help <topic>` | the help page; with a topic, at that command's row |
| `/palette`, Ctrl+P, Ctrl+/, Ctrl+. | the palette |
| `/quit /exit /q` | quit |

**Aliases** (shell2 parity, 2026-12-04): a typed name is first made canonical through the manifest's aliases (`catalog.manifest.json`, read-only; `canonicalCommand` in `routes.ts`), so `/model` routes as `/models`, `/teams` as `/team`, `/commands` as `/palette`, `/resume <id>` as `/sessions resume <id>`. A row's own name wins over another row's alias (`/teamup` stays the teamup command). A line that goes to the frozen code is sent under its canonical name (`/model x` is dispatched as `/models x`), while the output page keeps the typed line as its title. `/knowledge` (and `/kb`) is the frozen knowledge command again, as in the classic shell; `/library` opens the Library.

**Credentials**: the output page's title and its error line pass `redactSlashSecrets`: `/login <token>` shows as `/login •••`.

The classic panes and list overlays the frozen code (or the palette's "Open pane" rows) opens map the same way (`PANE_ROUTES`, `LIST_ROUTES`).

## The sinks (`sinks.ts`)

`installSinks` replaces these classic `actions` and nothing else: `sendSystemNotice`, `upsertSystemNotice`, `upsertExchangeNotice`, `sendMgmtCard` (the classic card formatters of `lib/mgmt-card-format.ts`, never a JSON dump), `sendErrorCard`, `notify`, `openPane`, `openListOverlay`, `openHelp`, `toggleHelp`, `requestQuit`, `sendFollowUps`, `setPendingChatDraft`, `askBtw`, `clearChat`, `dropTranscriptTurns`, `sendChatMessage`. `dispatchSlashFromChat` keeps its classic body: the pickers it opens call the dispatcher back through it.

*Updated 2026-12-04 (shell2 parity, lanes L1 and the integrator):*
- `openListOverlay` opens the classic `ListOverlay` itself for the kinds in `CLASSIC_LIST_KINDS` (`connect`, `sources`, `changes`, `governance`, `skills`, `mcp`, `jobgraph`); the other kinds still route (`LIST_ROUTES`).
- `askBtw` asks `session.side_question` and shows the answer on an output page titled `side question (not recorded)`; it adds no Thread turn (it was "folded into the queue" before).
- `clearChat` and `dropTranscriptTurns` do nothing: the projection empties the Thread from the `/clear` reply.
- `sendChatMessage` is shell2's submit, or the release of a message the submit gate holds (`submit-gate.ts`).
- `sendFollowUps` (`/retry`, `/code edit`, `/search`) goes through the host's `relay`: as in the classic store, a relay never becomes an armed team-up's goal, and it still waits for the web-access answer. `!cmd` results are relays too, and they are dropped (a toast) when the session changed while the command ran.

The classic machinery reaches the bridge through the rail (`rail.ts`): the raw client with `request` through the session runtime, so every reply is projected. A slash command sent while a turn is in flight is an *aside* in the projection (console core `project/index.ts`): its reply patches the session and never ends that turn or drops its user line.

## Loading (`classic.ts`)

The classic store, `slash.ts` and the overlays load on the first `/` typed (the port's `suggest`), a command, or Ctrl+P; never on mount. Loading imports the store, installs the sinks, then registers shell2's bridge as the companion bridge provider. The order matters: the store registers its own tab provider when it loads, and a tab runtime starts a second bridge. With no bridge (offline) the provider is a rail that refuses every call by name. The store is one per process: the provider and the sinks read the console that loaded it last (`current`).

## The setup overlays (`classic-overlays.tsx`, `overlays.tsx`)

Mounted unchanged beside `ShellLayout`, each on its store flag: palette, slash picker, venue picker, remote source picker, web access, search-server offer, start research, connect wizard, list overlay (connect, sources, changes, governance, skills, mcp, job graph), rewind, citation preview, context popup, tour. The palette shows shell2's rows (`shell2PaletteRows`: one row per title, no research or infrastructure rows). Over an empty Thread the idle welcome is not drawn while an overlay is open, so no half-covered logo shows beside it (2026-12-04, review F2). While one is open the composer is not focused, the overlay's own input has the keys, and Esc is the classic modal sweep (`closeModalOverlays`, never the turn). The quit dialog is not mounted: quitting is shell2's (Ctrl+C twice, `/quit`).

## Keys this lane adds

| Key | Action |
|---|---|
| `?` on an empty composer, F1, `/help`, `/?` | the help page: the console's version (`r4 console v…`), the keys of what has the focus first, the global table, accessibility, focus/mouse/copy, where things moved, getting started (`/tour`, `/tour map`), where each navigation verb goes, then **All commands**: every command of the backend catalog with its arguments, aliases and subcommands (loaded on first open). Esc, `?` or F1 closes it |
| Ctrl+P, Ctrl+/, Ctrl+. | the palette (the classic one, unchanged) |
| Ctrl+N | a new session |
| Alt+W | the newest workflow run's DAG |
| Up, Down, PgUp, PgDn, Home, End | scroll the help or output page |
| a key that types, on the output page | closes the page and is typed into the composer (`/usage` over `/theme list`'s output runs it) |
| Ctrl+T, Ctrl+G, Ctrl+O, Ctrl+P, Ctrl+K | on a page: close it and do their job |
| F2–F7, F9, F12, Ctrl+Shift+H, Alt+T, Ctrl+Q | removed: a toast names the replacement (one release) |
| Ctrl+Alt+W, Ctrl+Shift+T (chat tabs), Ctrl+PgUp/PgDn, Ctrl+Shift+Y, Ctrl+Shift+1…7, Alt+1…3, Ctrl+B | removed: a toast names the replacement (silent until 2026-12-04). A saved override on one of them wins over the toast |

The output page wraps long lines at words to the width (2026-12-04; it cut them with `…` before).

Saved key overrides (`<config home>/v3-keymap.json`, `lib/keymap-config.ts`) are migrated by action name: `palette.open`, `help.toggle`, `transcript.verbose.toggle`, `todos.toggle`, `space.goto.tasks`, `tab.new/next/prev` keep their chord for palette, help, detail, Tasks, Tasks and Sessions. A kept chord must carry Ctrl or Alt or be a function key, and must not be a chord shell2 uses for another job (another action's default, Ctrl+C, Ctrl+R, Ctrl+E, Ctrl+J, Alt+Enter, Ctrl+Enter): a saved `?`, Tab or Esc would take a key the composer, the Tasks list or the Ask card types with. A chord equal to its action's default is no override. Every other override is dropped; one toast at start says how many and why. *Corrected 2026-11-27 (UX-S6c review): plain-key overrides were kept and took the key from the composer, and a Sessions chord did nothing.*

The text page shows untrusted text (a workflow name, a server's error): its lines, title and footer toast pass the core's `safeText`, so no control character reaches the terminal.

## The seam with the app

`app.tsx` mounts the layer at one place: `createCommandLayer(host)` gives the composer's `slash` port, `keyboard(key)` (first while the Sessions page is closed: `used`, `overlay` or `none`; Ctrl+P and F1 from every layer), `globalKey(chord)` (first in `viewKey`), `screen(frame)` (the page over the Thread), `hasKeys()` (the composer's focus), `pageOpen()` (the text page is on screen: the app composes the frame under it with one composer row, as under every pane; 2026-12-04) and `Overlays`. `Shell2Props.commandHost` replaces parts of the host: tests pass a stand-in classic loader; the app passes `openPage` (lane UX-S6a) and `openGraph` (lane UX-S6b) since the wave-4 join.

The command host's optional members (interface I5, shell2 parity 2026-12-04): `undo()`, `rewind()`, `resume(id)`, `newSession()`, `relay(text)`. The app wires them (integrator, W1–W4): `/undo` cuts the last prompt (`session.truncate`) and puts it back in the composer; `/rewind` and Esc Esc on an idle, empty composer open the dock's rewind card; `/resume <id>` and Ctrl+N are the Sessions controller's. A host without a member falls back: `/undo`, `/rewind` and `/resume <id>` reach the frozen code, and Ctrl+N opens Sessions with the hint `^N starts a new session`. An Esc that closed a page, a viewer or a list is not the first of an Esc Esc pair (review R3).

## Not here yet

| Missing | Lane |
|---|---|
| `/workflow graph <id>` and `/bg` select their node in Tasks: Tasks opens, the selection needs a `SideController` call | UX-S4 follow-up |
| Restyling the mounted overlays | after the flip |
| `/keybindings` shows the classic text (frozen code) | after the flip |

## Tests

```bash
bun test tests/shell2-commands
```

`frozen.test.ts` runs the real `slash.ts` and store on a stand-in rail; `provider.test.ts` loads the store inside `loadClassic` (as the console does) and checks the first bridge call is shell2's; `app.test.tsx` mounts `Shell2App` with a stand-in classic loader.
