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

1. **Navigation verbs** (`routes.ts`, `VERB_ROUTES`) are resolved before the frozen code is called, so they write nothing anywhere: no message, no transcript row (the lane's acceptance). A verb with arguments (`/loop stop L1`, `/sessions resume x`) is a command. A page of lane UX-S6a that is not mounted (`openPage` absent or false) lets the typed line through to the dispatcher, as before. Two verbs route with an argument: `/run <name>[@<version>]` (the run form of lane UX-S6a, the route's `target`) and `/workflow graph <id>` (route `graph`: the DAG viewer of lane UX-S6b through `openGraph`; a bare `/workflow graph` is the newest run; words after the id are ignored since 2026-12-24).
2. **Every other command** goes to the classic chat entry as typed. What it prints is gathered while it runs (`OutputCollector`) and shown when it answers: one line of at most 72 characters is a toast, more is the output page (a text page over the Thread: arrows and PgUp/PgDn scroll, Esc closes). A notice that comes later (a long job) is shown by the same rule, with the others of its burst (`LATE_BURST_MS`; until 2026-12-24 each replaced the one before): on the command's own output page while that is open, else as a toast or a page titled `command output`. A keyed notice (`upsertSystemNotice`, with its `setNoticeDetails` rows) replaces the one before of its key, updates an open page in place, and never re-opens a page that was closed. An error the dispatcher printed is not toasted twice.
3. **A line that starts with `/` but is not a command** (`/home/me/data.csv has what columns?`) is a message.
4. **A name that is no command** (2026-12-30, UX review rubric-10) is not forwarded once the catalog has loaded: the line goes back into the composer (`{ kind: "insert" }`, answered synchronously) and a failure toast names the nearest command, `✗ no command /hlep · did you mean /help?` (`/auth` → `/login`), or says `/ lists the commands, /help explains them`. Before, the frozen dispatcher answered `Unknown slash command: /hlep` and the line was gone. Until the catalog has loaded nothing can be called unknown: the port waits for the load (the dispatcher would wait for it too), then judges the name the same way, so the first command of a console is refused like any other and its line comes back (2026-12-31; it was forwarded as in 2 and the line was lost). Only when the load fails is the line forwarded, and the dispatcher says why. The dispatcher's `Command not handled: <line>` (the companion took the command and neither ran it nor printed anything) is reworded where it was printed: `✗ <line> was not run: the backend did not accept it · /help <name> shows its forms`.

| Verb | Goes to |
|---|---|
| `/tasks /work /team /loop` | Tasks (^T) |
| `/workflow`, `/workflows`, `/workflow list` | the Workflows page (2026-12-30: the bare verb opened Tasks through the frozen code, `/workflows` was Tasks and `list` printed every workflow). `/skills` and `/mcp` open the Library, which lists no workflow now |
| `/login` (bare) | how to sign in, as command output (`sign-in.ts`; 2026-12-30: Enter left `/login ` in the composer under a usage line cut at 80 columns): whether the console is signed in, where a login token comes from, and the three ways that exist (`/connect`, `/login <token>`, `r4 auth login --api-key-stdin`, each on a line of its own so the page reads the same at 60 and 80 columns). `/login <token>` stays the frozen command's; its argument hint is shell2's and fits 80 columns (`composer/slash-adapter.ts` `OWN_HINTS`) |
| `/mode` (bare) | the session's mode and what each of the three does, as command output (`local.ts`, `state/mode-notice.ts`; 2026-12-30: it printed nothing). `/mode <name>` stays the frozen command's; its `mode → …` line is said as the toast Shift+Tab gives (`sinks.ts` `spokenNotice`). The tour's hand-over notice names the step `/tour` comes back at, and the offered command's run says it again when it is the first line run after the offer; any other line run first ends the reminder (`tour-follow.ts`). With no bridge bare `/mode` ends with `the mode cannot change while offline` |
| `/bg` | this console's background work (`background.ts`: the `!cmd` runs), as command output. Until 2026-12-24 it opened Tasks, where a `!cmd` never was. Since 2026-12-30 it also lists the jobs the agent started in the session (`list_jobs`, at most 3 s; offline: the console's own list) and says where one opens (`/compute`): it said `no background work` while Compute listed a running job. Such a job is not a Task (`tasks/session-job.ts`, 2026-12-31): Compute and `/bg` list it, and its page stops it |
| `/teamup list`; `/teamup status <id>` | the teams as command output (`local.ts`); that team's Task (`team.ts`, `CommandHost.openTeam`). The frozen code answers both into a classic pane shell2 does not draw |
| `/run list\|show\|create\|update …` | the frozen run command (not a workflow named `list`) |
| `/settings ambient …` | toast: this console has no ambient event cards |
| `/workflow graph <id>`, `/workflow graph`, Alt+W | the run's DAG viewer (UX-S6b); no id: the newest run (`openRun("")`) |
| `/sessions`, `/tab` | Sessions (^K) |
| `/new`, `/tab new`, Ctrl+N | a new session (`CommandHost.newSession`; absent: Sessions and a hint) |
| `/tab next`, `/tab prev`, `/tab <n>`, `/tab close`, `/tab reopen` | moves between sessions (`CommandHost.tab`, `SessionsController.tab`; 2026-12-24): round the inbox's rows, its n-th row, the session left last. `/tab list` is Sessions. Absent host member: Sessions and the tab hint |
| `/tab close <n>`, `/tab <anything else>` | toast: a session is left, not closed; tabs are sessions (^K lists them, ^N starts one) |
| `/sessions resume <id>`, `/resume <id>` | `CommandHost.resume(id)`; absent: the frozen code, as before |
| `/undo`, `/rewind` (text after the verb is ignored since 2026-12-24), Esc Esc on an idle, empty composer | `CommandHost.undo()`, `rewind()`; absent: the frozen code |
| `/settings` | Settings page (UX-S6a) |
| `/library /catalog` | the Library (UX-S6a) |
| `/compute /infra /endpoint /endpoints` | Compute (UX-S6a) |
| `/run`, `/run <name>[@<version>]` | the workflow list; that workflow's run form (UX-S6a) |
| `/models`, `/project /projects` | the model list, the project list (UX-S6a) |
| `/overview /dashboard /status /health` | the status page (UX-S6a); `/health <args>` is the frozen command |
| `/logs /log` | the log (UX-S6a) |
| `/connect`, `/source` (`/sources`) | the classic connect menu and sources list, mounted (`CLASSIC_LIST_KINDS`; 2026-12-04, lane L1) |
| `/research` | the Research page (2026-12-25; it was a toast); its loops stay in Tasks |
| `/codeview`, `/term /terminal` | toast: artifact viewers (UX-S6b) |
| `/help /keys /h /?`, `/help <topic>` | the help page; with a topic, at that command's row |
| `/palette`, Ctrl+P, Ctrl+/, Ctrl+. | the palette |
| `/quit /exit /q` | quit |

**Aliases** (shell2 parity, 2026-12-04): a typed name is first made canonical through the manifest's aliases (`catalog.manifest.json`, read-only; `canonicalCommand` in `routes.ts`), so `/model` routes as `/models`, `/teams` as `/team`, `/commands` as `/palette`, `/resume <id>` as `/sessions resume <id>`. A row's own name wins over another row's alias (`/teamup` stays the teamup command). A line that goes to the frozen code is sent under its canonical name (`/model x` is dispatched as `/models x`), while the output page keeps the typed line as its title. `/knowledge` (and `/kb`) is the frozen knowledge command again, as in the classic shell; `/library` opens the Library.

**Credentials**: the output page's title and its error line pass `redactSlashSecrets`: `/login <token>` shows as `/login •••`.

The classic panes and list overlays the frozen code (or the palette's "Open pane" rows) opens map the same way (`PANE_ROUTES`, `LIST_ROUTES`).

## The sinks (`sinks.ts`)

`installSinks` replaces these classic `actions` and nothing else: `sendSystemNotice`, `upsertSystemNotice`, `upsertExchangeNotice`, `sendMgmtCard` (the classic card formatters of `lib/mgmt-card-format.ts`, never a JSON dump), `sendErrorCard`, `notify`, `openPane`, `openListOverlay`, `openHelp`, `toggleHelp`, `requestQuit`, `sendFollowUps`, `setPendingChatDraft`, `askBtw`, `clearChat`, `dropTranscriptTurns`, `sendChatMessage`. Since 2026-12-24 (parity wave) also: `dispatchSlashFromChat` (the palette's rows and the pickers call it: it is shell2's port now, so a row does what the typed line does; the port's backend calls the classic entry captured before the sinks went in), `setNoticeDetails`, `openToolApproval` and `openAskUser` (no classic card is set: the dock's Ask takes the keys), `tabCreate` and `tabOpenSession` (a shell2 session, never a classic tab). `quietPollers` replaces the quiet polls of the classic loop and team stores, which nothing in shell2 draws (the stores' timers are module-private and may still tick; they make no request), except a loop's detail while its keyed notice is on the output page on screen (`/loops detail <id>`).

Before each frozen dispatch `mirror.ts` writes shell2's session into the classic store: the session id, busy flag and project (2026-12-04), and since 2026-12-24 what `get_state` answers (venue, remote runtime, web access, sandbox, modes, trust source, identity, project); `/project create|register` read the gateway's readiness (`get_status`) instead. A project switch by the frozen code is followed by the reload of the session on screen (`rail.ts` `withProjectReload`): without it the runtime kept the task poll closed.

Esc on a mounted overlay is the overlay's own while it holds a step of its own (`Classic.ownsEscape`: a key claim with no handler, as the remote source picker's pending push confirm); else the classic modal sweep, as before.

*Updated 2026-12-04 (shell2 parity, lanes L1 and the integrator):*
- `openListOverlay` opens the classic `ListOverlay` itself for the kinds in `CLASSIC_LIST_KINDS` (`connect`, `sources`, `changes`, `governance`, `skills`, `mcp`, `jobgraph`); the other kinds still route (`LIST_ROUTES`).
- `askBtw` is the host's `sideQuestion` (2026-12-25; until then the answer was an output page that came up when the bridge had answered, with nothing on screen before): a viewer beside the chat that says `answering…` at once and keeps the session's last five questions (`../viewers/side-questions.ts`). It adds no Thread turn. Bare `/btw` opens it again.
- `clearChat` and `dropTranscriptTurns` do nothing: the projection empties the Thread from the `/clear` reply.
- `sendChatMessage` is shell2's submit, or the release of a message the submit gate holds (`submit-gate.ts`).
- `sendFollowUps` (`/retry`, `/code edit`, `/search`) goes through the host's `relay`: as in the classic store, a relay never becomes an armed team-up's goal, and it still waits for the web-access answer. `!cmd` results are relays too, and they are dropped (a toast) when the session changed while the command ran.

The classic machinery reaches the bridge through the rail (`rail.ts`): the raw client with `request` through the session runtime, so every reply is projected. A slash command sent while a turn is in flight is an *aside* in the projection (console core `project/index.ts`): its reply patches the session and never ends that turn or drops its user line.

## Loading (`classic.ts`)

The classic store, `slash.ts` and the overlays load on the first `/` typed (the port's `suggest`), a command, or Ctrl+P; never on mount. Loading imports the store, installs the sinks, then registers shell2's bridge as the companion bridge provider. The order matters: the store registers its own tab provider when it loads, and a tab runtime starts a second bridge. With no bridge (offline) the provider is a rail that refuses every call by name. The store is one per process: the provider and the sinks read the console that loaded it last (`current`).

## The setup overlays (`classic-overlays.tsx`, `overlays.tsx`)

Mounted unchanged beside `ShellLayout`, each on its store flag: palette, slash picker, venue picker, remote source picker, web access, search-server offer, start research, connect wizard, list overlay (connect, sources, changes, governance, skills, mcp, job graph), rewind, citation preview, context popup, tour. The palette shows shell2's rows (`shell2PaletteRows`: one row per title, no research or infrastructure rows). Since 2026-12-30 its Workflows row is `Open the workflows (/workflows)` and runs that line (it was one more `Open Tasks`, the classic Work pane), and the slash rows of the verbs shell2 answers itself read as the composer's list does (`adaptSlashHelp`: `/workflows — the workflows you can run…`, not `Open detail pane → work`). Since 2026-12-31 the first actions without a route read the same too (`/tour — a guided first walk through R4`), the palette has a row for the run form (`/run — start a workflow…`, after the Workflows row; the classic list has none), and a row with an action of its own carries a `slash:` id: the palette runs those by the row's `run` and any other id through the classic registry (Enter on `Open the workflows (/workflows)` had opened Tasks). Over an empty Thread the idle welcome is not drawn while an overlay is open, so no half-covered logo shows beside it (2026-12-04, review F2). While one is open the composer is not focused, the overlay's own input has the keys, and Esc is the classic modal sweep (`closeModalOverlays`, never the turn). The quit dialog is not mounted: quitting is shell2's (Ctrl+C twice, `/quit`).

## Keys this lane adds

| Key | Action |
|---|---|
| `?` on an empty composer, F1, `/help`, `/?` | the help page: the console's version (`r4 console v…`), the keys of what has the focus first, the global table, the keys of every other place (the card's too, with no card up), accessibility, focus/mouse/copy, getting started (`/tour`, `/tour map`), where each navigation verb goes, **All commands** (every command of the backend catalog with its arguments, aliases and subcommands, loaded on first open), and last **Changes from the previous console**, the only section that names what is gone (2026-12-30, UX review rubric-20). Typing narrows it. Esc, `?` or F1 closes it |
| Ctrl+P, Ctrl+/, Ctrl+. | the palette (the classic one, unchanged) |
| Ctrl+N | a new session |
| Alt+W | the newest workflow run's DAG |
| Up, Down, PgUp, PgDn, Home, End | scroll the help or output page |
| a key that types, on the help page | shows only the rows with the typed words (`../help/filter.ts`, 2026-12-25); Esc clears them, then closes |
| a key that types, on the output page | closes the page and is typed into the composer (`/usage` over `/theme list`'s output runs it) |
| Ctrl+T, Ctrl+G, Ctrl+O, Ctrl+P, Ctrl+K | on a page: close it and do their job |
| F2–F7, F9, F12, Ctrl+Shift+H, Alt+T, Ctrl+Q | removed: a toast names the replacement (one release) |
| Ctrl+Alt+W, Ctrl+Shift+T (chat tabs), Ctrl+PgUp/PgDn, Ctrl+Shift+Y, Ctrl+Shift+1…7, Alt+1…3, Ctrl+B | removed: a toast names the replacement (silent until 2026-12-04). A saved override on one of them wins over the toast |

The output page wraps long lines at words to the width (2026-12-04; it cut them with `…` before).

Saved key overrides (`<config home>/v3-keymap.json`, `lib/keymap-config.ts`) are migrated by action name: `palette.open`, `help.toggle`, `transcript.verbose.toggle`, `todos.toggle`, `space.goto.tasks`, `tab.new/next/prev` keep their chord for palette, help, detail, Tasks, Tasks and Sessions. A kept chord must carry Ctrl or Alt or be a function key, and must not be a chord shell2 uses for another job (another action's default, Ctrl+C, Ctrl+R, Ctrl+E, Ctrl+J, Alt+Enter, Ctrl+Enter): a saved `?`, Tab or Esc would take a key the composer, the Tasks list or the Ask card types with. A chord equal to its action's default is no override. Every other override is dropped; one toast at start says how many and why. *Corrected 2026-11-27 (UX-S6c review): plain-key overrides were kept and took the key from the composer, and a Sessions chord did nothing.*

The text page shows untrusted text (a workflow name, a server's error): its lines, title and footer toast pass the core's `safeText`, so no control character reaches the terminal.

## The seam with the app

`app.tsx` mounts the layer at one place: `createCommandLayer(host)` gives the composer's `slash` port, `keyboard(key)` (first while the Sessions page is closed: `used`, `overlay` or `none`; Ctrl+P and F1 from every layer; over the Sessions page only F1 and the keys of the help page it opens, 2026-12-30), `overlayKeys()` (what the footer names while a setup overlay has the keys: `esc close`, or `esc back` in a step of the overlay's own; `overlay-footer.ts`), `globalKey(chord)` (first in `viewKey`), `screen(frame)` (the page over the Thread), `hasKeys()` (the composer's focus), `pageOpen()` (the text page is on screen: the app composes the frame under it with one composer row, as under every pane; 2026-12-04) and `Overlays`. `Shell2Props.commandHost` replaces parts of the host: tests pass a stand-in classic loader; the app passes `openPage` (lane UX-S6a) and `openGraph` (lane UX-S6b) since the wave-4 join.

The command host's optional members (interface I5, shell2 parity 2026-12-04): `undo()`, `rewind()`, `resume(id)`, `newSession()`, `relay(text)`. The app wires them (integrator, W1–W4): `/undo` cuts the last prompt (`session.truncate`) and puts it back in the composer; `/rewind` and Esc Esc on an idle, empty composer open the dock's rewind card; `/resume <id>` and Ctrl+N are the Sessions controller's. A host without a member falls back: `/undo`, `/rewind` and `/resume <id>` reach the frozen code, and Ctrl+N opens Sessions with the hint `^N starts a new session`. An Esc that closed a page, a viewer or a list is not the first of an Esc Esc pair (review R3).

## Not here yet

| Missing | Lane |
|---|---|
| A backgrounded turn in `/bg` (`BackgroundWork.start("turn", …)` has no caller: shell2 has no key that backgrounds a turn) | keys lane |
| `/project import\|init\|plan`: the job ends with its `done` line; what it changed is in classic stores only (`commands/project-job-events.ts`). (2026-12-24: a readiness job's report is printed, `project-jobs.ts`; a `run` job prints its own summary and findings as notices) | Library / Tasks lanes |
| Restyling the mounted overlays | after the flip |
| `/keybindings` shows the classic text (frozen code) | after the flip |

## Tests

```bash
bun test tests/shell2-commands
```

`frozen.test.ts` runs the real `slash.ts` and store on a stand-in rail; `provider.test.ts` loads the store inside `loadClassic` (as the console does) and checks the first bridge call is shell2's; `app.test.tsx` mounts `Shell2App` with a stand-in classic loader.
