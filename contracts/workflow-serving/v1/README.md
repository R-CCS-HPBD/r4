# Workflow serving wording, v1

Added 2026-12-05 (workflow serving status, slice 5b).

UMRS puts `execution.serving` (v1) on the workflow status GET
(`GET /umrs/workflows/executions/{id}`) and on the ZMQ status reply. The
server computes every fact, remaining times included. Clients only format
them, and every client formats them the same way. `cases.json` is the golden
file for that wording. Two formatters read it and must match it byte for byte:

| Formatter | Test |
|---|---|
| `r4/src/r4/workflow_serving.py` (CLI, companion) | `r4/tests/test_workflow_serving_fixture.py` |
| `packages/r4-tui-v3/src/lib/workflow-serving.ts` (classic TUI, shell2) | `packages/r4-tui-v3/tests/workflow-serving.test.ts` |

The server side is `umrs/src/umrs/server/workflow_serving_view.py`.

## The grammar

- **Badge:** `<glyph> <WORD> <model>[/<variant>][ <time>]`. The state comes first, so cutting to a width removes the model and keeps the state.
- **Time:**
  - `1h12m left` for a hard deadline whose clock has started;
  - `window@ready` for a hard deadline before READY;
  - `idle 40m` for a soft row that has `expires_in_sec`;
  - nothing otherwise, and nothing for a row that is no longer live.
- **Line:** the badge, then, joined by ` · `:
  - `keep:<keep>`, followed by ` (default)` or ` (kept)` when `keep_source` says so;
  - `shared`;
  - `reused`;
  - `release pending` or `releasing`.
- **Step badges:**
  - A routed step uses its row's badge.
  - Any other phase gives `<glyph> <PHASE> <model>`:
    - `WAITING … · <EPWORD> · gives up in 40m`;
    - `DEFERRED … · after <gate>, <gate>`;
    - `NO ROUTE`, `GAVE UP`, `NOT RUN`, `PLANNED`.
  - A step with no model reads `any <requires joined by +> model`, or `any model` when it has no `requires` either.
- **Notices:** `serving: not reported by this server` when the key is absent, and `serving: detail unavailable (run record not in memory | server error | <reason>)`. An empty block prints nothing.
- **Glyphs:** the console-core `STATE_GLYPHS` and `STATE_GLYPHS_ASCII`. Rows never use the `running` spinner.

Every string from the payload goes through `clean` (C0, C1, ESC and DEL are dropped, and so are the zero-width marks U+200B-200F and the bidi controls U+202A-202E and U+2066-2069) before it is formatted. Cutting to a width happens after formatting and counts code points; the last one kept is `…`.

The parsers apply `visibility` themselves (added 2026-12-05): a row that is not `full` loses `job_id`, `serve_ceiling_at`, `expires_in_sec`, `error`, `keep_source`, `release`, `start` and `lead_sec`, and a `hidden` row keeps only `key`, `model`, `origin`, `visibility` and `steps`. The server already sends no more than that; the client check means a server bug cannot show another owner's identifiers. A block with `v` above 1 is not read: its notice is `serving: newer format (v<n>), update r4`.

## Sections of `cases.json`

| Key | Asserts |
|---|---|
| `views` | Named execution records, shared by the step and view cases (and by the bridge round-trip test). |
| `endpoint_cases` | `state`, `glyph`, `glyph_ascii`, `word`, `time`, `badge`, `line`, plus `extend_hint`, `error_line` and `job_id` (the parsed id, "" when dropped) where present. Optional `width` and `ascii`. |
| `step_cases` | `state`, glyphs, `word` and `badge` of one step of a named view. |
| `view_cases` | `present`, `empty`, `run_terminal`, counts, `summary` and `notice`. |
| `clean_cases`, `duration_cases`, `fit_cases` | The helpers. |

To change the wording, edit `cases.json` first, then both formatters.
