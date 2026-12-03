# Pre-work — set up your laptop before the day

Dated 2026-12-02 · R4 + UMRS tutorial · EN ([日本語](../ja/00-prework.md))

Please do this **before** the event: it takes 30–60 minutes, most of it
downloads. On the day there is only a 5-minute check. If something fails,
send us the output of `./r4-local check --tutorial` (step 5) — do not wait
for the day.

## 1. Will my machine work?

| | Supported (tested) | Best effort (not yet tested) | Not supported |
|---|---|---|---|
| OS | Linux x86_64 | macOS (Apple silicon or Intel), Windows 11 with WSL2 | Windows without WSL2 |
| Memory | 16 GB RAM or more | — | under 16 GB |
| Disk | 15 GB full or 10 GB minimal, plus the chat model (below), the **1.13 GB** multilingual embedder and **5 GB for the labs**; 30 GB plus those models if images are built locally | — | less |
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
| only on request: `STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up --model llama3.2:3b` | `llama3.2:3b` | 2.0 GB |

On a slow network, add `--model qwen2.5:7b` to either complete command in
step 3 to keep the download small. On a laptop CPU the model is slow but
works; plan for answers that take tens of seconds.

**Container VM memory is different from total laptop RAM.** Start the Docker
Desktop or Podman VM at **8 GB** for the tutorial's lightweight combination:
`STANDALONE_MINIMAL=1` plus native Ollama on macOS
(`STANDALONE_MODEL_HOST=native`). Use **16 GB** if you select the full image
(`STANDALONE_MINIMAL=0`) or run Ollama inside the VM. Larger models also need
the additional host/model memory shown above. This does not lower the 16 GB
total-laptop requirement or change the shared-memory checks on Linux/WSL2.

## 1A. Install a container engine (Docker or Podman)

**Simplest path:** on apt/dnf/pacman-based Linux or macOS with Homebrew, let
`./r4-local up` do it. Before checking the engine, it presents one plan for any
missing host tools, Docker/Podman + Compose v2, uv, and native Ollama on macOS.
An interactive yes (or `--yes`) authorizes those downloads and starts; the
package manager may request sudo. Nothing downloads without your approval and
no shell startup file is edited. An existing engine is left alone, and an
explicit `STANDALONE_MODEL_HOST=container` prevents a native-Ollama install.

If `docker compose version && docker info`, or `podman compose version && podman info`,
already works, skip this section. Otherwise, either use `up`'s approved plan,
or install **one** engine manually below. Package-manager paths are used;
do not add `/opt/podman/bin` or another install-specific directory to PATH by hand.

### Linux: rootless Podman (no Docker Desktop needed)

Debian/Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y podman docker-compose-v2 uidmap dbus-user-session
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
```

Fedora/Rocky/AlmaLinux:

```bash
sudo dnf install -y podman docker-compose
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
```

On either distribution, verify both Compose and the rootless service:

```bash
podman --version
podman compose version
podman info
```

Already running Docker instead? Keep it and verify `docker compose version && docker info`.
Step 3 has a complete command for each engine; the choice travels inline with `up`,
so there is no separate `export` to remember.

### macOS: Homebrew Podman

```bash
eval "$(brew shellenv)"
brew install podman docker-compose
hash -r

podman machine init --memory 8192 --disk-size 30
podman machine start
podman compose version
podman info
```

`podman compose` uses the Compose v2 plugin just installed by Homebrew. If a
machine already exists, run only `podman machine start`. The **8 GB allocation
above is the default only for minimal services with the native
[Ollama app](https://ollama.com/download)** (`brew install --cask ollama`,
`open -a Ollama`, and add `STANDALONE_MODEL_HOST=native` to `up`). Native
Ollama still uses Mac memory outside the VM.

Use **16 GB instead** for the full image or to run Ollama inside the VM,
subject to your Mac's total and available memory. For a new machine, replace
`--memory 8192` with `--memory 16384`. To resize an existing stopped stack
without deleting its volumes:

```bash
./r4-local down
podman machine stop
podman machine set --memory 16384  # use 8192 only for minimal + native Ollama
podman machine start
```

Docker Desktop users make the same choice under **Settings → Resources →
Memory**. Use 8 GB only for minimal + native Ollama, or 16 GB for full/model-in-container.

### Windows 11: use WSL2, never native Windows

Native Windows is unsupported. Use an Ubuntu WSL2 distribution and run the
R4 commands inside it. There are two supported engine choices.

**Choice A — Docker Desktop WSL integration.** Install Docker Desktop for
Windows and enable its WSL integration for your Ubuntu distribution. In Ubuntu:

```bash
docker compose version
docker info
```

Use the complete Docker command in step 3; it selects the engine inline.

**Choice B — rootless Podman in Ubuntu.** Install Ubuntu if needed, then enable
systemd and Podman:

```bash
# In Windows PowerShell, if Ubuntu is not installed yet:
wsl --install -d Ubuntu

# Now inside Ubuntu:
sudo apt-get update
sudo apt-get install -y podman docker-compose-v2 uidmap dbus-user-session
printf '[boot]\nsystemd=true\n' | sudo tee /etc/wsl.conf
```

Save your open WSL work, then restart WSL from Windows PowerShell
(`wsl --shutdown` closes those sessions; it does not delete your files or
volumes). Reopen Ubuntu and verify:

```bash
sudo loginctl enable-linger "$USER"
systemctl --user enable --now podman.socket
podman --version
podman compose version
podman info
```

If the first error was `no supported container engine found`, complete the
appropriate checks above and then run `up` again. Do **not** use `doctor` as an
installation test: after a failed `up`, it can only report that the gateway,
UMRS and RAG containers were never started. Run it only after `up` succeeds.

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

Choose the engine you verified in step 1A and run **one** complete command:

```bash
# Docker
STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up

# Podman
STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up
```

The engine, multilingual embeddings and minimal package are deliberately inline
with `up`: copying the command preserves all three choices, without a separate
`export`. `STANDALONE_MINIMAL=1` selects the smaller tutorial UMRS package:
Markdown RAG, embeddings, ordinary PDF/PPTX text parsing and chat remain, while
Docling layout extraction and GLiNER pre-tagging are omitted.
`STANDALONE_MULTILINGUAL=1` stages the measured **1.13 GB**
`intfloat/multilingual-e5-base` model into the separate **me5b** embedding space
for reliable Japanese retrieval; the original e5 space stays intact. Reuse the
same complete command whenever you rerun `up`; without `STANDALONE_MINIMAL=1`,
the full image remains the default, and without `STANDALONE_MULTILINGUAL=1`,
e5-base-v2 remains the default embedder.

This checks your machine (memory, disk, ports, tools), chooses and
downloads the model, starts the local UMRS (database, object store, model
server) in containers, installs the `r4` client into `.venv/` (it needs
[`uv`](https://docs.astral.sh/uv/) and prints how to install it if
missing), registers the stack as the `r4` source `standalone`, and ends
with a smoke test: one chat, one document upload, one query. Append `--yes`
to either complete command above to answer the questions with the defaults.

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
You are ready. Stop the stack until the day with `./r4-local down` (your data
stays). Restart with the same complete command for your engine:

```bash
# Docker
STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up

# Podman
STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up
```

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
