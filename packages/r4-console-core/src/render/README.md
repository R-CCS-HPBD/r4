# render: the transcript renderer

Lane UX-R1 of the console overhaul plan
(2026-11-26). `renderLines(view, width, ui)` turns one folded session into
rows of styled text. It is pure and imports nothing outside `src/`, so the
TUI's plain mode, the golden files and the web tests read one renderer.

```ts
import { renderLines, rowText } from "../render";   // "@r4/console-core/render" once exported

const rows = renderLines(sessionView(state, sid), 80, { now: Date.now() });
for (const row of rows) print(rowText(row));        // or map row.spans to attributes
```

## What is here

| File | Content |
|---|---|
| `lines.ts` | `renderLines`, `renderText`, `threadRows` |
| `turn.ts` | `turnRows`, `userLines`, `turnFooterRow`; the gutter, indent and focus bar |
| `blocks.ts` | One builder per block kind (section 2.5): `blockLines`, `toolRow` |
| `taskblock.ts` | The task and run blocks of the Thread and a run's children |
| `fold.ts` | The fold rule: `foldItems`, `foldSummary` |
| `chrome.ts` | `headerRow`, `liveLine`, `composerRows`, `pageFooterRow`, `welcomeLines` |
| `brand.ts` | `R4_LOGO`, `R4_LOGO_ASCII`, `BRAND_TAGLINE`; `brandLines`, the logo's budget |
| `dock.ts` | `askCard`, `askOptions`, `dockRows`, `queuedRows` |
| `markdown.ts`, `inline.ts` | Block and inline markdown as spans |
| `glyphs.ts` | The state glyph table, its ASCII set, the spinner frames, the row marks |
| `spans.ts`, `format.ts`, `context.ts` | Rows and spans; numbers; width, clock and UI state |

## Rows

`renderLines` returns `Row[]`, top to bottom: header, Thread, live line (only
while a turn runs), dock, composer, footer. Fixed chrome is 3 rows idle and 4
while a turn runs.

- `row.region` names the region. `row.spans` are `{ text, style?, href? }`.
- A style is a name (`bold`, `dim`, `code`, `link`, `heading`, `user`,
  `border`, or a state: `running`, `needsYou`, `done`, `failed`, `blocked`,
  `stopped`, `waiting`). Each client maps names to its own attributes. No row
  depends on colour: every state has a glyph and a word.
- `row.id` is set on the first row of a block (the block id), of a fold
  (`fold:<first block id>`) and of a turn footer (`footer:<turn id>`). It is
  the focus target and the key in `ui.expand`. `row.expandable` says whether
  Enter shows more.
- `row.lang` is set on code rows, so a client can run its own highlighter.
  This lane does not tokenise code.
- No row is wider than `width` (tested from 40 to 180 columns). Without
  `ui.height` the rows are returned as they are; with it the result has
  exactly that many rows (the Thread shows its tail, or blank rows fill it).

The Side region (Tasks, the artifact viewer) is not drawn here: the shell
lays it out beside these rows (lanes UX-T1 and UX-S).

## UI state (`ThreadUi`)

Nothing below is in the view contract. The client passes it, and the same
view, width and UI state always give the same rows.

| Field | Meaning |
|---|---|
| `now` | The clock in epoch ms; a 1 Hz timer in the client drives it. Default: the latest time in the view |
| `spinnerFrame`, `reducedMotion`, `ascii` | The running glyph: a frame, the static `●`, or the ASCII set. `ascii` also replaces every mark, separator, arrow and box line of the drawn rows, one column each (`ascii.ts`, 2026-12-25); code, links, quotes and prose stay as written |
| `taskId` | Draw this Task's thread; the header becomes a breadcrumb |
| `height` | Rows of the screen |
| `detail` | Ctrl+O: every fold and detail open |
| `expand` | Per id: 1 = open, 2 = open with the whole body |
| `focus` | The id that gets the `▌` bar |
| `input`, `queued` | The composer text and the queued messages |
| `answering`, `askSelected` | The Ask whose card is open (Ctrl+G) and its highlighted option |
| `recent` | The idle screen's recent sessions |
| `liveTokens`, `newBelow` | Tokens of the running turn; rows below a scrolled-up view |
| `exceptions`, `keys`, `toast` | The page footer's right side and a toast |
| `attention` | The header summary; UX-T1's cross-session `attention` goes here |
| `tzOffsetMin` | Minutes east of UTC for `hh:mm` |
| `brand` | `{ version }`: the idle welcome draws the R4 logo, the tagline and `New here? /tour` when they fit (below) |
| `offline` | No backend: the idle welcome says `demo: no backend — /tour and /help work, chat is off` |
| `statusline` | The user's `/statusline` output: a footer segment after the model, cut to what the footer leaves |

## The R4 logo (2026-12-04)

The maintainer asked for the classic shell's logo in shell2. It is the top
of the idle welcome, not a title gate: it leaves with the welcome on the
first message, and the header stays one row. Only a client that sets
`ui.brand` gets it (shell2 does; the web packages do not, so their rows and
the `idle-new.*` goldens are unchanged). There is no animation and no wave
art.

- **Art.** `R4_LOGO`, the 6×16 block letters of the classic splash
  (`packages/r4-tui-v3/src/lib/splash.ts` re-exports it), style `brand`.
  With `ui.ascii` (`--ascii`, `R4_TUI_ASCII=1`, and `NO_COLOR`, which
  implies the ASCII set in shell2) it is `R4_LOGO_ASCII`, 5×14 printable
  ASCII. Under it: the dim `Research Companion Console · v<version>` and a
  blank row.
- **Budget** (`brandLines`). No art when the height is unknown, when the
  Thread column is narrower than the art, or when the Thread room
  (`height − 3`) is less than art + 2 + the welcome rows + the recent rows.
  The art goes before the recent sessions do. `New here? /tour` comes when
  one more row fits. shell2 sets `ui.brand` on every empty Thread, work
  running or not (review R7, 2026-12-04: it was set only while nothing ran,
  so a researcher with a live job never saw the logo); the budget alone
  decides.
- **CJK terminals.** A terminal set to draw East Asian ambiguous-width
  characters two cells wide draws `█ ╗ ╔ ═ ╝ ╚ ║` two cells wide and breaks
  the art. The console cannot measure the terminal at run time, so use
  `--ascii` (or `R4_TUI_ASCII=1`) there; `logoGlyphs()` in shell2's
  `settings/glyph-width.ts` lists the characters the glyph-width check
  measures.
- **Goldens.** `idle-new-brand.{80,120,180}` (30 rows, so the budget has a
  height) and `idle-new-brand-ascii.80`.

## Goldens

`tests/golden/thread/<state>.<width>.txt` at 80, 120 and 180 columns for
every fixture in `tests/render/fixtures.ts`; `<state>.<width>x<height>.txt`
for the five states of plan section 2.3 at the PTY sizes (80x24, 120x40,
180x50). The clock and the spinner are frozen. Each fixture is a log of ops
folded by the reducer.

```bash
bun test tests/render                         # compare
R4_UPDATE_GOLDENS=1 bun test tests/render     # rewrite, then read the diff
```

| Golden | Mockup |
|---|---|
| `idle-new` | 80-A |
| `idle-finished`, `idle-finished-detail` | 120-A, folded and with everything open |
| `streaming`, `streaming-thinking` | 80-B / 120-B, and the live thought |
| `approval`, `approval-typing`, `approval-approved`, `approval-rejected` | 80-C / 120-C and what follows |
| `background`, `background-answering`, `background-child`, `background-ascii` | 80-D, the child's Ask as a card, inside `experiment`, the ASCII set |
| `error`, `error-detail`, `error-bridge-exit` | 80-E / 120-E and a real bridge exit |
| `limited-remote` | A remote session with `detail: "limited"` |

## Choices this lane made

Where the plan left a detail open or two parts of it disagree:

1. **Fold threshold.** The rule says "more than 4 consecutive successful
   tool rows"; mockup 120-A folds 4. The rule wins: 5 or more fold. Only a
   finished turn folds, so rows do not vanish while the user reads them.
2. **Fold words.** The plan names `summarizeToolTurn` (`src/lib/tool-activity.ts`)
   for the fold row. Its text (`3 files read · 2 code searches`, with tool
   icons, keyed on the classic tool names) is not the mockup's (`9 tools ·
   3 reads · 2 searches · 1 edit (+12 −3)`). `foldSummary` prints the
   mockup's words from tool-name families. `summarizeToolTurn` is unchanged.
3. **Thread column.** Thread rows end at column `min(width − 1, 103)`: the
   indent of 3 plus the prose cap of 100. Right-aligned clocks stay beside
   their row on a wide terminal. Code and tables may use the full width.
   Header and footer are flush with the screen.
4. **Elapsed time.** Finished: `0.9s`, `41s`, `1m40s`, `14m`, `2h05m`. Running:
   whole seconds. The mockups' `0m21s` reads `21s` here.
5. **Header counts.** Without `ui.attention` the header counts this session:
   one for a running turn plus the Tasks in state `running`, and the open
   Asks. Mockup 80-D says 3; the fixture gives 4 because the job is a Task.
6. **Live line.** The segments are label, running children, elapsed, tokens,
   stop hint. The plan's "tool count" is read as the count of running
   children (`2 running`), which is the only count a mockup shows. Under 60
   columns the tokens go, then the count, then the stop hint shortens, then
   the label is cut. Elapsed and a stop hint always stay.
7. **A run shows its children while it runs** (mockup 80-D) and folds to one
   row when done; the block spec's one-row live form is the folded form.
8. **Ask in the dock.** A card when the Ask belongs to the thread on screen
   and the composer is empty, or when `ui.answering` names it. Otherwise one
   row, with `from <task> ›` for another thread's Ask.
9. **ASCII set.** Only the seven state glyphs and the spinner change, as the
   plan says. Row marks (`›`, `⤷`, `▶`, `│`) and `·` stay.
10. **Text of a block.** `context` prints `context: ` + `summary`; `plan`
    prints `plan ` + `summary`; a tool prints `tool.name`, `tool.primaryArg`,
    `tool.resultSize` (expanded: `tool.args`, the call, as code under the
    bar, then `body`, the result, dim; 2026-12-14); a failed or blocked tool prints `— ` + `summary`; a
    task block prints the Task's `title` and `activity`, and `summary` after
    the clock (`3 tools — "…"`); an error prints `summary`, or a name by kind.
    Expanded detail is `body`.
11. **Dock cap** (review, 2026-11-26). With `ui.height` the dock gets what
    the fixed rows leave after half the screen, so the Thread keeps 12 rows
    at 80x24. The whole card obeys it: options scroll around the selected
    one with a `… N more` row, the reason and the preview are cut with
    `… N more lines` (the preview may take half of what the options leave,
    the reason what the preview does not need). A dock with fewer than 3
    rows shows the Ask as its one row; queued rows give way to the Ask.
    `renderLines` returns exactly `ui.height` rows; a screen shorter than
    the fixed rows keeps the rows nearest the composer.
12. **Display-safe text** (review, 2026-11-26; `safe.ts`). `makeCtx` cleans
    the view and the UI state once, and the builders that are handed a
    block, a turn or an Ask clean it too: SGR is dropped, other C0 and C1
    controls are shown as Control Pictures, CR and CRLF are newlines, a tab
    is four blanks. A newline stays only in `body`, `preview`, the turn's
    `user` text, `ui.input` and `ui.queued`; in any other field it is a
    blank. The rules are a copy of the classic shell's
    `packages/r4-tui-v3/src/lib/terminal-safe.ts`, which lane UX-C1/UX-X1
    may move into `src/lib`; this file then imports it.
13. **Rows that keep their tail.** A done tool keeps its size and time, a
    live agent row its state and clock, and the label is cut first. A tail
    longer than half the row is cut as well, so no row is wider than the
    thread column.

## Points for the other lanes

- **UX-C1 files, not edited here:** `package.json` needs
  `"./render": "./src/render/index.ts"` in `exports`, and the package README
  still lists `src/render` under "Not here yet".
- **UX-C2 (project):** the grammar in choice 10 is what `project()` has to
  emit. For an approved tool, set `summary` to the decision (`approved
  once`); without it the row says `approved`.
- **UX-C3 (freeze):** three things the renderer needs are not in the
  contract. (a) Live token count of a running turn (`ui.liveTokens` today).
  (b) When an approved tool started to run: a tool block's clock starts at
  `block.add`, so `(approved once) · 14s` includes the wait for the answer.
  (c) Per-round usage and ttft for the expanded footer, which shows only
  `in … · out …`.
  (2026-11-26, lane UX-C3: all three are in the contract now, as optional
  fields: `Session.liveTok`, `Block.runAt`, and `ttftMs` and `rounds` in
  `Turn.usage`. The reducer keeps them. This renderer does not read them
  yet: it still takes `ui.liveTokens` and times a block from `startedAt`.)
- **UX-T1 (tasks):** `taskRow`, `taskTree` and `attention` are yours. This
  lane exports `taskLines` and `taskLabel` for the Thread only; the names do
  not collide. The glyph table is `STATE_GLYPHS` in `glyphs.ts`, mirrored in
  `packages/r4-design/tokens.json` (`glyph`).
