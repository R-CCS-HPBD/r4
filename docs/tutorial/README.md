# R4 + UMRS tutorial — materials

Dated 2026-10-27 (deck rows updated 2026-11-29; EN handbook and Part 2
bundle revised 2026-11-23; slide 7 minimal Docker installation revised 2026-11-29
with Japanese-first multilingual-e5 embeddings added 2026-11-30; EN/JA prework
container-engine setup for Linux, macOS and WSL2 added 2026-11-30).
Both GHCR image variants passed anonymous manifest and pull checks on 2026-11-29.
Plan: the maintainers'
internal tutorial plan, ../development/tutorial-plan-2026-10-08.md
(2026-10-27 revision; not part of the public release). Status: **draft** — Opening, Part 1 (~2 h) and Part 2
(~3 h) complete; Part 3 is an outline until the platform feature study.
Subject thread: **seismic first arrivals** (a 3-D eikonal solver, a real
Japanese earthquake, a 1-D model search); it replaced the typhoon thread on
2026-10-27.

| Path | What |
|---|---|
| `slides/tutorial-r4-umrs.en.pptx`, `slides/tutorial-r4-umrs.ja.pptx` | The deck, 55 slides each (concept block generalized and slide 7 installation updated 2026-11-29): Opening; Part 1 with three deployment patterns (slide 10), a general harness map (slide 11) and implementation-neutral "under the hood" essentials (slides 12–31) covering models, context, tool calls, loops, permission policy, skills/MCP and RAG. Slide 7 uses the public minimal Docker image, `llama3.2:3b` and the separately registered `me5b` multilingual-e5 space for Japanese retrieval; its notes keep the 15 GB + model full-image alternative and the 5 GB lab-output allowance. R4-specific limits, environment variables, internal names and code paths stay out of that concept block and remain with the practical labs. Part 2, Part 3 outline, one optional external-services slide and the 1.5 h lecture cut follow. Timing and talk track are in the speaker notes |
| `slides/build_tutorial_deck.py` + `deck_kit.py`, `slides_*.py`, `code_comments_ja.py`, `kii_story_data.py` | The deck's source (python-pptx); `kii_story_data.py` loads the Kii Channel picks (the real ISC event for slide 6, the synthetic fallback) and the arrival bins shared with the figure script `render_kii_map.py`. Rebuild: `.venv/bin/python docs/tutorial/slides/build_tutorial_deck.py` |
| `slides/render_kii_map.py`, `slides/assets/kii-station-map.{en,ja}.png` | The station map on ETOPO1 relief (cartopy, kept out of the deck build). Station map: `uv run --script docs/tutorial/slides/render_kii_map.py --lang both`; the PNGs are committed in `slides/assets/` |
| `background/` | The measured numbers behind the "under the hood" slides: `next_token_probe.py` (tokens, next-token probabilities on a local Qwen2.5 model) and `embedding_probe.py` (retrieval scores with the stack's embedder), with their JSON output |
| `tasks/eikonal/` | The seismic task: slow 3-D solver, tests, benchmark, answer keys (Numba, NumPy planes), ISC downloader, real-event comparison, model search, synthetic fallback — see its README |
| `data/` | Knowledge pack for the RAG lab (an invented observatory, EN/JA), the `residual-report` skill, and the **answer key** (`data/README.md`) |
| `workflows/seismic-wf/` | Part 2 fan-out workflow (`search_low`, `search_high` → `rank`), version `1.0.0`, with `run_local.py` (local dry run; writes no bytecode into the bundle). `workflows/test_seismic_wf_material.py` checks the SemVer version (bundle and Lab 2.1 block) and the dry run |
| `workflows/make_fault_set.py`, `workflows/legacy/plot_travel_times.py` | Failure-clinic bundles (generated, not committed) and the "existing code" of Lab 2.4 |
| `en/`, `ja/` | Handbook: `00-prework` (attendee announcement), `01-part1-labs`, `02-part2-labs`, `03-facilitator-guide`, `04-background-model-agent-harness`. The last is the optional product-specific deep reference; the main concept slides deliberately stay implementation-neutral |

**JA mirror:** `ja/` carries every 2026-11-23 correction of `en/00`–`en/04`
(checked 2026-11-23: the same marker strings in both, code blocks equal apart
from translated comments and prompts). A native-speaker review is still owed
(`kit/ja-review-checklist.md`); where the two differ, the EN pages win.

**Hand-off kit:** `kit/` holds the prework e-mail (EN/JA), the tester script
and report template (macOS, WSL2) and the JA review checklist.

## Data policy

Real earthquake data come from the **ISC Bulletin** and are downloaded live by
the agent in the lab; they are never committed (`tasks/eikonal/data/*` is
gitignored, decision 2026-10-27). Cite **International Seismological Centre
(2026), On-line Bulletin, https://doi.org/10.31905/D808B830** wherever they
appear. The offline fallback (`tasks/eikonal/data/synthetic-kii`) is
synthetic and must be called so. One exception, as figures only
(2026-11-05): the story slide's map and travel-time chart
(`slides/assets/kii-station-map.*.png`, `kii-traveltime.*.png`) show the real
stations and picks, rendered by `render_kii_map.py` from a fresh download;
no table of ISC values is committed, and both figures carry the citation.

## How the material was checked (2026-10-26/27)

- Every command on the slides and in the handbook was checked against the
  code; where the plan assumed a feature that does not exist, the material
  uses the nearest real path and the facilitator guide lists it.
- The solver keys pass the tests and agree with the reference exactly; the
  real-event comparison was run on a live ISC download (25 stations) and
  matches the ISC's own ak135 residuals within 0.2–0.4 s; the workflow runs
  locally (54 s) and passes `r4 workflow lint`. (2026-11-23: the server's
  ADR-113 SemVer rule refused the old `"1.0"` — fixed to `1.0.0`, checked
  by `workflows/test_seismic_wf_material.py` and now by lint too; no CI job
  collects `docs/tutorial/`, so run it by hand.)
- `japan_event.py` writes to `--out` (default: the ignored
  `tasks/eikonal/local-run/<data>-<model>/`), so the tracked `synthetic-kii`
  reference outputs are no longer overwritten (checked by
  `tasks/eikonal/test_japan_event.py`, run by hand).
  Run both from the repository root:
  `.venv/bin/python -m pytest docs/tutorial/workflows/test_seismic_wf_material.py docs/tutorial/tasks/eikonal/test_japan_event.py`.
- Both decks pass the OOXML validator and were checked visually.
- **Live dry run (2026-11-23, ledger 365):** Parts 1–2 walked on a
  stand-alone stack with `qwen2.5:7b`; the code fixes it led to came in
  the same wave, and the EN handbook follows the fixed code (the
  stand-alone image was re-pinned to the fixed server on 2026-11-23).
- **Not yet done:** a re-verification run on the fixed code, a
  Windows/WSL2 test, the 3B and larger tiers, the native-speaker review of
  the Japanese, and the deck's `/code run` and `/rag router` lines (deck
  rebuild).
