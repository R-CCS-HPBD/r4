# Pre-work e-mail (EN) — ready to send

Dated 2026-11-23. Fill `<EVENT_NAME>`, `<EVENT_DATE>`, `<VENUE>`,
`<REPO_URL>`, `<REPLY_BY>` and `<CONTACT>`, then copy everything below the
line into the message. Send it about two weeks before the event (one week
at the latest; see [README.md](README.md)).

---

**Subject:** <EVENT_NAME> — please set up your laptop before <EVENT_DATE> (30–60 min)

Dear participant,

Thank you for registering for **<EVENT_NAME>** on <EVENT_DATE> at <VENUE>.

**What the tutorial is.** You will work hands-on with **R4**, an AI agent
for scientists, and **UMRS**, the platform that runs its models, knowledge
search and workflows. Everything runs on your own laptop: a local model, a
local document store, nothing sent to an external AI service. The thread
through the day is seismology: you download the P-wave arrival times of a
real earthquake, have the agent help make a 3-D travel-time solver fast,
check the results against your own documents, and in Part 2 package a
model search as a small workflow. No seismology background is needed.

**Please set up before the day.** It takes **30–60 minutes**, most of it
downloads (plan for a good network). On the day we only run a 5-minute
check, so a laptop that is not ready means watching instead of doing.

### 1. Will my laptop work?

| | Works (tested) | Should work (not yet tested — please try and tell us) | Does not work |
|---|---|---|---|
| OS | Linux x86_64 | macOS (Apple silicon or Intel), Windows 11 with WSL2 | Windows without WSL2 |
| Memory | 16 GB RAM or more | — | under 16 GB |
| Disk | 15 GB free, plus the model (5–19 GB, below) | — | less |
| Containers | Docker with Compose v2, or Podman 4.7 or newer with Docker Compose v2 | — | the Python `podman-compose` |
| GPU | not needed | an NVIDIA GPU makes the model faster | — |
| Ports | 8080 and 5555–5563 free | — | — |

The setup picks a free model for your memory:

| Your machine | Model | Download |
|---|---|---|
| 16–48 GB RAM without a ≥ 12 GB GPU (and Apple silicon without the Ollama app) | `qwen2.5:7b` | 4.7 GB |
| a ≥ 12 GB NVIDIA GPU, or ≥ 24 GB Apple silicon **with the Ollama app installed** (https://ollama.com/download) | `qwen2.5:14b` | 9.0 GB |
| 48 GB RAM or more | `qwen3:30b` | 18.6 GB |

On a laptop CPU the model is slow but works: expect answers that take tens
of seconds. Smaller models also make more mistakes; the handbook has
prompts for that, and it is part of what the tutorial teaches.

### 2. The steps

Follow the pre-work page step by step:

**<REPO_URL>/blob/main/docs/tutorial/en/00-prework.md**
(Japanese: <REPO_URL>/blob/main/docs/tutorial/ja/00-prework.md)

In short:

1. Install a container engine (Docker, or Podman with Docker Compose v2),
   `git`, `python3`, `curl`, `nc`, `openssl` and
   [`uv`](https://docs.astral.sh/uv/); then
   [`bun`](https://bun.sh) 1.3.14 or newer, which runs the console.
2. Clone the repository with its submodule (the page has the exact lines).
3. In the repository folder, run **one** complete command for your engine:

   ```bash
   # Docker
   STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up

   # Podman
   STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 STANDALONE_MINIMAL=1 ./r4-local up
   ```

   Keeping the engine, multilingual and minimal choices inline means no separate
   `export` can be missed. The command selects the smaller tutorial image
   (Docling and GLiNER omitted; Markdown RAG and embeddings retained), checks
   your machine, downloads the model, starts the local stack and installs the
   `r4` client. This is the long step.
4. Open the console (`source .venv/bin/activate`, then `r4`), pick the
   local stack with `/source` (`standalone`), run `/health`, and type a
   one-sentence chat message.
5. Install three lab packages from the console, as the page shows
   (matplotlib, pandas, numba).
6. Leave the console (`/quit`, then **Ctrl+Q**) and run the self-check:

   ```bash
   ./r4-local check --tutorial
   ```

### 3. What "ready" looks like

`./r4-local check --tutorial` changes nothing and prints one table with a
STATUS column (PASS / WARN / FAIL). You are ready when:

- **no row says FAIL**, and the table ends with
  `Ready for the tutorial (WARN rows are optional).`
- `/health` in the console was all green,
- the model answered your chat message, and
- the package check printed `labs ok`.

WARN rows are fine (for example `numba` missing, or the ISC Bulletin not
reachable from your current network: the labs then use a synthetic event).

Then stop the stack until the day with `./r4-local down` (your data is
kept). Run the same complete Docker or Podman command from step 2 to start it
again, with the engine and both package choices still inline.

### 4. If something fails

Please do not wait for the day. By **<REPLY_BY>**, send to **<CONTACT>**:

1. the **whole table** printed by `./r4-local check --tutorial`;
2. the output of `/health` in the console (or, if the console does not
   start, of `r4 doctor` in the terminal after `source .venv/bin/activate`);
3. if the `stack doctor` row fails or `./r4-local up` stopped: the output of
   `./r4-local doctor`, and the last 30 lines `./r4-local up` printed;
4. your OS and version, memory size, and container engine (Docker or
   Podman, and its version).

Please do not send configuration files or anything from `~/.config/r4`:
they contain access tokens. The outputs above contain none.

**What leaves your laptop.** Only one lab connects to the internet on
purpose: the agent downloads one earthquake's arrival times from the
public ISC Bulletin (International Seismological Centre (2026), On-line
Bulletin, https://doi.org/10.31905/D808B830). Everything else stays local.

We look forward to seeing you on <EVENT_DATE>.

<CONTACT>
