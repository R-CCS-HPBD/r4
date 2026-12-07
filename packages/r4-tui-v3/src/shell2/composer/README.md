# shell2 composer

Lane UX-S2 of the console overhaul plan (§2.2 regions, §2.5 queue and stop rules, §2.7 key map). The prompt row of the new shell as one self-contained component: multi-line input, history, paste chips, `@file` mentions, slash entry, shell mode, `$EDITOR`, queue and take-back, Esc Esc stop, and the Shift+Tab mode cycle with the autopilot notice.

It imports no store. The shell (UX-S1), the dock (UX-S3) and the command lane (UX-S6c) meet it at the seam in `types.ts`.

## The seam

`types.ts` owns the declarations; the shell's `state/composer-seam.ts` re-exports them, so there is one definition. `Shell2App` mounts this component unless its caller passes another.

```tsx
<Composer host={host} events={events} ports={ports?} focused={bool?} showQueued={bool?} onModel={fn?} />
```

| Side | Type | What it is |
|---|---|---|
| Host reads | `ComposerHost` | `busy()`, `queued()`, `mode()`, `readOnly?()`. Plain functions; Solid accessors work and stay reactive. |
| Host hears | `ComposerEvents` | `onSend`, `onQueue`, `onTakeBack`, `onStop`, `onModeCycle` (required); `onShell`, `onNotice`, `onToast`, `onEnterEmpty`, `onEscape`, `onFocusThread`, `onHelp`, `onQuit`, `onGlobalKey` (optional). `onSend` and `onQueue` answer true when the host took the message; on false the draft stays and the history does not note it. |
| Ports | `ComposerPorts` | `history`, `slash`, `mentions`, `externalEditor`, `now`, `escTaps`. Defaults in `ports.ts` use the kept libraries; pass a partial object to replace any of them. |
| Model | `ComposerModel` | Given once through `onModel`. The host calls `setDraft(text)` to seed the input (edit a message). |
| Renderer | host requirement | Create the renderer with `exitOnCtrlC: false` (as `src/cli.tsx` does). With the default, OpenTUI exits on Ctrl+C before the composer sees the key: no clear, no `onQuit`. |

Rules of the seam:

- **The host owns the queue.** Enter during a turn calls `onQueue(text)`; the composer draws `host.queued()`. Up on an empty composer calls `onTakeBack()`: the host removes the last queued message and returns its text (or a promise of it, for a server-owned queue). The host sends the next queued message when its turn ends.
- **The host owns the mode.** Shift+Tab calls `onModeCycle(next)`; the composer shows nothing until `host.mode()` changes. Entering autopilot (by any path) raises `onNotice(AUTOPILOT_NOTICE)`; the next key raises `onNotice(null)`. The footer draws the notice.
- **Nothing here writes to the transcript.** Hints and refusals go through `onToast` (plan principle 4).
- **Queued rows.** Drawn above the prompt with the core's `queuedRows` builder. Set `showQueued={false}` when the dock draws them.
- **Read-only Thread.** `host.readOnly()` returns the row text (`read-only child · esc back`); nothing types, Esc calls `onEscape`. The text input is unmounted meanwhile; the model keeps the draft and the new input shows it on the way back. The composer holds one draft: a host that wants a draft per Thread calls `setDraft` when it switches (it may do so while read-only).
- **Keys act on what was typed.** The text input reports a change a microtask late, so the model reads the input before every key and paste. `text\r` in one write (type-ahead, SSH or tmux coalescing, a PTY journey) sends `text`.

## Keys

| Key | Action |
|---|---|
| Enter | send; during a turn, queue; a `/command` is dispatched (never queued); `!command` goes to `onShell`; on an empty draft, `onEnterEmpty` |
| Alt+Enter, Ctrl+J, Shift+Enter, Ctrl+Enter | newline (the input grows to 8 rows). Alt+Enter and Ctrl+J work in every terminal. Shift+Enter and Ctrl+Enter need a terminal that reports them (kitty keyboard protocol or modifyOtherKeys); elsewhere they arrive as a plain Enter and send |
| Up, Down | on an empty composer: take back the last queued message, then history. In a draft the user typed, they move the caret |
| Esc | close the completion list; during a turn, one tap of the stop chord (`R4_ESC_INTERRUPT_TAPS`, default 2; another key between two taps disarms it); else `onEscape`. A second Esc within 600 ms on an idle, empty composer dispatches `/rewind` through the slash port (the classic rewind; 2026-12-04) |
| Shift+Tab | `onModeCycle`: chat → plan → autopilot |
| Tab | complete the highlighted row; on an empty composer `onFocusThread` |
| `/` | completion rows above the prompt: every command (a six-row window, `…` on a command that takes arguments, and a counter row `3 of 92 · ↑↓ PgUp/PgDn · Tab complete · Enter run` when they do not fit). An exactly typed command wins over the highlighted row. After an exact command and a space only its subcommand rows stay, and a dim row shows its argument hint (the frozen `argHintLineForInput`) |
| PgUp, PgDn, Home, End | with the completion list open: move its highlight a window at a time, or to an end |
| `@` | file completion; a completed mention is removed whole by one Backspace |
| Ctrl+R | history search (Enter takes the match; Esc, Ctrl+G, Ctrl+C give the draft back) |
| Ctrl+E | `$VISUAL` / `$EDITOR` on the draft |
| Ctrl+C | clear the draft (it stays in history); on an empty composer while a turn runs, `onStop` and the toast `stopping the turn`; twice within 2 s (`CTRL_C_WINDOW_MS`, the classic window) on an idle, empty composer `onQuit` |
| Ctrl+D | twice within 800 ms on an idle, empty composer `onQuit` (classic `input.eof`); otherwise the text input's |
| `?` on an empty composer | `onHelp` |
| Ctrl+T, Ctrl+K, Ctrl+G, Ctrl+O, Ctrl+P, F1 | `onGlobalKey(chord)`; the input never acts on them |
| PgUp, PgDn | not the composer's while no completion list is open: the host reads them from the keyboard and scrolls its Thread. *Known limit (2026-12-04):* the app's global key handler runs before the composer, so with the list open PgUp/PgDn also scroll the Thread under it; the app should skip them while `view().popup` is set (app-lane follow-up) |

## Files

| File | Content |
|---|---|
| `types.ts` | the seam |
| `model.ts` | all behaviour, renderer-free, on an `EditorPort` |
| `completion.ts`, `history-nav.ts`, `keys.ts` | pure parts of the model |
| `render.ts` | the composer as rows of text (queued and prompt rows from `@r4/console-core`) |
| `composer.tsx` | the OpenTUI component: a textarea bound to the model |
| `textarea-editor.ts`, `buffer-editor.ts` | the two `EditorPort`s |
| `ports.ts`, `slash-adapter.ts` | default ports: history file, workspace files, `$EDITOR`, the frozen `commands/slash.ts` |
| `harness.ts` | `createComposerHarness()`: the model on a string buffer with a stand-in host and in-memory ports |

## Headless harness

```ts
const h = createComposerHarness({ state: { busy: true }, commands, history });
h.type("also plot the histogram");
h.press("enter", "up");
h.lines(80); // the composer's rows as text
h.log;       // ["queue:also plot the histogram", "takeback:also plot the histogram"]
```

## Slash commands

`slash-adapter.ts` loads `commands/slash.ts` on first use (it imports the classic store) and calls it unchanged: `loadSlashCatalog`, `filterSlashCommands`, `exactCatalogEntry`, `needsArgPrompt`, `dispatchSlashCommand`, and the manifest for commands without a catalog row. The sinks that keep slash output out of the transcript are the command lane's (UX-S6c): that lane passes its own `SlashPort`, or wraps this one. *Updated 2026-11-27 (lane UX-S6c):* `Shell2App` passes `commands/port.ts`, which wraps this adapter on a backend whose dispatch is the classic chat entry, resolves navigation verbs first and loads the classic code on the first `/` ([commands/README.md](../commands/README.md)).

Enter on a slash draft, in order: a typed line equal to a row that needs arguments is completed into the draft (`/login` → `/login `, no bare run); the typed line runs as typed when it equals a completion row or names a command exactly; else the highlighted row runs (or is completed into the draft when it needs arguments), but only if its name or an alias starts with what was typed, or the user moved the highlight to it; else the typed line runs. With the real catalog `/teamup list` lists only `/teamup`, and `/undo` lists `/bg` first: both run as typed; a typo (`/hlep`, whose first fuzzy row is `/sweep`) runs as typed and the dispatcher answers `Unknown slash command`. *Changed 2026-12-04 (shell2 parity, lane L2): before, any highlighted row ran for a line without arguments, so `/hlep` ran `/sweep`.* A bare verb that routes (`/models`, `/run`) never counts as needing arguments.

## Not in this lane

- The PTY journey on the mounted shell (`tests/pty-live/journeys-shell2.test.ts`) is UX-S1's file. The journeys here run on the harness and on OpenTUI's test renderer.
- Draft stash (Ctrl+S), "send queued now" (Ctrl+Enter) and the `/btw` overlay of the classic composer are not ported; the verb-level fate table of UX-S8 decides them.
- Running a `!command` and relaying its result is the host's (`onShell`).
