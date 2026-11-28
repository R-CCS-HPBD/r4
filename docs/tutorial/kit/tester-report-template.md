# Tester report — R4 + UMRS tutorial

Dated 2026-11-23 template · fill in, then send to `<CONTACT>` with the
screenshots. Step ids follow [tester-script.md](tester-script.md). No
names or e-mail addresses needed in the file; no tokens or configuration
files.

Date of the run:
Tester id (initials or a number the maintainer gave you):

## A. Machine

| Item | Value |
|---|---|
| Machine (model, chip: e.g. Apple M-series / x86_64) | |
| OS and version (`sw_vers`; or Windows build + `wsl --version` + distribution from `/etc/os-release`) | |
| Memory (RAM, GB) | |
| Memory given to the engine's VM (podman machine / Docker Desktop / `.wslconfig`), GB | |
| Free disk before starting, GB | |
| Container engine (podman machine / Docker Desktop) and version (`podman version` / `docker version`, `docker compose version`) | |
| Ollama app installed on the Mac? (yes / no / not macOS) | |
| GPU (none / model) | |
| `bun --version`, `uv --version`, `git --version` | |
| Repository commit (`git rev-parse --short HEAD`) | |
| Network (home / office / venue Wi-Fi; roughly how fast) | |
| Model chosen by `./r4-local up` | |
| Saw the two expected image warnings in B3? (yes / no / only one: which) | |

## B. Pre-work

| Step | PASS / FAIL | Start–end (or minutes) | Notes (questions asked and your answers, retries, anything you had to guess) |
|---|---|---|---|
| B1 prerequisites | | | |
| B2 clone | | | |
| B3 `./r4-local up` | | | |
| B4 status + doctor | | | |
| B5 console, `/health`, first answer (seconds to answer: ) | | | |
| B6 lab packages (`labs ok`?) | | | |
| B7 `./r4-local check --tutorial` | | | |

Table printed by `./r4-local check --tutorial` (paste it whole, even when
all PASS):

```text

```

## C. Lab 1.1

| Step | PASS / FAIL | Minutes | Notes |
|---|---|---|---|
| C1 `/source`, `/health` | | | |
| C2 Settings pane (Ctrl+P) | | | |
| C3 `/models` | | | |
| C3b model swap (optional) | | | |
| C4 Ctrl+O, F9 | | | |
| C5 `/web` | | | |
| C6 download prompt (7B prompt or free-form: which?) | | | number of approval cards: ; card's first line: |
| C7 `tail -3` check | | | last station: |
| C8 `/context` (window / budget shown) | | | |

The agent's final answer in C6 (paste):

```text

```

## D. Lab 2.2

| Step | PASS / FAIL | Minutes | Notes |
|---|---|---|---|
| D1 workflow lint | | | |
| D2 bucket create / list (full bucket name: ) | | | |
| D3 files upload | | | |
| D4 workflow upload (line printed: ) | | | |
| D5 workflow run (execution id: ) | | | |
| D6 Work pane / `watch` (run wall time: ) | | | |
| D7 status, results | | | |
| D8 report.md (ak135 RMS: ; best RMS: ) | | | |

Data used: real picks (`kii-channel-2021-12-03`) / `synthetic-kii`

## E. Failure output

For each FAIL: the step id, then the last 50 lines of the terminal or the
console text, and `./r4-local doctor` (or `r4 doctor`, or
`/workflow results <id>` + `/job <id>` for Lab 2.2) as the script says.

```text
Step:

```

## F. Findings in your own words

- Where did you have to guess, search, or do something the page did not
  say?
- What took much longer than the page's estimate?
- Anything confusing in the wording (EN or JA page)?

## G. Screenshots

List each file with the step it shows.

| File name | Step | What it shows |
|---|---|---|
| | B5 | console with `/health` |
| | B7 | `check --tutorial` table |
| | C2 | Settings pane |
| | C4 | verbose trace (Ctrl+O), Activity tray (F9) |
| | C5 | `/web` |
| | C6 | one approval card |
| | C8 | `/context` |
| | D6 | workflow graph |
