# Stand-alone R4 + UMRS — the whole platform on one host

**Status (2026-10-15).** The stack boots, and `r4 chat`, knowledge upload and
`r4 knowledge query` work end to end. That was measured on macOS (Apple M3,
podman machine, native ollama, dev profile):
`r4` → nginx → auth sidecar (JWT) → umrs `/umrs/llm` → endpoint registry →
ollama.
The knowledge graph, artifacts, teamup and the research loop were verified
by hand on 2026-10-09, and T2 passes on the dev profile (Known-missing,
below). Registration was verified then with the older `token` +
`r4 source use` + `r4 auth login` flow. **Ran live on Linux 2026-10-16** (a Linux workstation, Docker Engine): the one-command
path (`./r4-local up` — image build, bootstrap, stack up, the smoke test's
chat/ingest/retrieval), the `register` verb, the Docker overlay, an
idempotent re-run, `down` and a resume on the same volumes.

**Not yet run live:**
- `register` creating the stack's project on the server (added 2026-10-16,
  after the live run; tested against stubs and a local HTTP probe only);
- the GPU overlays (the live host was CPU-only);
- the macOS and WSL2 one-command paths;
- T2 on the hardened profile.

Fine for development and evaluation; do not put sensitive research data in
it yet.

Design: [ADR-090](../../docs/adr/090-standalone-single-host-deployment.md).
The plan and parity matrix are kept in the maintainers' development records.

## What this is

Everything that normally lives on an institution's front-end — `umrs-server`,
Postgres + pgvector, SeaweedFS, the NGINX + auth-sidecar edge, the MCP surfaces
and the model — runs in containers on one machine, for one scientist.

It is **not** a different product. The mode switch is one line of configuration:

```yaml
# site.yaml
scheduler:
  kind: compose          # ADR-004 — already one of the three legal authorities
```

`get_orchestrator()` hands back `DockerComposeBackend` instead of
`SlurmPodmanBackend` (`umrs/src/umrs/orchestrator/factory.py:45-49`). Everything
above that line — the durable job store, the attempt state machine, the sidecar
routers, the `X-Verified-*` HMAC handshake, the ZAP session binding, the access
guard, the knowledge spine — is the same process reading a different YAML file.

To the client the stack is one more **platform source**, `standalone`.
`./standalone.sh register`, which the one-command path runs, adds it with:
- its own 30-day token;
- its ZeroMQ address;
- the chat model the stack serves;
- the stack's project, which `register` also creates on the server
  (2026-10-16, below).

The model must be named: r4's built-in default is a cluster model that does
not exist here. Loopback is deliberately exempt from the `https://` upgrade
(`r4/src/r4/config.py`).

## Native Workspace static package (RA-1A, 2026-11-29)

The stand-alone `gateway-nginx` image now builds the native R4 Workspace from the committed `packages/r4-app/bun.lock`, verifies its strict distribution CSP, and bakes the resulting static `dist` into the runtime image. It serves that exact artifact at **`/app/next/`**, behind the existing cookie-auth edge and with SPA deep-link fallback and response CSP. There is no Node/Bun runtime, browser backend, development asset mount, or `/app/umrs-src` overlay in the package. No default flip is implied. *(2026-12-24: `/app/` now serves the r4-web console, next section.)* The served tree is root-owned and non-writable by the NGINX worker; `standalone.sh up` rebuilds the gateway from current sources (using layer cache), so a later checkout cannot silently serve an older Workspace.

Build tools and registry/model downloads belong to the build/bootstrap stages, not browser execution. This packaging does not by itself claim offline fresh-install acceptance, complete workflow/chat/model journeys, a published GHCR digest, or production rollout; see the dated release-acceptance plan for the evidence boundary.

## Web console static package (M-9, 2026-12-24)

The same image builds the r4-web console from `packages/r4-web/bun.lock` and serves it at **`/app/`**: open `http://127.0.0.1:8080/app/` in a browser. Without a login the edge redirects to the token form at `/auth/web-login`. Deep links such as `/app/media/review` fall back to the console's index page, and `/app/next/` stays the Workspace. The security headers, `media-src 'self'` included, are those of a front deployed with Ansible. The image carries no source maps: they are five times the size of the script, and the sources are in your checkout. The media pages have not been tried in a browser on this stack yet.

## One command

*(Added 2026-10-15; onboarding decisions D-5, D-6, D-7.)*
From the repository root:

```bash
./r4-local up            # = deploy/standalone/standalone.sh quickstart
```

It runs these steps, in this order (`lib/quickstart.sh`):

1. **Prerequisites, on your approval** (`lib/prerequisites.sh`). When required,
   `up` presents one download/start plan for missing host tools, Docker or
   Podman plus Compose v2, uv, and native Ollama on macOS. An interactive yes
   (or `--yes`) authorizes supported distro/Homebrew packages and engine
   starts; package managers may then request sudo. Declining installs nothing.
   Existing engines are used as-is. It adds no vendor repository, credential,
   `.bashrc`/profile line, or persistent environment setting—new tools are put
   on this `up` process's PATH only. Then the normal preflight verifies them.
2. **Preflight, with fixes** (`lib/preflight.sh`). It checks:
   - the host tools `python3`, `curl`, `nc` and `openssl`, and prints the
     exact `apt`/`dnf`/`pacman` line for a missing one;
   - memory in MiB with a 10 % tolerance, so a 16 GB host that reports
     15.3 GiB passes. Under WSL2 the limit is the WSL VM's, and the
     `.wslconfig` fix is printed. Docker Desktop uses the profile's VM floor:
     8 GB only for minimal services with native ollama, 16 GB otherwise;
   - under WSL2, systemd: required for rootless podman, only a warning under
     Docker Desktop;
   - on macOS with podman, a podman machine that exists, is *running*
     (`podman info`) and is big enough: **8 GB by default for the lightweight
     minimal + native-ollama setup**, 16 GB for the full image or the model
     inside. It is created, started or resized only with `--yes` or
     your yes; otherwise the exact command is printed. On macOS podman counts
     as the engine as soon as it is installed, so a first run reaches this
     offer even with the machine stopped or missing — unless Docker Desktop
     is installed too (its app bundle — a bare docker CLI such as brew's
     docker or colima is not Desktop) but not running: then podman counts
     only if its machine already exists (with a warning naming Docker
     Desktop), and with no machine the run stops, asking you to start
     Docker Desktop or to set
     `STANDALONE_ENGINE=podman`. Then `podman compose` must work: it needs a
     compose provider (`brew install docker-compose`);
   - under Docker Desktop (macOS, Linux, WSL2), the memory of Desktop's VM,
     which must be running;
   - disk space;
   - ports 8080 and 5555–5563, which must be free or held by this stack.
     A dev debugging port held by another program is moved in
     `env/local.env`, to a port nothing listens on and the stack does not
     publish;
   - the deploy profile (since 2026-11-24, `tools/standalone_profile_validator.py`):
     the active overlay with `env/local.env`, `env/.env.secrets` and your
     shell's settings layered on top, as compose will see them (`KEY = v`,
     `KEY: v` and `${VAR}` references are read the way compose reads them).
     A site-file line written in YAML the check cannot read (a flow mapping,
     anchor, alias, tag or quoted key) is refused. In any profile a relaxed gate
     (`UMRS_AUTH_MODE` other than `strict`, `GATEWAY_ALLOW_INSECURE_DEV_AUTH`)
     is refused; in hardened, so is every dev knob (ZMQ without CURVE or
     identity binding, a non-production gateway, uploaded code in-process,
     in-process steps, a development secret). Each refusal names its rule
     (`REFUSED [SP-...]`). With `STANDALONE_HPC=1` it also checks the shape of
     `site.hpc.yaml` (profile P2).
3. **Model by memory** (`lib/model.sh`, D-7). `--model NAME` overrides the
   table, and so does a value you set:

   | Memory | Model |
   |---|---|
   | < 12 GB | `llama3.2:3b` |
   | 12–24 GB | `qwen2.5:7b` |
   | ≥ 24 GB unified (Apple silicon, model on the host), or ≥ 12 GB VRAM | `qwen2.5:14b` |
   | ≥ 48 GB | `qwen3:30b` |

   Memory is the host's for your own ollama. For the model in a container
   it is the engine's: Docker Desktop's VM, or the macOS podman machine.
   The steps allow 5 % (a "48 GB" host reads ~47 GiB), GPU memory 2 % (an
   11 GB card is not a 12 GB one). The choice, the container's memory limit
   and its parallel slots go to `env/local.env`, never to the tracked
   `env/base.env`. A model or memory limit you set, in `env/local.env` or
   in `env/base.env`, is kept.
4. **ollama.** On macOS the stack uses your own ollama when one is
   installed, and checks that it serves the 32k window. With your yes it fixes
   the window (`launchctl setenv`); otherwise it stops with the exact fix.
   On Linux an ollama that listens on `127.0.0.1` only (the systemd default)
   cannot be reached from containers. The stack then runs its own ollama and
   prints the `OLLAMA_HOST=0.0.0.0` fix for using yours. Yours is used only
   when it listens beyond loopback *and* the `ollama` CLI is installed: one
   that listens widely with no CLI is usually itself a container, so the
   stack runs its own. A window that is short, or that your ollama does not
   report, is never registered. The model is pulled.
5. **`bootstrap`**, then **`up`** with the **dev** profile for a new stack
   (D-6: dev until hardened passes T2 and the WS-08 socket lands). The run
   says this in one line. A stack that already exists (its secrets or its
   volumes) with no recorded profile stays on hardened. `up` records the
   profile and engine in `env/.state` (gitignored). Bootstrap reads the
   secrets in a subshell: no later process (uv, make, r4) inherits them.
6. **The r4 client** from this checkout. If `.venv` is missing it is created
   with `uv sync --all-packages --extra client --inexact`. If uv is missing,
   its one-line install is printed.
7. **`register`** (D-5): a 30-day token for the stack's user, minted inside
   umrs, is piped into `r4 source add standalone … --api-key-stdin
   --default-model <model> --project default --replace`. The token is never
   an argument, a temporary file or output; r4 stores it in your r4 and
   umrs config (0600), as it does any source's key. **It never runs
   `r4 source use` or `r4 auth login`**: your active source (for example
   rccs) stays as it was. Use the stack with
   `R4_SOURCE=standalone .venv/bin/r4 chat "hello"`, or
   `source .venv/bin/activate && export R4_SOURCE=standalone` and then
   `r4 console`. `R4_MODEL` or `R4_PROJECT_ID` exported in your shell still
   override the source's model and project; the run names them.
   *(2026-10-16)* `register` then creates the stack's project as a server
   row: `POST /gw/projects` through the gateway, with a one-day token for
   the same user and project on curl's stdin (`-H @-`, `--noproxy '*'`).
   The server's create is idempotent (an existing row is returned as it is,
   never rewritten). Before this, no stand-alone path created the row, so
   `UMRS_PROJECT_DEFAULT_DATA_CLASS=non_sensitive` (compose.yaml, ADR-062
   amendment D-4) applied to nothing and `r4 project data-class … default`
   answered 404. `register` prints the class the server returned, the
   narrowing command for a `non_sensitive` project, and the owner when it
   is not the registering user; a failed create stops `register` by name.
8. **Smoke test**: one chat through the gateway with the source's own model
   and project, as `R4_SOURCE=standalone r4 chat` runs it; the bundled
   `sample/r4-local-sample.md` ingested, with a knowledge row and its
   vectors read from Postgres; one `r4 knowledge query` that must cite it.
   It prints a PASS/FAIL table and never reports PASS without that evidence.

Run it again at any time. On a working stack (umrs answers in its
container) it only checks, applies pending schema migrations, re-mints the
token, and re-runs the smoke test. The sample is not uploaded twice, unless
an earlier upload never got its vectors: then it is uploaded again. It
never deletes data. `./r4-local down | status | doctor | check | logs | register`
forward to the verbs below.

`./r4-local check --tutorial` (2026-11-23, `lib/tutorial_check.sh`) answers
"is this machine ready for the R4 + UMRS tutorial?" in one read-only
PASS/WARN/FAIL table: the stack doctor, the console (bun + this checkout or
the release binary), bun ≥ 1.3.14, the labs' Python packages in `.venv`
(numpy, matplotlib, pandas, pytest; numba optional), the eikonal acceptance
tests, the ISC Bulletin (WARN only), free disk against the chat model's
size, the served context window (32,768, what `/context` shows) and the
files the labs open (skills, `R4.md`/`AGENTS.md`, the Hatch MCP recipe, the
Part 2 bundle). It installs nothing and exits 1 on any FAIL.


## Requirements

| | |
|---|---|
| OS | Linux (Docker Engine or rootless podman), macOS (podman machine or Docker Desktop), Windows **via WSL2 only** |
| Engine | Docker Compose v2, or `podman compose` (podman ≥ 4.7) with Docker Compose v2 as its provider. The Python `podman-compose` is refused by name. With both installed: `STANDALONE_ENGINE`, else the engine recorded in `env/.state`, else docker when its daemon answers, else podman. A `docker` that is podman underneath (the podman-docker shim) counts as podman. On macOS with Docker Desktop installed (its app bundle — a bare docker CLI such as brew's docker or colima is not Desktop) but not running, podman counts only if its machine exists; otherwise the run stops and names both choices. (`STANDALONE_DESKTOP_APP` moves where the bundle is looked for.) An exported or recorded engine must answer, or the run stops naming it. Under Docker, `compose.docker.yaml` maps `host.containers.internal` to the host (podman does that itself). |
| RAM | Linux and WSL2: 16 GB total memory (compared in MiB, 10 % tolerance; WSL2: the VM's `.wslconfig` limit). Docker Desktop/Podman VM on macOS: **8 GB by default only for `STANDALONE_MINIMAL=1` with `STANDALONE_MODEL_HOST=native`**. Use 16 GB for the full image or when ollama also runs inside the VM; larger models need their own additional memory. On a 16 GB Mac use native: a 16 GB VM would starve macOS and ollama. `preflight` checks the right number and prints the resize line with it. |
| Disk | **15 GB to run full, 10 GB with `STANDALONE_MINIMAL=1`**: the UMRS image is pulled for linux/amd64 and linux/arm64; chat-model space is additional. `STANDALONE_MULTILINGUAL=1` additionally stages the measured **1.13 GB** multilingual-e5-base model. **30 GB to build** it yourself with `STANDALONE_BUILD=1` (~16 GB transient, never returned by a macOS podman VM). `STANDALONE_MIN_DISK_GB` overrides the run floor intentionally. |
| GPU | optional. CPU-only works. On Linux the container ollama gets the GPU when `nvidia-smi` works: `compose.gpu-nvidia.yaml` under Docker with the NVIDIA runtime registered or `nvidia-container-runtime-hook` on PATH; `compose.gpu-cdi.yaml` with a CDI spec under podman, or under Docker whose daemon has CDI enabled (`docker info --format '{{json .CDISpecDirs}}'` is not `[]`). A broken NVML is a CPU host. `STANDALONE_GPU=auto\|off\|nvidia\|cdi`, exported or in `env/local.env`, overrides. Not yet run live. |
| Network | **Internet required for now** (image pulls, `model pull`). The runtime model network has no egress. Fully offline/air-gapped is a later milestone — ADR-090 D-9. |

No engine installed yet, or a recorded engine daemon stopped? `./r4-local up`
will present a consent-based install/start plan on supported apt/dnf/pacman and
macOS + Homebrew systems. The manual alternative and provider checks are in the
[tutorial prework §1A](../../docs/tutorial/en/00-prework.md#1a-install-a-container-engine-docker-or-podman)
([日本語](../../docs/tutorial/ja/00-prework.md#1a-コンテナエンジンdocker-または-podmanを用意する)).
Native Windows remains unsupported; automatic installation adds no Docker
vendor repository and never silently edits the host. Run `doctor` only after
`up` succeeds; after a failed `up`, its container-health errors describe the
missing stack, not a second installation problem.

The run/build disk floor is checked before creating, starting or resizing a VM.
An existing `*_pg_data` volume keeps its original role password:
`POSTGRES_PASSWORD` is used only on first initialisation. When moving a stack to
another checkout, reuse the original secrets rather than generating replacements:

```bash
STANDALONE_SECRETS_FILE=/absolute/path/to/original/deploy/standalone/env/.env.secrets ./r4-local up
```

If the original file is unavailable, use the original stack to back up any data
you need first. Only for a completely disposable stack, `./deploy/standalone/standalone.sh reset --yes`
removes all local volumes (projects, knowledge, artifacts and models), then
`./r4-local up` initialises a fresh one. Reset deliberately keeps `./config/r4`
and the secrets file itself.

Native Windows is unsupported: `_BINARY_SUFFIXES` (`r4/src/r4/_cli/tui.py:43-48`)
has no win32 key, so the console binary cannot be fetched.

## By hand — developing on a Mac

The one-command path does all of this. By hand:

```bash
# once
echo 'STANDALONE_MODEL_HOST=native' > env/local.env   # model on native ollama (Metal), see below
ollama pull llama3.2:3b
./standalone.sh bootstrap        # secrets, IAM, migrations, bucket (the text embedder is in the image)

# every day
./standalone.sh up --dev         # waits for health, adopts the model; records dev in env/.state
./standalone.sh register         # the r4 source `standalone`; your active source is unchanged
```

After that `R4_SOURCE=standalone r4 chat "hello"` talks to your local stack.
`./standalone.sh token` still prints the manual login commands (`source use` +
`auth login`, which switch your active source).

### The UMRS image

`./r4-local up` and `./standalone.sh up` pull the published UMRS server image
`ghcr.io/r-ccs-hpbd/r4-standalone-umrs` (CPU, linux/amd64 for Windows/WSL2,
Intel Macs and Linux; linux/arm64 for Apple-silicon Macs), pinned by digest in
`compose.yaml` and `standalone.sh` (2026-11-06). The large server image is
not built on your machine; only the two small gateway images (`gateway-sidecar`,
`gateway-nginx`) are.

- **Smaller tutorial image:** `STANDALONE_MINIMAL=1 ./r4-local up` selects the
  separately published `ghcr.io/r-ccs-hpbd/r4-standalone-umrs-minimal` package;
  `--model llama3.2:3b` also chooses the smallest supported local chat model.
  It retains the e5 embedder, CPU torch, pypdf, python-pptx, chat and knowledge
  extraction, but omits Docling's layout-aware PDF handling and GLiNER
  pre-tagging (and their model bundles). Markdown RAG, ordinary embedded-text
  PDF/PPTX parsing, embeddings and semantic search remain. The published
  multilingual minimal package measures **4.05 GB on amd64 / 3.90 GB on arm64**
  (actual 2026-11-30 pulls; the earlier 2.93 GB package did not carry me5b).
  The full package above stays the default; set
  `STANDALONE_MINIMAL=0` or unset it to return. Its run floor is 10 GB; full
  remains 15 GB and local builds remain 30 GB, with chat-model space additional.
- **Anonymous public pulls** of both packages were verified on 2026-11-29
  (linux/amd64 + linux/arm64 manifests plus actual pulls). A GHCR login is
  needed only if your organization/network imposes its own credentials or
  limits; do not add one just to use these public packages.
- **Another image:** set `UMRS_IMAGE` in `env/local.env`.
- **Build from your checkout** (UMRS developers): `STANDALONE_BUILD=1`
  (exported or in `env/local.env`) selects `compose.build.yaml`, which builds
  `ai4s-standalone-umrs:latest` the way every install did before. It needs
  30 GB free. Every `up` with it set rebuilds the image (`compose build umrs`;
  the layer cache keeps an unchanged checkout quick). Before 2026-11-23 `up`
  reused any existing local image of that name, however old. `bootstrap` and
  `migrate` build it first too, so migrations run the checkout's code and the
  `up` that follows reuses that build (2026-11-23; before, they migrated with
  the old build).

The edit-run loop:

| You changed | Do |
|---|---|
| `umrs/src/**`, `umrs/protocol/**` or `r4-contracts/**` | `./standalone.sh restart` — the dev profile mounts your checkout over the image's code in `umrs`, `rag` and `umrs-docmodels`, and `restart` with no service restarts all three, so no rebuild (2026-11-23: it said `restart umrs`, which left `rag` and `umrs-docmodels` on the old code). `up` warns (and goes on) when the image has no `umrs.extensions` entry points: then the umrs-r4 extension (2026-11-21) is missing and only a rebuild (`STANDALONE_BUILD=1`) or a newer `UMRS_IMAGE` brings its routes back |
| `r4/**` | nothing — `r4` runs natively from your checkout |
| dependencies (`pyproject.toml`) | `STANDALONE_BUILD=1 ./standalone.sh up` builds the image from your checkout (compose.build.yaml; ≈16 GB of transient disk on macOS, never returned by the VM), or use the next published image (`UMRS_IMAGE`) |
| anything, and you want a clean slate | `./standalone.sh reset --yes` (destroys all volumes, including the embedder choice) |

## Commands

```bash
./standalone.sh quickstart [--yes] [--model NAME]  # everything, in order (= ./r4-local up)
./standalone.sh preflight              # check the host; refuses early and loudly
./standalone.sh bootstrap              # first run: secrets, IAM, s3cfg, migrations, bucket
./standalone.sh up [--dev|--hardened]  # hardened unless recorded or asked; records the profile
./standalone.sh register [user] [project]  # the r4 source `standalone`, 30-day token on stdin
./standalone.sh token [user]           # manual client login commands with a 30-day JWT
./standalone.sh doctor                 # health probes
./standalone.sh restart [svc...]       # restart services (default umrs, rag, umrs-docmodels); refreshes the gateway
./standalone.sh logs [svc]             # follow logs
./standalone.sh model pull|list|register
./standalone.sh embedder pull R D      # stage ANOTHER text embedder into /models/D (e5-base-v2 is bundled)
./standalone.sh reranker pull [R] [D]  # stage the cross-encoder (default MiniLM -> /models/ms-marco-MiniLM-L6-v2)
./standalone.sh migrate [--status]     # apply (or list) schema migrations against the running postgres
./standalone.sh orphan-repair [--apply] [--project P]...  # knowledge orphan repair; dry run unless --apply
./standalone.sh down                   # stop, keep data
./standalone.sh reset --yes            # DESTROY all volumes, keep service images
./standalone.sh uninstall --yes        # DESTROY all volumes and service images
```

## Uninstall completely

Run this from the repository root. Without `--yes` it refuses before touching the
engine; with it, the command removes this checkout's compose containers,
**all of this stack's volumes**, including projects, knowledge, vectors,
artifacts, S3 objects and downloaded models, and the service images used by
**every Compose profile**, including profiles that were not started by the last
`up`. Images still used by another container are left to the engine's normal
safety checks:

```bash
./r4-local uninstall --yes
```

If you have used both engines, their volumes and images are separate: repeat the
command once with `STANDALONE_ENGINE=docker` and once with
`STANDALONE_ENGINE=podman`, but only for the engines you actually used.

`./deploy/standalone/standalone.sh reset --yes` remains the volumes-only path
when you want to keep the cached images. Existing-volume data is not removed by
`down`, `status`, `doctor`, or an ordinary `up`. To finish removing the
installation afterward, delete
`deploy/standalone/env/.env.secrets` and `.venv` if you do not need them, and
remove the repository checkout from outside it. The command deliberately does
**not** delete `$HOME/.config/r4/**`: it can contain sources, tokens and companion
stores for other R4 deployments. Review that directory and remove it yourself
only when none of that data is needed elsewhere.

`env/local.env` (gitignored) holds this machine's own settings — it is layered
after the profile, and anything exported in your shell still wins. Never edit the
tracked `env/*.env` files for a host-specific choice. Quickstart writes its own
choices there (model host, model, memory, slots, moved dev ports) and records
each in `env/.state`, so a later run may update a value it chose itself, never
one you set (a model or memory limit an older install edited into
`env/base.env` counts as yours). `STANDALONE_GPU` and
`STANDALONE_HOST_GATEWAY` are read from there too. `env/.state` (gitignored,
0600) also holds the profile and engine `up` last used; later verbs read it,
and an exported `STANDALONE_PROFILE` or `STANDALONE_ENGINE` still wins.

## Profiles

Two profiles, differing by **configuration only** — there is no `if dev:` branch
in product code (ADR-090 D-2).

| | hardened (default) | dev (opt-in) |
|---|---|---|
| `UMRS_AUTH_MODE` | `strict` | `strict` — dev relaxes the *credential*, never the gate |
| `UMRS_ZMQ_AUTH_TYPE` | `session` (CURVE + ZAP) | `none`, loopback-only |
| `UMRS_STEP_EXECUTOR` | `podman` (sibling containers) | `inproc` |
| Uploaded step code | the staged podman lane (below) | the staged podman lane (below); until 2026-11-27 it ran in the UMRS process |
| Mocks | absent | absent: `slurm-mock` and `compute-mock` are the `ci` compose profile (`STANDALONE_PROFILES=core,ci`) |
| Chosen by | the default, and an existing stack with no recorded profile | `STANDALONE_PROFILE=dev`, `up --dev`, or quickstart on a new stack; `up` records it in `env/.state` and later verbs follow it |
| Banner | none | red `DEV PROFILE` banner on each verb; quickstart says it in one line instead |

Dev is for development and demos. It is not a "lighter install" of the same
thing, and `standalone.sh` says so every time it starts.

(2026-11-24) With profile P2 on (next section) uploaded step code goes to
your cluster instead, on either profile: UMRS sends it to an open HPC lane
before anything else (`umrs/src/umrs/server/step_trust.py`,
`uploaded_code_lane`).

### Uploaded workflow steps: the staged podman lane (ADR-091)

*(2026-11-27, slice S-D64-3.)* A workflow you upload runs on your own
machine, one container per step, on both profiles. `site.yaml` opts in
(`step_executor.uploaded_code_lane: podman`). UMRS stages the step's
declared inputs as files and runs the container with no network, no
capability, no credential and a read-only root. The step answers with JSON,
and UMRS collects its `out/` into your project's output bucket. The step is
never imported into the UMRS process. The dev profile ran uploaded steps
there (`legacy_in_process`) until this change; it no longer does.

What `standalone.sh` wires (`lib/steplane.sh`, on every verb):

| Value | What it is |
|---|---|
| `STANDALONE_PODMAN_SOCKET` | Your **rootless** podman API socket (`podman info`), mounted into `umrs` at `/run/podman/podman.sock`. Linux: `systemctl --user enable --now podman.socket` |
| `STANDALONE_STEP_ROOT` | Where per-step workdirs are made: `$XDG_DATA_HOME/r4-standalone/steps` (default `~/.local/share/...`), mounted at the **same path** inside `umrs`, because podman on the host resolves the step's mounts. Set it in `env/local.env` to move it (an absolute path, no `:` or `,`; on macOS a path under your home, which the podman machine shares) |
| `STANDALONE_STEP_USER` | Your `uid:gid`. The step runs as you under `--userns=keep-id`, so it can read the files UMRS staged |
| `STANDALONE_STEP_IMAGE` | The step image: the UMRS image the stack runs (or your local build with `STANDALONE_BUILD=1`), mapped by `compose.steplane-image.yaml`. Not on profile P2: there `site.hpc.yaml` names the cluster's step image, and a compose value would replace it |

The `umrs` service runs with `label=disable`: on an SELinux host a confined
container may not connect to your podman socket. Whoever holds that socket
can start containers as you. Only `umrs` holds it, and it never passes it,
your credentials or the network to a step.

**Where the lane is off.** On the Docker engine, under rootful podman, with no
podman socket, or with a step root podman cannot name, `standalone.sh` says so
(`! uploaded workflow steps are refused on this host: <why>`). It then adds
`compose.steplane-off.yaml`, and an uploaded workflow is refused by name
(ADR-074), never run inside UMRS. `./standalone.sh doctor` shows the lane's
state. On the dev profile only, with the lane off, you can still put
`UMRS_STEP_UPLOADED_CODE=legacy_in_process` in `env/local.env` to run your
own code in the UMRS process, at your own risk; hardened refuses it
(`standalone.sh preflight`, rule SP-UPLOADED).

**Image.** The published image pinned before 2026-11-27 predates the lane: on
hardened it ignores the opt-in and refuses uploaded code by name. Until the
pin moves, use `STANDALONE_BUILD=1`; the dev profile runs the checkout's UMRS
source and works with the pinned image.

T0 is `tests/test_standalone_step_lane.py`. Its live half (T2: an uploaded
two-step workflow to `succeeded`, the second step reading the first one's
output, no network and no credential in either) runs in
`.github/workflows/standalone-e2e.yaml`; on Docker it asserts the refusal.

## Profile P2 — your own Slurm cluster

The decision record of 2026-11-24 (§1, DEC-090) names three deploy profiles:
**P1** is this stack on one machine; **P2** is P1 plus a Slurm cluster you
already have an account on; P3 is an institutional front. P2 needs nothing
from us: no hosted front, CA, registry or domain.

What changes: the site file becomes `site.hpc.yaml`, an overlay that
`extends` `site.yaml`, with `scheduler.kind: slurm-remote`. Workflow steps
that carry uploaded code then run as Slurm jobs on your cluster. This
machine's UMRS stages their inputs over SSH, submits them through a small
helper on the login node, and collects the outputs. This is the same lane
the institutional fronts use (ADR-074). The step gets files only: no storage
credential and no tunnel to this machine. Everything else stays as in P1
(database, object store, model, MCP, knowledge). The model stays because
`compose.hpc.yaml` also sets `RIVAULT_ORCHESTRATOR=compose`: UMRS reads that
before `scheduler.kind`, so the endpoint orchestrator (and the janitor that
checks the chat model's row) stays P1's, and only the step lane, which
`scheduler.kind` switches on by itself, goes to the cluster.

**On the cluster** (once, as your own login):

1. A shared filesystem path that the login node and the compute nodes both
   see, for the step workdirs, the image archive and the job-info files.
2. A checkout of the UMRS repository, at the release this stack runs. The
   lane runs `deploy/_common/umrs_step_helper.py` and
   `src/umrs/mini-rivault-llm/venue.sh` from it.
3. podman on the compute nodes, and the platform step image built into the
   archive, from that checkout on the login node:
   `deploy/_common/stage_step_image.sh --arch "$(uname -m)" --archive-dir <archive dir>`.
   It prints one JSON line. Its `image` value (`localhost/umrs-step:<sha12>`)
   is your `step_executor.image`.

**On this machine:**

```bash
cp site.hpc.example.yaml site.hpc.yaml       # gitignored; edit every <placeholder>
ssh-keygen -t ed25519 -N '' -f ~/.ssh/r4-hpc # one key for the cluster only;
                                             # add ~/.ssh/r4-hpc.pub to the cluster's
                                             # ~/.ssh/authorized_keys
ssh -i ~/.ssh/r4-hpc <login host> true       # once by hand: check the host key
ssh-keygen -F <login host> > ~/.ssh/r4-hpc.known_hosts
cat >> env/local.env <<'EOF'
STANDALONE_HPC=1
STANDALONE_HPC_SSH_KEY=/home/you/.ssh/r4-hpc
STANDALONE_HPC_KNOWN_HOSTS=/home/you/.ssh/r4-hpc.known_hosts
EOF
./standalone.sh up
```

`STANDALONE_HPC=1` adds `compose.hpc.yaml`, which changes only the umrs
service. It points `UMRS_SITE_CONFIG` at `site.hpc.yaml` and mounts that
one key read-only at `/run/secrets/umrs-hpc-ssh-key`. It also mounts your
known_hosts file read-only. Preflight refuses to start when `site.hpc.yaml`
is missing, when a required key below is empty, `""` or still its
`<placeholder>`, when a cluster path is not absolute, when the key file is
readable by others, or when the known_hosts file has no entry for the login
node. Remove `STANDALONE_HPC=1` to go back to P1. The site name stays
`standalone`, so runs and projects stay visible in both profiles.

Keys you fill in (`site.hpc.example.yaml` explains each one):

| Key | What it is |
|---|---|
| `scheduler.partition` | A partition your account may submit to |
| `scheduler.hpc_access.operator` | Who runs this deployment (you) |
| `scheduler.hpc_access.service_account.login` | Your cluster login; must equal `extra.ssh_user` |
| `scheduler.hpc_access.service_account.consent_ref` | Your note that the login is yours and you agree to its use. Preflight requires it. It is not enough on its own: see `allowed_projects` below |
| `step_executor.partition` | The partition the steps run on (a comma list = candidates) |
| `step_executor.image` | The platform step image, `name:tag` as `stage_step_image.sh` printed it |
| `step_executor.image_archive_dir` | Cluster path of the image archive |
| `step_executor.workdir_root` | Cluster path for per-step workdirs |
| `step_executor.helper_path` | `<umrs checkout>/deploy/_common/umrs_step_helper.py` |
| `step_executor.venue_script` | `<umrs checkout>/src/umrs/mini-rivault-llm/venue.sh` |
| `extra.ssh_target` | The login node's host name (not an alias from your own `~/.ssh/config`; the container does not see that file) |
| `extra.ssh_user` | Your cluster login |

`scheduler.hpc_access.service_account.allowed_projects` is set for you to
`["*", "default"]`. The reserved `*` admits every verified project, including
projects created later, so no edit is needed for a new project. Keep the
explicit `default`: UMRS admits the default bucket only when this list names
it, so with an empty list every non-admin token, including the one
`standalone.sh token` mints, is refused `project_not_allowed` (ADR-112 G-8,
`umrs/src/umrs/orchestrator/hpc_identity.py`).

Keys set for you, which you may change: `step_executor.remote_enabled: true`
(the lane's on switch); `step_executor.uploaded_code: refuse`;
`gpus`/`cpus`/`memory`/`time_limit`/`account`;
`gpu`/`gpu_form`/`gpu_flag` for GPU steps; `allowed_images`;
`extra.ssh_port`, `ssh_proxy_jump` (a bastion), `ssh_identity_file` (must
stay the path `compose.hpc.yaml` mounts) and `ssh_control_path`.

Serving a model on the cluster is not part of P2. `extra.slurm_job_info_dir`
and `extra.slurm_wrapper_script` stay unset; preflight refuses either one
set to a `<placeholder>` or a relative path. (2026-11-24 review: the first
version of this section offered that pair, and left `slurm-remote` as the
orchestrator of the whole server, whose janitor then deleted the local chat
model's row.)

Not yet run live (2026-11-24): P2 against a real user cluster is a
maintainer receipt. The tests (`tests/test_standalone_hpc_profile.py`) check
the overlay against the site schema and the lane switch
(`hpc_lane_available()` true with the overlay, false on `site.yaml`). They
also build the SSH step executor from the overlay with stub engines, and run
the preflight checks. Session venues on the cluster (`cluster:<name>`) are
not part of P2.

## Model backends

One seam, three adoptions (ADR-090 D-3). Each is an `EndpointRegistry` row
created by `POST /umrs/endpoints` then `PUT .../status ready` — stand-alone
**adopts** an endpoint, it never provisions one, so no GPU floor is relaxed.

- **`local`** (default) — **ollama** on the `standalone-models` network, which is
  `internal: true`. Offline is enforced at the network tier, not by environment
  variables. Small models are the default: `llama3.2:3b` (~2.0 GB) on a laptop,
  `qwen2.5:7b` or `:14b` where there is VRAM to spare. The model **must support
  tool calling** or the companion cannot call tools — verified working on
  `llama3.2:3b` 2026-10-08 (`finish_reason: tool_calls`).

  Because the runtime network has no egress, weights are staged explicitly:

  ```bash
  ./standalone.sh model pull llama3.2:3b   # needs network; writes to the volume
  ./standalone.sh model list               # what is staged
  ```

  Then set `STANDALONE_CHAT_MODEL` in `env/local.env` (quickstart writes the
  model it chose there). `up` refuses by name if the configured model is not
  staged, rather than failing at first chat.

  `OLLAMA_CONTEXT_LENGTH` (default 32768) must stay large: ollama otherwise
  serves 4096 tokens, and the companion's tool set alone is ~10.5k, so tools get
  silently truncated. **On macOS the model runs on CPU inside the podman VM** —
  fine for staging and smoke tests, far too slow for an interactive agent. Use a
  GPU Linux host for real work.
  **On a Mac, run the model natively instead** (`STANDALONE_MODEL_HOST=native` in
  `env/local.env`). The containers then reach your own ollama at
  `host.containers.internal:11434`, which uses Metal — far faster than CPU inside
  the podman VM. With `STANDALONE_MINIMAL=1`, the VM defaults to **8 GB** because
  it hosts only the lightweight services; the full image keeps the 16 GB floor.
  Native ollama still uses its own host memory. The trade-off: offline is then
  only as strong as your host's setup, not enforced by the container network.
  `up` refuses to register a native model whose served window is below
  `OLLAMA_CONTEXT_LENGTH`, or that does not report its window, and prints
  the fix (`STANDALONE_ALLOW_SHORT_CONTEXT=1` registers it anyway).
  **On Linux**, a native ollama must listen beyond `127.0.0.1` to be reached
  from containers (`OLLAMA_HOST=0.0.0.0:11434` in its systemd unit). That
  serves the unauthenticated ollama API to your network unless a firewall
  blocks 11434. So by default quickstart runs the container ollama there.

  **Parallel slots (ADR-093 MD-11, decided 2026-10-11).** On a capable host —
  ≥ 16 GB RAM, or a GPU — the recommended setting is `OLLAMA_NUM_PARALLEL=2`:
  side calls (the router, extraction, the sufficiency check) then get their own
  slot instead of evicting the agent's. The default stays `1`, because two
  slots at a 32k window need ~9.6 GiB of KV cache for `llama3.2:3b`, over the
  default `STANDALONE_CHAT_MEM=8g`.
  - Container ollama: `OLLAMA_NUM_PARALLEL=2` and `STANDALONE_CHAT_MEM=12g` in
    `env/local.env`, then `./standalone.sh up`.
  - Native ollama (`host.containers.internal:11434`): compose does not manage it,
    so set it on the host — macOS app: `launchctl setenv OLLAMA_NUM_PARALLEL 2`,
    then quit and reopen Ollama; Linux service: `systemctl edit ollama`
    (`Environment=OLLAMA_NUM_PARALLEL=2`); by hand: `OLLAMA_NUM_PARALLEL=2 ollama serve`.

  `./standalone.sh doctor` prints the slot count it can read (the container's
  env, or the launchd/systemd env of a native ollama) as a hint; it never fails
  on it.
- **`hosted`** — an external API through the existing `infer_proxy` with a squid
  egress sidecar. Requires the project's `data_class` to be `non_sensitive`
  unless the API is an institutional provider (ADR-062 amendment 2026-10-15).
  On a stand-alone stack no external institutional provider is configured by
  default; set `UMRS_INSTITUTIONAL_PROVIDER_HOSTS` before `./r4-local up` to
  opt in. Compose passes that list to umrs, which also packages no list
  (2026-11-22); `register` never runs `r4 login`, which is how r4 learns a
  site's list (2026-10-16). `non_sensitive` is the
  stand-alone default for new projects, and `register` creates the stack's
  project with it (2026-10-16); check/change with
  `r4 project data-class get|set`. Research data leaves the machine; the TUI
  marks the session.
- **`remote`** — models stay on the institution's GPU cluster, everything else
  local, over the existing `ssh_tunnel.sh`.

The **embedder is a separate knob** and defaults to local-CPU under all three, so
switching chat backend never invalidates a catalog (ADR-090 D-4).

### Japanese / multilingual embeddings

Fresh and existing stacks can opt into `intfloat/multilingual-e5-base`:

```bash
# Docker
STANDALONE_ENGINE=docker STANDALONE_MULTILINGUAL=1 ./r4-local up

# Podman
STANDALONE_ENGINE=podman STANDALONE_MULTILINGUAL=1 ./r4-local up
```

Select the engine inline as shown, even when Docker or Podman was already
installed; no separate `export STANDALONE_ENGINE=...` is needed.

The quickstart stages `/models/me5b` once (measured **1,129,291,521 bytes** on
2026-11-30), selects it for both ingest and query encoding, and subsequently
loads it offline. New standalone images bundle the same pinned model, so the
usual path is a local copy from the image; the network fallback exists for
older images. `site.yaml` declares the separate **me5b** space (768
cosine-distance dimensions); the original e5-base-v2 space and every volume are
left intact. On a healthy rerun the model is prepared even though the initial
bootstrap is skipped. An explicit `UMRS_KNOWLEDGE_EMBED_MODEL` still wins.

After changing an existing stack, **re-ingest or re-embed the documents you
need in me5b**: old e5 vectors are not translated into multilingual ones.
Ingest only tutorial material on a first migration and check a Japanese query
before migrating other knowledge. Remove the flag and any custom
`UMRS_KNOWLEDGE_EMBED_MODEL` on a later `up` to keep using the original e5
space instead. No reset is required for either direction.

For a custom different model, retain the lower-level
`./standalone.sh embedder pull <hf-repo> <directory>` command instead; it must
be staged and registered in its own embedding space rather than mixed with e5
or me5b vectors.

## Ports

The hardened profile publishes only the gateway (`127.0.0.1:8080`) and the ZMQ
planes (`5555`, `5556-5563`). The umrs sidecar (`8082`) is **not** published: its
routers trust the `X-Verified-*` headers the edge sets, without an HMAC check, so
a published port would let any local process act as any project. The dev overlay
(`compose.dev.yaml`) publishes the sidecar and the stores on loopback for
debugging, each on a port you can move: `STANDALONE_UMRS_HTTP_PORT` (8082),
`STANDALONE_POSTGRES_PORT` (5432), `STANDALONE_S3_PORT` (9000),
`STANDALONE_S3_IAM_PORT` (8111) and `STANDALONE_SIDECAR_PORT` (8081) in
`env/local.env`. Quickstart moves one that another program holds. Everything
else is reached through `compose exec -T`.

## MCP

Hatch/Hatchling, exactly as the remote deployment uses it (ADR-090 D-5). The Hatch
runtime runs on your machine and UMRS runs in a container, so tell the runtime where
to listen and what address UMRS should dial:

```bash
export HATCH_REGISTRY_URL="$PWD/../../mcp-servers/hatch-registry"   # the in-repo registry
export R4_HATCH_BIND_HOST=0.0.0.0                       # a loopback-only port is unreachable from podman on macOS
export R4_HATCH_ADVERTISE_HOST=host.containers.internal
r4 mcp hatch install platform-tools
r4 mcp hatch connect platform-tools
```

Listening beyond loopback is safe: the runtime then gets a random per-runtime token,
requires it on every request (a LAN peer gets 401), and registers it with UMRS, which
presents it on each tool call. Listings show the token as `***`. Verified 2026-10-09:
a call through UMRS reaches the tool, and the tool's own gateway calls go to this
stack. The full write-up is kept in the maintainers' development records.

## Knowledge and RAG

*(Updated 2026-10-09.)*

- **`r4 knowledge upload <file>`** builds a graph and vectors: the local chat model
  extracts entities and relations through the endpoint registry, and the e5-base-v2
  bundled in the image writes the vectors. Follow it with `r4 job list`.
  `graph-ingest --file` does the same into a named graph.
- **By modality:** text, code and structured files embed; PDF and PPTX embed through
  their extracted text. An image, video, audio or binary file **fails** its understand
  and embed steps by name ("no embedding model for image content"): this site has a
  text embedder only.
- **`r4 knowledge search`** ranks by meaning (the RAG service encodes the query with
  the same model) and names the lane it ran.
- **`r4 knowledge query "<question>"`** answers from your uploaded documents and cites
  them by name. The legacy per-experience RAG store is not consulted
  (`UMRS_RAG_QUERY_FACADE=spine`, the default).
- **Orphan repair (ADR-093 MD-17, 2026-10-11).** Embed writes from before wave F's
  one-transaction writer could leave chunk or file nodes whose artifact row is
  gone. `./standalone.sh orphan-repair` counts them per project and writes
  nothing; read the JSON line, then `./standalone.sh orphan-repair --apply`
  deletes them (one transaction per project; a second run finds nothing).
  Projects are named with `--project P` (repeatable); without one it checks
  `default`, the project `token` uses. Run `./standalone.sh migrate` first
  (0122 indexes the column the repair reads).

## The retrieval eval loop (ADR-093)

*(Added 2026-10-10.)* ADR-093 changes retrieval one measured factor at a time,
on the SciFact harness in `benchmarks/retrieval/` (its README has the data and
the arms). Every factor is a knob, and the stack never needs an image rebuild
for one. One turn of the loop:

1. **Code.** Edit `umrs/src/**`. The dev profile mounts it into `umrs` and
   `rag` (and `umrs-docmodels`), so `./standalone.sh restart` runs the new code.
2. **Schema.** A new migration (the lexical lane's 0120, the graph lane's
   label index 0121) applies against the running database: `./standalone.sh migrate --status` lists what is pending,
   `./standalone.sh migrate` applies it. Dev applies the checkout's
   migrations; hardened applies the ones in its image.
3. **Models.** The cross-encoder is staged once, with network:
   `./standalone.sh reranker pull` (MiniLM, ~91 MB, into the `umrs_models`
   volume). Then `UMRS_RAG_RERANKER_MODEL=/models/ms-marco-MiniLM-L6-v2` in
   `env/local.env`. A hub id is refused by name: nothing downloads at runtime.
   The image never bakes MiniLM in (ADR-093 MD-3, decided 2026-10-11): this
   pull is the one path, and the reranker stays off by default
   (`UMRS_RAG_RERANK_DEFAULT=off`; S4 failed narrowly).
4. **Knobs.** Every ADR-093 knob is mapped in `compose.yaml` with its
   default (listed in `env/base.env`). Set one in `env/local.env`, then
   `STANDALONE_PROFILE=dev ./standalone.sh up`. `restart` does not re-read env:
   an env file only interpolates when a container is created.
5. **Check.** `./standalone.sh doctor` says whether the reranker is off,
   staged, or configured but not what the rag container runs (a forgotten
   `up`). The rag service's `/rag/stats` names the reranker model and revision,
   or says `unavailable (not staged)`, and every `GET /gw/rag/retrieve?trace=1`
   reports each lane, `unavailable` with its reason included.
6. **Measure.** Run the arm, paired against its predecessor and the baseline,
   with `benchmarks/retrieval/run.py`. Keep the commits, the model revisions
   and the `UMRS_RAG_*` values with the result. A default changes only when
   its gate in ADR-093 passes on the tune split.

## Known-missing

- WS-06: the `hosted` and `remote` backends. `local` (ollama) is adopted as an
  `EndpointRegistry` row by `up`; the other two are not wired.
- WS-08 step lane: `UMRS_STEP_WORKDIR` under an identical-path mount — the fix was
  measured to work inside `podman machine` on 2026-10-08. *(2026-11-27, S-D64-3:
  implemented for the staged podman lane; see "Uploaded workflow steps" above.
  The macOS podman-machine leg of it is not yet measured.)*
- WS-09 parity suite. **Verified by hand on 2026-10-09:** the knowledge graph,
  artifacts, teamup and research loop each run end to end
  (validation report §9–§12, maintainers' development records). **T0** (deployment truth over these files) is
  `tests/test_standalone_deployment_truth.py`. **T2** (the four planes, live) is
  `R4_RUN_E2E=1 STANDALONE_PROFILE=dev pytest tests/test_standalone_live_e2e.py`:
  8 passed in about 2 minutes on the dev profile. Still missing: a T2 run on
  hardened, a CI lane for it (WS-10), and a `doctor` that runs it.
  *(2026-11-24, S-D62-3:)* the CI lane exists: `.github/workflows/standalone-e2e.yaml`
  runs T2 on GitHub-hosted runners with docker and podman (hardened on every
  run, dev nightly), nightly and on a PR labelled `standalone`, from an image
  built from the checkout. Its model is a canned stub
  (`./standalone.sh model stub start`, then `model register`: the real POST +
  PUT registry path), `STANDALONE_PROFILES=core`; never for research. Its first
  green run, and so the first hardened T2, is still to be recorded.
- Hardened embeds in the UMRS process, not in the ADR-061 sandbox, and its
  workflow steps cannot launch: both need the podman socket in the umrs container
  (WS-08). *(2026-11-27: the socket is mounted now (S-D64-3), and uploaded steps
  run in the staged lane. Platform-template steps (`PodmanExecutor`) and the
  embedding sandbox through it are not yet verified on the stack.)*
- Search scores are uncalibrated (ADR-083 D-5), and the knowledge lane has no image
  embedder: see the validation report §7–§8.
