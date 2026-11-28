# pty-live — keystroke-level E2E for the TUI

**Status:** opt-in tier (P0 of `docs/development/r4-tui-core-flows-ui-plan-2026-09-15.md`).

The headless `@opentui/solid` testRender tier cannot see whole classes of
production bugs (paint-order between remounted shell and floating overlays,
focus ownership after a KeyTrap is destroyed). This tier spawns the real dev
TUI (`bun --preload @opentui/solid/preload src/cli.tsx`) inside a real
pseudo-terminal and drives it with raw keystrokes; frames are reconstructed
from the cursor-addressed paint stream by `screen.ts` (a minimal VT100 grid).

## Run

```sh
cd packages/r4-tui-v3
# live backend = YOUR real r4 config and sessions; needs its own switch (2026-11-24):
R4_PTY_LIVE=1 R4_PTY_LIVE_REAL_CONFIG=1 bun test tests/pty-live/pty.test.ts
# fixture/offline variant for the theme+focus scenario:
R4_PTY_LIVE=1 R4_TUI_BACKEND=offline bun test tests/pty-live/pty.test.ts
# dump frames to tests/pty-live/golden/:
R4_PTY_LIVE=1 R4_PTY_GOLDEN=1 bun test tests/pty-live/pty.test.ts
```

Without `R4_PTY_LIVE` all scenarios skip — the default `bun test` run is
unaffected (no backend requirement added). CI wiring (updated 2026-10-18):
the `tui-pty-live` job in `.github/workflows/ci.yaml` runs the offline
scenarios on every push and PR, advisory (not in CI Success) until it has a
green streak; the live-backend leg stays gated on
`vars.R4_PTY_LIVE_BACKEND == '1'` (plan D4).

## Offline journeys (fixture bridge) — plan H-9, 2026-10-18

`journeys.test.ts` drives whole user journeys through the real app with no
backend, no `r4`, no model and no user config:

```sh
cd packages/r4-tui-v3
bun run test:pty      # = R4_PTY_LIVE=1 bun test tests/pty-live/journeys.test.ts
# CI (setup-bun puts bun on PATH, not in ~/.bun/bin):
BUN_BIN="$(command -v bun)" bun run test:pty
```

How it works — `spawnTui({ fixture: true })` (`fixture-bridge/fixture.ts`):

- The TUI runs in its normal **CLI mode** (`R4_TUI_BACKEND=cli`), not the
  `offline` demo adapter, so the chat rail, approval and plan cards, per-tab
  bridges, the remote watcher and the backend poller are the production code.
- `R4_TUI_PYTHON` and a PATH `r4` point at bash shims in a scratch dir.
  `python -m r4.companion.ui.bridge_server` execs `fixture-bridge/server.ts`
  (one per chat tab, as the real bridge); `r4 …` CLI calls get canned JSON
  (one endpoint, one job; other `--json` listings `[]`; anything else exits 1).
- `server.ts` speaks the bridge's JSONL wire (`{id, method, params}` →
  `{id, ok, result}`, `{event}`, `{approval_request}`, `{type, payload}`
  control lines) with result shapes copied from
  `r4/src/r4/companion/ui/bridge_server.py`. `fixture-bridge/turns.ts` picks a
  canned turn by the prompt's first words (`fx slow`, `fx approve`, `fx plan`,
  `fx think`, `fx remote`; anything else is a short reply that reports how
  many earlier user turns the fixture session holds).
- `HOME`, `R4_CONFIG_HOME` and the XDG roots live in the scratch dir, removed
  by `kill()`. `R4_PTY_FIXTURE_LOG=<file>` appends every line the TUI sends
  to the bridge (debugging aid).

Journeys: compose → rewind → clear, approval card with feedback, plan card,
tab switch during a turn, background tab finish, slash forward with args
(typed and pasted), Esc ladder, infrastructure Tab, remote watcher, thought
block + citations. Known UI defects are pinned with `it.failing` (they pass
while the defect is there and turn red once it is fixed: flip them to `it`).

Fixture rules: a fixture reply must be a shape the real bridge can send
(check `bridge_server.py`), and every journey asserts on rendered screen
text, waiting on conditions (`waitFor`/`expectScreen`/`expectGone`) — a bare
`pump` only after a lone ESC or to let a focus change settle.

## Rich fixture and recordings — UI overhaul lane UX-F1, 2026-11-24

`journeys-rich.test.ts` is the parity reference for the shell rewrite
(`docs/development/ui-overhaul-plan-2026-11-24.md` §7). It has two tiers:

- **Recordings (always on, no PTY).** `fixture-bridge/recordings/record.ts`
  runs the fixture bridge with a frozen clock and compares its wire log with
  the committed `fixture-bridge/recordings/*.jsonl`. The reducer lanes replay
  those files; their README says what each holds and which gaps of the real
  wire they keep.
- **Journeys (`R4_PTY_LIVE=1`).** Eight journeys pin what the classic shell
  shows for the rich fixture: the canonical turn folded and verbose, a
  rejected approval, a failing turn, the sub-agent's lineage, the team-up, the
  workflow and the 80x24 row budget.

```sh
cd packages/r4-tui-v3
bun test tests/pty-live/journeys-rich.test.ts                    # recordings only
R4_PTY_LIVE=1 bun test tests/pty-live/journeys-rich.test.ts      # + the journeys
R4_PTY_RECORD=1 bun test tests/pty-live/journeys-rich.test.ts    # rewrite the recordings
```

What the fixture gained (all in `fixture-bridge/`):

| File | Holds |
|---|---|
| `turns.ts` | the step kinds `context`, `selection`, `usage`, `tool`, `toolError`, `blocked`, `ask`, `agentResult`; a script's `preamble` and `fail` |
| `rich.ts` | the turns `fx rich` (canonical), `fx fail` (model 429 after a partial reply) and `fx quota` (the platform's request quota refusing the same turn) |
| `rich-steps.ts` | the wire lines of each rich step, in the real bridge's order |
| `work.ts` | a four-role team-up (`fxteam-0001`), a four-step workflow run (`fxwf-run-0004` of `fx-residuals`), the sub-agent's session (`inspect_subagent`) |
| `wire-out.ts` | the output line, the frozen clock (`R4_PTY_FIXTURE_FROZEN`) and the recorder (`R4_PTY_FIXTURE_RECORD`) |

`R4_PTY_FIXTURE_RICH=1` puts the team and the workflow in the listings and
adds the `teamup.*` verbs; without it the other journeys see the bridge they
saw before. The rich journeys are not in the `tui-pty-live` CI job yet: that
job's file list lives in `.github/workflows/ci.yaml`, which lane UX-C1 owns
in wave 1a.

## shell2 journeys — UI overhaul lane UX-S1, 2026-11-26

`journeys-shell2.test.ts` starts the rewritten shell (`R4_TUI_SHELL=next`,
`src/shell2/README.md`) against the same fixture bridge: golden screens for
idle and for a streaming turn at 80x24 and 120x40
(`tests/shell2/golden/pty/`, spinner frame and duration digits masked), and
journeys for queue + Esc Esc, Ctrl+O, a rate-limited turn and Ctrl+C.

```sh
R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2.test.ts
R4_PTY_LIVE=1 R4_UPDATE_GOLDENS=1 bun test tests/pty-live/journeys-shell2.test.ts   # rewrite the goldens
```

The fixture gained one turn for it: `fx stream` (`fixture-bridge/rich.ts`
`streamingTurn`): retrieval, a thought, a line of prose, one tool that
finishes and one that runs for 20 s, so the streaming frame holds still. It
is in no recording. (2026-11-27: the file is in the `tui-pty-live` CI job's
list now, step "pty-live journeys (offline fixture bridge)"; the sentence
that said it was not is stale.)

Lane UX-S4 (2026-11-27) added the Tasks region: golden screens of
background work (`tasks.{80x24,120x40,180x50}.txt`: the page, the drawer and
the dock) with `R4_PTY_FIXTURE_RICH=1`, whose listings carry the fixture's
team-up; the shell's task poll folds it into the list. Journeys: enter the
team-up and Esc back, answer an Ask with a digit on the Needs you row (`fx
approve`), and the verb menu (the fixture has no `teamup.cancel`, so the
toast says the RPC failed). Run with `R4_TUI_BACKEND=offline` set, as the
driver demands.

Lane UX-S6a (2026-11-27) added the pages: `fixture-bridge/pages.ts` answers
their reads (`get_state`, `get_status`, `get_event_log`, `workflow.list`,
`workflow_describe`, `workflow.run`, `list_mcp_servers`, `list_skills`,
`list_jobs`, `list_stoppable_endpoints`, `project_list`, `project_switch`)
from canned rows, only with `R4_PTY_FIXTURE_PAGES=1`, so the journeys
recorded before keep their bridge. Golden screens `pages-settings.{80x24,120x40}`
and `pages-library.80x24`; journeys: Enter on Mode names its command, typing
filters the Library, `/run` refuses a missing required value and starts the
run, `/status` and `/log` as documents. Esc on a page is sent one key at a
time, each waited for: two Esc bytes sent back to back did not give two
Escape keys in this run.

## Rules for new scenarios

1. Every user-visible interaction change gets one scenario or one assertion
   in an existing scenario.
2. Snap frames (`snap("name")`) at every meaningful boundary; goldens are for
   debugging, assertions stay inline text checks (no snapshot diffs in CI).
3. Lone ESC bytes are held as sequence-starts by terminal parsers — after
   `KEYS.esc` always `pump` ≥150ms before asserting (documented 2026-09-15).
4. Scenarios must leave the user's session files unchanged: no persistence
   mutations beyond what a user keystroke would do.
