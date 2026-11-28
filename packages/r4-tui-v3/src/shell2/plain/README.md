# plain: `r4 console --plain`

Lane UX-S7 of the console overhaul plan (section 2.7, "Plain mode"), started 2026-11-27. The session printed as lines: no alternate screen, no spinner, no cursor movement. For screen readers and pipes.

```bash
r4 console --plain                      # or R4_TUI_PLAIN=1 r4 console
echo "fit the residuals" | r4 console --plain > log.txt
```

Plain mode wins over `--shell`: it has no renderer at all, only the session runtime of shell2 (`../state/runtime.ts`).

## What it prints

The rows of the core renderer (`@r4/console-core` `turnRows`), so a finished session prints the Thread rows of the text goldens (`packages/r4-console-core/tests/golden/thread`). Output is append-only:

- a turn's user lines when the turn starts;
- its blocks and footer when it ends (a running turn's rows still change), after an empty line when an Ask or a note went out since its user lines;
- an Ask when it opens: the question, what it is about, numbered options, how to answer;
- a line of the console itself as `· text` (queued, refused, stopping; with two or more Asks open, which one a typed number answers: the oldest, not the last printed).

## What it reads

One line of stdin at a time:

| Line | Does |
|---|---|
| text | send it (queued while a turn runs) |
| `1`…`9`, `2 a note` | answer the oldest open Ask with that option (and a note) |
| any text, when the Ask has no options | the answer |
| `/reject` | reject the open Ask |
| `/stop` | stop the running turn |
| `/quit`, `/exit` | end |
| another `/command` | refused: commands are not in plain mode |

End of input: plain mode waits for the session to settle and exits 0; with an Ask open it stops the turn and exits 1 (nobody is left to answer); with the bridge down it exits 1 and says how many queued messages were not sent (it does not wait for a restart that no typed line will start). Ctrl+C stops the running turn; with none it ends (130).

## Files

| File | Content |
|---|---|
| `types.ts` | The seam: `PlainTurn`, `PlainAsk`, `PlainFrame`, `PrinterState`, `PlainCommand` |
| `transcript.ts` | `plainTurns(view, width, ui)`: the turns as text (pure) |
| `printer.ts` | `printStep(state, frame)`: what is new to print (pure) |
| `ask.ts` | `askLines(ask)`: an Ask as lines (pure) |
| `input.ts` | `parsePlainLine(line, ask)`: a stdin line as a command (pure) |
| `run.ts` | `PlainSession` (the glue) and `runPlain` (stdin, stdout, signals, exit code) |

Every written line goes through `safeText` once more in `run.ts`: no model text reaches the terminal as a control sequence.

Tests: `bun test tests/shell2-a11y`; in a real PTY against the fixture bridge: `R4_PTY_LIVE=1 R4_TUI_BACKEND=offline bun test tests/pty-live/journeys-shell2.test.ts -t "plain mode"`.
