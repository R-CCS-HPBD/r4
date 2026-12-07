# shell2 pages (lane UX-S6a)

Started 2026-11-27 by lane UX-S6a of the console overhaul plan (section 4: one generic picker replaces `list-overlay.tsx`; Library and Compute pickers replace the `knowledge`, `catalog`, `infrastructure` and `work` panes; health is `/status`; Notifs and Events become `/log`).

A page is drawn in place of the Thread, the live line and the dock, across the whole width, like the Sessions inbox. The header reads `project › Settings › Models` (a stack: Esc goes back one page). The footer names the page's keys.

Since 2026-12-04 (lane ux) a page is a pane (`../pane.ts`), with the keys of `../keys-vocab.ts`:

- The header also carries the state of the page's read (`⠋ loading`, `✗ failed`, `◦ stale`, `⊘ degraded`) and the attention summary.
- The page's own filter row (or `read-only · 1–20 of 200` on a document page, `type to edit · field 1 of 2` on the run form) stands in the composer's place: there is one prompt row, never two.
- The footer is `model · mode · ctx` at the left and, at the right, at most three keys and `f1 help`: `enter open` or `enter choose` (only with a row), `f5 reload`, and what Esc does (`esc clear` over a filter, `esc back` inside a stack, `esc close` at the top).
- The controller keeps why the last read of a page failed (`errorOf`). A read that failed with no rows draws the core's state row `✗ failed: <why> · f5 retry` (until then Settings stayed on `loading…` and the Library said `nothing in the library yet`); with rows of an older read it draws `◦ stale: <why> · f5 retry` above them; when only some sources of the Library or Compute answered, `⊘ degraded: 1 of 4 sources did not answer (<why>) · f5 retry`. F5 is named `f5 retry` while one of these is on screen.
- `/log` shows the user's clock (the app's time zone offset), not the UTC digits of the wire string.

| Page | Opened by | Asks the bridge | Enter |
|---|---|---|---|
| Library | `/library`, `/knowledge`, `/catalog` (`/workflows` opens Tasks since the wave-4 join) | `workflow.list`, `list_skills`, `list_mcp_servers`, `get_knowledge` | a workflow: its run form; any other row: a toast with its words |
| Run workflow | `/run`, `/run <name>[@<version>]` | `workflow.list`; `workflow_describe` for the form; `workflow.run` on Enter in the form | the form of that workflow |
| Compute | `/compute`, `/infra` | `list_models`, `list_stoppable_endpoints`, `list_jobs`, `get_resources` | a model: `set_model`; any other row: a toast |
| Models | `/models`, Settings › Model | `list_models` | `set_model`, back to the page below |
| Settings | `/settings` | `get_state` | Model, Project: their pickers. Mode, web access, sandbox: a toast naming the command that changes them (`Shift+Tab`, `/web`, `/sandbox`); the page never changes a security setting itself |
| Projects | `/project`, `/projects`, Settings › Project | `project_list` | `project_switch` (this session only) |
| Status | `/status`, `/overview` | `get_status` | (a document: arrows scroll) |
| Log | `/log`, `/logs` | `get_event_log` (`limit` 200) | (a document) |

Keys of a picker: typing filters (every word must occur), Backspace and Ctrl+U edit the filter, Up/Down/PgUp/PgDn/Home/End select, Enter chooses, F5 asks again, Esc clears the filter then goes back. A document: the arrows, PgUp/PgDn, Home/End scroll; F5; Esc. `/log` opens at its newest event (the server sends the oldest first). The run form: Tab/Down and Shift+Tab/Up move between fields, typing edits the field, Ctrl+U empties it, Enter runs (a refused value names the field), Esc goes back. On every page Ctrl+C clears the filter (on the form: the field's text), then twice quits; Ctrl+G closes the page and goes to the oldest Ask; Ctrl+K opens the Sessions inbox over it.

## Files

| File | Content |
|---|---|
| `types.ts` | The seam: page ids, the slash verbs (`PAGE_COMMANDS`, for the command lane UX-S6c), the picker item and state, the form, the settings snapshot, the log event |
| `picker.ts` | The picker's keys, a pure reducer |
| `picker-render.ts` | The picker as rows |
| `library.ts`, `compute.ts`, `settings-page.ts`, `log.ts` | The bridge replies as rows: pure parsers that never throw |
| `run-form.ts`, `run-form-view.ts` | "Run workflow": the form from `workflow_describe`, its typed parameters, its keys and rows |
| `status.ts` | `/status` (an allowlist of the readiness words; nothing of the snapshot's `config`, which holds the credential) |
| `doc.ts` | A document page: scroll keys and rows |
| `controller.ts` | `PagesController`: the stack, the replies, the keys, what a choice does |

**One session at a time.** The rows belong to the session on screen. When it changes (a switch from the Sessions inbox, which opens over a page), the controller drops the rows it read, every open picker and document page asks again, and a reply asked for before the switch is not applied. A run form stays open: its values are the user's, and Enter runs it in the session on screen. Slash verbs are matched as own keys of `PAGE_COMMANDS`, so a message that starts with `constructor` or `toString` is a message (review 2026-11-27).

**Wide text.** A filter or a form value wider than its row shows its end behind `…` (`fitTail`): that is where the typing happens. A refusal of a form taller than the page stays the last row on screen.

**Untrusted text.** Every field from the wire is cleaned with the core's `safeText` three times: by the parsers (`oneLine`), by the controller when it stores an item (`cleanItem`), and by the renderers (`docRows`, `pickerRowLine`, `formFieldLine`).

## Mount in `app.tsx`

One `PagesController` beside the Sessions controller; the keys of an open page are read before the Tasks list, the card and the composer (after the command layer's overlay or text page and the Sessions page); the screen memo draws `pages.page(...)` when a page is open and the Sessions page is not, under the command layer's help or output page. A typed verb reaches the page through the command layer's route table (`commands/routes.ts`, `openPage` → `PagesController.openRoute`); `PagesController.command` is kept for its tests. The composer is unfocused and the Tasks column is hidden while a page is open. Ctrl+T, Ctrl+G and Ctrl+O close the page and do their job; F1 and Ctrl+P open help and the palette over it; F5 is the page's (no removed-key toast). The full order is in [../README.md](../README.md#who-has-the-keys). *Wave-4 join, 2026-11-27: until then `submit` asked `pages.command(line)`.*

## Known limits

- `set_model` and `project_switch` change the session on the bridge, but the header and the footer show the view's model and project, which only `initialize` and `load_session` replies project: the footer keeps the old model until the next snapshot. The toast says what changed.
- A paste while a page is open is dropped (`app.tsx`'s paste handler), so a path cannot be pasted into a run form field yet. That belongs to the shell's paste routing.
- The science catalog has no bridge RPC: the Library lists workflows, skills, MCP servers and knowledge.
- MCP enable is not on these pages (enabling an MCP server starts code). *2026-12-04 (lane L5): Compute lists the UMRS jobs (`jobs.durable.list`; Enter opens the job's viewer through `PagesHost.openTaskView`, `.` offers stop / retry / logs as the classic `/job cancel` / `/job retry`) apart from the session's background jobs (`list_jobs`), and `.` on an endpoint offers its stop (`/endpoint down <id>`, confirmed on its own row). The models of Compute and `/models` merge `list_models` with `list_up_models` (`../../lib/models-merge.ts`).*
- The footer names `enter` only on a row whose Enter acts (`PickerItem.enterable`), and `. actions` on a row with actions (2026-12-04, PG1).
- Library Enter on a workflow shows its definition page (`definition.ts`: the classic card's meta, "how to run", parameters, graph and steps from `workflow.package`); `r` or Enter opens the run form, `v` / `V` step through versions. `/run` still goes straight to the form (2026-12-04, D6). A started run's toast names `/workflow graph <id>` (D5).
- `/log` lists the console's own notices after the events when the host gives them (`PagesHost.notices`, P10).
- Settings has Console rows (Theme, Rules, Status line) that run their command through `PagesHost.runCommand` (O5); the classic bell and ambient-card toggles are not offered: shell2 has neither.
- The Settings page has no rows yet for the console preferences of lane UX-S7 (tasks placement, plain, ASCII, mouse): they come with that lane's settings store.
- The Sessions inbox's `^E` still shows its "not in this preview" toast; it can open `pages.open("projects")` once the command lane (UX-S6c) wires the page verbs.

## Tests

```bash
bun test tests/shell2-pages                                   # units, the controller over a fake bridge, the mounted app
R4_TUI_BACKEND=offline R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2.test.ts -t "lane UX-S6a"   # PTY journeys
```

The eight parser, reducer and renderer modules (`picker*.ts`, `library.ts`, `compute.ts`, `run-form*.ts`, `settings-page.ts`, `log.ts`) were written by worker models against the design commit's specs and tests, then reviewed (2026-11-27). The PTY journeys run against `tests/pty-live/fixture-bridge/pages.ts` (`R4_PTY_FIXTURE_PAGES=1`), with golden screens `tests/shell2/golden/pty/pages-*.txt`.
