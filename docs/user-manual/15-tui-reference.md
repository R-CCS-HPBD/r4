# 15. TUI Reference

The R4 companion is a JS (Ink) terminal UI for conversational AI with tool use.

## Launch

Running `r4` or `r4 companion` launches the JS companion TUI.

**Requirements:** Node.js ≥ 18; JS bundle at `r4/companion-tui-js/dist/`.

```bash
r4
r4 companion
r4 companion --resume SESSION_ID
r4 -p "Summarize this project"    # one-shot, no interactive loop
```

## Interaction Modes

The companion supports three interaction modes, switchable at any time:

| Mode | Description | Behavior |
|------|-------------|----------|
| `chat` | Conversational Q&A | Standard chat with current tool-approval policy |
| `plan` | Planning and reasoning | No tools first; picker to auto-approve, manual-approve, or keep planning |
| `autopilot` | Auto-execute tool calls | Every local non-deletion permission prompt is auto-answered with an audit note, including `ask_user`; recognised user-file deletion, patch rename/delete sources, worktree removal and deleting merge-backs ask. Explicit denies and backend/sandbox restrictions still apply (2026-11-09, ADR-104 amendment 3) |

```bash
# Launch in a specific mode
r4 --mode chat
r4 --mode plan
r4 --mode autopilot

# Switch during session
/mode plan
/mode autopilot
/mode chat
```

## Slash Commands

| Command | Aliases | Description |
|---------|---------|-------------|
| `/help` | `/h`, `/?` | Show all slash commands |
| `/dashboard` | `/status`, `/refresh` | Backend overview: Gateway, endpoints, jobs, MCP, models |
| `/endpoint list` | | List active endpoints |
| `/endpoint up` | `/up` | Provision or reuse a model endpoint |
| `/endpoint down` | `/down` | Stop an endpoint |
| `/mcp list` | | List registered MCP servers |
| `/mcp tools` | | List all available MCP tools |
| `/rag query` | | Query indexed documents |
| `/rag upload` | | Upload a document for RAG |
| `/job list` | | List durable jobs |
| `/workflow list` | | List registered workflows with their default version and count (`v1.2.0 (+2)`); `/workflow show NAME@VERSION` describes one version ([ch. 9](09-workflows-jobs.md#workflow-versions-2026-11-08-adr-113)) |
| `/mode <mode>` | | Set the mode: `chat` (read-only tools run, others ask), `plan`, `autopilot` (Shift+Tab cycles) |
| `/trust` | `/yolo` | Same as `/mode autopilot` (2026-10-31, ADR-104: `/approve` and `/allow-all` are retired) |
| `/models` | `/model` | Show/switch provisioned model (picker on bare `/models`) |
| `/effort [level\|default\|unset]` | | Show or set the model's reasoning effort for this session ([below](#reasoning-effort-effort)) |
| `/skills` | `/skill` | Manage skill bundles |
| `/decision-model on [model]\|off\|status` | `/decision` | The decision model (`decision_evaluate`: fast choice / score / yes-no judgments; `Bespoke-Nimble-9B`). **On by default since 2026-10-03** wherever the platform serves it (rccs, and every front that routes to it); `off` is saved in your profile and applies from the next message. While on, the session also uses it to read unclear replies to a plan, to ask before an auto-approved risky tool call that looks off-task, and to drop false lessons. It only ever adds caution (2026-10-02) |
| `/usage` | | Billing usage view: calls, tokens, node-hours |
| `/context` | | Graphical context-window popup: turn-initial request usage and composition plus session totals. It also works while the model or a tool is running; `r` refreshes and `Esc`/`q` closes without interrupting the turn |
| `/export [path.md]` | | Preview export or save transcript markdown |
| `/save path.md` | | Save transcript markdown to file |
| `/sessions` | `/resume` | Session management helpers |
| `/progress` | | Show harness continuity/progress orientation |
| `/probe` | | Re-scan harness environment |
| `/lessons` | | Show steering lessons (`/lessons clear` to reset) |
| `/template` | `/templates` | List or apply a harness workflow template |
| `/health` | | Check connectivity |
| `/quit` | `/exit`, `/q` | Save session and exit |

Research, governance, and utility commands (shared registry):

| Command | Aliases | Description |
|---------|---------|-------------|
| `/research` | | Autonomous research loop controls |
| `/project` | | Project context and actions |
| `/knowledge` | `/kb` | Knowledge query, ingest, graphs, bundle export |
| `/search` | | Agentic multi-hop search |
| `/team` | | Multi-agent (teamup) sessions |
| `/artifact` | | A2L artifact registry operations |
| `/run` | | A2L agent executions |
| `/governance` | `/gov` | Quotas, ownership, shares |
| `/audit` | | Audit trail view |
| `/trace` | `/traces` | Step-level execution traces |
| `/checkpoint` | | Save/restore loop checkpoints |
| `/recovery` | | Crash-recovery inspection |
| `/replay` | | Replay a recorded execution |
| `/outcome` | | Outcome review for runs |
| `/lineage` | | Artifact/trace lineage graph |
| `/adaptive` | | Adaptive routing settings |
| `/vectors` | | Embedding/vector diagnostics |
| `/visibility` | | Visibility scope controls |
| `/memory` | `/mem` | Your saved memory (private notes the agent reads each turn): `list`, `show`, `add`, `forget`, `lessons`, `promote`, `path`, `off`/`on`. See [4. Chat](04-chat.md#saved-memory). (2026-11-07: replaces the 2026-10-17 notice; the old server-side reflective memory stays retired) |
| `/secret` | | Retired 2026-10-17: the secret-broker routes have no gateway location; the command prints a notice |
| `/pipeline` | | Pipeline composition |
| `/code` | | Code search/actions |
| `/companion` | | Companion session controls |
| `/agent` | | Agent session controls |
| `/compact` | | Compact the conversation context |
| `/history` | | Conversation history |
| `/cost` | | Token/cost breakdown |
| `/share` | | Share session/tooling |
| `/system` | | System-prompt management |
| `/config` | | Configuration helpers |
| `/new` | | Start a fresh session |
| `/clear` | | Clear the screen |
| `/worktree` | `[list]` · `<name>` · `exit [keep\|remove] [--discard [why]]` · `mode [off\|auto]` | Work in an isolated git worktree of this repository (`.r4/worktrees/<name>`, branch `r4/<name>`; status chip `wt:<name>`). The tab's agent, `!` shell, git changes and @-mentions follow it. Refused while an answer streams. A changed worktree is kept on exit unless `--discard` (2026-11-03); that also archives the knowledge loops and team runs proposed in it, with your reason, the words after `--discard` (2026-12-25). `mode auto` (or `r4 config worktree auto`): the agent moves into a worktree by itself before its first write, and the chip and a notice follow. When the session ends, an unchanged worktree is removed and a changed one kept (2026-11-04) |

Deferred slash commands (planned, not implemented in companion slash dispatcher yet):

- `/milestone` (milestones are seeded when you apply a template via `/template`)

`/retry` exists, but transcript presentation semantics are still under review.

### Reasoning effort (`/effort`)

*Added 2026-12-25.* `/effort` opens a picker of the levels the current model
takes, with the current one marked. `/effort high` sets a level directly.
It applies from the next message, to this session only.

| Command | Effect |
|---------|--------|
| `/effort LEVEL` | Send this level. One the model's catalog entry does not list is refused, with the list |
| `/effort default` | Send none, whatever the model's default says |
| `/effort unset` | Forget the session's choice and follow the model's default ([`r4 model effort`](13-cli-reference.md#model-effort)), then `R4_COMPANION_REASONING_EFFORT` |

- The footer shows the effort beside the model, `model · high`, when one is sent
  and there is room for it. A default is not shown when the model's route (Ollama,
  Bedrock) does not send it.
- It is saved with the session, and is back when you resume it.
- When you switch the model, the level stays only if the new model takes it;
  otherwise it is dropped and the console says so.
- Sub-agents, team plans and team-up roles started from the session inherit it.
- A remote session is asked for what you set with `/effort`. The defaults stored
  on your computer do not reach it. A remote session started with an older R4
  ignores the setting, and the console cannot see that, so the reply says *asked
  of the remote session*. When the setting could not be delivered, the reply says so.
- `/effort` is refused while an answer is streaming.

## Guided Tour (`/tour`)

*(Added 2026-12-04. `/tour` is a command of the full-screen console, `r4 console`; aliases `/guide` and `/welcome`.)*

`/tour` opens a step-by-step walkthrough of the whole product. Each step explains one thing in a few lines. Nothing runs by itself: Enter puts the step's command into the composer, and you press Enter again to run it. Then type `/tour` to come back where you were.

| Form | What it does |
|------|--------------|
| `/tour` | Open the tour at the step you were on |
| `/tour <n>` | Open step number `n` |
| `/tour <chapter>` | Open the first step of a chapter, by its key in the table below |
| `/tour map` | Print the chapter list, then every slash command of the console |

Keys inside the tour: Enter puts the command into the composer (or goes to the next step when the step has no command), `n` or → next, `b` or ← back, `s` jump to the last step, Esc or `q` close.

| # | Chapter | Key | What it covers |
|---|---------|-----|----------------|
| 1 | Start | `start` | What R4 is, the modes (`/mode`), where help is |
| 2 | Project | `project` | Create a project on your machine, register it on the platform, the shared project `default`, the projects you own |
| 3 | Data | `data` | Buckets (`/bucket`) and files (`/files`) |
| 4 | Run a workflow | `run` | `demo-hello`: show, trigger, results; then `demo-pipeline` and its live graph |
| 5 | Write your own | `write` | `r4 workflow lint`, `upload`, and sharing with `access --set user:…` or `circle:…` |
| 6 | Models and endpoints | `models` | The model picker, `r4 model stage` / `register`, `/endpoint up`, `demo-custom-model` |
| 7 | Vision | `vision` | `demo-vision-bentoml` |
| 8 | Your own HPC account | `hpc` | `r4 hpc sites`, `add`, `verify`, `link`, `status`, `grant` ([chapter 31](31-own-hpc-accounts.md)) |
| 9 | Knowledge and research | `knowledge` | Import sources, build the graph, readiness, verify, plan, run, the Work view (`/work`) |
| 10 | Sessions, loops, memory | `sessions` | `/sessions`, `/loops`, `/memory` |
| 11 | Done | `done` | Where to go next |

Three kinds of step:

- **A slash command.** The step shows the line. Where the line needs something of yours (a project id, a path, an execution id), it ends open and a hint says what to type after it. The tour never uses a fixed project id on the platform.
- **Shell lines.** Some features are in the `r4` command line only (own HPC accounts, workflow upload and sharing, model staging). The step shows the exact lines, marked `$`. Run them in a shell; the tour does not run them. `r4 project owned` and `r4 project retire` are shown as "from 2026-12-04" because they are newer than [13. CLI Reference](13-cli-reference.md) at the time of writing.
- **A demo workflow.** The steps for `demo-hello`, `demo-pipeline`, `demo-custom-model` and `demo-vision-bentoml` first read the workflow catalog. When the platform has no system workflow of that name, the step says "not published on this platform yet: ask an admin, or skip (n)" and offers no command. When the console is offline, or the catalog cannot be read, the step says that it could not check, and still shows the command.

The shared project `default` is for trying things. Everyone can use it, so nothing private belongs there; chapter 2 of the tour says so before any data step.

## Serving status of a workflow run

*(Added 2026-12-05, ADR-123 slice 5.)* A workflow step that runs on a model endpoint (it names a `model`, or `requires` a kind of model) shows which endpoint it uses and in what state. UMRS computes every fact, remaining times included, and both consoles only print them. The words are the same as in `r4 workflow status` ([chapter 9](09-workflows-jobs.md)).

**Classic console: the execution overlay** (Enter on a run in the Work view, or `/workflow graph <id>`):

```
graph (4 steps · ✔ 1 ◐ 2 ○ 1 · serving 1/2 ready)
  …the drawing…
serving (1/2 ready)
  ● READY sam3.1/fp16 1h12m left · keep:run
  ◦ PROVISIONING qwen3-32b window@ready · keep:run (default)
steps
  ✔ fetch · completed · 12s
  ◐ segment · running · ● READY sam3.1/fp16 1h12m left · 84s
  ◐ measure · running · ◦ WAITING qwen3-32b · PROVISIONING · gives up in 40m
  ○ report · pending · ◦ PLANNED any llm model
```

- The graph header adds `serving N/M ready`: endpoints this run serves that are ready, out of all of them (endpoints hosted outside the registry are not counted).
- The `serving` section has one line per endpoint, cut to the overlay's width (a wide character, such as a Japanese one, counts as two columns). After the run has ended, a row whose endpoint keeps its own window (`keep:window`) or has not finished its release adds `(as of run end)` to the header: the endpoint may have changed since. A planned, refused or unknown row has no endpoint behind it and never adds the mark.
- Each step row starts its tail with the step's serve badge. A step the run has not started yet (planned, deferred, or waiting for its endpoint) has no row in the run record; it gets a `pending` row after the recorded ones, in the definition's order, so its badge still shows.
- The workflow's definition card shows a `serve · <model> · window 2h · start after_gate · lead 10m · keep run` row under a step that has an `endpoint` block. A step with no model reads `any <requires> model`, as in the run views.

**Next shell: the Graph viewer** (the `open DAG` verb, or `/workflow graph`): the summary line ends with `serving 1/2 ready`, each step row ends with `⇢ <serve badge>`, and a section headed `serving` (the count is only in the summary line) with the overlay's endpoint lines comes before the cost line. A run that has ended is still read again every 3 s while one of its endpoints keeps its window live or has not finished its release (`release pending` or `releasing`). While those reads go on the section is current, so it shows `(as of run end)` only once they stop.

What a line says:

| Part | Meaning |
|------|---------|
| `● READY` and the other state words | `READY`; `PENDING`, `PROVISIONING`, `STARTING`, `QUEUED` (on the way); `DEGRADED`; `DRAINING`, `EXPIRED`, `STOPPED`, `GONE`; `FAILED`, `REFUSED`; `HOSTED` (served outside the endpoint registry); `NOT VISIBLE` (this run may not use that endpoint); `UNKNOWN` (UMRS could not tell what happened to the endpoint) |
| Step words | `WAITING` (the step waits for its endpoint), `PLANNED`, `DEFERRED … · after <gate>`, `NO ROUTE`, `GAVE UP`, `NOT RUN`; `ROUTED` (the step was routed, but its endpoint row is not in the view) |
| `1h12m left` / `window@ready` / `idle 40m` | Time left of a hard window; a hard window that starts when the endpoint is ready; idle time left of a soft row. Only while the endpoint is live |
| `keep:run` / `keep:window` / `keep:service` | The endpoint stops with the run, or serves its whole window, or is a shared service replica that no run stops; `(default)` when the step did not say, `(kept)` when the endpoint was explicitly kept |
| `shared` / `reused` | Usable by this run but not its project's to manage (state and time only); started earlier, not by this run |
| `release pending` / `releasing` | The run ended and its `keep:run` endpoint is about to stop |
| `any llm model` | The step names no model, only what it `requires` |

One line replaces the section when UMRS cannot say: `serving: detail unavailable (run record not in memory)` (the run's server restarted since the run started) or `(server error)`. An older UMRS sends nothing, and the consoles show what they showed before.

**ASCII glyphs.** Under `NO_COLOR` (the classic console) or `--no-color` / `--ascii` (the next shell) the state glyphs are ASCII:

| State | Glyph | ASCII |
|-------|-------|-------|
| ready (never a spinner) | `●` | `*` |
| on the way, planned, waiting | `◦` | `o` |
| hosted | `✓` | `+` |
| failed, refused, no route, gave up | `✗` | `x` |
| degraded, not visible | `⊘` | `!` |
| draining, expired, stopped, not run | `■` | `#` |

## Root-Level Flags

| Flag | Default | Description |
|------|---------|-------------|
| `-p / --prompt` | — | One-shot prompt and exit |
| `-m / --model` | profile default | Override model |
| `--mode` | `chat` | Interaction mode |
| `--allow-all-tools / --yolo` | off | Auto-approve tool calls |
| `--fs-root` | — | Enable local filesystem tools |
| `--secure` | off | Pre-send content scan and per-file consent |
| `--source NAME` | active source | Route to a specific endpoint source |
| `--worktree NAME / -w` | — | Start in the isolated git worktree NAME (made if new) |

`--resume SESSION_ID` and `--skill NAME` are **companion flags**, not root
flags: `r4 companion --resume <session-id>`, `r4 companion --skill <name>`
(equivalently `r4 chat --companion --resume …`).

## Session Persistence

Sessions are automatically saved and can be resumed:

```bash
# Resume a previous companion session
r4 companion --resume <session-id>

# List sessions
r4 session list

# Show session details
r4 session show <session-id>
```

## Filesystem Tools

Enable the companion to read local files:

```bash
r4 --fs-root .                  # Current directory
r4 --fs-root /path/to/project   # Specific directory
```

## Secure Mode

Pre-send content scanning and per-file attachment consent:

```bash
r4 --secure
```

In secure mode, the companion:
1. Scans outgoing content for PII patterns
2. Asks permission before attaching each file
3. Logs all data transfers

## JS Companion

The Node.js companion provides an Ink-based React TUI with live panels.
It communicates with the Python backend via a JSON-lines RPC bridge.

See [TUI Reference](../r4/TUI_REFERENCE.md) for slash commands and flags.
