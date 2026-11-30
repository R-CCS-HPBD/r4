# Facilitator guide — Opening, Part 1, Part 2

Dated 2026-10-29, revised 2026-11-23 (after the live dry run on the 7B tier
and its fixes, and the re-check that added the reference scripts) · R4 + UMRS tutorial · EN ([日本語](../ja/03-facilitator-guide.md))

Timings, preparation, expected answers and the failures you will see.
Speaker notes in the deck carry the per-slide talk track. The subject thread
is seismic first arrivals (replaced the typhoon case on 2026-10-27); full
answer key: `docs/tutorial/data/README.md`; task notes:
`docs/tutorial/tasks/eikonal/README.md`.

**The labs are driven from the console** (the R4 TUI started with `r4`):
native slash command where one exists, otherwise a chat request to the
agent, otherwise the in-console shell (`!<command>` for short output,
`/term` + `/term share` for long or interactive output). A plain terminal is
used only for `./r4-local up/status/doctor`. Attendees have a cheat sheet
at the top of `01-part1-labs.md`.

**Which code your stack runs (say it once, at the start).** The handbook
describes the code after the dry-run fixes of 2026-11-23 (ledger 365; umrs
`cf437b53`). The client side — the console, `/rag router`, `/context`,
`/code run --timeout`, `r4 -p` modes, prefix rules, workflow names, `watch`
— comes with `git pull` and `uv sync --all-packages --extra client
--inexact && make tui-deps`. The server side — knowledge upload, re-running
a workflow version, the step graph, step error texts, no requeue of a
failed run — runs from the stand-alone image. The **published image carries
these fixes since its re-pin on 2026-11-23** (built from r4 `ab208fda`, umrs
`cf437b53`; `deploy/standalone/compose.yaml` pins it by digest), so a
`git pull` and `./r4-local up` pick it up. On the quickstart's dev profile
the stack mounts the checkout's `umrs/src` over the image, so the image must
be recent enough for that source: on an older local image the `rag`
container can restart in a loop. A stack that kept an older local build
(`ai4s-standalone-umrs:latest`) rebuilds it with `STANDALONE_BUILD=1
./r4-local up`, which since 2026-11-23 really rebuilds. Symptoms of an old server: `rag
bulk-upload` returns `500` (Lab 1.4 B has the `graph-ingest` fallback), the
second run of an unchanged workflow version fails, and a failed run is
retried several times.

**What to expect from a 7B model.** On `qwen2.5:7b` (the 16 GB tier) the
harness works and is visible — cards, trace, `/context`, retrieval, rules,
MCP — but the model fails most free-form agent tasks: the ISC download
failed 5 of 5 (invented file id, a confident "0 stations"), Lab 1.3
produced no passing solver and claimed success, Lab 1.2 used the first pick
as origin time, and the residual-report procedure was ignored. On the
re-check the same day it still failed wherever it had to compute from the
data: the farthest station (2 of 2 wrong), the Lab 1.2 plot (a success
claim with no PNG, then path and syntax loops), the per-phase residuals of
Lab 1.5 (all of −1.12 s blamed on Pg). The handbook's **7B prompts** name
the script or tool, and where a computation is needed they have the agent
run a reference script that **prints the answer** and relay that line:
`fetch_isc_picks.py` (count and farthest station), `plot_travel_times.py`
(largest Pb, smallest Pn, crossover), `japan_event.py` (per-phase mean
residuals). Attendees can run the same scripts with `!`; Lab 1.3's
fallback is `answer_key/eikonal_numpy_diag.py`. Lab 1.4 D–E has no
fallback. On every tier the tutorial runs a 32,768-token window, so R4
sends only the tool families a message names (*python* for `python_exec`,
*file* for `file_write`/`file_edit`, *shell* for `shell_exec`); the
handbook's prompts name them. When an attendee's own prompt gets an answer
without the tool it needed, `/context` shows the tool schemas sent; restart
with `R4_TOOL_SELECTION_STRATEGY=passthrough r4` to send them all (slower,
less history fits). Say this before Lab 1.1 so nobody thinks their laptop is broken,
and have the recorded demos ready. The 3B tier and the larger tiers were
not run in the dry run.

## Before the event

- [ ] Send `00-prework.md` (the attendee environment announcement) about
      two weeks ahead, with the bracketed fields filled.
- [ ] Rehearse the whole of Parts 1–2 **in the console** on a **fresh**
      machine of each supported OS class (plan §7: two rehearsals, one with
      a fresh user). Check that the console (bun or `r4 tui install`) starts
      on each.
- [ ] **Test the live ISC download from the venue network** (same Wi-Fi,
      same day of week if possible). In the console, after `/web`:
      `!.venv/bin/python docs/tutorial/tasks/eikonal/fetch_isc_picks.py --event 621611300 --out docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03`
      must end with `25 stations within 2.5°; farthest JHT at 268 km`. If the network blocks or throttles
      `www.isc.ac.uk`, plan for the synthetic fallback (`data/synthetic-kii`)
      and say so at the start of Lab 1.1.
- [ ] Record every demo (guided task, Lab 1.3, Lab 1.4 A–E, Lab 1.5, Lab 2.2
      run) as a fallback for slow venue networks or slow laptop models.
- [ ] Generate the failure-clinic bundles:
      `!.venv/bin/python docs/tutorial/workflows/make_fault_set.py` → `docs/tutorial/workflows/faults/f1…f4`
      (workflow names `seismic-f1-bad-entrypoint` …, version `1.0.0`
      inherited from `seismic-wf`). Regenerate them after any change to
      `seismic-wf/workflow.json`: bundles generated before 2026-11-23
      carry `"version": "1.0"`, which the current server refuses.
- [ ] Choose the shared skill repository for Lab 2.4
      (`!r4 skill github install <owner>/<repo>/skills/<name>`) and test the
      install.
- [ ] Fill the event line on slide 1, the support channel on the closing
      slide (53), and insert the official FugakuNext slides (official
      RIKEN / R-CCS material only). **Inserting
      slides shifts every slide number** in the lecture cut (slide 55), in the
      Timings table below and in the speaker notes ("slides 12–31",
      "slide 42"): rebuild the deck and copy the new numbers into the table.
- [ ] Offline mirror (USB / local registry) of the container images, the
      model, `docs/tutorial/`, and Python wheels for **matplotlib, pandas and
      numba** (numba is the one most likely to fail on a venue network or an
      unusual platform). The mirror carries the **synthetic** fallback only:
      no ISC data — the repository keeps no copy (maintainer decision
      2026-10-27), so neither does the mirror.
- [ ] Rehearse Lab 1.4 E's agent call of an MCP tool on the current code:
      the trace should show `mcp.hatch-platform-tools.list_models` (Hatch
      registers `platform-tools` as the server `hatch-platform-tools`;
      first-class MCP tools passed the skill limit only after the
      2026-11-23 fix). The prompt names the full tool: asked only to "use
      the platform-tools server", a 7B model called R4's **built-in**
      `list_models` on the re-check — no MCP call, no MCP taint. The answer
      should name the stack's served chat model.
- [ ] Where rehearsal sessions go: console, headless (`r4 -p`) and bridge
      sessions are written under the r4 config home —
      `$XDG_CONFIG_HOME/r4/companion/` (`sessions.db`, `progress/`),
      `~/.config/r4/companion/` when `XDG_CONFIG_HOME` is unset;
      `R4_COMPANION_DB` overrides the database path. Rehearse with a
      scratch `XDG_CONFIG_HOME` to keep them out of your own config. On a
      client from before the fix of this path (the re-check of 2026-11-23),
      headless and bridge sessions went to the real `~/.config/r4` even
      with a scratch `XDG_CONFIG_HOME`: archive those after the rehearsal.
- [ ] Lab 1.3 in rehearsal: expect asks for `cd … && pytest` and
      `python -m pytest` even with the allow rules (a prefix rule covers
      one simple command that starts with its text; the card names the rule
      that did not match). Check that the guard
      `!git status --short docs/tutorial/tasks/eikonal` lists only
      `my_fast.py`.
- [ ] On the `llama3.2:3b` and `qwen3:30b` tiers, check in rehearsal that
      `/context` shows a **32,768**-token window. Since 2026-10-30 R4 budgets
      the window Ollama actually serves (`r4/src/r4/companion/ollama_window.py`,
      used by `context_budget.context_window_for`) instead of the 131,072 in
      its name table; if `/context` shows anything else, report it.
- [ ] Lab 1.4 D: the repository folder already has a tracked `R4.md` (a
      developer briefing), `AGENTS.md` and `CLAUDE.md`, and `r4` loads all
      three. In the public clone attendees use (`R-CCS-HPBD/r4`, whose
      `AGENTS.md`/`CLAUDE.md` are the short export overlays,
      `scripts/public_export/public-overlay/`) that is about 4,500 of the
      8,000-character budget (`R4.md` 2,440 of its own 4,000, `AGENTS.md`
      1,845, `CLAUDE.md` 230; measured 2026-11-23); in the private
      development checkout it is about 7,300 (`AGENTS.md` 3,920, `CLAUDE.md`
      928), which leaves room for one short rule only (the dry run loaded
      7,605 characters, 7,681 with the rule). Re-measure after each public
      export; `/context` shows each loaded file and its size. Attendees append their rule to
      `R4.md`; check in rehearsal that the agent does not overwrite it
      (alternative: a lab subfolder or a tutorial-specific `R4.md`).
- [ ] Rehearse on the **re-pinned** stand-alone image (plan W3, re-pinned
      2026-11-23 to umrs `cf437b53`). The image pinned before (umrs
      `cdb047a8`, 2026-11-06) predates workflow versions (ADR-113), so it
      neither refuses `"1.0"` nor an un-bumped re-upload: a rehearsal on it
      would hide the Part 2 bump steps. `docker images` / `podman images`
      should not list an old `ai4s-standalone-umrs:latest` in use.

## Timings

| Block | Full course (Part 1: minutes from its start) | Hyogo 1.5 h lecture (2026-12-03), minutes |
|---|---|---|
| Opening (slides 1–7) | 30 min | 0–10 (slides 1–6) |
| Part 1: agentic work; model, agent, harness (slides 8–9) | 0–8 | — (folded into the next block) |
| Part 1: three ways to run an agent + boundary check (slide 10) | 8–15 | — |
| Part 1: the whole picture — the harness map (slide 11) | 15–20 | 10–45 (slides 9, 11–31) |
| Part 1: under the hood (model, agent loop, harness, skills, MCP, knowledge; slides 12–31) | 20–55 | (in 10–45) |
| Lab 1.1 guided task (slides 32–33) | 55–65 | 45–60 live demo, slides 32–34 (download, trace, travel-time curve) |
| Lab 1.2 own task (slide 34) | 65–75 | (in 45–60) |
| Lab 1.3 agentic coding (slides 35–36) | 75–90 | — (show the measured numbers, slides 35–36) |
| Lab 1.4 inference environment, A–C (D–E stretch; slides 37–40) | 90–105 | 60–80 live demo, slides 37–39 + Lab 1.5 slide 41 |
| Lab 1.5 compare (slide 41) | 105–112 | (in 60–80) |
| Good practice 112–116 + quiz 116–120 (slides 42–43) | 112–120 | 80–85 (slides 42–43) |
| Q&A / bridge to Part 2 (slide 44) | — | 85–90 (slide 44) |
| Part 2 (slides 44–51) | 3 h | — |

The Hyogo minutes and slide numbers are also on the deck's last slide
(55, the 1.5 h lecture cut); change both together. Skipped in the lecture
cut: slides 7–8, 10, 40 and 45–54.

Part 1 in the full course is now **about 2 h** (it was 1.5 h before the
"under the hood" block). Slack goes, in order, to install stragglers, Lab
1.4 D–E, re-running the RAG on/off check, then the optional slide (54:
when data leaves — external models and remote tool servers). Companion
reading for the block: `04-background-model-agent-harness.md`; each of its
mechanisms is tagged as a general agent-harness pattern or R4-specific, as
on the slides.

Part 2 has a 10-minute break at minutes 70–80 but no break slide: announce
it from slide 48 (Lab 2.2), whose last line says so.

In the Hyogo demo, run the download first (it can be slow); while the
knowledge pack indexes (minutes on CPU), show Lab 1.5 with a solver that is
already fast:
`/code run docs/tutorial/tasks/eikonal/japan_event.py --timeout 120 -- --impl answer_key.eikonal_numba --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03`
(results go to `docs/tutorial/tasks/eikonal/local-run/kii-channel-2021-12-03-ak135/`).

**`/code run` limits.** It stops a run after 60 s unless `--timeout N` is
given, written before the `--` (after it, the option goes to the script);
the console then waits up to N + 10 s and shows that number (`running (up
to 130 s)` for `--timeout 120`, 70 s for the default)
(verified live: `--timeout 150` finished an 84.7 s run; the 60 s default
kills cleanly). While it runs, chat messages wait for it, and the output
appears only at the end. The handbook therefore keeps every run someone
wants to watch (the 1 km grid, Lab 1.5 with a slow solver, `run_local.py`
in Part 2) in `/term`.

## Expected answers

- **Lab 1.1:** 25 stations within 2.5°; farthest **JHT, ~268 km** (the
  downloader's last line: `… 25 stations within 2.5°; farthest JHT at
  268 km`). Picks:
  Pg and Pb up to 128 km, Pn from 132 km (JKS). Synthetic: 30 stations,
  farthest 275 km.
- **Lab 1.2:** crossover **~130 km** (last Pb 128 km, first Pn 132 km);
  `plot_travel_times.py` prints `largest Pb: JJS at 128 km · smallest Pn:
  JKS at 132 km · crossover ≈ 130 km`. Synthetic: ~102–110 km (`… S10 at
  102 km · … S11 at 110 km · crossover ≈ 106 km`). Stretch, our
  arithmetic: the one-layer formula with h = 28 km, v2 = 7.9 km/s gives ≈ 195 km for v1 = 6.7 km/s and
  ≈ 147 km for v1 = 5.9 km/s — longer than observed, because the formula
  puts the source at the surface (this one is 16 km deep, closer to the
  Moho) and has one crustal layer. The discussion matters more than the
  number.
- **Lab 1.3:** the acceptance commands pass; max |ΔT| = 0 for both answer
  keys (`answer_key/eikonal_numba.py`, `answer_key/eikonal_numpy_diag.py`).
  Workstation timings on the 1.26 M-node grid: pure Python 14.6 s, NumPy
  1.40 s (≈ 10×), Numba 0.24 s (≈ 60×); 1 km grid 117 s vs 1.5 s (≈ 75×);
  `bench.py --sizes 21 41 61`: Numba 56–62×.
- **Lab 1.4 question:** **KRSO-1D v2** (RM-1), **Moho 28 km**, **mantle
  7.9 km/s**, reject when **|residual| > 2.5 s** (PQ-3); files 01 and 02.
  Without the pack a model can only guess a public model and a textbook
  Moho. **Lab 1.4 D:** the report should name KRSO-1D v2, cite the ISC, and
  flag **JKS** (Pn at 132 km, PQ-5 requires > 140 km) for review. With
  KRSO-1D v2 no pick exceeds the PQ-3 limit (largest |residual| ≈ 1.2 s, JKN2,
  in the 2026-10-27 run); 25 accepted stations > 8 (PQ-7).
- **Lab 1.5 (2 km grid):** ak135 mean **−1.12 s**, RMS **1.32 s**; by
  phase against ak135, Pn about **−1.4 s** (−1.39 s), Pb about −1.0 s —
  `japan_event.py` prints `per phase: Pg +0.09 s (3) · Pb -1.00 s (6) ·
  Pn -1.39 s (16)`, the line 3B/7B attendees paste into the prompt;
  KRSO-1D v2 **+0.04 s / 0.46 s**. Ours − ISC's ak135 residual: −0.36 s at
  2 km, −0.18 s at 1 km (ak135 at 1 km: −0.94 s / 1.14 s). Synthetic:
  ak135 −1.21 s / 1.38 s (2 km); KRSO-1D v2 at 1 km −0.13 s / 0.17 s.
- **Part 2 report (synthetic, 4 km grid, NumPy, 54 s locally):** ak135
  RMS 1.48 s (mean −1.30 s), best 0.21 s (mean −0.01 s); Moho 26 and 28 km
  tie. Real picks at 2 km for reference: best of 162 models 5.7 / 6.5 /
  Moho 26 / 7.9 km/s, RMS 0.44 s; synthetic best 5.9 / 6.5 / Moho 26 / 7.9,
  0.14 s.
- **Quiz (slide 43):** Q1 no — that knowledge is in your documents, which
  the harness (RAG) puts in front of the model; Q2 only as right as the
  tests — also check the benchmark's max |ΔT| and one real case; Q3 the
  model is too slow along these paths, or the location / origin time is
  off.

Teaching points to land: ak135 is about 1 s too slow along these paths
(Pn); Moho depth trades off against lower-crust velocity (several models
within 0.02 s); best values at the edge of a search range mean "extend the
range", not "found it"; even with the true model the residual is not zero
(first-order scheme + picking noise); origin time and hypocentre were held
fixed at the ISC solution.

## Failure clinic key

Attendees run each bundle with `/workflow upload docs/tutorial/workflows/faults/<fault>`
and `/workflow run seismic-<fault> --param bucket=<b>`, then read
`/workflow results <id>` and `/job <id>`. The loop after the fix is **fix,
bump the patch version (`1.0.0` → `1.0.1`), upload, run**: a fixed bundle
uploaded at the same version is refused with `version_exists` — the most
likely "new" failure in the room, so name it before they start.

| Bundle | Symptom | Fix |
|---|---|---|
| f1-bad-entrypoint | `search_low` fails before running: `module 'steps' has no attribute 'ModelSearchSteps'` | `steps:ModelSearchStep` |
| f2-missing-key | `search_high` cannot read `picks.csv` (the error names the key and the bucket) | `picks_key: p_picks.csv` |
| f3-timeout | `search_low` exceeds its 5 s budget (`debug_delay_seconds: 30`); the run turns "failed" only after `search_high` ends, so it looks stuck for a minute | remove the delay or raise `timeout_seconds` |
| f4-lost-parents | `rank` starts at once, finds no scores: the error reads `StopIteration` (at `next(...)`; on a server before 2026-11-23 the error text was empty) | `depends_on: ["search_low", "search_high"]` |

The run name is the manifest's: `/workflow run seismic-f1-bad-entrypoint`,
not the folder name (clients before 2026-11-23 registered the folder
name, and these run lines returned 404). All four pass `r4 workflow lint` —
make that point; its only output is the `name_differs_from_folder`
warning. **One workflow at a time per laptop:** in-process steps share the
umrs container, and with seven runs at once a step took ~400 s instead of
~50 s. A failed run is failed once (a server before 2026-11-23 requeued it
up to four times, its status flapping between failed and submitted). f1, f2 and f4 were
reproduced with `run_local.py` on 2026-10-27 (locally f2 fails earlier,
when `run_local.py` stages the missing file); f3's timeout is enforced by
the server only, so **check f3 on the stack in rehearsal**.

## Console mapping and its gaps (checked against the code, 2026-10-27; approvals and instructions rows 2026-10-29; revised after the dry run, 2026-11-23)

| Task | In the console | Gap — what to do |
|---|---|---|
| Connection check | `/source` (pick `standalone`), `/health` | no `/doctor` in the console: `./r4-local doctor` outside |
| Settings, skills, MCP at a glance | Ctrl+P → "Open pane: Settings" | typing `/settings` does not open the pane; F7 is not bound |
| Chat model | `/models`; `/models default <name>` saves | no download wizard: `/term` → `deploy/standalone/standalone.sh model pull NAME && deploy/standalone/standalone.sh model register NAME` — `pull` alone leaves `/models default NAME` failing ("unknown or unprovisioned model"); `register` replaces the stack's single chat endpoint (`standalone-chat`); never `!` (no timeout, floods the context) |
| Tool trace | Ctrl+O; F9 Activity tray | — |
| Approvals | y once / a this session / n no; Shift+Tab cycles the mode (chat → plan → autopilot); `/settings rules`; the card's first line gives the reason (`[ask: chat mode: …]`, `[fence: …]`) | headless: `r4 --yolo -p …` = autopilot (asks auto-approved and audited, a `mode: autopilot (--yolo)` line on stderr, deny rules hold, deletions refused); without `--yolo`, `r4 -p` runs in `--mode` (default chat): read-only tools run, an ask is refused with a hint on stderr. A durable allow goes in `~/.config/r4/permissions.json` (a repository's `.r4/permissions.json` can only ask or deny) |
| ISC download | `/web` (allowlist with `www.isc.ac.uk`, or public), then chat | `web_fetch` strips to text: tell the agent to save raw data with Python or curl. `/web` limits only `web_fetch` / `web_search` unless `/sandbox on` — then the sandbox's egress proxy applies the same choice to shell and Python, so the allowlist must hold `www.isc.ac.uk` (`r4/src/r4/companion/web_access.py`, module docstring) |
| Coding task | `/code on`, then chat; acceptance with `!EIKONAL_IMPL=my_fast .venv/bin/python -m pytest -q docs/tutorial/tasks/eikonal/test_eikonal.py` | `/code test` runs the whole project root, not one file — do not use it. Allow rule: `shell_exec(prefix:EIKONAL_IMPL=my_fast pytest)` — a prefix rule matches one simple command that starts with its text: `cd … &&`, `python -m pytest`, `;`, pipes, `$( )`, backticks and redirections never match (before 2026-11-23 a chained `…; touch y` did); the prompt tells the agent to pass `cwd`. Attendees answer **n** to writes on `test_eikonal.py`/`bench.py` and never **a** on `file_write`; on 3B/7B hand out `answer_key/eikonal_numpy_diag.py` and teach the cards |
| Run a script | `/code run <file> --timeout N -- <args>` (cwd = repository folder) | 60 s unless `--timeout N` before the `--` (see Timings); runs someone watches go in `/term`. If a script cannot import numba or matplotlib, `r4` was started without the activated `.venv`. `run_local.py` writes `./local-run` in the repository folder and, since 2026-11-23, no `__pycache__` into the bundle |
| Long output | `/term`, click the pane, run; click the chat column, `/term share [N]` | the pane takes every key (no keyboard way out): attendees who type `/term share` into the shell need to click the chat column first. `!` runs a login shell and sends all output to the model — keep it for short output and call `.venv/bin/python` |
| Knowledge ingest | `!r4 rag bulk-upload docs/tutorial/data/knowledge-pack/en --project default` (human action; also `r4 knowledge bulk-upload`); on an old server (500 on every file) `!r4 knowledge graph-ingest default --file docs/tutorial/data/knowledge-pack/en --project default` (5 docs / 9 chunks, ~80 s on the dry run) | the agent's `knowledge_ingest` is refused with `409 proposal_required` unless a graph-extension proposal was approved: propose → approve → decide → `knowledge_ingest(proposal_id)`, two or three cards — a stretch, which small models often fail; `/rag upload` takes one file |
| RAG on/off | off = chat before ingest; `/rag <question>`; `/knowledge <query>`; `/rag router on` (this session; `off`, `default`) | since the server fix of 2026-11-23 the whole two-part question is answered in `/rag` too (both halves with `[n]` citations on the re-check; the first dry run abstained: lexical coverage 0.42 < 0.5 over the top passage); the handbook keeps the halves as two `/rag` lines as the reliable path (0.89 and 0.81). Re-test the full question after any cutoff change. With the router off the agent may still call `search_docs` — take the "off" arm before ingesting |
| Tokens | `/cost`, `/context` | `/context`: window (32,768, what the server accepts) vs budget (25,395, what R4 fits a request into), then the last request part by part (instruction files with sizes, skills, tool schemas sent vs callable, history kept k of m, retrieval, reserve), then the session totals (summed, so above the window). On ≤ 32k windows R4 sends only the tool families the message names (`R4_TOOL_SELECTION_STRATEGY=passthrough` sends all). `/usage` shows server-side usage, not the session |
| Instructions, skills | ask the agent to add the rule to the existing `R4.md`; `!mkdir -p .r4/skills && cp -r …`; restart (skills are scanned at session start; `R4.md` is re-read every turn); `/skills` | `/context` lists the loaded instruction files with their sizes; the repository's own `R4.md`, `AGENTS.md`, `CLAUDE.md` are always loaded; the notice `✦ skill on: residual-report (keyword …)` (and the `⚙ … · skills: …` line) names a skill switching on, and `/skills` marks active skills with ● — on a client without the notice (the re-check of 2026-11-23 saw none) `/skills` is the only proof; the residual report needs the Lab 1.1 picks (else `synthetic-kii`); skills by URL not supported (`!r4 skill github install owner/repo/skills/name`); no custom slash commands — package the task as a skill |
| MCP | `/term` for the Hatch recipe; `/mcp`, `/mcp tools` | `/mcp register` only prints a hint (`r4 mcp register <name> --url <url>` is the CLI form); the agent's tool is `mcp.hatch-platform-tools.list_models` — plain `list_models` is R4's built-in tool, so the prompt names the full tool; a server in a local `mcp.json` is not visible to the agent until registered (Hatch recipe, or its toggle in the `/mcp` pane, which needs a proxy URL the umrs container can reach); `localhost` URLs resolve inside the umrs container |
| Session | `/export file.md`, `/retry`, `/rewind` (Esc Esc), `/sessions export [id]` | no path argument for `/sessions export` (writes `r4-session-<id8>.md`) |
| Buckets, files | `!r4 bucket create default seismic`, `!r4 bucket list`, `!r4 files upload … --bucket …`, `!r4 files download …` | no bucket commands in the console; `/files upload` has no bucket option |
| Workflow lint | `!r4 workflow lint <dir>` | no console form; checks the version format; warns `name_differs_from_folder` (expected for every tutorial bundle) |
| Workflow run | `/workflow upload <dir>`, `/workflow run <name> --param bucket=<b>`, `/work` (Alt+W graph), `/workflow status / results / list / show` | runs take the `name` in workflow.json (`seismic-model-search`, `my-seismic`, `seismic-f1-…`), not the folder; `--wait` is capped at 20 s — watch the Work pane, or `/term` → `r4 workflow watch <id>` (draws the step graph with statuses since 2026-11-23; on an old server every step sits at the top level, ○); `/workflow list` lists registered workflows, not runs |
| Workflow versions | `/workflow run NAME` (highest) or `NAME@X.Y.Z`; `/workflow versions NAME`; the upload line prints `name@version` | each edited re-upload needs a bump (Labs 2.3, 2.4, 2.5); re-running an unchanged version works (it failed silently on a server before 2026-11-23) |
| Workflow logs | `/workflow logs <id>` (or `r4 workflow logs <id> [--step NAME] [--tail N]`), `/workflow results <id>`, `/job <id>`, `/term` → `./r4-local logs umrs` | per-step logs of a run since 2026-11-23; the server's own log is `./r4-local logs umrs` |

## Other sharp edges

| Where | What happens | What to do |
|---|---|---|
| Knowledge upload | graph extraction by the local model: minutes on CPU | start Lab 1.4 B early; watch F9 and `/rag docs` |
| Japanese knowledge pack | the default `e5-base-v2` is English-only: on the JA pack it ranks the PQ-3 rule section 15th of 17 (EN pack: 4th); `multilingual-e5-base` ranks it 3rd (`background/embedding_probe.json`) | since 2026-11-30, start with `STANDALONE_MULTILINGUAL=1 ./r4-local up`: it stages the bundled multilingual model locally (older images have a network fallback) and selects separate **me5b**, preserving e5 and every volume. Re-ingest the **JA pack** into me5b before querying; existing e5 vectors are not translated. Check the cited passages. English pack/question remains only a diagnostic fallback, not the preferred path |
| Plotting, Numba | `python_exec` runs on the host with your rights (the OS sandbox is off by default; `/sandbox on` confines it) | pre-work installs matplotlib + pandas + numba into `.venv`; without numba the NumPy route still works |
| ISC data | real picks are downloaded live; the repository keeps no copy (`data/*` is gitignored; decision 2026-10-27) — only slide 6's two figures show them, as images with the citation (2026-11-05) | cite *International Seismological Centre (2026), On-line Bulletin, https://doi.org/10.31905/D808B830* on every slide, report and figure; network down → `data/synthetic-kii`, always called synthetic |
| Solver accuracy | first-order fast sweeping: ~0.25 s bias at 2 km grid spacing, about half at 1 km; non-zero residual even with the true model | expected; use it to teach grid convergence |
| Fenced approval cards | after the agent downloads data with python or curl, or calls an MCP tool, a call that copies ≥ 24 characters of that output asks with a `fenced: <reason> — this call only` row, and offers no `a` / `p` (handbook 04, §11; fixed 2026-10-30) | expected: read what the call does, then `y` (this call) or `n` |
| Workflows | dev profile only: steps run in-process, nothing from `requirements` installed (stdlib + NumPy available, no Numba, no matplotlib); hardened profile cannot launch steps | keep the bundle's NumPy solver; keep the quickstart's dev profile |
| Console | needs `bun` (or the release binary via `r4 tui install`), else the line interface without panes | make sure it is installed in pre-work |
| Workflow versions (Part 2) | since ADR-113 (2026-11-08) `version` must be `MAJOR.MINOR.PATCH` and a stored version is immutable; the bundle carried `"1.0"` until 2026-11-23, so every upload was refused | bundle and handbook now say `1.0.0`; every lab re-upload has a bump step; `version_exists` is in the Lab 2.5 "Where to look" table |
| `japan_event.py` output | until 2026-11-23 it wrote `residuals.csv` and `comparison.png` into `--data`, overwriting the tracked `synthetic-kii` reference files | now writes to `--out` (default `tasks/eikonal/local-run/<data>-<model>/`, ignored); `--out <data>` restores the old place. If an attendee's clone shows `synthetic-kii` as modified, `git checkout` that folder |
| Restart steps | `/quit` alone only opens a confirm prompt for 3 s | `/quit`, then **Ctrl+Q** (or Ctrl+Q twice) |

## Not yet verified live

Parts 1–2 were walked live on 2026-11-23 on a stand-alone stack with
`qwen2.5:7b`, lane by lane (ledger 365), and the handbook was rewritten to
the fixes that followed. Still open:

- **A re-verification run on the fixed code** (the published image
  re-pinned, or `STANDALONE_BUILD=1`): the RAG upload, the second run of a
  version, `watch`'s graph, f3/f4 texts and the console's `/rag router`
  were fixed after the dry run and tested in code only.
- **The v3 console's rendering** — the Settings pane, Ctrl+O, F9, the
  approval cards as drawn, `/web`, `/sandbox`, `/term` and `/term share`:
  the dry run drove the companion and read its event stream, so the data
  are known to be there, not how they look.
- **Lab 2.4** (agent co-author and debug) and the Lab 1.4 D agent edit of
  `R4.md`: not run.
- **The 3B and the larger tiers**: every model finding above is for
  `qwen2.5:7b`; the `model pull` + `register` swap of Lab 1.1 was not run.
- **Headless `--yolo`** beyond Lab 1.3, and Part 2 on real ISC picks (the
  dry run used `synthetic-kii`).
- **The full two-part RAG question** after any cutoff change.
- **Windows 11 + WSL2** — not tested.
- **f3-timeout** — server-side only; whether the timed-out step's thread
  keeps running is not visible from the client.
