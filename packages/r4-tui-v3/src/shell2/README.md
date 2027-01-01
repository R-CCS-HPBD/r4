# shell2: the rewritten console shell

Started 2026-11-26 by lane UX-S1 of the console overhaul plan (decision UI-D1: rewrite, as a new entry point in this package). ADR: [119](../../../../docs/adr/119-console-view-contract-and-web-host.md).

**Status: a preview behind a flag.** The classic shell (`src/app.tsx`) is the default and is not changed by this directory. shell2 can chat: it starts the bridge, sends a message, streams the turn and stops it. Its input is the composer of `composer/` (lane UX-S2). It answers an Ask in the dock above the composer (lane UX-S3, `dock/`). Tasks (page, drawer, dock, the child Thread, the verb menu, the task poll) are lane UX-S4's, mounted 2026-11-27. Ctrl+G is one key for both lanes (joined 2026-11-27, see [Who has the keys](#who-has-the-keys)). Ctrl+K opens the Sessions inbox (lane UX-S5, `sessions/`). Slash commands, the palette, the setup overlays and the `?` help page are lane UX-S6c's (`commands/`, `help/`, `keymap/`; 2026-11-27). The pages (Library, Compute, run form, Settings, Models, Projects, `/status`, `/log`; lane UX-S6a, `pages/`) open from the command routes, and the Artifact viewers (file, diff, DAG, log, terminal, citation; lane UX-S6b, `viewers/`) share the Tasks column; the three lanes were joined into one key order on 2026-11-27 (wave 4).

## Start it

```bash
r4 console --shell next            # or: R4_TUI_SHELL=next r4 console
bun run start -- --shell next      # from packages/r4-tui-v3
```

`classic` is the other name and the default. The argument wins over the variable. A name that is not a shell is refused (exit code 2): a typo never starts the classic shell silently. With `R4_TUI_BACKEND=offline` shell2 starts with no backend, says `offline` in the footer and on the first screen, and refuses to send.

### The words for the connection (2026-12-30, `state/status-words.ts`)

One word per state, on every screen (UX review 2026-12-30, decisions D4 and D6):

- **Who is signed in.** The first screen has one row under `R4 · <model> via <venue>` (`state/welcome.ts`): `signed in as <account> · project <project>`, or `signed in with an API key`, or, signed out, `signed out: the platform's models, runs and data need a sign-in. Type /connect to sign in, or /login for the steps`. The header's `account@project` stays until a reply says `signed out` or names another account: a reply whose config names no account no longer empties it (`state/session-facts.ts` `accountOf`). When a sign-in is seen the console says `✓ signed in as <account>`.
- **`offline`.** No backend (`--demo`, `R4_TUI_BACKEND=offline`). The first screen says `offline: no backend. /tour and /help work. To chat, quit and start r4 again with a backend` in place of the core's own row, and its keys row does not start with `Type to chat`. Enter on a message leaves the draft and says `✗ offline: not sent · your text is kept. …`, an error that stays until a key and is kept in `/log`. A read fails with `not available offline`, and a page that failed so offers neither `f5 retry` nor `f5 reload`.
- **`✗ agent stopped`.** The local agent process ended (the core's rule calls it `✗ bridge down`; shell2 does not show that). The footer names `enter restart` (not `enter retry`), and the console says once `✗ the local agent stopped · press Enter on an empty line to start it again`, which stays until a key. `/status` has the row `local agent` (`running`, `starting`, `stopped: …`, `none: the console is offline`), `connection` for the gateway's mode and `session mode` for the session's.
- **`/log: 2 notices`.** Warnings and errors not read yet, with the command that lists them.

## How it works

```
bridge line → WireTap → project() → ops → applyOps → SessionView → renderLines → rows → <text>
```

| File | Content |
|---|---|
| `index.tsx` | `startShell2`: the renderer, the bridge client, the exit path (bridge first, then the terminal) |
| `app.tsx` | `Shell2App`: the runtime, the clock and spinner timer, the view keys, the composer's host and events |
| `layout.tsx` | `ShellLayout` (one column: header, Thread, live line, dock, composer, footer; it measures the composer; a drawer or dock column beside the middle rows) |
| `pane.ts` | Lane ux (2026-12-04): the one frame of a full-width pane (`paneScreen`). Every page of `pages/`, the Sessions inbox, the Tasks page, a viewer page and the help or output page are drawn through it: crumbs, the state of the read and the attention summary in the header; the body; the pane's own prompt row in the composer's place (the composer stays mounted, hidden); the session, the pane's keys and the help key in the footer. Fixed chrome stays 3 rows |
| `keys-vocab.ts` | Lane ux (2026-12-04): the one place a footer key label is written (`KEY`), what Esc is called (`escKey`: `clear` over a filter, `back` in a stack, `close` at the top), the help key that works for a focus (`helpKey`: `? help` on the composer, `f1 help` where `?` is typed text (the Sessions inbox too, since 2026-12-30), none on the help page itself and under a setup overlay), and the cap of three keys before it (`footerKeys`). A footer never names a key that only answers with a toast |
| `composer/` | The composer (lane UX-S2): the prompt row, with its own [README](composer/README.md) |
| `dock/` | The dock (lane UX-S3): the Ask card, its keys, the note and the dock cap, with its own [README](dock/README.md) |
| `tasks/` | Lane UX-S4, all pure but `controller.ts`: `types.ts` (the seam), `placement.ts`, `window.ts`, `folds.ts`, `list-state.ts` (the list's keys), `panel.ts` (the region as rows), `thread-nav.ts` (child Thread, Ctrl+G), `poll.ts` (the restart rebuild), `side.ts` (one `SideState` and its keys), `side-screen.ts` (the frame with Tasks), `run-verb.ts` (a verb's command to a port), `controller.ts` (the signal and the effects in the app) |
| `viewers/` | Lane UX-S6b: the Artifact viewers and where they sit, with its own [README](viewers/README.md) |
| `menu/` | Lane UX-S4: the verb menu (`model.ts`, `render.ts`), its letters and words (`vocab.ts`, 2026-12-25: one per verb in every menu) what asks first (`confirm.ts`) and what a verb means as a command (`actions.ts`) |
| `objects/` | One semantic Thread-object controller: stable focus, per-object disclosure, exact Task/Artifact/Ask/verb targets; no independent fold or authority |
| `thread/row-view.tsx`, `thread/styles.ts` | One core `Row` as one `<text>`; style names → theme attributes |
| `thread/local-rows.ts` | The view as the Thread draws it (`withLocalRows`, 2026-12-30): one row for the answer to an approval that has no tool row (`you approved once: …`, `⊘ you refused: …`), and a `!cmd`'s relayed result drawn as `› !cmd` and `shell result · exit 1 · 70ms · sent to R4` with its output, not as the message written for the model. The runtime's view is not changed; verbs, the rewind and the bridge read that one. Review of 2026-12-30: a refusal of many lines has a row `what was asked · N lines` under it (its detail is the whole text); a result that waits in the queue is drawn by `queuedLine` and taken back by `takenBack`; Ctrl+Enter joins typed messages only (`state/runtime.ts` `joinQueued`); `resend` of a `!cmd`'s turn is `run again (from the composer)` and puts the command in the composer; a local row has no `copy id` |
| `state/runtime.ts` | `SessionRuntime`: one bridge client, one projection, one reducer state; queue, stop, restart, live tokens; the task poll (`pollTasks`) and a child agent's log (`inspectAgent`) |
| `state/wire-tap.ts` | The bridge client's channel events and promises put back together as wire lines |
| `state/screen.ts` | `composeScreen`: one frame as rows by region, from the core's `renderLines`; the scroll window; the rows a tall composer takes |
| `state/dock.ts` | `DockController`: the dock state of the session, its ports (the bridge's answer calls, submit, toast) |
| `state/nav.ts` | The navigation store: detail, scroll, toasts, restart; pure `applyChord` |
| `state/composer-seam.ts` | Who owns what at the seam; the types are re-exported from `composer/types.ts` |
| `state/flag.ts` | `resolveShell`: which shell `cli.tsx` starts |
| `state/sessions.ts` | `SessionsController` (lane UX-S5): the session list, the inbox page and its keys, switch (`load_session`), rename, the idle screen's recent sessions, the terminal title |
| `sessions/` | The pure modules of the Sessions lane, with their own [README](sessions/README.md) |
| `commands/` | Lane UX-S6c: the slash port over the frozen `commands/slash.ts`, its sinks, the navigation routes, the command output, the setup overlays; `controller.ts` is the one object the app mounts. Own [README](commands/README.md) |
| `help/` | Lane UX-S6c: the `?` help page (the key table of plan 2.7) and the text page it shares with the command output |
| `keymap/` | Lane UX-S6c: removed-key toasts and the migration of the classic key overrides by action name |
| `pages/` | Lane UX-S6a: the generic picker, Library, Workflows (2026-12-30: their own page, `/workflows`), Compute, run workflow, Settings, Models, Projects, `/status`, `/log`; `pages/controller.ts` holds them. Own [README](pages/README.md) |

Every row on screen is a row of `@r4/console-core`'s `renderLines`, so the terminal shows what the core's text goldens show. This directory imports no store, route, layout or component of the classic shell (plan UI-D9); it uses `src/bridge/jsonl-client.ts`, `src/bridge/wire.ts` and `src/themes`.

## Keys in this lane

| Key | Action |
|---|---|
| Enter | send; while a turn runs, or while the bridge starts, queue (a dim row above the composer). The queue is sent in order, and it survives a bridge that died: it goes out after the restart |
| Up on an empty line | take the last queued message back. A `!cmd`'s result that waits behind a running turn is queued as `!cmd · shell result, exit N`; Up brings `!cmd` back and a toast says its result is not sent (2026-12-30) |
| Esc Esc | stop the running turn. Messages queued behind it are not sent: they come back to the composer, above a draft, and the footer says so (`stopped · your queued message is back in the composer`; Ctrl+Enter is the key that stops and sends them, also when pressed after Esc Esc while the turn is still stopping). A `!cmd`'s result that waited with them is not sent either and leaves the queue; the same line names it (`the result of !cmd was not sent`). Pressed within 1.5 s after a turn ended by itself the keys do nothing but say `the turn had already ended`: no rewind card (2026-12-30) |
| Ctrl+O | detail: open or close every fold (a toast, never a message) |
| Ctrl+K | the Sessions inbox in place of the Thread: Needs you / Working / Recent. Typing filters; Up/Down, PgUp/PgDn, Home/End select; Enter switches to the session (refused while a turn runs or a message is queued; the composer refuses to send until the switch answers); Ctrl+R renames; F5 refreshes; Esc clears the filter, then closes; Ctrl+C clears the filter or the rename, else twice quits. Ctrl+N starts a new session (with a reachable server: the venue choice first); Ctrl+E shows the project list; `.` is the verb menu of the selected row, named above the filter row; the filter words `archived`, `state:<word>`, `venue:<word>` and `children` are asked of the server; the selected session's facts stand above the filter row (2026-12-24, parity wave; the sentence here said both keys answer with a toast, which was stale for Ctrl+N since 2026-12-04) |
| PgUp, PgDn | scroll the Thread; while an Ask card is in its choose stage, page its preview/reason instead. Note and confirmation stages resume Thread scrolling |
| Ctrl+C | clear the draft; twice on an empty draft quits (not within 1.5 s after a turn ended: a late stop key does nothing). `/quit` and `/exit` quit too |
| Shift+Tab, `/mode <name>` | the mode; both say the same line (`mode → plan · read-only tools · the first reply is a plan to accept or revise`, `state/mode-notice.ts`). While autopilot is on the footer says `tools run without asking` in the colour of a failure (`no asking` on a row narrower than 90 columns, so `? help` keeps its place; on a page the mark goes before any key of the page does, `pane.ts`, and the mode word `autopilot` stays). Bare `/mode` prints the mode and what each of the three does (rows that fit 60 columns); with no bridge its last line is `the mode cannot change while offline`. A plan asked for outside plan mode (`plan …`, `give me a plan`; a mention of a plan is not a request) gets one Thread note naming plan mode; plain mode, which cannot change the mode, gets none (2026-12-30) |
| Enter on an empty line while the bridge is down | restart the bridge into the session on screen |
| Enter with a draft while the bridge is down | restart the bridge and queue the draft: it is sent when the bridge is up |
| Ctrl+G | the oldest waiting Ask, then the next, then back to the composer |

While an Ask card has the keys (it takes them when it arrives):

| Key | Action |
|---|---|
| 1…9 | answer with that option |
| Up, Down, Enter | move the selection, answer with it |
| Tab | add a note to the selected answer (the note of an approval is sent as the next message). The note line names the answer Enter sends (`approve once, with note ›`, `reject, with note ›`); Enter on an empty note sends nothing |
| any other key | answers nothing: a line names the keys that do. The letters `y`, `a`, `n` were answers until 2026-12-30 (typing `abc` approved a shell command) |
| Esc | an approval asks `reject? enter confirms`; a plan asks `revise? enter confirms` (keep planning for the next message); Esc again goes back. Esc never answers by itself. In that stage only Enter and Esc act |
| a standing grant | `Yes, always …` of an approval and `run on autopilot` of a plan are asked once more (`… ? enter confirms`); a plan card lists `run it — ask before each tool` first and autopilot last, and its body is the plan |
| keys typed as a card arrives | within 0.6 s of a card that took the keys by itself, typed characters (a paste too) go to the composer and the card becomes its one row (Ctrl+G opens it); Enter, Esc and Tab do nothing and say so (`R4_CARD_GUARD_MS` sets the length, 0 switches it off) |
| a paste | a note takes it; on the choices or a confirm it answers nothing and a line names the keys |
| a narrow terminal | the footer names the same keys in fewer words (`1-3 ↑↓ ↵ · esc reject`; `1-3 ^v enter` with `--ascii`); where the footer row has no room for them (about 36 columns in chat mode, 40 on autopilot) they are on a row of their own above it |

### Tasks (lane UX-S4)

| Key | Action |
|---|---|
| Ctrl+T | open Tasks: a page under 100 columns, a drawer of `min(40, 38 %)` from 100 (lane L4, 2026-12-04; it was 120); from 160 the dock of 44 is on screen already (`tasks: auto`) and Ctrl+T gives it the keys. The list has the keys until Esc, Ctrl+T or Tab |
| Tab | in a drawer or the dock: the composer gets the keys and the list stays drawn (`tab chat` in the footer, `tab tasks` on the composer's side); Tab on an empty composer gives them back |
| `/` | on an empty filter: the composer gets the keys with `/` typed (under 100 columns the page closes first) |
| Up, Down, PgUp, PgDn, Home, End | move the focus bar; the list is windowed, nothing is capped |
| Enter | a workflow run, or a step of one: its DAG viewer; a job: its logs viewer; a team-up, a plan run or a loop: its own viewer (2026-12-24); another Task: its Thread replaces the session's (breadcrumb in the header, `read-only child · esc back`; nothing typed there reaches the session's turn); a Needs you row: the asking Task with its card open in the dock, or, for a run at a manual gate, that run's graph (2026-12-25) |
| Esc | in the list: clear the filter, then close; in a child Thread: up one level |
| 1 to 9 | answer the selected row's Ask with that option (an Ask of another session: a toast; `always` of an approval: its card opens on `Yes, always …? enter confirms`, Esc there shows the choices) |
| Left, Right | fold and open a subtree; Left on a child goes to its parent |
| `.` | the verb menu of the focused Task (`logs`, `results`, `stop`, `copy run id`, …; what reads comes first); a letter or a digit runs one, Esc closes it. Beside the chat (drawer, dock) the menu is drawn in the Tasks column, under the row it acts on (`tasks/side-menu.ts`, 2026-12-30: it stood at the bottom left, over the Thread); on the Tasks page it stands over the filter row. An empty list that has the keys marks its one line (`▌ · no tasks`). A verb that cannot be taken back (stop, reject, tailor) asks first in a second menu, with the question of `menu/confirm.ts`, the one table the viewers, Sessions and the pages use too (2026-12-25) |
| typing | filters the list (`/ <filter>` in the head; Backspace, Ctrl+U) |
| `all:` in the filter | lists the team-ups, loops and plan runs of every project; without it another project's are left out and counted (2026-12-25, `tasks/scope.ts`) |
| Ctrl+G | the list and its menu close and the dock's card has the keys: the card that had them under the list, else the oldest Ask's; no Ask in this session: a toast (naming the session that has one) and the list keeps the keys |
| Ctrl+C | the composer's, as everywhere: clear the draft, twice on an empty draft quits |

A verb runs as a bridge RPC (team-ups, loops, runs, a steerable venue), a copy (OSC 52), or the Task's Thread (`logs`). Jobs have no bridge RPC for stop and retry: since 2026-12-04 `tasks/run-verb.ts` runs them as the companion's `/job cancel|retry <id>` (corrected 2026-12-24: this said they answer with a toast). `open DAG` on a run or a step, and `logs` on a job or a step with a job id, open lane UX-S6b's Artifact viewers ([viewers/README.md](viewers/README.md), 2026-11-27); traces have no viewer yet and keep their toast.

### Thread objects

With an empty composer, **Tab** selects the last semantic Thread object; Tab or Esc returns to the composer. Up, Down, Home, End, PgUp and PgDn move focus without losing stable ids across updates. Enter cycles disclosure `0 → 1 → 2 → 0` through the existing core renderer, independent of Ctrl+O's all-fold switch. Session and Task switches clear that focus and disclosure. A Task's Enter/Right enters its real Thread, an Artifact opens its exact existing viewer, and an open Ask focuses its original dock card without answering it. `.` lists supported actions only; numeric choices execute against that object, while a turn retry/edit/details remains an explicit unavailable result because no such RPC exists. A failed turn's menu also has `log` (`/log`), and a sub-agent's has `details` and `raw events` (2026-12-25). Object focus never creates a second fold, journal, verifier or client job store.

### Polling and durable inventory

The task poll (`state/runtime.ts` `pollTasks`, every 5 s, the first once the bridge is up) reads `teamup.list`, `loops.list`, `workflow.executions.list` and `jobs.durable.list`, then the details of discovered and unfinished rows. Workflow pages continue through the owner's opaque cursor: `limit: 50`, maximum 25 pages / 2,500 total rows and 512 characters per cursor. Incomplete or malformed pages, cursor cycles and oversized cursors stop the aggregate rather than publishing partial inventory. Only a complete list can create, update or retire Tasks; a late A→B reply is ignored when either the session or project changes. A successful same-session project switch waits for a canonical `load_session` snapshot for that project before polling again; a failed refresh leaves the previous truthful snapshot and good work but keeps polling paused rather than silently reading under the old project. Cached sources, first/continuation pages and detail reads are all bound to the `(session id, project)` pair, and owner workflow rows without `project_id` use the request binding rather than fabricated row metadata. `durable_job_id` links one job beneath its workflow rather than duplicating it as a root. Workflow specs and attempt/job detail are never replaced by shell-local guesses. Folded ops continue after the projection's last op so the next wire op is not mistaken for stale history.

**What a poll reads first** (2026-12-25): details are read for at most 8 live rows of a kind; the selected row and the rows drawn come first (`side.ts` `pollFocus`), then the order of the lists.

**Project scope** (2026-12-25, `tasks/scope.ts`): the list names its scope (`this project`, `all projects`) in its head, on a page on the prompt row, and how many pieces of work it leaves out. Only `teamup.list`, `loops.list` and `team.runs` name a project a console row can be scoped by; the server already answers `workflow.executions.list` and `jobs.durable.list` for the session's project alone, so `all:` cannot show another project's runs and jobs, and the list says so. A row of unknown project, work this console or session started, and work that waits for the user are always listed. The project of a Task is not in the view contract: `SessionRuntime.taskScope()` keeps it beside the Tasks.

### Who has the keys

One order, first match wins (joined 2026-11-27, lanes UX-S3, UX-S4 and UX-S5; wave-4 join of UX-S6a, UX-S6b and UX-S6c the same day):

1. The command layer's setup overlay (lane UX-S6c), while one is open: its own input has every key, Ctrl+K too; Esc is the classic modal sweep.
2. The command layer's text page (help or command output), while one is open: scroll, Esc closes; Ctrl+T, Ctrl+G, Ctrl+O and Ctrl+P close it and do their job, Ctrl+K closes it and opens Sessions, Ctrl+C closes it and counts on the layer below.
3. The Sessions page, while it is open; Ctrl+K opens it from every layer below.
4. A page of lane UX-S6a (`PagesController`), while one is open.
5. The Tasks verb menu, while it is open.
6. The Tasks list (Ctrl+T), or else a viewer of lane UX-S6b, while one is open: the viewer wraps the side controller (`viewers.wrap`), so the list opened over a viewer has the keys and Esc gives the viewer back.
7. The Ask card, while it has the focus (`DockController.hasFocus`).
8. A focused Thread object, from the object controller described above; the Tasks menu/list and card retain their earlier precedence.
9. The composer.

The command layer's free keys sit between 2 and 3: **Ctrl+P** (palette) and **F1** (help) reach every layer from 4 down, and the help page's first section is the keys of what had them (a page, Tasks, the card, the composer, Sessions); the keys of every other place follow the global table, and what changed from the previous console is the page's last section (2026-12-30). F1 opens help over the Sessions page too (`overSessions` in `app.tsx`): the help page has the keys until it closes, then the inbox is as it was. While a setup overlay has the keys the footer names Esc alone (`commands/overlay-footer.ts`) and the composer draws no placeholder: the overlay keeps every key, F1 included. A removed key's toast (`keymap/removed.ts`) and a migrated key override fire only while no page of lane UX-S6a and no viewer has the keys: F5 is their refresh, not the removed Infrastructure key. In the keyboard handler the layer comes first while the Sessions page is closed; a key it used is prevented and stopped, so no later listener (the composer) sees it. *Corrected 2026-11-27 (UX-S6c review): it ran after the Sessions page, so Ctrl+K opened Sessions under a setup overlay and the help page came back when Sessions closed, and F1 never reached the Tasks list.*

Three keys reach every layer. **Ctrl+G** is the dock's: from the composer or a card it is `dock.next` (the oldest Ask, the next, back to the composer); from the list or its menu it closes them and shows the card. A page of lane UX-S6a, a viewer and the help page close on Ctrl+G and then do the same, so the card is never left under a page; the help page over a page closes both. On the Sessions page Ctrl+G closes the page only when an Ask of the session is open (then as from the composer), else the page stays and the toast says so. A Needs you row's Enter opens its card through the dock too (`DockController.open`), so the dock alone says which card has the keys and the core's `ThreadUi.answering` is not used while the dock is mounted. **Ctrl+T** is Tasks from every layer: a page of lane UX-S6a closes first (Ctrl+O likewise), a viewer stays under the list. **Ctrl+C** quits twice on every layer: the Sessions page and a page of lane UX-S6a clear their own filter, rename or field first, the card, the Tasks list and a viewer hand it to the composer model, and the help or output page closes on the first press, which then counts on the layer under it (`commands/controller.ts`, `pageChord`). An Ask does not take the keys by itself while the list, a viewer, a page, a command-layer page or the Sessions page is open (the dock counts them as typing), and the dock knows the child Thread on screen, so only an Ask of that Thread takes them when it arrives.

Slash lines go through the command layer's port (`commands/port.ts`). A navigation verb opens its place and writes no row (`commands/routes.ts`, one table): `/tasks /work /workflows /team /loop` Tasks (`/bg` lists this console's background work since 2026-12-24); `/library` the Library, `/catalog`, `/knowledge` and `/changes` their own pages, `/research` the project's research state (corrected 2026-12-25), `/compute /infra` Compute, `/run` the workflow list and `/run <name>[@<version>]` that workflow's run form, `/settings`, `/models`, `/project /projects`, `/status /overview /dashboard`, `/log /logs` their pages (lane UX-S6a, `PagesController.openRoute`); `/workflow graph <id>` the run's DAG viewer (lane UX-S6b, `viewers.openRun`; a bare `/workflow graph` is the newest run's (corrected 2026-12-24: it said Tasks, stale since 2026-12-04); words after the id are ignored); `/sessions`, `/help`, `/palette`, `/quit`. A verb with arguments other than these is a command for the frozen dispatcher (`/project switch x`, `/models list`), and its output is a toast or the output page, never a Thread row (see [commands/README.md](commands/README.md)). A path (`/home/me/data.csv has what columns?`) is not a command and is sent. *2026-11-27, wave-4 join: `/workflows` stays Tasks (the runs, as in the classic shell); lane UX-S6a had it open the Library, whose verb is `/library`.* *Corrected 2026-12-30: `/workflow`, `/workflows` and `/workflow list` open the Workflows page (the registered workflows; their runs are Tasks), so the list of Tasks verbs above no longer includes `/workflows`. `/run` shows the same list with Enter opening the run form. The palette's Workflows row opens that page, the definition page's "how to run" is `/run <name>`, and a Tasks filter that starts `workflows` says `/workflows lists the workflows`. A name that is no command is never run: the port names the nearest command and puts the line back (UX review 2026-12-30).*

Plain mode (lane UX-S7, `--plain`) is not in this order: it is a line printer with its own input (`plain/`), and it refuses every slash line but `/quit`, `/exit`, `/stop` and `/reject`, so no page, viewer or help page opens there. The settings of lane UX-S7 (no colour, ASCII, reduced motion) reach every region of the full-screen shell: the colour through `thread/styles.ts`, which draws every row (pages, viewers and the help page included), and the state glyphs through `settings/active.ts` (wave-4 join: the pages' pickers, the viewers, the failed rows of `/status`, the run form and the command output; `tests/shell2-a11y/join-w4.test.tsx`).

A refused Enter (offline, a command) never empties the composer: the draft stays, and the toast says why.

### Panes, the mouse and notices (lane L4, 2026-12-04)

QA 2026-12-14: the header of the Thread and of every pane starts `account@project` once a state reply names the account (`state/account.ts`); the help and command output page takes the whole width (the Tasks dock hides under it, as under Sessions) and styles `— title —` and `/name — text` lines (`help/page.ts` `outputLines`); the footer names `^O detail` while a block has detail.

A region is **drawn** or **has the keys**; the two are apart from 100 columns. Tab from the Tasks list, a viewer or a page beside the chat gives the keys to the composer and the region stays drawn; the composer's side names the way back (`tab tasks`, `tab pane`), and Tab on an empty composer takes it (before Thread objects). Esc on the composer closes a drawn region without the keys. A click focuses the region it lands in; a click on the chat gives the keys back to the composer. Under 100 columns a region is a page and always has the keys.

From 120 columns a page of lane UX-S6a (pickers, documents, `/log`, …) is a pane beside the chat: 60 columns below 140 and 45 % of the width from 140 (`tasks/aside.ts`; until 2026-12-30 it was 38 % below 140, 45 columns at 120, and a page showed less there than at 80); the Thread keeps the rest. Ctrl+W gives the page the whole width, and back (`^W wide`, `^W side` in the footer). Tab on a page that was widened puts it back beside the chat with the keys on the chat, as Tab on a side page does (2026-12-31; it closed the page). A row whose title or detail does not fit takes two lines (`pages/picker-render.ts`), a state row wraps, and a path of crumbs too long for the header loses its first parts, never the page's own name. Settings and the run form stay full width: their rows name long commands, and a pane would cut them.

| Key | Action |
|---|---|
| Home, End (empty composer); Ctrl+Home, Ctrl+End | the top and the tail of the Thread |
| wheel | scrolls what it is over: the Thread (3 rows), a page, the Tasks list, the command page |
| click | on a Thread row: opens or closes that block's detail (a tool's call, then its result; a thought; a fold), as Enter on the focused object does, without taking the keys from the composer (`objects/model.ts` `discloseRow`, QA 2026-12-14). A drag is not a click |
| drag | selects text; it is copied on release (OSC 52) with a `copied N chars` toast; Ctrl+Y copies it again while it is selected |
| Ctrl+Alt+M | mouse on and off (off: the terminal selects text itself) |
| Ctrl+L | redraws the screen |
| `!cmd` | runs `cmd` in a local shell (secrets masked in the echo) and sends its output to the agent as the next message (the toast says so while it runs: `running $ cmd · its output goes to R4`; the Thread shows the turn as `› !cmd` and a `shell result` row with the output, and `/rewind` lists it as `!cmd`; 2026-12-30); offline, the output is a toast. Several may run: the live line names the newest and Ctrl+C stops that one (2026-12-25) |

A Thread object's menu has `copy text` (a turn: its question and answer text; a block: its body). An error toast (`✗ …`, `… failed`, an unknown command) stays until the next key; every toast goes into the notice history (`nav.history`, the last 50). When a turn of 20 s or more ends, the completion bell rings and the title reads `R4 ✓` (`lib/completion-attention.ts`, as the classic shell), unless the bell is off in the workspace settings (the classic `src/stores` switch, read lazily).

## The composer seam (lane UX-S2)

`app.tsx` mounts `Composer` of `composer/`; a caller may pass another component of the same props through the `composer` prop (`tests/shell2/app.test.tsx` does).

```tsx
<Composer host={host} events={events} ports={{ slash }} focused={true} width={columns} showQueued={false} />
```

The seam has one definition: `composer/types.ts` declares `ComposerProps`, `ComposerHost` and `ComposerEvents`, and `state/composer-seam.ts` re-exports them. Three rules of it matter to the shell:

1. `onSend(text)` and `onQueue(text)` return a boolean: true when the shell took the message (sent or queued), false when it refused it. The composer empties its draft, and notes its history, only on true.
2. `onEnterEmpty()`: Enter on a draft with no text. The shell restarts a dead bridge on it.
3. A line that starts with `/` goes to the composer's `SlashPort`, not to `onSend`. The shell passes the command layer's port (lane UX-S6c, `commands/port.ts`; 2026-11-27): completion rows from the frozen catalog once the first `/` is typed, navigation verbs as routes, a path back to `onSend` as prose.

| Who | Owns |
|---|---|
| Composer | The draft, the cursor and every key that edits text. Esc Esc while `host.busy()` (`onStop`) and Ctrl+C (clear; twice on an empty draft `onQuit`), with their hints through `onToast`. Its own height. |
| Shell | The queue and "send or queue": `onSend` and `onQueue` both go to the runtime, which decides and answers accepted or refused. `onTakeBack()` hands the last queued message back. The queued rows (the core's dock rows), hence `showQueued={false}`. |
| Shell | The view keys. Ctrl+T, Ctrl+G, Ctrl+O, Ctrl+P and F1 arrive as `onGlobalKey(chord)`. While an Ask card has the keys the composer is not focused (`focused={false}`); the shell feeds the keys the card does not use to the composer model it got through `onModel`. PgUp and PgDn it reads from the keyboard itself (`SHELL_KEYS` in `state/nav.ts`); a composer must leave those two alone. Ctrl+K, and every key while the Sessions page is open, the shell reads before the composer and stops there (`preventDefault` + `stopPropagation`); the composer is unfocused while the page is open. Enter is the composer's alone, so no key press is handled twice. |
| Shell | The row budget. `ShellLayout` measures the composer's box; `composeScreen` takes the rows above one from the Thread, so the frame is always the terminal's height. |

`host.mode()` is the session's mode from the view; `host.readOnly()` is the child Thread's label (lane UX-S4), and `onEscape` goes up one Task level. `onHelp` opens the help page (lane UX-S6c). `onModeCycle` sends `set_interaction_mode` to the owner and changes only from its canonical reply, including the plan card's explicit pending facts; `onShell` runs the line in a local shell (lane L4, 2026-12-04; it answered with an unavailable toast). An empty-composer Tab calls `onFocusThread`, which moves focus to the last semantic Thread object. `onNotice` keeps the autopilot warning in the footer until the next key, with an untruncated mode label. While the Tasks list or its verb menu has the keys the shell passes `focused={false}` and reads the keyboard itself (`chordOf`).

Thread-object focus uses the core's semantic row id: both the initial viewport crop and shell2's second dock-placement crop retain it. The existing PTYs prove tool disclosure and stable ids through later blocks, child-Task, local-Ask and citation-Artifact activation at 80/120/180, and return to the composer. Cold-start Tasks independently prove two 50-row inventories, real workflow/durable-attempt detail, nested jobs, project-bound late replies and retirement on a terminal list.

Scrolling a running or waiting Thread (2026-12-07): `composeScreen` supplies the existing core live line with the clamped count of whole rows below the final dock/composer viewport, rendered as `N new ↓` on both ordinary live rows and `waiting for you` rows. PgUp/wheel scrolling uses the same offset as the Thread window; End returns to the latest frame and removes the pill. Stale overscroll and content that fits produce no invented count. This is rows currently below the viewport, not classic's separate clickable message-arrival anchor.

Empty Tasks footers (2026-12-07): `sideKeys` receives whether the filtered frame has rows. An empty page shows only `esc close`, or `esc clear` while the filter is active; an empty drawer adds `tab chat`. Nonempty pages, drawers and the verb menu retain `enter open`, `. actions` and the other existing hints. Pure/controller cases and the real no-tasks PTY pin the truthful labels.

## What is not here yet

| Missing | Lane |
|---|---|
| The note of an approval in its closed row (`(rejected: "use venv")`): the wire's `approval_response` carries no text | projection (r4-console-core) |
| Genuine child-Ask lineage on the current child JSONL stream (the stream has no pending-approval event with a stable answer id). Native taskId projection and breadcrumbs work, but end-to-end child approval is not claimed. Plan gates are answerable through the owner's `execute_auto`, `execute_ask` and `keep_planning`; failed execution requires a fresh owner snapshot rather than reopening a stale card | child event contract; plan lifecycle landed |
| `. details` of a turn reports unavailable rather than inventing an RPC. (2026-12-04: `. edit` and `. retry` work: they rewind the session to that prompt with `session.truncate`, then edit puts it in the composer and retry sends it again) | owner verb contract |
| `tasks: auto / docked / off` has no store: the app takes it as a prop (default `auto`) | settings lane |
| One active session on one bridge: Tasks and Ctrl+G aggregate retained views correctly, but more than one concurrently active session (`tabs/registry.ts` of the plan) still needs the session architecture, not another polling source | UX-S5 follow-up |
| Sessions: a pinned session is marked by the word `pinned`, not a glyph (the core's mark table has none); a title is at most 28 columns at every width. (2026-12-24: the row that said `^E` from the inbox is unavailable is gone: it opens the Projects page) | core glyph table; UX-S5 follow-up |
| Accessibility (UX-S7, landed 2026-11-27: [settings/](settings/README.md), [plain/](plain/README.md)): a saved `mouse: off`; no colour in the composer, the frame background and the command layer's setup overlays (classic components on the theme palette); the classic shell ignores the switches. Plain mode is the line printer: it has no pages, viewers or help page (it refuses those verbs) | UX-S6a, UX-RM |

| Two columns at 120 are narrower than the whole page at 80 (a DAG's `graph (4 step…`): a page beside the chat has 60 columns, 45 % from 140; Ctrl+W gives it the whole width | by design (UI-D2 widths; 2026-12-30: 60 columns and Ctrl+W) |

| Viewers: opening an artifact by command (`viewers.openArtifact`; `/workflow graph <id>` is wired since the wave-4 join) | not assigned |
| Viewers: a traces viewer and a PTY golden of a viewer. Citation Artifacts now have live-label projection/opening PTYs at 80/120/180 with the exact `{sid}` owner call; other Artifact kinds and evicted/reconstructed citation labels stay unproved. Bridge-backed inventory has its cold-start PTY, not a live production-inventory acceptance receipt | traces/viewer and other Artifact/citation-history owner decisions |

## Known limits

- **Wire order.** `project()` wants every line in wire order. The bridge client answers a request through a promise, so a reply reaches the tap one microtask after the client read it, behind events of the same chunk. `state/wire-tap.ts` says why that gives the same state today. An exact tap needs a `wire` event in `src/bridge/jsonl-client.ts`.
- **The Thread is rendered whole on every frame** and then cut to the screen. The plan asks for a Thread virtualised by turn; `composeScreen` is the place.
- **A queued message waits for a bridge that does not come back.** When a restart fails, the queue stays in the dock; Up takes its last message back, Enter on an empty line tries the restart again.
- **The PTY tier runs in CI.** (2026-11-27: this row said it did not; `tests/pty-live/journeys-shell2.test.ts` is in the `tui-pty-live` job's step "pty-live journeys (offline fixture bridge)" of `.github/workflows/ci.yaml`.)
- **The Sessions row at 80 columns.** A session that asks shows `1 running · 1 needs you · on screen · waiting 3s` at the right, and `justify` never cuts the right side first: at 80 columns the question itself has no room. 120 columns show it.
- **The terminal title** is written to stdout beside the renderer, as the classic shell does (`src/lib/completion-attention.ts`); not yet checked under tmux.
- **Start-up opens a fresh session** (by design, gap R-resume, 2026-12-04). The classic shell resumes the last session; shell2 starts a new one. Resume from the Recent rows of the welcome, `^K`, or `/resume <id>`.
- **Clocks are the console's.** The wire has no tool duration, so the PTY goldens mask the digits of every duration.

## Tests

```bash
bun test tests/shell2                                                   # runtime, tap, screen, nav, flag, app (headless); join-w4.test.tsx: the joined key order
bun test tests/shell2-tasks                                             # lane UX-S4: the pure modules, and the region mounted (mount.test.tsx)
bun test tests/shell2-viewers                                           # lane UX-S6b: the viewers, and the workflow-graph journey (journey.test.tsx)
R4_PTY_LIVE=1 R4_TUI_BACKEND=offline bun test tests/pty-live/journeys-shell2.test.ts           # PTY goldens and journeys, fixture bridge
R4_PTY_LIVE=1 R4_TUI_BACKEND=offline R4_UPDATE_GOLDENS=1 bun test tests/pty-live/journeys-shell2.test.ts   # rewrite the goldens, then read the diff
```

A golden that is missing fails the test; only `R4_UPDATE_GOLDENS=1` writes one (`tests/shell2/golden-file.ts`). The PTY goldens are `tests/shell2/golden/pty/{idle,streaming}.{80x24,120x40}.txt` (plan mockups 80-A and 80-B / 120-B), `approval.{80x24,120x40,160x48}.txt` (80-C / 120-C, fixture turn `fx approve`), `tasks.{80x24,120x40,180x50}.txt` (background work: page, drawer, dock), `sessions.{80x24,120x40,180x50}.txt` and `idle-recent.80x24.txt` (lane UX-S5; the fixture bridge lists `R4_PTY_FIXTURE_SESSIONS=3` sessions dated relative to now). The dock journeys read what the console answered from the fixture bridge's wire log (`R4_PTY_FIXTURE_RECORD`); `fx ask` is the fixture turn with one question. The streaming screen uses the fixture turn `fx stream`, whose second tool runs for 20 s so the frame holds still.
