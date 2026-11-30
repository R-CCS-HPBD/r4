# Tester script — pre-work, Lab 1.1 and Lab 2.2 on macOS and Windows WSL2

Dated 2026-11-23 · for testers of the R4 + UMRS tutorial · report with
[tester-report-template.md](tester-report-template.md) to `<CONTACT>` by
`<REPORT_BY>`.

**Why you.** The tutorial has run live only on Linux. macOS and Windows 11 +
WSL2 are "best effort (not yet tested)" in the pre-work page, and the
one-command setup has not yet run on either (`deploy/standalone/README.md`,
"Not yet run live"). Your run decides what attendees on those machines are
told. Please do it the way an attendee would: a machine (or user account)
that has not run the stack before, the attendee's clone, the attendee's
commands.

**What you need.** About 2 hours: the pre-work (30–60 min, mostly
downloads), Lab 1.1 (10 min planned), Lab 2.2 (20 min planned), plus notes.
A good network. A stopwatch, or note the clock time at the start and end
of every step. A screenshot tool.

**Rules.** Note every place where you had to guess, search the web, or do
something the page did not say. Those are the findings that matter most.
Do not send configuration files or anything from `~/.config/r4`: they hold
access tokens. Command outputs named below hold none.

The pages you follow are the attendee pages; this script only adds what to
time and what to record:

- `docs/tutorial/en/00-prework.md` (or `ja/00-prework.md`)
- `docs/tutorial/en/01-part1-labs.md`, cheat sheet and Lab 1.1
- `docs/tutorial/en/02-part2-labs.md`, Lab 2.2

## 0. Before you start — platform notes already known

These come from the repository (`deploy/standalone/README.md`,
`docs/user-manual/29-standalone-deployment.md` "Prerequisites per OS",
`deploy/standalone/lib/preflight.sh`, and the facilitator guide). If you
hit something else, that is a finding.

### macOS (Apple silicon)

- **Engine.** Either podman with a podman machine and Docker Compose v2 as
  its compose provider (`brew install podman docker-compose`), or Docker
  Desktop (Compose v2 included; it must be running). If Docker Desktop is
  installed but not running and no podman machine exists, `./r4-local up`
  stops and asks you to start Docker Desktop or to select
  `STANDALONE_ENGINE=podman` inline in the complete `up` command from prework
  step 3. Please record which engine you used; if you can, run once with each
  (a second user account keeps them apart).
- **The podman machine** is created, started or resized by `./r4-local up`
  only with your yes (or `--yes`); otherwise it prints the exact command
  (`podman machine stop && podman machine set --memory … --cpus … && podman
  machine start`). It needs 8 GB with the model on the Mac's own Ollama,
  16 GB with the model inside the machine; the Mac keeps at least 4 GiB.
  Its disk is a sparse file on the Mac's disk; building images with
  `STANDALONE_BUILD=1` takes about 16 GB of it that the machine never gives
  back.
- **Docker Desktop memory:** Settings > Resources > Memory (the check prints
  the number it needs).
- **The Ollama app** (https://ollama.com/download) is recommended: the
  model then uses Metal instead of the CPU inside the VM, and the VM needs
  only ~8 GB. On a 16 GB Mac without it, the VM needs 16 GB and starves
  macOS (`deploy/standalone/README.md`, Requirements). The app must serve a
  32,768-token window: `./r4-local up` offers
  `launchctl setenv OLLAMA_CONTEXT_LENGTH 32768` and an Ollama restart.
  With the app on ≥ 24 GB Apple silicon the setup picks `qwen2.5:14b`;
  without it, `qwen2.5:7b`. Please record which you had.
- **Host tools:** `xcode-select --install` provides most of them; the setup
  names any missing one.
- **`!` in the console** runs a login shell, which on macOS can put another
  `python` ahead of the activated one: always type `.venv/bin/python` as the
  pages do.

### Windows 11 + WSL2 (Docker Desktop)

- **Native Windows is not supported** (the console binary has no Windows
  build): everything below runs inside the WSL2 distribution's terminal.
- **Docker Desktop with WSL integration** turned on for your distribution
  (Compose v2 included).
- **Memory:** the stack sees the WSL VM's limit. If it is under 16 GB the
  setup prints the fix: in Windows, edit `%UserProfile%\.wslconfig` to

  ```text
  [wsl2]
  memory=16GB
  ```

  then `wsl --shutdown` in PowerShell and open the terminal again. Under
  Docker Desktop the check measures the memory Docker's VM reports (the
  line reads `Docker Desktop VM … GiB`), but the fix it prints is still
  the `.wslconfig` one (`deploy/standalone/lib/preflight.sh`). Record the
  line you saw and whether the fix worked.
- **systemd** off is only a warning under Docker Desktop (it is required for
  rootless podman, which this script does not cover).
- **Keep the clone on the Linux file system** (for example under `~`), not
  under `/mnt/c`.
- The model runs inside a container by default under WSL2 (CPU unless an
  NVIDIA GPU is passed through): expect slow answers.

### Both

- Free ports 8080 and 5555–5563; `git`, `python3`, `curl`, `nc`,
  `openssl`; [`uv`](https://docs.astral.sh/uv/) (the setup prints how to
  install it if missing); [`bun`](https://bun.sh) ≥ 1.3.14
  (`curl -fsSL https://bun.sh/install | bash`, then a new terminal).
- `./r4-local up` should print neither "predates umrs-docmodels" nor "has
  no umrs.extensions entry points" (the image was re-pinned 2026-11-23). If
  you see either, record it: your stack runs an old image.
- `./r4-local doctor` ends with an `ollama parallel slots` hint and a
  `plane conformance` warning: both are meant for developers, not failures.

## 1. Record the machine (report section A)

In the terminal you will use (macOS Terminal, or the WSL2 distribution):

```bash
uname -a
git --version
bun --version
uv --version
docker version
docker compose version
podman version
podman machine inspect
```

(`podman …` only if you use podman; `docker …` only if you use Docker.)
macOS: also `sw_vers`. WSL2: also `cat /etc/os-release`, and in Windows
PowerShell `wsl --version`; note the Docker Desktop version from its
About window.

## 2. The pre-work, timed (report section B)

Follow `00-prework.md` from §1. For each row, note start and end time and
PASS / FAIL. A step that needed a retry is a FAIL with a note, even if the
retry worked.

| Step | Do | PASS when |
|---|---|---|
| B1 | Install the prerequisites the page and §0 above name (engine, bun, uv, host tools) | all present; time this step separately, it varies most |
| B2 | §2 of the page: `git clone --recurse-submodules <REPO_URL>` (the page has the exact URL), then `cd r4`, then `git submodule update --init umrs` | the folder exists, `umrs/` is not empty. Also record `git rev-parse --short HEAD` |
| B3 | §3: `./r4-local up` (answer its questions as an attendee would; note each question and your answer) | it ends after the smoke test (one chat, one document upload, one query) without an error. Note the model it chose |
| B4 | §4: `./r4-local status`, then `./r4-local doctor` | the ✓ / ✗ lines above the two developer lines are all ✓ |
| B5 | §4: `source .venv/bin/activate`, `r4`; in the console `/source` (pick `standalone`), `/health`, `/models`, then the chat message *Say hello in one sentence.* | the console opens with panes (not the plain line interface), `/health` all green, a one-sentence answer; note how many seconds the answer took |
| B6 | §5: in the console `!uv pip install --python .venv/bin/python matplotlib pandas numba`, then `!.venv/bin/python -c "import numpy, matplotlib, pandas, numba, pytest; print('labs ok')"` | prints `labs ok` (a numba failure: note it, carry on) |
| B7 | §5: `/quit`, then **Ctrl+Q**; in the terminal `./r4-local check --tutorial` | no FAIL row; the last line is `Ready for the tutorial (WARN rows are optional).` Paste the whole table into the report either way |

Screenshots for the report: the console after B5 (with `/health`), and the
table of B7.

If a step fails: paste the last 50 lines of the terminal, then run
`./r4-local doctor` and paste its output. If the console does not start,
run `r4 doctor` (with `.venv` activated) and paste that. Then try what the
error message suggests, note it, and continue if you can.

## 3. Lab 1.1, timed (report section C)

Open the console from the repository folder (`source .venv/bin/activate`,
`r4`) and follow Lab 1.1 in `01-part1-labs.md` step by step. The console's
look (panes, Ctrl+O, F9, the approval cards as drawn, `/web`, `/term`) has
not been checked on a real screen yet (facilitator guide, "Not yet verified
live"), so screenshots here are especially useful.

| Step | Do | PASS when |
|---|---|---|
| C1 | Lab 1.1 step 1: `/source`, `/health` | all green |
| C2 | step 2: **Ctrl+P** → "Open pane: Settings" | the pane shows `localhost:8080`, skills and MCP tools. Screenshot |
| C3 | step 3: `/models` | the quickstart's model is listed. (Optional, C3b below) |
| C4 | step 4: **Ctrl+O**, then **F9** | verbose trace on; the Activity tray opens. Screenshot of each |
| C5 | step 5: `/web`, choose `allowlist` with `www.isc.ac.uk`, or `public` | the setting is accepted. Screenshot |
| C6 | step 6: on the 7B tier (`qwen2.5:7b`) send the **7B prompt** from the page; on 14B or larger, send the first (free-form) prompt. Answer the approval cards with **y** | the answer relays `25 stations within 2.5°; farthest JHT at 268 km` and the citation. Note the number of approval cards and the card's first line (`[ask: chat mode: …]`). Screenshot of one card |
| C7 | check it yourself: `!tail -3 docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03/p_picks.csv` | the last row is JHT |
| C8 | step 7: `/context` | the first lines show the window **32,768** and the budget **25,395**; then the last request part by part. Screenshot |

If the download fails (network or model), run the reference downloader as
the page says and note it:

```text
!.venv/bin/python docs/tutorial/tasks/eikonal/fetch_isc_picks.py --event 621611300 --out docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03
```

No network to the ISC at all: use `docs/tutorial/tasks/eikonal/data/synthetic-kii`
(30 stations, farthest at 275 km) in C7 and in Lab 2.2, and say so in the
report.

**C3b (optional, not yet run by anyone):** the model swap of Lab 1.1 step 3.
Note your current model from `/models` first. Then `/term`, click the pane,
and

```bash
deploy/standalone/standalone.sh model pull llama3.2:3b && deploy/standalone/standalone.sh model register llama3.2:3b
```

Click the chat column, `/models default llama3.2:3b`, send one chat
message. To go back: in `/term`,
`deploy/standalone/standalone.sh model register <your original model>`,
then `/models default <your original model>`. Time it, and screenshot the
`/term` pane.

## 4. Lab 2.2, timed (report section D)

Follow Lab 2.2 in `02-part2-labs.md`, in the console. It uses the picks C6
downloaded (or `synthetic-kii`). First, the lint step from Lab 2.1 on the
finished bundle:

| Step | Do | PASS when |
|---|---|---|
| D1 | `!r4 workflow lint docs/tutorial/workflows/seismic-wf` | the only output is the `name_differs_from_folder` warning |
| D2 | `!r4 bucket create default seismic`, then `!r4 bucket list` | a bucket `<you>.default.seismic` and its `-output` twin; note the full name |
| D3 | `!r4 files upload docs/tutorial/tasks/eikonal/data/kii-channel-2021-12-03/event.json --bucket <you>.default.seismic`, then the same for `p_picks.csv` | both uploaded |
| D4 | `/workflow upload docs/tutorial/workflows/seismic-wf` | the line names `seismic-model-search@1.0.0` |
| D5 | `/workflow run seismic-model-search --param bucket=<you>.default.seismic` | an execution id; note it |
| D6 | `/work` (then **Alt+W** for the graph); or `/term`, click the pane, `r4 workflow watch <execution-id>` | `search_low` and `search_high` side by side, `rank` below; all end green. Note the run's wall time. Screenshot of the graph |
| D7 | click the chat column; `/workflow status <execution-id>`, `/workflow results <execution-id>` | status completed; results list the outputs |
| D8 | `!r4 files download report.md --bucket <you>.default.seismic-output -o report.md`, then ask the agent to read `report.md` with you | `report.md` exists in the repository folder; note the ak135 RMS and the best model's RMS it reports |

Reference: on `synthetic-kii` the workstation run gave ak135 RMS 1.48 s
(mean −1.30 s) and best 0.21 s (`docs/tutorial/data/README.md`); for the
real picks on the workflow's 4 km grid there is no published number yet,
so your figure is useful.

If the run fails: paste `/workflow results <execution-id>` and
`/job <execution-id>`; in `/term`, `./r4-local logs umrs` follows the
server log (Ctrl+C to stop; paste the last 50 lines). Run one workflow at
a time: parallel runs share the umrs container and slow down a lot.

## 5. Finish

1. `./r4-local down` (data kept).
2. Fill [tester-report-template.md](tester-report-template.md): sections
   A–D, the free-text findings, the screenshot list.
3. Send it with the screenshots to `<CONTACT>`. Do not attach anything
   from `~/.config/r4` or the stack's `env/` folder.
