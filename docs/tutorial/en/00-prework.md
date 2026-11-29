# Pre-work — set up your laptop before the day

Dated 2026-11-23 · R4 + UMRS tutorial · EN ([日本語](../ja/00-prework.md))

Please do this **before** the event: it takes 30–60 minutes, most of it
downloads. On the day there is only a 5-minute check. If something fails,
send us the output of `./r4-local check --tutorial` (step 5) — do not wait
for the day.

## 1. Will my machine work?

| | Supported (tested) | Best effort (not yet tested) | Not supported |
|---|---|---|---|
| OS | Linux x86_64 | macOS (Apple silicon or Intel), Windows 11 with WSL2 | Windows without WSL2 |
| Memory | 16 GB RAM or more | — | under 16 GB |
| Disk | 15 GB free plus the model (5–19 GB, see below); 30 GB plus the model if images are built locally | — | less |
| Containers | Docker with Compose v2, or Podman ≥ 4.7 (`podman compose`) with Docker Compose v2 as its provider (macOS: `brew install podman docker-compose`; Linux: the `docker-compose-plugin` package or the Compose v2 binary) | — | the Python `podman-compose` |
| GPU | not needed | an NVIDIA GPU speeds up the model | — |

macOS is "best effort" until the one-command path has run live on a
fresh Mac; it is expected to work, so please try it and tell us.

Also needed: `git`, `python3`, `curl`, `nc`, `openssl`, and free ports
8080 and 5555–5563. The stack picks a free model for your memory, and its
download is the "plus the model" in the disk row:

| Your machine | Model | Download |
|---|---|---|
| 16–48 GB RAM without a ≥ 12 GB GPU (and Apple silicon without the Ollama app) | `qwen2.5:7b` | 4.7 GB |
| a ≥ 12 GB NVIDIA GPU, or ≥ 24 GB Apple silicon **with the [Ollama app](https://ollama.com/download) installed** | `qwen2.5:14b` | 9.0 GB |
| 48 GB RAM or more | `qwen3:30b` | 18.6 GB |
| only on request: `STANDALONE_MINIMAL=1 ./r4-local up --model llama3.2:3b` | `llama3.2:3b` | 2.0 GB |

On a slow network, `STANDALONE_MINIMAL=1 ./r4-local up --model qwen2.5:7b` keeps the download
small. On a laptop CPU the model is slow but works; plan for answers that
take tens of seconds.

## 2. Get the tutorial repository

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
git submodule update --init umrs     # if you cloned without --recurse-submodules
```

## 3. Start the local stack (one command)

First install [`bun`](https://bun.sh) 1.3.14 or newer
(`curl -fsSL https://bun.sh/install | bash`, then open a new terminal):
the tutorial is driven from the console (TUI), and `./r4-local up`
installs the console's dependencies only when bun is already there. If
bun will not install, `r4 tui install` (after this step) fetches the
release binary instead.

```bash
STANDALONE_MINIMAL=1 ./r4-local up
```

The prefix selects the smaller tutorial UMRS package: Markdown RAG, e5
embeddings, ordinary PDF/PPTX text parsing and chat remain, while Docling
layout extraction and GLiNER pre-tagging are omitted. Use the same prefix
whenever you rerun `up`; without it, the full image remains the default.

This checks your machine (memory, disk, ports, tools), chooses and
downloads the model, starts the local UMRS (database, object store, model
server) in containers, installs the `r4` client into `.venv/` (it needs
[`uv`](https://docs.astral.sh/uv/) and prints how to install it if
missing), registers the stack as the `r4` source `standalone`, and ends
with a smoke test: one chat, one document upload, one query.
`STANDALONE_MINIMAL=1 ./r4-local up --yes` answers the questions with the defaults.

If you installed bun *after* this step, or after a later `git pull`, bring
the client and the console up to date (a re-run of `./r4-local up` keeps
the existing client as it is):

```bash
uv sync --all-packages --extra client --inexact && make tui-deps
```

Without bun or the release binary, `r4` falls back to a simpler line
interface.

## 4. Check the stack, then open the console

In a terminal:

```bash
./r4-local status
./r4-local doctor
source .venv/bin/activate
r4
```

`./r4-local doctor` ends with two lines meant for the platform's
developers — an `ollama parallel slots` hint (`OLLAMA_NUM_PARALLEL`, with
an `env/local.env` recipe) and a `plane conformance` warning
(`R4_RUN_E2E=1 pytest …`). Neither is a problem for the tutorial; leave
them as they are. What matters is the ✓ / ✗ lines above them.

From here on the whole tutorial happens **inside the console** (the R4
TUI that `r4` opens). Lines starting with `/` are console commands; lines
starting with `!` run a shell command in your workspace from the console
(its output is also shown to the model). In the console:

```text
/source                 # pick "standalone"
/health                 # gateway, endpoints, platform check: all green?
/models                 # the chat model the quickstart downloaded
```

Then type a chat message: *Say hello in one sentence.*

## 5. Three extra Python packages for the labs

The agent runs Python on your machine, so the libraries it uses must be in
that environment. Still in the console (`!` runs a login shell, so name
the client's own Python, `.venv/bin/python`):

```text
!uv pip install --python .venv/bin/python matplotlib pandas numba
!.venv/bin/python -c "import numpy, matplotlib, pandas, numba, pytest; print('labs ok')"
```

`matplotlib` and `pandas` are for the plots. `numba` is for one way of
making the travel-time solver fast in Lab 1.3; the NumPy way works without
it, so if `numba` will not install on your machine, carry on and tell us.

Leave the console with `/quit`, then **Ctrl+Q** within 3 seconds to
confirm. Then, in the terminal, run the one check that covers everything
the labs need:

```bash
./r4-local check --tutorial
```

It changes nothing and prints one table: the stack, the console, bun, the
lab packages, the eikonal tests of Lab 1.3, whether the ISC Bulletin
answers, free disk, the model's context window (`/context` will show
32,768 — and next to it a smaller working budget, 25,395, which Lab 1.1
explains) and the lab files. WARN rows are optional; any FAIL row, please
send us the whole table.

All green in `/health`, a one-sentence answer, `labs ok` and no FAIL row?
You are ready. Stop the stack until the day with
`./r4-local down` (your data stays); `STANDALONE_MINIMAL=1 ./r4-local up` starts it again.

*Outside the console* (fallback): `r4 source use standalone`, `r4 doctor`
and `r4 chat "…"` do the same checks from a plain terminal.

## 6. Where your data goes

Everything above runs on your laptop: files and results in a local object
store (SeaweedFS), document vectors in a local Postgres + pgvector, the
model in a local Ollama. Nothing is sent to an external AI service. The
tutorial covers when and how you might choose otherwise.

One lab goes out to the internet on purpose: the agent downloads the
observed arrival times of a real earthquake from the public ISC Bulletin
(International Seismological Centre (2026), On-line Bulletin,
https://doi.org/10.31905/D808B830). Only the request for that event leaves
your laptop. Without a network the lab uses a synthetic event instead.

## Help

[support channel / e-mail — to be announced]. Please include the output
of `./r4-local check --tutorial`, and of `/health` in the console (or
`r4 doctor`).
