# plain: `r4 console --plain`

Lane UX-S7 of the console overhaul plan (section 2.7, "Plain mode"), started 2026-11-27. The session printed as lines: no alternate screen, no spinner, no cursor movement. For screen readers and pipes.

```bash
r4 console --plain                      # or R4_TUI_PLAIN=1 r4 console
echo "fit the residuals" | r4 console --plain > log.txt
```

Plain mode wins over `--shell`: it has no renderer at all, only the session runtime of shell2 (`../state/runtime.ts`).

## What it prints

The rows of the core renderer (`@r4/console-core` `turnRows`), so a finished session prints the Thread rows of the text goldens (`packages/r4-console-core/tests/golden/thread`). Output is append-only:

- first, one start line: `R4 · Research Companion Console v<version>` (`plainStartLine`, 2026-12-04). Never the logo art: a screen reader would spell out its box characters;
- then where the console stands, `<model> · <mode> · signed in as <account>` (or `signed out: sign in with r4 auth login in a shell, then start this again`, `signed in with an API key`, `offline: no backend, nothing can be sent`; `plainStatusLine`), and five lines on how the mode is used (`PLAIN_HELP`; 2026-12-30: the mode started with the brand line alone). With no backend the lines are `PLAIN_HELP_OFFLINE`: the next step, `/quit` and `/help`, and nothing about sending (2026-12-31);
- a turn's user lines when the turn starts. Not for a line typed on a terminal and sent at once: the terminal echoed it, and the ` › text` row would show it a second time (2026-12-30). Piped input keeps the row. So does a line that waited behind a turn whose rows were printed after it; a queued line with nothing printed since (one typed after the agent stopped) does not (2026-12-31);
- each settled context/thought/prose/tool block as it settles, even while a later tool runs. Running/waiting blocks form a chronological barrier, and stable turn/part identity prevents a later frame from repeating settled work. Completion footers appear once; a tool already printed incrementally is not repeated as a folded summary. An empty line follows an Ask or note printed since the turn's user lines;
- an Ask when it opens: the question, what it is about (left out when it only repeats the question, 2026-12-30), numbered options, how to answer;
- a line of the console itself as `· text` (queued, refused, stopping; with two or more Asks open, which one a typed number answers: the oldest, not the last printed).

## What it reads

One line of stdin at a time:

| Line | Does |
|---|---|
| text | send it (queued while a turn runs) |
| `1`…`9`, `2 a note` | answer the oldest open Ask with that option (and a note). The options are listed as on the card (`../dock/shape.ts`): a plan's `1` is `run it — ask before each tool`, autopilot is last |
| the number of a standing grant (`always`, autopilot) | sends nothing the first time: the console asks for the number again (`type 2 again to confirm`); any other line withdraws it (2026-12-30) |
| that number with a note (`2 with a note`) | sends nothing and confirms nothing: `a note goes with a single answer`; type the number alone, or the note after another number (2026-12-30) |
| any text, when the Ask has no options | the answer |
| `/reject` | reject the open Ask |
| `/stop` | stop the running turn |
| `/quit`, `/exit` | end |
| `/help`, `/?` | print the four lines on how the mode is used (2026-12-30) |
| another `/command` | refused: `that command is not in plain mode. It has /help, /stop, /reject and /quit` |

End of input: plain mode waits for the session to settle and exits 0; with an Ask open it stops the turn and exits 1 (nobody is left to answer); with the agent stopped it exits 1 and says how many queued messages were not sent (it does not wait for a restart that no typed line will start). Ctrl+C stops the running turn; with none it ends (130). A line queued behind a turn that was stopped (`/stop`, Ctrl+C) is not sent: plain mode prints `· stopped · not sent: "<the line>" (type it again to send it)` for each and the queue is empty, so input that ends after the stop ends the run (2026-12-30).

After the agent process ended (2026-12-30): the error row reads `✗ the local agent stopped (code 1). The next message you send starts it again` (the full screen's `R4 bridge exited — enter restarts · /log details` names a key and a command plain mode does not have, and `bridge` is not the word the console uses; 2026-12-31). With no turn running there is no error row: the console says the same once as `· the local agent stopped. The next message you send starts it again`. That message is answered with `· the agent is starting again: the message is sent when it is up`, and its turn is printed although the new session numbers its turns from the start (`forgetGone`). With no backend a message is refused with `· offline: not sent. To chat, quit and start r4 again with a backend (/quit ends this one)`.

Known limit: in a terminal Ctrl+C reaches the agent process too (it is in the same foreground process group), so it ends with the turn; the next message starts it again in a new session.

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
