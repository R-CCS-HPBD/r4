# shell2 pages (lane UX-S6a)

Started 2026-11-27 by lane UX-S6a of the console overhaul plan (section 4: one generic picker replaces `list-overlay.tsx`; Library and Compute pickers replace the `knowledge`, `catalog`, `infrastructure` and `work` panes; health is `/status`; Notifs and Events become `/log`).

A page is drawn in place of the Thread, the live line and the dock, across the whole width, like the Sessions inbox. The header reads `project › Settings › Models` (a stack: Esc goes back one page). The footer names the page's keys.

Since 2026-12-04 (lane ux) a page is a pane (`../pane.ts`), with the keys of `../keys-vocab.ts`:

- The header also carries the state of the page's read (`⠋ loading`, `✗ failed`, `◦ stale`, `⊘ degraded`) and the attention summary.
- The page's own filter row (or `read-only · 1–20 of 200` on a document page, `type to edit · field 1 of 2` on the run form) stands in the composer's place: there is one prompt row, never two.
- The footer is `model · mode · ctx` at the left and, at the right, at most three keys and `f1 help` (a page beside the chat, or given the whole width from there, names `^W wide` / `^W side` between the two: the one exception, `../keys-vocab.ts` rule 6): `enter open` or `enter choose` (only with a row), `f5 reload`, and what Esc does (`esc clear` over a filter, `esc back` inside a stack, `esc close` at the top). A filter that leaves no row says `nothing matches "…" · esc clears`. A letter typed on a read-only document beside the chat (`/status`) moves nothing: the page answers `this page scrolls with ↑↓ PgUp PgDn · esc closes` (2026-12-30, UX review persona-23), and again for a letter typed once that line has left the screen (`DOC_HINT_MS`, the life of a toast; 2026-12-31: it answered once for each opening, so the keys were silent again two seconds later). The line goes with the page (`PagesOptions.clearToast`). A document that has the whole width still closes on a typed letter and gives it to the composer, as the Tasks page and the output page do.
- The controller keeps why the last read of a page failed (`errorOf`). A read that failed with no rows draws the core's state row `✗ failed: <why> · f5 retry` (until then Settings stayed on `loading…` and the Library said `nothing in the library yet`); with rows of an older read it draws `◦ stale: <why> · f5 retry` above them; when only some sources of the Library or Compute answered, `⊘ degraded: 1 of 4 sources did not answer (<why>) · f5 retry`. F5 is named `f5 retry` while one of these is on screen.
- `/log` shows the user's clock (the app's time zone offset), not the UTC digits of the wire string.

| Page | Opened by | Asks the bridge | Enter |
|---|---|---|---|
| Library | `/library`, `/skills`, `/mcp` (2026-12-30: no workflows; the row said `/knowledge` and `/catalog`, which have their own pages since 2026-12-24) | `list_skills`, `list_mcp_servers`, `get_knowledge` | a skill, an MCP server or a memory row: its page |
| Workflows | `/workflow`, `/workflows`, `/workflow list` (2026-12-30; they opened Tasks or printed every workflow) | `workflow.list` | a workflow: its definition page; the row `n workflows folded`: the workflows of other projects, listed or folded again |
| Run workflow | `/run`, `/run <name>[@<version>]` (the rows of Workflows) | `workflow.list`; `workflow_describe` for the form; `workflow.run` on Enter in the form's review | the form of that workflow |
| Compute | `/compute`, `/infra` | `list_models`, `list_up_models`, `list_stoppable_endpoints`, `jobs.durable.list`, `list_jobs`, `get_resources`; `get_state` beside them (an endpoint's tier and times) | a model: `set_model`; an endpoint: its page; `start endpoint`: the models to serve; a probe problem: its page; a UMRS job: its viewer; a machine row: nothing (not enterable) |
| Models | `/models`, Settings › Model | `list_models`, `list_up_models` | `set_model`, back to the page below; a stopped registry model: its verbs (start an endpoint) |
| Settings | `/settings` | `get_state`; `search_server.status` beside it | every row that can act (table in `settings-page.ts`): Model, Project, Runs on (the session's venue) open a page; Mode and Local sandbox their own page; Web access, Search server, Theme, Rules, Status line their command; Completion bell and Mouse flip in place. The page itself never changes a security setting: the sandbox page does, through `.` |
| Projects | `/project`, `/projects`, Settings › Project | `project_list` | `project_switch` (this session only); `.`: status, register, delete |
| Status | `/status`, `/overview`, `/health` and `/health <anything but authz>` | `get_status`, `list_stoppable_endpoints`, `get_resources`, `search_server.status`, `source.list_remote`, `list_models`, `quota.units`, `circles.list` | (a document: arrows scroll); `.`: where its blocks are changed, and the authorization check |
| Research | `/research`, the readiness row of Knowledge | `knowledge.readiness`; the saved plan is read from the config home (`plan-file.ts`), jobs come from `project_job_event` lines | the plan, a hypothesis, a step or the readiness: its page; the loops row: Tasks; a finished run: its loop's viewer. `.`: ask about it (draft), start a loop (asked twice), plan a goal (draft), readiness, add files (draft), build graph, projects, cancel (a running job) |
| Knowledge | `/knowledge` | `knowledge.artifacts`, `knowledge.graphs`, `knowledge.graph_proposals`; `knowledge.readiness` beside them; `knowledge.verify`, then `project_verify`, for a question | the row's page; typed words that match no row, or end in `?`: the answer with its evidence |
| Catalog | `/catalog`, `/catalog <words>` | `catalog_search`; `catalog_stats`, `scientific_catalogs` beside it; `catalog_consistency` only when its row is opened | the asset, the registered catalog or the consistency page |
| Log | `/log`, `/logs` | `get_event_log` (`limit` 200, more with Home at the top) | (a document; typing filters it) |

*2026-12-24 (next-shell parity wave, lane pages): the table above replaces the first one, which named four reads for Compute, one for Models and Status, and a toast for Mode, web access and the sandbox.*

### Since the parity wave (2026-12-24)

- **A row may have a page of its own** (`details.ts`, `endpoint.ts`): a document over the page it came from, with the row's verbs on `.`. Endpoint, probe problem, Mode, Local sandbox, a project's status. 2026-12-25: a skill, an MCP server and a proposal too, with the same verbs as on their row; `.` works with a filter typed; a viewer opened from a page goes back to that page, filter and cursor, on Esc (`PagesController.restore`).
- **A document is wrapped to the page** (`doc-kit.ts` `wrapDoc`): a row wider than the page continues under its value. Nothing on `/status`, `/log` or a row's page is cut with `…`.
- **The pages poll** (`PagesController.tick`, the app's timer `startPagePoll`, every 5 s, never while the bridge is down, never in a test): Compute, `/status` and a row's page are asked again quietly while they are on top; with none of them on top the endpoints are read while one is on its way, and once in 30 s. A change is a toast (`endpoint ready: …`, `failed`, `created`, `removed`), so it is in the notice history and `/log`.
- **Actions** (`row-actions.ts`): the title is the verb, the detail the words. Kinds: a companion slash command, a bridge call, a typed line, a page, a row's page, a second "are you sure" page (`confirm`: project delete; since 2026-12-25 a job's and an endpoint's stop), the authorization check.
- **Late replies** (2026-12-25): a page's newer read supersedes the one on its way (`load`), a read beside a page's own goes through `reads.ts` (one out per method, an older answer is dropped), and a run that started opens its graph only while the user is still on the form's page and session. The Changes page keeps the folder it listed: a revert or an edit acts there, and a folder that cannot be read is a failed list, never another checkout's.
- **`/log`'s prompt row is a filter** (words, `tool:`, `tool:<name>`, `failed`); below the width of a page beside the chat its typing is the page's own (`PagesController.typesHere`), as is `.` on a document with verbs.
- **`/status`** shows what is off first (Exceptions at the top when there is one), then Connection, Identity, Session, Sources, Operations, Quota and usage (`status-more.ts`). Each of its extra reads is on its own: one that fails says why on its row.

Keys of a picker: typing filters (every word must occur), Backspace and Ctrl+U edit the filter, Up/Down/PgUp/PgDn/Home/End select, Enter chooses, F5 asks again, Esc clears the filter then goes back. A document: the arrows, PgUp/PgDn, Home/End scroll; F5; Esc. `/log` opens at its newest event (the server sends the oldest first). The run form: Tab/Down and Shift+Tab/Up move between fields, typing edits the field (a default nobody edited is replaced by what is typed, not added to; Backspace edits it), Ctrl+U empties it, Enter shows what would start (`Start <name>?`, every value, the project; a refused value names the field), Enter there starts the run, Esc there is back at the fields, Esc on the fields goes back. The values typed into a form are kept while the console is open (`form-memory.ts`): the same workflow's form has them again, until a run of it starts. A started run leaves a line in the Thread with its id (`thread/console-notes.ts`); a run that did not start leaves one that names the form's own `/run <name>@<version>`, where the values are (2026-12-31). The footer of the fields names Tab before Enter, so a narrow one keeps `enter review` (2026-12-31). Since 2026-12-30 (UX review: rubric-05, persona-11, rubric-17). On every page Ctrl+C clears the filter (on the form: the field's text), then twice quits; Ctrl+G closes the page and goes to the oldest Ask; Ctrl+K opens the Sessions inbox over it.

## Files

| File | Content |
|---|---|
| `types.ts` | The seam: page ids, the slash verbs (`PAGE_COMMANDS`, for the command lane UX-S6c), the picker item and state, the form, the settings snapshot, the log event |
| `picker.ts` | The picker's keys, a pure reducer |
| `picker-render.ts` | The picker as rows |
| `library.ts`, `compute.ts`, `settings-page.ts`, `log.ts` | The bridge replies as rows: pure parsers that never throw |
| `endpoint.ts`, `machine.ts`, `start.ts` | Compute's endpoints (facts, rows, page, the watch's notices), "This machine", and the models an endpoint can serve (2026-12-24) |
| `details.ts`, `doc-kit.ts` | The pages of one row (probe problem, mode, sandbox, project status) and the rows of a document (heading, labelled row, note, wrap) (2026-12-24) |
| `status-more.ts` | `/status`'s blocks beyond the readiness: runtime and lease, web search, sources, quota and usage, counts, circles, authorization (2026-12-24) |
| `workflows.ts` | The Workflows page's rows (2026-12-30): `workflow.list` grouped by the session's project. A row's `access` entry `project:<id>` is the one fact that ties a workflow to a project: This project, Yours, Shared with you, System, and Other projects, which is folded under one row that names its workflows (a filter finds them) |
| `definition.ts`, `code.ts` | A workflow's definition and its registered files (2026-12-04, 2026-12-25) |
| `row-actions.ts` | What `.` offers on a row or a page, and what each verb does |
| `run-form.ts`, `run-form-view.ts` | "Run workflow": the form from `workflow_describe`, its typed parameters, its keys and rows |
| `run-review.ts`, `form-memory.ts` | the form's review stage (what Enter starts), and the typed values kept for the next time the form opens |
| `status.ts` | `/status` (an allowlist of the readiness words; of the snapshot's `config` only the user, the credential's kind, the profile and the source name: never an address or a credential value) |
| `doc.ts` | A document page: scroll keys and rows |
| `research.ts`, `research-details.ts`, `research-actions.ts`, `research-page.ts` | The Research page: its rows, the pages of a row, what `.` offers, what it reads (2026-12-25) |
| `jobs-watch.ts`, `plan-file.ts` | The `/project` jobs this console saw, and the plan `/project plan` saved |
| `answer.ts`, `catalog-facts.ts` | A question to the project's knowledge; the Catalog's inventory, consistency and registered catalogs |
| `controller.ts` | `PagesController`: the stack, the replies, the keys, what a choice does |

**One session at a time.** The rows belong to the session on screen. When it changes (a switch from the Sessions inbox, which opens over a page), the controller drops the rows it read, every open picker and document page asks again, and a reply asked for before the switch is not applied. A run form stays open: its values are the user's, and Enter runs it in the session on screen. Slash verbs are matched as own keys of `PAGE_COMMANDS`, so a message that starts with `constructor` or `toString` is a message (review 2026-11-27).

**Wide text.** A filter or a form value wider than its row shows its end behind `…` (`fitTail`): that is where the typing happens. A refusal of a form taller than the page stays the last row on screen.

**Untrusted text.** Every field from the wire is cleaned with the core's `safeText` three times: by the parsers (`oneLine`), by the controller when it stores an item (`cleanItem`), and by the renderers (`docRows`, `pickerRowLine`, `formFieldLine`).

## Mount in `app.tsx`

One `PagesController` beside the Sessions controller; the keys of an open page are read before the Tasks list, the card and the composer (after the command layer's overlay or text page and the Sessions page); the screen memo draws `pages.page(...)` when a page is open and the Sessions page is not, under the command layer's help or output page. A typed verb reaches the page through the command layer's route table (`commands/routes.ts`, `openPage` → `PagesController.openRoute`); `PagesController.command` is kept for its tests. The composer is unfocused and the Tasks column is hidden while a page is open. Ctrl+T, Ctrl+G and Ctrl+O close the page and do their job; F1 and Ctrl+P open help and the palette over it; F5 is the page's (no removed-key toast). The full order is in [../README.md](../README.md#who-has-the-keys). *Wave-4 join, 2026-11-27: until then `submit` asked `pages.command(line)`.*

## Known limits

- `set_model` and `project_switch` change the session on the bridge, but the header and the footer show the view's model and project, which only `initialize` and `load_session` replies project: the footer keeps the old model until the next snapshot. The toast says what changed.
- A paste while a page is open is dropped (`app.tsx`'s paste handler), so a path cannot be pasted into a run form field yet. That belongs to the shell's paste routing.
- The research plan has no status for a step, and no run changes a hypothesis's confidence: the Research page shows neither as progress (the classic pane drew `pending` on every step). `Last check on this computer` is of this console only: no file keeps the report.
- The consistency report lists documents by state, the complete ones first, 500 at most: the page says how many incomplete ones are not listed.
- MCP enable is not on these pages (enabling an MCP server starts code). *2026-12-04 (lane L5): Compute lists the UMRS jobs (`jobs.durable.list`; Enter opens the job's viewer through `PagesHost.openTaskView`, `.` offers stop / retry / logs as the classic `/job cancel` / `/job retry`) apart from the session's background jobs (`list_jobs`), and `.` on an endpoint offers its stop (`/endpoint down <id>`, confirmed on its own row). The models of Compute and `/models` merge `list_models` with `list_up_models` (`../../lib/models-merge.ts`).*
- The footer names `enter` only on a row whose Enter acts (`PickerItem.enterable`), and `. actions` on a row with actions (2026-12-04, PG1).
- Library Enter on a workflow shows its definition page (`definition.ts`: the classic card's meta, "how to run", parameters, graph and steps from `workflow.package`); `r` or Enter opens the run form, `v` / `V` step through versions. `/run` still goes straight to the form (2026-12-04, D6). Since 2026-12-30 "how to run" shows that command, `/run <name>[@<version>]`, in place of the classic card's `/workflow trigger` line and its flags (`howToRunRows`): one name for starting a workflow. A started run's toast names `/workflow graph <id>` (D5).
- 2026-12-30: `c` on the definition page lists its registered files (the page named them, and only `.` then `code` reached them).
- 2026-12-25: `.` on the definition page offers run, code, next and previous version, and export. `code` (`code.ts`) lists the registered files, Enter opens one as a page with line numbers; a file or a list the server cut says so. Export is `workflow.export` for the version on screen; the toast and the top of the page say where the zip is. The page's rows wrap. A Library workflow row reads `v1.2.0 (+2) · <description>` and, for a workflow shared with the user, `shared · <owner>`; the definition page takes the shared mark from `workflow.list` (the package has none).
- `/log` lists the console's own notices after the events when the host gives them (`PagesHost.notices`, P10).
- Settings has Console rows that show their value (Theme, Completion bell, Rules, Status line, Mouse, Tasks column) and Accessibility rows that say whether each launch option is on (`PagesHost.console`, `../settings/prefs.ts`). *2026-12-24: this list said the bell was not offered and that tasks placement, plain, ASCII and mouse had no rows; both were true until the parity wave. The ambient-card toggle is still not offered: shell2 has no ambient card.*
- A launch option (plain, no colour, ASCII, reduced motion, no mouse) cannot be changed from the page: it is read once at start (`../settings/a11y.ts`). The Tasks column has no switch at all: only the program that starts the console sets it.
- An endpoint's tier, owner, url and times come from the snapshot's `active_endpoints`, which the session refreshes when it runs a turn: an endpoint started a moment ago shows model, status and address only, and says so.
- `[shared]` on a model is read from `visibility_source: "grant"`; no bridge reply carries it today (the classic chip had no data either).
- `/theme` in the next shell (audit row C-7, read from the code on 2026-12-24, not yet seen on a terminal): `../layout.tsx` reads `palette.bg` once and `../composer/composer.tsx` its colours once, and nothing in shell2 listens to `themeEpoch` (the classic app remounts on it). Rows drawn after the switch get the new colours; the frame's background and the composer may keep the old ones until restart.
- *2026-12-24: the line about the Sessions inbox's `^E` toast is gone: lane `sessions` of the parity wave made `^E` open the Projects page.*

## Tests

```bash
bun test tests/shell2-pages                                   # units, the controller over a fake bridge, the mounted app
R4_TUI_BACKEND=offline R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2.test.ts -t "lane UX-S6a"   # PTY journeys
```

The eight parser, reducer and renderer modules (`picker*.ts`, `library.ts`, `compute.ts`, `run-form*.ts`, `settings-page.ts`, `log.ts`) were written by worker models against the design commit's specs and tests, then reviewed (2026-11-27). The PTY journeys run against `tests/pty-live/fixture-bridge/pages.ts` (`R4_PTY_FIXTURE_PAGES=1`), with golden screens `tests/shell2/golden/pty/pages-*.txt`.
