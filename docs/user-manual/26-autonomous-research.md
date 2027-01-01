# 26. Autonomous Research — Project → Knowledge → Loop

> **Audience:** End users (researchers)
> **Goal:** Create a project, seed it with your initial knowledge, and start the
> autonomous research loop — then watch it work in the Research Workspace.

This tutorial walks the full path from an empty project to a running autonomous
research loop. It covers the durable knowledge chain:
- ingest uploaded bytes and register artifacts;
- understand documents and build graph/vector knowledge;
- embed and verify the resulting evidence;
- review proposed compiled skills (continuous learning).

> **Refreshed 2026-09-24** against the code (skill review, parallel tracks,
> ask-policy stages). **Lifecycle corrected 2026-11-20:** `project import`
> carries the durable ingest → understand → embed → verify chain; publication
> helpers have no production loop caller.

It uses the `r4 project` command family and shows how to monitor progress live
in the Research Workspace TUI.

For the engineering-side validation matrix and the demo-to-workflow mapping, see
[../autonomous-science/FUNCTIONAL_VALIDATION_AND_DEMOS.md](../autonomous-science/FUNCTIONAL_VALIDATION_AND_DEMOS.md).

---

## Mental model

R4 turns a pile of your material (papers, code, notebooks, data) into a
knowledge graph, checks whether it understands enough to act, proposes a
research plan, and — once you approve — runs an autonomous loop that generates
hypotheses, designs and runs experiments, analyzes results, and updates its own
knowledge.

```mermaid
flowchart LR
    A[create project] --> B[ingest<br/>initial knowledge]
    B --> C[understand<br/>build knowledge graph]
    C --> D[verify<br/>sanity-check evidence]
    D --> E[readiness<br/>gap report]
    E --> F[plan<br/>hypotheses + experiments]
    F --> G{approve?}
    G -- yes --> H[run<br/>autonomous loop]
    H --> I[findings update<br/>knowledge, repeat]
    I --> H
```

Each stage maps to one command:

| Stage | Command | What it does |
|-------|---------|--------------|
| Create | `r4 project create` + `r4 project register` + `r4 project switch` | Create local and durable records, then explicitly select the project |
| Seed + understand | `r4 project import` | Run durable ingest → understand → embed → verify for papers/code/notebooks/data |
| Inspect | `r4 knowledge ls` | Inspect imported knowledge on UMRS |
| Verify | `r4 project verify` | Answer a question with evidence + confidence |
| Readiness | `r4 project readiness` | Report knowledge gaps and a go/no-go recommendation |
| Plan | `r4 project plan` | Generate a graph-grounded research plan |
| Skills | `r4 skill pending` / `approve` / `reject` | Review skills proposed by understanding (merge-on-green) |
| Run | `r4 project loop start --approve [--workflow NAME]` | Start the server-hosted autonomous research loop (a durable UMRS job) |

> **One spine (2026-09-07, WP-07):** research runs are UMRS loops. The former
> local `r4 project run` (RC1, with its `--simulate` placeholder findings) is
> retired. A loop runs each experiment as a **registered UMRS workflow**:
> pass `--workflow NAME` (discover names with `r4 workflow list`), or omit it
> when exactly one workflow is registered — UMRS picks it automatically and
> records the choice on the loop. With none or several registered, the start
> fails closed and names the candidates instead of dying at the first
> iteration. The loop only starts after readiness approval (`--approve`, or a
> prior `r4 project readiness --approve`). In `--mode ask` the loop parks at
> each workflow trigger; answer with `r4 project loop approvals` /
> `r4 project loop decide`. Import's durable chain, verification, readiness and plan work
> end-to-end with real data; `plan` lists the registered workflows so you never
> have to know an internal identifier.

---

## Prerequisites

- The `r4` CLI is installed and you are authenticated (`r4 auth login`). See
  [3. Authentication](03-authentication.md).
- At least one model endpoint is reachable for reasoning/analysis. See
  [6. Endpoints](06-endpoints.md). Check with `r4 model list`.
- Your source material is on disk (directories of PDFs, source code, notebooks,
  CSV/experimental data, a README, etc.).
- For figure-heavy or scanned PDFs, check the deployment's document-model
  support with `r4 doctor`; no client-side OCR installation is required.

---

## Step 1 — Create a project

```bash
r4 project create demo --name "Demo Project"
# To set a default model at creation instead, add --model rivault-gpt-oss-static
# Register the durable UMRS record, then explicitly select it:
r4 project register demo
r4 project switch demo
r4 project current
```

- `project_id` (`demo`) is the stable identifier used by every later command.
- `--model` sets the project's default reasoning model (optional).
- `--security-level high` enforces secure mode for all chat sessions in the
  project (optional).

---

## Step 2 — Seed and understand initial knowledge

Point `import` at one or more local directories after switching to `demo`:
UMRS runs the durable ingest → understand → embed → verify chain and stores
its outputs in the project's managed knowledge planes.

```bash
r4 project import ./papers ./code ./notebooks ./data
r4 knowledge ls
```

`r4 project import` already includes the understanding stage. Do not run the
deprecated local-manifest `r4 project init` afterward; it is not the durable
chain used by the research loop.

Tips:
- You can run `import` multiple times to add more material later.
- For document-only RAG uploads you may also use `r4 rag bulk-upload <dir> --project demo`
  (see [7. RAG](07-rag.md)); `project import` is the right entry point for the
  research loop because it registers artifacts in the knowledge store.
- Follow the "blank project test": upload only your real material (papers,
  notebooks, git repo, experimental data, README) and then let R4 do the rest.

---

## Step 3 — Inspect understanding and provenance

Use `r4 knowledge ls` and the console's Knowledge route to inspect UMRS-side
nodes, edges, embeddings and processing results. Structured IR, graph data and
artifact provenance are managed by UMRS; they are not files that this
walkthrough creates under `~/.r4/projects/demo/`.

Then sanity-check what UMRS learned with evidence-backed questions:

```bash
r4 project verify demo "What is this project about?"
r4 project verify demo "Which experiments have already been run?"
```

Expected output:

```
Q: What is this project about?
A: <grounded answer>
Confidence: 0.82
Evidence (3):
  - [paper] smith2024.pdf: ...
  - [code] train.py: ...
  - [notebook] eda.ipynb: ...
```

If answers are weak or low-confidence, import more material; the durable chain
runs understanding again for the new inputs.

---

## Step 3a — PDF layout and scanned content

On a current UMRS deployment, Docling PDF layout parsing and GLiNER entity
pre-tagging are **enabled by default**. They run offline on the platform,
normally in the warm `umrs-docmodels` service; they are not optional client
plug-ins and durable import does not inherit `KNOWLEDGE_OCR_*` variables from
your workstation.

Check `r4 doctor` (or `r4 health full`) for the `knowledge_models` line. A
fallback is reported honestly when the server image or model service is too
old or unavailable. A scanned PDF is read with OCR when the platform has a model
for it, and the text waits for your review (see "Scanned PDFs" in
[Knowledge management](27-knowledge-management.md#how-documents-are-read-docling-and-gliner)).
Text inside figures can still be lost, so inspect any scanned or figure-heavy
source that matters to the research question.

Operator settings control these models platform-wide; a researcher should not
provision a replacement model or place API keys in a project just to change
PDF extraction. For behavior, fallback names and disable switches, see
[Knowledge management](27-knowledge-management.md#how-documents-are-read-docling-and-gliner).

---

## Step 3b — Review proposed skills (Phase 3, optional)

The understanding stage of `r4 project import` distills the knowledge graph into *compiled skills* —
procedural units describing methods, algorithms and execution flows found in
your artifacts. This is the **continuous learning** path: every proposal is
registered on UMRS **disabled, `pending_review`**, and only a human review
can enable it.

```bash
r4 skill pending                      # proposals awaiting review (--json for scripts)
r4 skill approve <id-or-name> --skill-dir ./my-skill --note "method checked"
r4 skill reject  <id-or-name> --note "duplicates skill X"
```

**Merge-on-green.** Approving *is* the merge, and it is refused unless the
skill's test suite passes: `approve` runs `<skill-dir>/tests/run.sh`
(exit 0 = green, `--timeout` seconds, default 120) and sends the result with
the decision. No suite, a timeout or a red suite prints the reason and
nothing merges (the server answers `skills.merge_not_green`). Compiled
proposals do not ship tests — write the suite in a local skill directory and
pass it with `--skill-dir`, or reject the proposal.

- Only people review: an agent caller is refused by name.
- Two reviewers deciding at once: one wins, the other gets `skills.conflict`.
- The pass/fail result is reported by your client today; running the suite on
  the server is a later sandbox leg.

Recompiling the same understanding is **idempotent**: a skill id is a content
hash of its source IR lineage, so a proposal is registered once.

> **Local-runtime note.** Offline projects (`--runtime local`) keep the older
> Python API (`ResearchProject.compile_knowledge_skills()` /
> `review_compiled_skill()`), which records decisions in
> `~/.r4/projects/<id>/skill_reviews.json`. It is not the server review above.

---

## Step 4 — Readiness and plan

Ask R4 whether it knows enough to act, and what it would do:

```bash
r4 project readiness demo
```

Expected output:

```
Readiness: ready
Confidence: high
Critical issues: 0
Recommendation: Proceed to planning.
```

Generate a graph-grounded research plan for a goal you care about:

```bash
r4 project plan demo "What research should we perform next?"
```

Expected output:

```
✓ Research plan for demo
  Objectives: 3, hypotheses: 5, experiments: 4
  Success probability: 0.68
  Grounded in 27 knowledge artifact(s)
```

The plan and its goal are saved to the project workspace, so `run` can pick them
up automatically.

---

## Step 5 — Start the autonomous research loop

The loop is **human-gated**: it will not run until readiness is approved. On the
first run, approve with `--approve`. The loop is a durable job on UMRS, so the
command returns as soon as the loop exists; watch it afterwards:

> **Optional engine host (ADR-128 D-5):** the optional **R4 session add-on**
> (package **`umrs-r4`**) is the approved destination for the existing loop
> engine. **The engine has not yet migrated:** until that move lands, the
> existing UMRS loop engine remains the only engine. The command below still
> starts a durable UMRS job; the add-on does not provide a second engine. See
> [ADR-128 D-5](../adr/128-umrs-client-and-r4-separation.md#d-5-one-optional-loop-engine-c7).

```bash
r4 project loop start demo --approve --max-iterations 10   # add --workflow NAME when several are registered
r4 project loop watch <loop-id>
```

Expected output (start, then watch):

```
✓ started: loop loop-3f2a… → running (workflow demo08_yield_eval)
Loop loop-3f2a… — project demo
  Status: stopped  phase: completed  iteration 10/10
  Hypotheses: 10  experiments: 8  findings: 6  success: 75%
```

Findings of real iterations are minted into the project knowledge graph with
lineage (`knowledge_show` / `knowledge_query` see them); simulated placeholder
findings no longer exist.

What happens each iteration: retrieve relevant knowledge → rank and select a
hypothesis (evidence overlap with the retrieved knowledge) → pick an
experiment → run it as the registered UMRS workflow → collect outputs →
analyze → evaluate → mint findings into the knowledge graph. The loop stops
when the goal is met, the iteration budget is exhausted, or a project budget
cap (wall clock) is hit. (The 2026-07 note that execution was stubbed is
superseded: experiments are real workflow runs since WP-07.)

### Parallel hypothesis tracks

```bash
r4 project loop start demo --approve --tracks 3
```

`--tracks N` (1–4) pursues up to N hypotheses at once. Iterations serve the
active tracks round-robin, each with its own experiment sequence. If there
are more candidate hypotheses than tracks, the loop asks you once which to
pursue (`competing_hypotheses`). A question pending on one track never idles
the others, and rejecting a track's experiment closes that track without
failing the loop. The loop stops when every track is closed.

### When the loop asks you (ask policy)

The loop pauses for your decision according to the project's ask policy.
Answer from the console inbox or with
`r4 project loop approvals` / `r4 project loop decide <approval-id> --decision once|always|no`.
Set the policy per project — the easiest way is a maturity stage:

```bash
r4 project ask_policy demo --stage learning
```

| Stage | Pauses on |
|---|---|
| `bootstrapped` | every gated step |
| `learning` | cost, competing hypotheses, direction change, physical action |
| `competent` | competing hypotheses, direction change, physical action |
| `autonomous` | physical action only |

- **Cost:** every workflow run.
- **Physical action:** a run of an experiment that declares
  `metadata.physical_action: true` (it drives an instrument). It keeps asking
  at every stage above `bootstrapped`.
- **Direction change:** the single-track loop is about to switch to a
  different hypothesis. Answering "no" keeps it on its previous branch.

For finer control use `--mode profile --triggers A,B`; `--clear` removes the
project default. A stage change applies to the next loop start.

- Omit `--approve` on later runs once readiness is already approved.
- Use `--max-iterations N` to bound the run.
- Add `--json` to any command for machine-readable output.

---

## Monitoring in the Research Workspace (TUI)

The Research Workspace gives you a live, visual view of the loop: agents,
knowledge graph, approvals, timeline, strategy, and explainability.

### Launch

From `packages/r4-tui-v3`:

```bash
# Live mode — drives the real r4/umrs CLI:
R4_TUI_BACKEND=cli bun run start

# Offline demo mode — seeded with sample data (no backend needed):
R4_TUI_BACKEND=offline bun run start
```

> **Note:** In offline mode the workspace is pre-seeded with **demo data** so it
> is explorable without a backend. Those placeholder strings are expected. Use
> `R4_TUI_BACKEND=cli` to see your real project and loop.

### Navigate

Select **🔬 Research Workspace** in the **Command Center** (left navigator).
Press `Ctrl+P` for the command palette and `?` or `Ctrl+H` for help at any time.

### Layout and keys

| Area | Purpose | Keys |
|------|---------|------|
| **Mission Control** (top) | Goal, budget, agent + approval counts, progress | — |
| **Agent Monitor** | Running agents, tasks, confidence, reasoning | — |
| **Knowledge Graph** | Live graph nodes/edges, current selection | — |
| **Verification Chat** | Ask "why?" questions against the graph | type + `Enter` |
| **Bottom Panel** | Tabbed detail views | `1` Ops · `2` Strategy · `3` Explain |
| **Autonomous Loop** (Strategy tab) | Drive the loop | `S` start · `T` stop · `R` run one iteration |
| **Approval Gates** (Ops tab) | Human-in-the-loop decisions | `A` approve · `R` reject · `C` comment |

The loop pauses at approval gates; approve (`A`) to let it continue.

---

## Supported loop entry point

Use `r4 project loop start` for a loop grounded in ingested project knowledge,
or the console's `/research` surface for interactive supervision.

The separate standalone `r4 research` command family was removed on
2026-09-11 (ADR-014); older `r4 research start|auto|export` examples are not
valid alternatives. Publication construction/storage helpers exist, but no
production loop or CLI currently calls them (D-45). Do not interpret a loop's
finding or catalog candidate as a completed Publication.

---

## Command summary

```bash
# 1. Project: local record, durable registration, explicit selection
r4 project create demo --name "Demo Project"
r4 project register demo
r4 project switch demo

# 2a. Optional: inspect platform document-model availability
r4 doctor

# 2. Knowledge: durable ingest → understand → embed → verify
r4 project import ./papers ./code ./notebooks ./data
r4 knowledge ls
r4 project verify demo "What is this project about?"

# 2b. Review skills proposed by ingestion (merge-on-green, see Step 3b)
r4 skill pending
r4 skill approve <id> --skill-dir ./my-skill

# 3. Plan + readiness
r4 project readiness demo
r4 project plan demo "What research should we perform next?"

# 4. Autonomous loop (durable UMRS job; --workflow when several are registered)
r4 workflow list
r4 project loop start demo --approve --max-iterations 10
r4 project loop start demo --approve --tracks 3              # parallel hypothesis tracks
r4 project ask_policy demo --stage learning                  # when the loop pauses for you
r4 project loop approvals && r4 project loop decide <approval-id> --decision once
r4 project loop watch <loop-id>

# 5. Loop under a durable session (survives client disconnect)
r4 project sessions
r4 project loop start demo --session latest --runtime hybrid --requires '{"gpu": 1}'
r4 project loop status <loop-id>
r4 project loop stop <loop-id>

# 6. Research Workspace TUI
r4 console            # live backend; --demo for fixture data
```

Start loops only after the durable import chain produced a non-empty knowledge graph.
`r4 project loop` also supports `list`, `iterations [--watch]`, `pause`, and
`resume`; `--runtime {umrs|local|hybrid}` routes cluster-class requirements
to UMRS in hybrid mode. Sessions (`r4 project sessions`) keep several loops
resumable under one investigation across clients and restarts.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `✗ No artifacts for <id>` | Nothing imported, or another project selected | `r4 project switch <id>`, then `r4 project import <dirs...>` |
| `✗ No research goal` | `loop start` before `plan` | Run `r4 project plan <id> "<goal>"` first (or pass the goal) |
| `Research readiness not approved` (403) | First start without approval | Re-run `r4 project loop start <id> --approve` |
| `none is registered` / `Several workflows are registered` (400) | Loop start could not pick the workflow | `r4 workflow list`, then `--workflow NAME` (register one with `r4 workflow upload`) |
| Low `verify` confidence | Sparse knowledge graph | Import more material through the durable chain |
| TUI shows placeholder data | Offline demo mode | Launch with `R4_TUI_BACKEND=cli` |
| Scanned or figure-heavy PDFs lose evidence | Layout/figure extraction limits or document-model fallback | See [Step 3a](#step-3a--pdf-layout-and-scanned-content); inspect `r4 doctor` and the source |
| `compile_knowledge_skills()` returns `[]` | Artifacts have no method/algorithm signal | Ingest papers or code with documented methods |

---

## Related chapters

- [5. Projects & Models](05-projects-models.md) — project lifecycle and model discovery
- [7. RAG](07-rag.md) — document upload, embedding, and search
- [12. Ask: Agent, Search & Teamup](12-ask.md) — agentic workflows
- [15. TUI Reference](15-tui-reference.md) — interactive UI modes and commands
- [13. CLI Reference](13-cli-reference.md) — complete command tree
