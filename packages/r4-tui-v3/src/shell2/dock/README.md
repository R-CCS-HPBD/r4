# shell2 dock: the Ask card above the composer

Lane UX-S3 of the console overhaul plan (sections 2.2, 2.3, 2.7). Started 2026-11-26.

**Status (2026-11-29): in, and mounted, with paged evidence and native plan decisions.** The six modules were written by worker tasks s3-01…s3-06 and reviewed at integration. `Shell2App` owns a `DockController`: the card is drawn under the dock cap, takes the keys, and answers through the bridge's own calls. No focus steal: the shell reads the composer's draft (`ComposerModel.draft()`, added at review 2026-11-27), so an Ask that arrives while the user types stays one row until Ctrl+G.

## Modules

All pure; none imports another (only `types.ts`).

| File | Task | Content |
|---|---|---|
| `types.ts` | — | The seam: `DockState`, `DockFace`, `DockEffect`, `DockCall`, the texts, and the shared helpers `initialDock`, `released`, `startStage`, `noteAllowed`, `isShellChord` |
| `focus.ts` | s3-01 | `syncDock` (no focus steal), `focusNext` (Ctrl+G), `dockFace` |
| `keys.ts` | s3-02 | `cardKey`: digits, arrows + Enter, `y` `a` `n`, Tab, Esc → confirm |
| `note.ts` | s3-03 | `noteKey`, `notePaste`: the one-line note or free answer |
| `answer.ts` | s3-04 | `answerCalls`, `runCalls`: an effect as bridge calls |
| `render.ts` | s3-05 | `dockFaceRows`, `dockFooterKeys`: rows drawn by the core's `render/dock.ts` |
| `cap.ts` | s3-06 | `dockCap`, `fitThread`, `placeDock`: the Thread keeps 12 rows at 80x24 |
| `rewind.ts` | C5 | `rewindAsk`: the local rewind card (the session's prompts, newest first, at most 9) |
| `index.ts` | — | Re-exports and `dockKey` (the stage picks `noteKey` or `cardKey`) |

**The rewind card (2026-12-04, gap C5).** `DockController.openRewind(view)` puts a local Ask (`REWIND_ID`) first in the list the dock works on; it is never in the view and never answered on the wire. A pick calls `DockPorts.rewindTo(turnId)` (the runtime's `session.truncate`), then `DockPorts.setDraft(prompt)`; a failure is a toast. Esc closes it at once (there is nothing to reject). Both ports are optional: without `rewindTo` the card is refused with a toast. Mounting it on `/rewind` and on Esc Esc with an empty composer is the app's (`app.tsx`, not this lane's).

`../state/dock.ts` has `DockController` (state + ports); `../state/screen.ts` draws `ScreenInput.dock`.

## Decisions of this lane

1. **No focus steal.** An Ask takes the keys only when it is first seen, on the Thread on screen, while the composer is empty. Otherwise it is one row and Ctrl+G opens it.
2. **Ctrl+G cycles and leaves.** Oldest Ask → next → … → back to the composer. With one Ask it toggles.
3. **Esc never answers by itself.** An approval asks `reject? enter confirms`; a plan asks `revise? enter confirms` (keep planning for the next message). A second Esc goes back.
4. **A note is the next message.** The wire's `approval_response` carries no text, so the note of a Yes or a No is sent as the user's next message after the decision (what the classic shell's "reject with feedback" does). A question takes the text as its answer.
5. **The core draws every row.** The note and confirm stages are the core's card for an Ask with no option, a preview and a reason; this directory draws no border.
6. **A plan gate uses the owner's real pending-plan snapshot.** `plan:<session>` offers only `execute_auto`, `execute_ask` and `keep_planning` against `confirm_plan`. A revision closes the current card and the next owner plan reply can reopen it with a fresh preview. Accepted execution uses full-turn timeout 0 and stops being answerable while running. Any failed execution leaves the decision uncertain: no old Ask revives, even after tools ran or another session replaced the plan; only a fresh whole owner snapshot can offer a new decision.
7. **The choose stage pages evidence at the card's actual geometry.** PgUp/PgDn scroll preview and reason, not the Thread, using the narrowed layout width and queue-height cap. Top/middle/bottom indicators count hidden lines; even a one-row viewport displays evidence plus its direction indicators. Options stay visible and scroll sends no decision. Note and confirmation stages retain Thread scrolling. Real 80x24 evidence PTYs preserve a server-computed unified diff, its tail, command tail and fence reason, with exactly one answer per approval.

## Tests

```bash
bun test tests/shell2-dock/                       # modules and integration
bun test tests/shell2-dock/focus.test.ts          # one module
```

The stub skip of the design commit (`stubbed`, `R4_DOCK_STRICT`) is gone (2026-11-27): every test runs.

`tests/shell2-dock/integration.test.ts` needs all six modules: the controller on a runtime with a fake bridge (approve once, always, reject with a note, answer a question) and the frame at 80x24. `tests/shell2-dock/app.test.tsx` mounts `Shell2App` headless: the card takes the keys, the composer gets them back, Ctrl+G, a paste into the note, and the Thread keeps 12 rows at 80x24. The PTY goldens (`approval.{80x24,120x40,160x48}`) and the four journeys are in `tests/pty-live/journeys-shell2.test.ts`.

## Mounted in the app

`app.tsx` syncs the dock once per frame, after the view changed, so a focus change lands in the next frame and never in the key press that caused it. While the card has the keys, the composer is not focused and the shell's global key handler (it runs before the focused renderable) sends each key to `dock.key` and prevents its default when used. In choose, PgUp/PgDn use the same width and cap as the rendered composer to page card evidence; in note/confirmation they scroll the Thread as before. Any other key goes to the composer model, which hands Ctrl+C, Ctrl+O and Ctrl+G on as before. A paste goes to `dock.paste`. Ctrl+G is `dock.next` (`no Ask is waiting` when none is open). A key meant for a card whose Ask closed since the last frame (the turn stopped) gives the keys back and is used up, so Enter never sends the draft by accident; a shell chord still reaches the shell. `tests/shell2-dock/app-review.test.tsx` and `controller.test.ts` hold the review's tests.

**With Tasks (2026-11-27, the join with lane UX-S4).** The Tasks list and its verb menu come before the card in the key order (`../README.md`, "Who has the keys"). Ctrl+G reaches the dock through the Tasks region (`tasks/controller.ts`, `SideAsks`): from the composer or a card it is `dock.next` as above; from the list it closes the list and shows the card that had the keys under it, else the oldest Ask's. Enter on a Needs you row opens that Ask's card with `DockController.open` (`focusAsk` in `focus.ts`). `DockEnv.taskId` is the child Thread on screen, and the open list counts as typing, so an Ask never takes the keys from the list.
