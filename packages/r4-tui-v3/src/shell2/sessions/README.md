# shell2 sessions (lane UX-S5)

Sessions inbox (Ctrl+K), the recent sessions of the idle screen, the terminal title. Plan: ui-overhaul-plan-2026-11-24.md, section 2.2 "Sessions", mockup 80-A, section 2.6 (title), lane row UX-S5.

**Status 2026-11-27: implemented and mounted.** Every module is implemented (tasks s5-01..s5-07 by worker models, reviewed and fixed at integration) and every suite in `tests/shell2-sessions/` runs unconditionally. `../state/sessions.ts` (`SessionsController`) mounts them in `app.tsx`: Ctrl+K opens the page in place of the Thread, the idle screen gets `ScreenInput.recent`, and `index.tsx` writes the terminal title on a TTY. One bridge, one runtime: "switch" is `load_session` on that bridge.

| Module | Content | Task |
|---|---|---|
| `types.ts` | The seam: `SessionEntry`, `LiveSession`, `InboxRow`, `InboxState`, `InboxEffect`, the key names, the caps, the title texts | design |
| `entry.ts` | Glyph and detail words of one entry, `oneLine`, `clip` | design |
| `render-kit.ts` | The core's row helpers under one import path | design |
| `records.ts` | `list_sessions` reply → `SessionEntry[]` | s5-01 |
| `live.ts` | `SessionView` → `LiveSession` (counts, the pending question) | s5-02 |
| `inbox.ts` | entries + live sessions → `InboxRow[]`: merge, groups, filter, order | s5-03 |
| `inbox-keys.ts` | `applyInboxKey`: the page's keys as a pure reducer with effects | s5-04 |
| `inbox-render.ts` | `inboxLines`: the page as core `Row`s | s5-05 |
| `recent.ts`, `title.ts` | `recentSessions` for the idle screen; the terminal title text, sequence and writer | s5-06 |
| `feed.ts` | `SessionsFeed`: refresh and rename over a request port | s5-07 |

```
list_sessions reply ─ records ─▶ SessionEntry[] ─┬─ recent ─▶ ScreenInput.recent (idle screen)
SessionView ───────── live ────▶ LiveSession[] ──┴─ inbox ──▶ InboxRow[] ─ inbox-render ─▶ Row[]
key chord ─ inbox-keys ─▶ InboxState + InboxEffect (the shell runs the effect)
attention ─ title ─▶ OSC 0 through a write function
```

## Decisions of the design

- **Groups.** Needs you: an open session with an open Ask. Working: an open session with something running, or a session that is not open here and that the server reports `ongoing` on a venue other than `local`. Recent: the rest. A local `ongoing` row is a conversation that was not ended, so it is Recent.
- **Keys.** Typing filters, so the verbs are chords: `ctrl+n` new, `ctrl+r` rename, `ctrl+e` switch project, `f5` refresh (`INBOX_KEYS` in `types.ts`; one place to change them). The `.` verb menu and the digit answers of plan section 2.7 are lanes UX-S4 and UX-S3.
- **Effects, not actions.** The reducer answers `open`, `new`, `rename`, `project`, `refresh`, `close`; the shell maps them to bridge RPCs (`load_session`, `session.rename`, …). No module here knows the runtime.
- **Title.** `r4 ? needs you` (plan), `r4 · working`, `r4`. No session title in it: a title is untrusted text.

## Decisions of the integration (2026-11-27, `../state/sessions.ts`)

- **Switch.** Enter on a row that is not on screen sends `load_session`; its reply projects to `session.snapshot` and the runtime follows the new id. Refused (a toast) while a turn runs or a message is queued: the queue belongs to the session it was typed in. Until `load_session` answers, a message sent from the composer and a second switch are refused too (review, 2026-11-27).
- **Ctrl+C on the page** is the composer's rule, which cannot see the key while the page is open: it drops a rename or empties the filter; with neither, a hint, and a second press within a second quits.
- **Rename.** The bridge's `session.rename` reply carries no read-model, so a rename of the session on screen is shown in its row (and kept once it is left) until a snapshot names it otherwise. The header keeps the old title until then.
- **A session left stays listed** for the rest of the run, even when the server does not list it (yet): so "switch back" always has a row.
- **`^N new` and `^E project` are not in the footer** (since 2026-12-04, lane ux). `^E` still answers with a toast; the project picker is lane UX-S6a's. `^N` starts a new session since 2026-12-04 (gap C4, `SessionsController.startNew()`): `initialize {}` without a session id, whose snapshot the core projects; the page stays open (with a toast) when the bridge refuses or a turn runs.
- **Resume and verbs** (2026-12-04, gaps S13 and C9). `SessionsController.resume(id)` switches as Enter does. `.` on an empty filter opens the verb menu: `p` pin/unpin, `a` archive, `x` export (writes `r4-session-<id8>.md`), `t` stop a remote session (`session.venue_stop`), `z` pause it. The filter takes `state:<word>`, `venue:<word>` and `archived`, the classic pane's `s`, `v` and `A`.
- **Refresh.** At boot (quietly), on Ctrl+K (not within 5 s of a good list) and on F5; not after each turn (the idle screen that shows the list has no turn).
- **Frame.** Since 2026-12-04 (lane ux) the inbox is a pane (`../pane.ts`): `project › Sessions`, the state of the list's read and the attention summary in the header; the filter (or rename) row in the composer's place; `model · mode · ctx` and at most three keys in the footer (`enter open · ^R rename · esc close`; `esc clear` over a filter; `f5 retry` after a read that failed). On a pane the model yields before the keys; the mode chip and an exception never yield (review 2026-12-04). No help key: `?` is typed text here and F1 is not wired on this page.
- **State of the read.** No rows yet: `⠋ loading…`; the read failed: `✗ failed: <why> · f5 retry`; it failed with an older list on screen: `◦ stale: <why> · f5 retry` above the rows (the core's state row).
- **Times.** A recent session shows `5m ago`; one a week or more old shows its local date (`Nov 24`), from the core's `formatRelative`.

## Tests

```bash
bun test tests/shell2-sessions tests/shell2                         # modules, controller, the app headless
R4_TUI_BACKEND=offline R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2.test.ts   # PTY: goldens sessions.{80x24,120x40,180x50}, idle-recent.80x24
```
