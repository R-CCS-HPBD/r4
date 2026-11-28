# Part 1 labs — agentic work (labs ~65 min of the ~2 h Part 1)

Dated 2026-10-29, revised 2026-11-23 (checked against the code again: model
register, allow rules, knowledge ingest, long runs; then walked live on the
7B tier and rewritten to match the fixes of that dry run; after the
re-check the same day, Labs 1.1, 1.2 and 1.5 got reference scripts that
print the answer for the 7B tier) · R4 + UMRS tutorial · EN ([日本語](../ja/01-part1-labs.md)) ·
Part 1 section of `slides/tutorial-r4-umrs.en.pptx` (labs: slides 32–43) ·
background reading:
[04-background-model-agent-harness.md](04-background-model-agent-harness.md)

Every step here was checked against the code on 2026-10-29 and walked live
on a stand-alone stack with `qwen2.5:7b` on 2026-11-23; the timings and
residuals were measured on a workstation (full answer key:
`docs/tutorial/data/README.md`). **Everything happens inside the R4
console.** Open it once, from the repository folder — the clone, where
`./r4-local` is (not its `r4/` subfolder, which has no `.venv`):

```bash
source .venv/bin/activate
r4
```

## Console cheat sheet

| To… | In the console |
|---|---|
| check the connection | `/source` (pick `standalone`), `/health` |
| see settings, skills, MCP tools | **Ctrl+P** → "Open pane: Settings" (typing `/settings` does not open it; F7 is not bound) |
| choose the chat model | `/models` (picker); `/models default <name>` saves it |
| download another model | `/term`, then `deploy/standalone/standalone.sh model pull <name> && deploy/standalone/standalone.sh model register <name>` (register replaces the stack's one chat model) |
| see every tool call | **Ctrl+O** (verbose trace); **F9** Activity tray (Agent / Tools / Events) |
| answer a tool approval | **y** once · **a** for the rest of the session · **n** no (the agent is told you said no; the tool stays available); **a** is not offered for the always-ask tools; **Shift+Tab** cycles the mode (chat → plan → autopilot) |
| allow web access | `/web` (off / allowlist / public) — it filters `web_fetch` and `web_search` only, unless `/sandbox on` |
| coding mode | `/code on`; run a script: `/code run <file> --timeout N -- <args>` (cwd = repository folder; stops after 60 s unless `--timeout N`, written before the `--`; the console holds chat and prints the output at the end, so runs you want to watch go in `/term`) |
| a short shell command | `!<command>` — runs in the workspace in a login shell; the output also goes to the model. Call `.venv/bin/python`, not bare `python` |
| long or interactive output | `/term` (a terminal pane; click it to type there). The pane takes **every** key: click the chat column to type in the console again, then `/term share [N]` hands the last N lines to the agent |
| knowledge (RAG) | `!r4 rag bulk-upload <folder> --project default` (a folder) · `/rag upload <file>` (one file) · `/acquisition [off|extend <graph>]` · `/rag docs` · `/rag <question>` · `/knowledge <query>` (bare `/knowledge`: status card) · `/rag router on` (retrieval into every chat turn, this session; `off`, `default`) |
| tokens and context | `/cost` (turns, prompt, completion tokens, summed over the session) · `/context` (the window, R4's working budget, and what the **last request** was made of; Lab 1.1 step 7) |
| one prompt without the console | `r4 -p "…"` runs in chat mode: read-only tools run, anything that would ask is refused, with a hint · `r4 --yolo -p "…"` runs in autopilot (it says so on stderr; deny rules hold; deletions are refused) |
| skills, MCP | `/skills` (`/skills on <name>`) · `/mcp`, `/mcp tools` |
| saved permission rules | `/settings rules`; or edit `~/.config/r4/permissions.json` (Lab 1.3) |
| workflows (Part 2) | `/workflow …` · `/work` (Alt+W: graph) |
| keep or undo | `/export <file>.md` (bare `/export` previews) · `/retry` · `/rewind` (or Esc Esc on an empty prompt) · `/sessions export [id]` |
| leave / restart | `/quit`, then **Ctrl+Q** to confirm (or Ctrl+Q twice within 3 s), then `r4` again in the same terminal |

A plain terminal is needed only for `./r4-local up/status/doctor`.

**On a small model (3B or 7B, the 16 GB tier).** The dry run on
`qwen2.5:7b` showed what to expect: a small model follows a prompt that
names the script or the tool, and fails most free-form multi-step tasks
(it invents file ids, claims success it did not check, or loops), and it
gets wrong anything it must compute from the data itself (the farthest
station, a per-phase mean). Labs 1.1, 1.2 and 1.5 therefore have a **7B
prompt** that does the planning for the model: it has the agent run a
**reference script that prints the answer** and relay that line, and you
can run the same script yourself with `!`. Lab 1.3 has an **answer-key
solver** to copy. Lab 1.4's A–C are your own console commands; its stretch
D–E has no fallback — compare with the checklist given there. Use them
without guilt: the point of
Part 1 is to see the harness (approvals, trace, context, retrieval, rules),
and that works the same with a small model. One more reason to name the
tool: on a window of 32k tokens or less, R4 leaves out of each request the
tool **families your message does not name** — *file* (`file_write`),
*python* (`python_exec`), *shell* (`shell_exec`), *web*, *knowledge* … —
so that the conversation still fits; reading, searching, asking you and
answering are always there (`R4_TOOL_SELECTION_STRATEGY=passthrough r4`
sends everything). `/context` shows how many tool schemas the last request
carried.

**The subject: seismic first arrivals.** A P wave is the first wave an
earthquake sends to a seismometer. You will download the observed P arrival
times of a real earthquake, make a 3-D travel-time solver fast with the
agent, and compare the solver's prediction with the observations.

**The event:** 2021-12-03, Kii Channel (off Wakayama), ISC event
**621611300** — mb 5.2, 16 km deep, about 70 km from Kobe, no casualties.
The picks come from the ISC Bulletin. Cite it wherever you use them:
**International Seismological Centre (2026), On-line Bulletin,
https://doi.org/10.31905/D808B830.** The repository holds **no copy** of
these data: you download them live in Lab 1.1. Without a network, use the
**synthetic** fallback `docs/tutorial/tasks/eikonal/data/synthetic-kii/`
(an invented event, 30 stations) and say that it is synthetic.

## Lab 1.1 — guided task (10 min, slides 32–33)

1. `/source` — pick `standalone`; `/health` — all green?
2. **Ctrl+P** → **Open pane: Settings**. Look at the connection
   (`localhost:8080`), the skills and the MCP tools.
3. `/models` — pick the chat model. The quickstart already downloaded and
   registered one for your memory size. To try another (here
   `llama3.2:3b`; pick one your memory allows): `/term`, click the pane,
   then

   ```bash
   deploy/standalone/standalone.sh model pull llama3.2:3b && deploy/standalone/standalone.sh model register llama3.2:3b
   ```

   (`pull` only downloads; `register` makes the model visible to `/models`.
   Do not use `!` for this — no timeout, and the output floods the model's
   context.) Click the chat column, then `/models default llama3.2:3b`.
   The stack serves **one** chat model: `register` replaces the previous
   one, so register your original model again to go back.
4. **Ctrl+O** — verbose transcript: every tool call is shown. **F9** opens
   the Activity tray.
5. `/web` — turn web access on: `public`, or `allowlist` with
   `www.isc.ac.uk` added. `/web` filters only the agent's `web_fetch` and
   `web_search`; with the OS sandbox off (the default) the Python/curl
   download below is not filtered by it at all — with `/sandbox on` it
   follows the same choice.
6. Ask:

   > Download the P-wave picks for ISC event 621611300 (Kii Channel,
   > 2021-12-03) from the ISC Bulletin, keeping the first P per station
   > within 2.5°. Save the raw data with Python or curl, not with
   > web_fetch. Save event.json and p_picks.csv in
   > docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03. Then tell me
   > how many stations there are and which one is farthest. Cite it as: International Seismological Centre (2026), On-line
   > Bulletin, https://doi.org/10.31905/D808B830.

   The agent asks before it runs a tool: **y** once, **a** for the rest of
   the session, **n** no — the agent is told
   you said no and can try another way (**Shift+Tab** cycles the mode:
   chat → plan → autopilot). The card's first line says why it asks, e.g.
   `[ask: chat mode: tools that change files or run commands ask]`.

   **7B prompt** (the free-form one above failed 5 of 5 times on
   `qwen2.5:7b`: an invented file id, then a confident "0 stations"):

   > Run `.venv/bin/python docs/tutorial/tasks/eikonal/fetch_isc_picks.py
   > --event 621611300 --out docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03`
   > with shell_exec and tell me the last line it prints. Cite it as: International Seismological Centre (2026), On-line
   > Bulletin, https://doi.org/10.31905/D808B830.

   The citation is spelled out because, asked only to "cite the ISC
   Bulletin", `qwen2.5:7b` never gave the DOI (2026-11-23).

   The script ends with a summary line, `… 25 stations within 2.5°;
   farthest JHT at 268 km`; the model only has to relay it. (Asked to find
   the farthest station in the CSV itself, `qwen2.5:7b` named the wrong one
   in 2 of 2 runs on the re-check of 2026-11-23.)

7. `/context` — what the model was sent. The first lines are two numbers
   that are easy to confuse: the **context window** (32,768 tokens: what
   the model server accepts) and R4's **context budget** (25,395: the
   window × 0.90 − a 4,096-token reserve for the reply; R4 fits every
   request into this and compacts older turns when a request would pass
   80 % of it). Then the **last request**, part by part: the system prompt, the instruction
   files (each `R4.md` / `AGENTS.md` / `CLAUDE.md` loaded, with its size;
   Lab 1.4 D), the turn context with the active skills, the **tool
   schemas** (how many the request carried, how many may run this turn),
   the history (kept *k* of *m* messages), retrieval, your message and the
   reply reserve. The tool schemas are usually the biggest part. Last come
   the **session totals** — summed over every model call, so they soon pass
   the window; `/cost` shows the same sums. When older turns no longer fit,
   the trace says `history: kept k of m messages` with the fixed costs, not
   a silent "compacted".

Expected: **25 stations; the farthest is JHT, about 268 km away.** Check it
yourself (the last rows are the farthest; `distance_deg` × 111.2 km):

```text
!tail -3 docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03/p_picks.csv
```

The agent fetches with `python_exec` (urllib) or `shell_exec` (curl) from
the ISC FDSN event service
(`https://www.isc.ac.uk/fdsnws/event/1/query?eventid=621611300&includearrivals=true`),
or finds the reference downloader (the 7B prompt names it). If it gets
stuck, run the reference downloader yourself; it prints the same summary
line:

```text
!.venv/bin/python docs/tutorial/tasks/eikonal/fetch_isc_picks.py --event 621611300 --out docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03
```

(`!` runs a login shell, which can put another `python` ahead of the
activated one — macOS especially — so the examples call `.venv/bin/python`.)

No network? Use `docs/tutorial/tasks/eikonal/data/synthetic-kii/`
(synthetic: 30 stations, the farthest at 275 km).

Read the trace (**Ctrl+O**): which URL did it fetch, which tool did it run,
does the answer follow from what it saw? Each tool call is one round, and
each round is one model call. R4 marks what the agent downloads with python
or curl, and the files it saves, as web content: a later call that copies
from it asks you, for that call only (R4's taint fence, handbook 04, §11).
Whether the data are right is still yours to check.

## Lab 1.2 — your own task (10 min, slide 34)

> With python_exec, using docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03, plot the
> P travel time (pick time minus origin time) against epicentral distance
> in km, with one marker per phase (Pg, Pb, Pn). Save it as
> travel_times.png and estimate the distance where Pn starts to arrive
> first.

(Pg: the direct wave in the upper crust · Pb: along the lower crust · Pn:
refracted just below the Moho.) All three are **P** waves. A small model
may call Pn an "S-wave" (`qwen2.5:7b` did, 2026-11-23): that is wrong —
S picks are not in this file.

**7B prompt** (on `qwen2.5:7b` the prompt above failed every time: once
it took the first pick as the origin time; on the re-check of 2026-11-23
one run claimed success with no PNG written and another looped on paths
and syntax errors — a small model cannot write a working plotting script):

> Run `.venv/bin/python docs/tutorial/tasks/eikonal/plot_travel_times.py
> --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03` with
> shell_exec and tell me what it prints.

`plot_travel_times.py` is the reference script: it plots travel time
(pick time − `origin_time` from `event.json`) against `distance_deg` ×
111.195 km, one marker per phase, writes `travel_times.png` into
`docs/tutorial/tasks/eikonal/local-run/<data folder>/` (ignored by version
control; `--out <folder>` picks another), and prints the largest Pb, the
smallest Pn and the crossover distance. The model only relays that line.
**Answer key** — run it yourself if the agent stalls, or to check its
claim (the PNG must exist):

```text
!.venv/bin/python docs/tutorial/tasks/eikonal/plot_travel_times.py --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03
```

It prints `largest Pb: JJS at 128 km · smallest Pn: JKS at 132 km ·
crossover ≈ 130 km` (synthetic set: `… S10 at 102 km · … S11 at 110 km ·
crossover ≈ 106 km`).

Expected: Pg and Pb up to 128 km, the first Pn at 132 km (station JKS) — a
crossover distance (where Pn starts to arrive first) of **about 130 km**. (Synthetic fallback: about 106 km, between
102 and 110 km.)

Then iterate (on 3B/7B, skip this or expect failures): "With
python_exec, label the farthest station." · "With
python_exec, fit a straight line to the Pn picks and print its slope as an
apparent velocity." (The inverse of the Pn slope is the uppermost-mantle
velocity, about 8 km/s.) Every prompt names `python_exec` because the
32k-window tool filter (top of this page) looks at each new message on its
own: "Label the farthest station" alone names no tool family, and the
request would go out without `python_exec`.

The built-in `analysis` skill is loaded by words like *plot* and *pandas*;
its `python_exec` tool runs Python **on your machine, with your own permissions**:
R4's OS sandbox is off unless you turn it on (`/sandbox on`; ADR-101).
`ModuleNotFoundError: matplotlib` means pre-work step 5 was skipped.

*Stretch:* the knowledge pack's primer (`05-domain-primer-seismic-travel-times.md`)
gives the crossover distance for one layer over a half-space,
x = 2h √((v2 + v1) / (v2 − v1)). Ask the agent to compute it with
KRSO-1D v2's values (h = 28 km, v2 = 7.9 km/s, and v1 = 5.9 or 6.7 km/s)
and compare with your plot. Why do they differ? (The formula puts the
source at the surface — this one is 16 km deep — and has one crustal layer,
not two.)

## Lab 1.3 — agentic coding: make the 3-D solver fast (15 min, slides 35–36)

`docs/tutorial/tasks/eikonal/eikonal_slow.py` solves the eikonal equation
|∇T| = 1/v (first-arrival travel time T, velocity v) on a 3-D grid with the
fast sweeping method. It is correct but written in plain Python loops. The
tests and the benchmark are the **acceptance check**: you do not have to
read the agent's code to know whether it is right.

Switch on coding mode with `/code on`, then ask:

> Work in docs/tutorial/tasks/eikonal. eikonal_slow.py is correct but too
> slow for a regional 3-D grid. Write the file my_fast.py with the same
> `solve()` signature. It must pass `EIKONAL_IMPL=my_fast pytest test_eikonal.py`,
> and `python bench.py --impl my_fast --sizes 21 41 61` must show max |ΔT|
> below 1e-6. Run both with shell_exec and cwd set to that folder — no
> `cd` in the command. Explain what you changed and why it is faster.

Answer each card yourself, and read it: the agent may write only
`my_fast.py`. Answer **n** to a write to `test_eikonal.py` or `bench.py` —
they are the acceptance check — and **never answer `a` on `file_write`**:
`a` lets every later write through without a card, and on the dry run a
small model under autopilot replaced both files with stubs and then
reported success.

Then run the acceptance check **yourself**, starting with the guard:

```text
!git status --short docs/tutorial/tasks/eikonal
!EIKONAL_IMPL=my_fast .venv/bin/python -m pytest -q docs/tutorial/tasks/eikonal/test_eikonal.py
!.venv/bin/python docs/tutorial/tasks/eikonal/bench.py --impl my_fast --sizes 21 41
```

The guard must list only `?? docs/tutorial/tasks/eikonal/my_fast.py` (a
new file); a line with ` M` means a tracked file was changed — undo it
with `!git restore <that file>` before you trust the tests
(`!git diff --stat docs/tutorial/tasks/eikonal` shows how much changed).

**On 3B/7B:** do not expect a passing solver — on `qwen2.5:7b` all five
attempts failed. Watch the facilitator's recorded run, or take the answer
key as your `my_fast.py` and spend the time on the cards and the rule
below:

```text
!cp docs/tutorial/tasks/eikonal/answer_key/eikonal_numpy_diag.py docs/tutorial/tasks/eikonal/my_fast.py
```

(`eikonal_numba.py` is the faster key; it needs numba.)

Tired of approving the tests every time? One line in your **user** rule
file `~/.config/r4/permissions.json` pre-approves them (optional):

```json
{"allow": ["shell_exec(prefix:EIKONAL_IMPL=my_fast pytest)", "shell_exec(prefix:python bench.py)"]}
```

A prefix rule matches only when the command **starts** with that text, and
only for **one simple command**: `cd … && pytest`, `python -m pytest`,
`pytest x; touch y`, pipes, `$( … )`, backticks and redirections still
ask — that is why the prompt tells the agent to pass `cwd` instead of `cd`.
When a rule did not match, the card says so (`allow rule … did not match
…`). The rule covers the **agent's** `shell_exec` calls, not your own `!`
lines (those never ask). It also assumes the activated venv: `python` and
`pytest` in the agent's command are the `.venv` ones only if you started
`r4` after `source .venv/bin/activate`.

A checked-in `.r4/permissions.json` in a repository can only ask or deny,
never allow (handbook 04, §11).

(`/code test` runs the whole project's tests, not one file — do not use it
here.) Measured on a workstation (one solve of the real event's grid, 2 km
spacing, 31 × 174 × 234 = 1.26 M nodes):

| Solver | One solve | Speed-up |
|---|---|---|
| `eikonal_slow.py` (pure Python) | 14.6 s | — |
| NumPy, diagonal planes | 1.40 s | ≈ 10× |
| Numba (same loops, compiled) | 0.24 s | ≈ 60× |

On a 1 km grid (9.9 M nodes): pure Python 117 s, Numba 1.5 s. Try the 1 km
grid in the terminal pane — it can run long — and hand the output to the
agent:

1. `/term`, then click the pane.
2. Run (one line):

   ```bash
   .venv/bin/python docs/tutorial/tasks/eikonal/japan_event.py --impl my_fast --h 1.0 --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03
   ```

3. Click the chat column, then `/term share`.

Your laptop will be slower than the workstation, but the ratios are
similar.

What to look for in the agent's explanation: Numba keeps the algorithm and
the update order, so the answer is identical. NumPy needs a different
order — all nodes on a plane i + j + k = const are independent within a
sweep — which is also how the method runs on a GPU. If the agent changes
the update order in another way, the max |ΔT| line is what catches it.

## Lab 1.4 — your own inference environment (15 min, D–E as a stretch; slides 37–40)

The knowledge pack (`docs/tutorial/data/knowledge-pack/en/`, Japanese in
`…/ja/`) describes an **invented observatory**, the Kinki Regional Seismic
Observatory (KRSO): its reference model KRSO-1D v2, its pick-quality rules
(PQ-1, PQ-3, PQ-5, PQ-7), its review notes and its report format RR-2 — plus one textbook
primer (file 05). No model can know files 01–04, so the effect of RAG is
easy to see.

The question used throughout:

> Which reference model, Moho depth and mantle velocity do we use for a Kii
> Channel event, and when is a pick rejected?

Correct answer (only in the pack): **KRSO-1D v2** (rule RM-1), **Moho at
28 km**, **mantle 7.9 km/s**; a pick is rejected when its **|residual|
exceeds 2.5 s** (rule PQ-3). Sources: `01-reference-model-krso-1d-v2.md`
and `02-pick-quality-protocol.md`.

### A — ask first, with no knowledge

Do this **before** step B, so nothing is in the index yet. Ask the question
in chat, then type `/cost` (turns, prompt and completion tokens) and
`/context`. Write the result in the table under C.

Optional, the model alone (no retrieval, no tools) — do it after the chat
arm, because `!` output also reaches the model:

```text
!r4 chat "Which reference model, Moho depth and mantle velocity do we use for a Kii Channel event, and when is a pick rejected?"
```

### B — build the RAG

Ingest the whole folder yourself, as a human action (no approval card, no
proposal):

```text
!r4 rag bulk-upload docs/tutorial/data/knowledge-pack/en --project default
```

(`r4 knowledge bulk-upload` is the same command; `/rag upload <file>` takes
one file at a time.) If every file fails with `500`, your stack still runs
the server code from before the fix of 2026-11-23 (the facilitator says
whether it does); ingest into the knowledge graph instead — same
documents, about 80 s for the five:

```text
!r4 knowledge graph-ingest default --file docs/tutorial/data/knowledge-pack/en --project default
```

Then:

```text
/rag docs               # the five documents, once indexed
/knowledge              # status card
```

Each document is split into passages, embedded with the stack's
`e5-base-v2`, stored in the local pgvector, and the local chat model
extracts a small knowledge graph. On a CPU laptop this takes minutes —
start it first and watch the Activity tray (**F9**).

*Stretch — let the agent do it.* An agent may not change the knowledge
graph on its own: UMRS refuses an agent's ingest (`409 proposal_required`)
unless you approved a graph-extension proposal first. Ask *"Use
knowledge_graph_propose to propose indexing the files in
docs/tutorial/data/knowledge-pack/en into this project's knowledge graph
(RAG), and ingest them once I approve."* (naming the tool keeps a small
model from wandering off into project setup) and watch the sequence in the
trace (**Ctrl+O**):

1. `knowledge_graph_propose` — the agent states which graph, why, and
   which files; nothing changes yet;
2. you answer the proposal (approve);
3. `knowledge_graph_decide` — the agent records your decision;
4. `knowledge_ingest` with the `proposal_id` — the ingest runs.

Expect two or three approval cards. A small local model (3B–7B) often loses
the thread across these four rounds; if it stalls, use the `bulk-upload`
line above.

### C — effect check: off vs on

Ask the two halves of the question as two `/rag` lines:

```text
/rag Which reference model, Moho depth and mantle velocity do we use for a Kii Channel event?
/rag When is a pick rejected?
/knowledge Moho depth reference model Kii Channel
```

Why two lines: `/rag` answers only when the passages it retrieved cover
the question well enough, and abstains otherwise rather than guess. The
two halves live in two files (the reference model in file 01, the
rejection rule in file 02). Since the server fix of 2026-11-23 the whole
question can be answered too (on the re-check both halves came back with
`[n]` citations), but the two lines stay the reliable path: each half
matches one file, so each answer cites one clear source, and a smaller
retrieval or another wording of the whole question can still abstain
(the first dry run did: lexical coverage 0.42 below the 0.5 gate).
`/knowledge` shows the retrieved snippets. Then switch on retrieval for
every chat turn of this session:

```text
/rag router on
```

Ask the whole question in chat again, then `/cost` and `/context` (its
`retrieval` row is no longer 0). `/rag router off` switches it off again,
`/rag router default` goes back to the default.

| Arm | How | Correct? | Turns | Tokens | Cites a source? |
|---|---|---|---|---|---|
| Off — agent | chat before B, `/cost` | | | | |
| Off — model alone (optional) | `!r4 chat "…"` after the row above | | — | — | |
| On — RAG answer | the two `/rag` lines | | — | — | |
| On — agent | `/rag router on`, chat, `/cost` | | | | |

Notes: the router (`off` by default; `R4_RAG_ROUTER` sets the default,
`/rag router` overrides it for the session) controls whether retrieved
passages are put into the turn before the model answers. With it off, the agent can still search on its own (its
`search_docs` tool) — that is why the "off" arm is taken **before** the
documents are ingested. Open the cited source and find the sentence: a RAG
answer is only as good as the passage it cites. In the router-on chat
arm, check that the answer got both halves (model, rejection rule).

### D — an instruction rule and a skill

Instructions: walking up from the folder you start it in, `r4` loads each
of `R4.md`, `AGENTS.md`, `agent.md`, `AGENT.md`, `CLAUDE.md` and
`OPENCODE.md` it finds (the nearest copy of each name), at most 4,000
characters per file and 8,000 in total, and reads them again at every
turn. **The repository folder already has its own `R4.md`, `AGENTS.md` and
`CLAUDE.md`** (notes for the platform's developers), so they are already in
every prompt. In the public clone they come to about 4,500 characters
(`R4.md` about 2,450, `AGENTS.md` about 1,850, `CLAUDE.md` about 230, measured
2026-11-23), which leaves about 3,500 of the 8,000 total and about 1,500
inside `R4.md`'s own 4,000 — plenty for one rule. (A clone of the private
development repository has longer `AGENTS.md` and `CLAUDE.md`, about 7,300
characters in all: still room for a one-line rule, not for more.) You do not
have to trust these numbers: the `instructions` row of `/context` lists
each file loaded with its size. Add your rule to that `R4.md`; do not let
the agent overwrite it. Ask the agent:

> Add this one rule at the end of R4.md in the repository folder (create
> the file if it is missing): "Always name the reference model and its
> version, and the pick source with its citation."

Skill: copy the prepared skill into the project's skill folder.

```text
!mkdir -p .r4/skills && cp -r docs/tutorial/data/skills/residual-report .r4/skills/
```

Restart the console (`/quit`, **Ctrl+Q**, then `r4`): skills are scanned
only when a session starts (the `R4.md` rule already applies from the next turn). `/skills`
lists the skill (`/skills on residual-report` if it is off); `/context`
shows `R4.md` a little larger on its `instructions` row. Ask: *"Write the
residual report for the Kii Channel event in
docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03: compute it with
python_exec and save it with file_write as residual_report.md."* (The
skill lists `python_exec` and `file_write`, but on a 32k window the request
carries only the tool families the message names, so the prompt names
both.) The report reads
the picks you downloaded in Lab 1.1; without them, name
`docs/tutorial/tasks/eikonal/data/synthetic-kii` instead (and call the
report synthetic). Two places show that the skill is on: the console's
notice `✦ skill on: residual-report (keyword …)`, printed in the turn
where a keyword switched it on (the line `⚙ … tools offered … · skills: …`
also names the skills on for that turn), and `/skills`, which marks an
active skill with **●**. `/skills` always works; on a stack from before the
notice was added (the re-check of 2026-11-23 saw no notice at all),
`/skills` is the only proof. If `residual-report` is not marked, the
keywords did not match: say "residual" in the request, or
`/skills on residual-report`. If the agent
answers without running Python, check `/context`: `python_exec` must be
among the tool schemas sent. A 7B model often ignores parts of the skill's
procedure even when it is on — compare the report with the checklist
below.

Check the report: does it name KRSO-1D v2, cite the ISC Bulletin, and apply
the PQ rules? A good check: station **JKS** is labelled Pn at 132 km, but
rule PQ-5 accepts Pn only beyond 140 km, so the report should flag JKS for
review. There is no custom slash-command feature; a skill is how you
package a repeatable task.

The skill is switched on by keywords in your message (whole words, listed
as `x-r4-keywords` in its `SKILL.md`: `residual`, `travel time`, `pick`,
`Pn`, `Moho` …). It also has Japanese keywords — 残差, 走時, モホ — so a
Japanese request such as 「自分の読み取りの残差レポートを書いて」 activates it
too. An everyday word such as `pick`, `model`, `reference` or `platform`
(R4's generic-word list, `GENERIC_KEYWORDS` in `r4/src/r4/companion/skills.py`)
counts only together with another keyword of the same skill: "the travel
time of each pick" turns `residual-report` on (`keyword "travel time"`),
"Which model should I pick?" turns on no skill, and two everyday words of one
skill together do (the notice names both: `keywords "model" + "registry"`).
A tool name such as `python_exec` does not count as `python`, and an
everyday word joined by `_` is no word (`fetch_isc_picks.py` holds no
`pick`), but a skill's other keywords still count inside a file name:
`residual_report.py` turns `residual-report` on (2026-11-23).

### E — register one MCP tool

The stand-alone recipe (verified 2026-10-09, `deploy/standalone/README.md`
§MCP). The Hatch runtime runs on your machine; UMRS (in a container) must be
able to reach it. Open `/term`, click the pane, and run:

```bash
export HATCH_REGISTRY_URL="$PWD/mcp-servers/hatch-registry"
export R4_HATCH_BIND_HOST=0.0.0.0
export R4_HATCH_ADVERTISE_HOST=host.containers.internal
r4 mcp hatch install platform-tools
r4 mcp hatch connect platform-tools
r4 mcp list -t
```

Click the chat column; back in the console, `/mcp` (overlay) or
`/mcp tools` lists the tools.
Listening beyond loopback is safe here: the runtime requires a random
per-runtime token on every call, which it registers with UMRS. (Hatch is
R4's mechanism that packages and starts MCP servers.) The agent
sees the tools as `mcp.<server>.<tool>`. A server listed only in a local
`mcp.json` is **not visible to the agent until it is registered** through
UMRS — by the Hatch recipe above, or by its toggle in the `/mcp` pane. (The
console's `/mcp register` only prints a hint; the CLI form is
`r4 mcp register <name> --url <url>`.)

Now let the agent call one. Restart the console (`/quit`, **Ctrl+Q**, then
`r4`): a
session loads its MCP tools when it starts. Ask: *"Which models are
available on the platform? Call the MCP tool
mcp.hatch-platform-tools.list_models."* The trace (**Ctrl+O**) should show
a call of `mcp.hatch-platform-tools.list_models` (`mcp.<server>.<tool>`;
Hatch registers the package `platform-tools` as the server
`hatch-platform-tools`; the MCP tools are first-class tools of the agent,
under the same approval ladder as the built-in ones). Name the full tool:
R4 also has a **built-in** tool called plain `list_models`, and on the
re-check of 2026-11-23 a 7B model asked only to "use the platform-tools
server" called that one — no MCP call, no MCP taint. If the trace shows
plain `list_models`, ask again with the full name. A small model may
instead go through the generic `mcp_invoke` with
`tool_name=mcp.hatch-platform-tools.list_models`; that is the same MCP
call (R4 strips the `mcp.<server>.` prefix since 2026-11-23; before, UMRS
answered `404 Tool not found`). The
answer should name the stack's chat model (on a stand-alone stack the model
registry is empty, so the tool lists the models the stack serves). The
result counts as MCP output for the taint fence: a later call that copies
from it asks you.

## Lab 1.5 — compare with the real earthquake (7 min, slide 41)

Your fast solver now predicts the arrival time at every station. Run it
with two velocity models — the global **ak135** (which the ISC also uses)
and the observatory's **KRSO-1D v2** from the knowledge pack. Run them in
the terminal pane (`/term`, click the pane), from the repository folder:

```bash
.venv/bin/python docs/tutorial/tasks/eikonal/japan_event.py --impl my_fast --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03 --model ak135
.venv/bin/python docs/tutorial/tasks/eikonal/japan_event.py --impl my_fast --data docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03 --model krso
```

then click the chat column and `/term share 20`. The script's own folder
is on the import path, so `--impl my_fast` finds your `my_fast.py`; without
`--impl` the slow reference is used: same answer, much slower. With a fast
solver each run takes seconds, so
`/code run docs/tutorial/tasks/eikonal/japan_event.py --timeout 120 -- --impl my_fast --data … --model ak135`
also works. `/code run` stops a run after 60 s unless `--timeout N` gives
it more; write `--timeout` **before** the `--` (after it, the option goes
to the script). While it runs, the console shows `running (up to N+10 s)`
(130 s for `--timeout 120`, 70 s for the default),
holds your chat messages until it ends, and prints the output only then —
so a run you want to watch belongs in `/term`.

`/code run` and the agent's `python_exec` use the activated venv: start
`r4` after `source .venv/bin/activate` (top of this page). `No module named
numba` (or `matplotlib`) means some other Python ran — `/quit`, activate,
start `r4` again.

Each run writes `residuals.csv` and `comparison.png` into its own folder,
`docs/tutorial/tasks/eikonal/local-run/<data folder>-<model>/` (ignored by
version control; the script prints the path), so the second model does not
overwrite the first. `--out <folder>` picks another folder. Residual =
observed − predicted; negative means the wave came early.

Expected (2 km grid, 25 stations):

| Model | Mean residual | RMS |
|---|---|---|
| ak135 | −1.12 s | 1.32 s |
| KRSO-1D v2 | +0.04 s | 0.46 s |

With ak135 the script also prints how your residuals compare with the
ISC's own ak135 residuals (column `isc_residual_s`): they track station by
station, with a mean offset of −0.36 s that halves to −0.18 s on a 1 km grid
(`--h 1.0`, the Lab 1.3 terminal run). That is a first-order scheme
converging with grid spacing — your solver validated against an
independent one, on real data.

Synthetic fallback: `--data docs/tutorial/tasks/eikonal/data/synthetic-kii`
(results in `local-run/synthetic-kii-<model>/`; the reference files in the
data folder stay as they are) gives ak135 −1.21 s / RMS 1.38 s; with `--model krso --h 1.0` (the model
that made the data) −0.13 s / 0.17 s — not zero even with the true model.
There is no ISC column, so the comparison line is not printed.

Then ask the agent: *"Explain residuals.csv. Which phase is early against
ak135, by how much, and what does that suggest about the crust?"*

**Answer key:** Pn (beyond ~130 km) is the most negative, about 1.4 s
early on average; Pb about 1 s early; Pg about on time (+0.09 s). Waves
that travel along and below the Moho arrive early, so the crust here is
thinner than ak135's 35 km (best searched models: Moho ~26 km).

Each run also prints the mean residual per phase —
with ak135 `per phase: Pg +0.09 s (3) · Pb -1.00 s (6) · Pn -1.39 s (16)`
(mean residual and number of picks), with KRSO-1D v2
`Pg +0.27 s (3) · Pb -0.09 s (6) · Pn +0.05 s (16)`. **On 3B/7B**, paste
that line into the prompt instead of the table: *"Against ak135 the mean
residuals are: per phase: Pg +0.09 s (3) · Pb -1.00 s (6) · Pn -1.39 s
(16). Which phase has the most negative mean, and by how much? Pn travels
just below the Moho: if it is early, is the crust thinner or thicker than
ak135's 35 km?"* Given the raw rows, `qwen2.5:7b` did not group them by
phase and blamed Pg for the whole −1.12 s; given the line with the open
question "which phase is early", it named Pn in only 1 of 3 runs (the
others said Pb, or Pg at +0.09 s) — re-checks of 2026-11-23. Check its
answer against the key: interpreting is still your job. The
invented KRSO-1D v2 happens to fit this real event almost as well as the
best of 162 searched models (RMS 0.44 s) — but one event with 25 picks
cannot pin down the Moho: depth trades off against velocity (Part 2).

### Keep the session (slide 42)

```text
/export kii-session.md         # the whole session as Markdown (bare /export previews)
/retry                         # re-send the last prompt
/rewind                        # step back (or Esc Esc on an empty prompt)
/sessions export               # writes r4-session-<id8>.md
```

*Outside the console* (fallback): `r4 -p "…"` runs one prompt headless,
prints the final answer and saves the session. It runs in chat mode:
read-only tools run, and a call that would ask is refused (nobody can
answer there) with a hint on stderr. `r4 --yolo -p "…"` runs the prompt in
autopilot instead — it prints `mode: autopilot (--yolo): …` on stderr,
approves the asks itself and audits them; deny rules still hold and
deletions are refused. Use `--yolo` only where you would accept every
change unseen (see Lab 1.3).

Answers can vary between runs, so keep the acceptance check with the
session: same data + same prompt + same model lets you rerun it, and the
export records what the agent did, step by step.

**You keep:** `kii-session.md`, `my_fast.py`, and `travel_times.png`
(when the reference script drew it), `comparison.png` and `residuals.csv`
(under `docs/tutorial/tasks/eikonal/local-run/`), and your knowledge pack (the RAG
index, `R4.md`, the `residual-report` skill, the MCP tool). The downloaded
ISC data stay on your laptop (git ignores them); keep the citation with
anything you share.

## Good practice — four parts of a science prompt (slide 42)

Data · goal · constraints · **acceptance check**. Example: *"Using the ISC
picks in docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03 (cite the
ISC Bulletin), compute observed − predicted P residuals against ak135 with
my_fast on a 2 km grid; do not edit the picks. Acceptance: our residuals
track the isc_residual_s column station by station, mean difference within
0.5 s."*
