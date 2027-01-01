# 9. Workflows & Jobs

R4 supports declarative workflows and durable job tracking for complex, multi-step tasks.

## The mental model

**Author in R4. Execute through UMRS. Inspect the run in R4.**

<ol class="doc-step-flow" aria-label="Workflow ownership and execution path">
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · define</span>
    <strong>Describe the steps</strong>
    <span>Entry points, dependencies, inputs and resources</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · submit</span>
    <strong>Lint and upload</strong>
    <span>Catch definition errors before creating a durable run</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">UMRS · execute</span>
    <strong>Schedule and track</strong>
    <span>Sandboxed work, retries and recorded attempts</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · inspect</span>
    <strong>Review the outcome</strong>
    <span>Status, logs and outputs remain available after disconnect</span>
  </li>
</ol>

**Workflow versus job:** a workflow is the reusable definition; a run creates a
durable job whose attempts and outputs UMRS tracks. You do not need to keep the
client connected while that job runs.

## Workflows

Workflows are reusable, multi-step task definitions stored in UMRS.

### Listing Workflows

```bash
r4 workflow list
r4 workflow list --scope system
r4 workflow list --name "my-pipeline"
r4 workflow list --all   # admin only: the whole catalog across owners
r4 workflow list --all-versions   # one row per registered version
```

Each row shows the workflow's default `VERSION` and how many `VERSIONS` are
registered (see [Workflow versions](#workflow-versions-2026-11-08-adr-113)).

The default view lists your own workflows, the platform's `system`
workflows, and rows whose access list (below) admits you — on both the
gateway and the direct-ZMQ transport, for admins too (2026-10-06). The
full-catalog audit view is the explicit `--all`.

### Sharing a workflow (2026-10-03)

A workflow you uploaded is yours; `system`-scoped workflows (admin-uploaded)
run for everyone. To let colleagues run and describe *your* workflow, set
its access list — several users, circles or projects in one list, and every
circle membership of a caller counts:

```bash
r4 workflow access my-pipeline --set circle:proj-a/lab --set user:bob
r4 workflow access my-pipeline          # show
r4 workflow access my-pipeline --private
```

Run resolution is: your own copy first, then a `system` one, then one
shared with you. A colleague's run of your shared workflow executes as
*their* run against buckets **they** may use — share the bucket too
(`r4 bucket access`) if the run should read/write shared data. `system`
entries are admin-only; re-scoping a `system`-scope workflow is admin-only.

To share with everyone in a project, name the project; its members see the
workflow while that project is their active one (`r4 project switch`):

```bash
r4 workflow access my-pipeline --set project:proj-a
```

### Exporting a workflow (2026-11-07)

Anyone who can see a workflow can take its code home as a zip: the owner,
everyone for a `system` workflow, colleagues its access list admits (a
`project:` share counts for members whose active project is that project),
and admins. For anyone else the workflow does not exist (the same 404 as an
unknown name).

```bash
r4 workflow export my-pipeline                     # ./my-pipeline.zip
r4 workflow export my-pipeline -o ~/exports/       # ~/exports/my-pipeline.zip
r4 workflow export my-pipeline -o old.zip --force  # overwrite an existing file
r4 workflow export my-pipeline --extract ./my-pipeline-src   # also unpack it
```

The zip holds:

- the workflow's **registered source tree**, with relative paths;
- `workflow.json`, its `source.path` made relative, so the zip can be
  uploaded again (`r4 workflow upload my-pipeline.zip --name my-copy`);
- `EXPORT.json`: workflow name, export time, UMRS version, a sha256 and
  size for every file, and the list of excluded paths.

Left out, and listed under `excluded` in `EXPORT.json`: symlinks (never
followed), anything under a `.env*`, `.git*` or `__pycache__` path, and
key or credential files (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`,
`id_ed25519*`, `credentials`, `credentials.json`, `.netrc`, `.pgpass`,
`secrets.yaml`/`secrets.yml`). **Container images are not included**: the
export is the code and its manifest, not the runtime. An export above the
server's 200 MiB cap is refused (413). A registration whose source directory
is gone exports `workflow.json` and `EXPORT.json` only.

r4 never writes a half-checked file: the zip streams to a temporary file
beside the target, every `EXPORT.json` checksum is verified, and only then
is it renamed into place. An existing file is refused without `--force`.
`--extract DIR` unpacks after the check and refuses any path that would
land outside `DIR`. The command prints the path, the file count and the
excluded count (`--json` for a machine-readable summary). From Python:
`client.workflows.export("my-pipeline", "exports/")` returns the path.

### Uploading a Workflow

Upload takes a workflow **directory or `.zip` bundle** containing
`workflow.json` plus the step source files:

```bash
# check it first: every problem the upload would be refused for, with its line
r4 workflow lint ./my-workflow/
r4 workflow upload ./my-workflow/ --name "protein-analysis"
# one-shot upload + trigger:
r4 workflow run ./my-workflow/ --param data_path=/projects/team/data.csv --wait
```

`workflow.json` declares steps by `entrypoint` (`module:Class`), `config`, and
`depends_on`, with top-level `description`, `source`, `parameter_schema`,
`execution_mode`, and `resources`:

```json
{
  "name": "protein-analysis",
  "version": "1.0.0",
  "description": "Cleans a protein table, keeps hits above a cutoff, and writes a report.",
  "source": {"type": "local_path", "path": "./steps/"},
  "parameter_schema": {
    "type": "object",
    "properties": {"data_path": {"type": "string", "description": "CSV of protein measurements."}},
    "required": ["data_path"]
  },
  "execution_mode": "slurm",
  "steps": [
    {"name": "preprocess", "entrypoint": "preprocess:Preprocess", "depends_on": []},
    {"name": "analyze", "entrypoint": "analyze:Analyze",
     "depends_on": ["preprocess"], "config": {"cutoff": 0.7}},
    {"name": "report", "entrypoint": "report:Report",
     "depends_on": ["analyze"]}
  ]
}
```

**What an upload must declare (since 2026-10-02).** UMRS refuses a workflow
that is missing either of these, and lists every problem at once:

1. `description`: what the workflow does, what it needs and what it
   produces. It is what other users and their agents read first.
2. The flow graph: **every** step has a `depends_on` list, naming the steps it
   waits for, or `[]` for a step that starts the run. Step order in the file
   means nothing, so spell out every edge.

Declare the run parameters in `parameter_schema` too (recommended). Its
`required` list is enforced when the workflow is triggered, and the console's
workflow card shows them as the line to trigger with. Enum values are
lowercase (`local_path`, `in_process`, `slurm`, …). Workflows registered
before this rule keep running unchanged.

For uploaded step code, `execution_mode: in_process` does **not normally** run
the step inside UMRS. Under [ADR-074](../adr/074-uploaded-step-code-runs-sandboxed.md),
UMRS redirects a non-HPC request to the site's connected-HPC lane when that
lane is open; otherwise, it refuses the uploaded-code run by name. Use
`execution_mode: slurm`, as above, when explicitly targeting that lane.

An operator can instead select the explicit legacy transition
`step_executor.uploaded_code: legacy_in_process` (or
`UMRS_STEP_UPLOADED_CODE=legacy_in_process`). This preserves the pre-ADR-074
manifest/deployment-selected lane, including in-process execution when the
selected lane is `inproc`. Enable it only with operator consent as a legacy
transition, never as a new deployment default or a per-user bypass of the
uploaded-code lane policy. Outside that transition, `in_process` remains
available for local-only Pipeline SDK development.

See [demos/06_complex_workflow/workflow.json](../../demos/06_complex_workflow/workflow.json)
for a complete example.

### Workflow versions (2026-11-08, ADR-113)

The `version` in `workflow.json` is part of the definition: a semantic
version `MAJOR.MINOR.PATCH` with an optional `-prerelease` (`1.2.0`,
`2.0.0-rc.1`). UMRS keeps every version you upload, and a version never
changes once registered. Keep the version out of the workflow **name**: name
the workflow `example-cnn-track` and bump `version`, not
`example-cnn-track-v0.2.9` (an upload with such a name gets a warning).
This needs a UMRS with ADR-113 support; older servers ignore the version.

- **Upload** prints the registered version and its code digest. Re-uploading
  the same version with the same files is a no-op (`status: unchanged`); the
  same version with other files is refused: bump `version`. An upload without
  a valid `version` is refused by name.
- **Choose a version** with `NAME@VERSION` or `--version VERSION` on every
  command that names a workflow (`show`, `trigger`, `export`, `delete`,
  `definition save --workflow`). Without one, the highest registered version
  runs (pre-releases only when no release exists). Giving two versions that
  disagree is an error.
- **`run`** uploads, then triggers exactly the version it just registered.
- **Runs record what they ran**: `status`, `results` and `watch` show
  `workflow : NAME@VERSION` and the code digest; a saved run definition
  replays its recorded version.

```bash
r4 workflow versions protein-analysis          # every version; * marks the default
r4 workflow show protein-analysis@1.1.0
r4 workflow trigger protein-analysis --version 1.1.0 --param data_path=...
r4 workflow delete protein-analysis@1.0.0      # one version; without @: every version
r4 workflow triggers protein-analysis --pin 1.1.0   # ingest triggers run 1.1.0 (--unpin: default)
# a workflow that kept its version in the name (owner or admin):
r4 workflow adopt example-cnn-track-v0.2.9 --as example-cnn-track --version 0.2.9
```

`adopt` registers the old workflow's files as `NAME@VERSION` and carries its
access list and triggers; the old name's triggers are switched off, and you
can delete the old name once nothing uses it. Access (`r4 workflow access`)
belongs to the name and covers every version.

**In the console (TUI v3, 2026-11-09).**
- `/workflow list` and the Work pane show each workflow with its default
  version and how many others exist: `relax · v1.2.0 (+2)`.
- In the Work pane, `v` on a workflow row picks the next version (`V` the
  previous one); the row then reads `relax@1.1.0 · picked (+2)`. Enter opens
  the definition card of that version and `t` runs it.
- The definition card lists every version (the default marked), the code
  digest, and `code · unavailable` for a version whose files are gone. `v` /
  `V` step through the versions in the card; `r` puts
  `/workflow trigger NAME@VERSION …` in the composer, pinned to the version
  the card shows.
- `/workflow show NAME@VERSION` describes that version. Runs (Work pane rows,
  the execution overlay, `/workflow status|results`) show `NAME@VERSION` and
  the first 12 characters of the code digest.

**In VS Code (2026-11-09).** The Workflows view labels each workflow with
`v<default> (+N)`. A workflow with several versions expands to one row per
version (the default marked); the trigger button on a version row runs that
version. Triggering such a workflow's own row asks which version to run, the
default first. A typed `NAME@VERSION` in the trigger prompt runs that version,
and the confirmation names the version the run pinned.

Against a server without ADR-113 support the console and VS Code show the
workflow as one version and never ask for one.

### Triggering a Workflow

```bash
# Trigger with parameters
r4 workflow trigger protein-analysis \
  --param data_path=/projects/team/data.csv \
  --project mylab

# Trigger and wait for completion
r4 workflow trigger protein-analysis \
  --param data_path=/projects/team/data.csv \
  --wait

# Trigger with a params file (JSON object of run parameters)
r4 workflow trigger protein-analysis \
  --params-file params.json

# Attach a registered input file (repeatable: file ID or S3 key)
r4 workflow trigger protein-analysis \
  --input-file s3://mylab/inputs/data.csv
```

### One command: data in, results out (2026-12-15)

A first run used to take four commands (`r4 bucket create`, `r4 files upload`,
`r4 workflow trigger`, `r4 files download`). With `--data` the trigger does the
preparation itself, from what the workflow's own `workflow.json` declares:
every step's `stage_inputs` (the bucket prefixes and parameters the run reads)
and every step's `model` / `requires` (the endpoints it calls).

```bash
# a registered workflow: create the bucket, upload, run, wait, fetch the outputs
r4 workflow trigger image-pipeline@2.1.0 --project mylab \
  --data images/=./slices --data models/=./weights.pth \
  --download ./results

# a local bundle: the same, with the upload of the workflow in front
r4 workflow run ./my-workflow --project mylab --data ./inputs --download ./results

# see what would happen; nothing is created, uploaded or run
r4 workflow trigger image-pipeline@2.1.0 --project mylab \
  --data images/=./slices --plan-setup
```

What the setup pass does, in order:

1. **Bucket.** It uses the `bucket` parameter when you give one
   (`-p bucket=…` or a params file). Without one it creates
   `<you>.<project>.<alias>` and its `-output` pair and sets the parameter.
   The alias is `--bucket-alias`, else the workflow name. Creating a bucket
   that exists only confirms it, so a second run reuses it.
2. **Upload.** Each `--data [DEST=]PATH` is a local file or folder. `DEST` is
   a prefix the workflow stages (`images/`) or a parameter it stages
   (`input_files`); for a parameter the files go under `<parameter>/` and the
   parameter is set to their keys. `DEST=` may be left out when the workflow
   declares exactly one destination. A file already in the bucket with the
   same size is not sent again.
3. **Check.** When a prefix the workflow stages is still empty, the run is
   refused before anything is queued, and the message names the missing
   `--data`.
4. **Models.** It lists the models the steps call. UMRS starts an endpoint
   that is not serving when the run is triggered, and the step waits for it
   (see [Serving status of a run](#serving-status-of-a-run)); `r4` starts none.
5. **Trigger**, as without the flags.

`--setup` runs steps 1, 3 and 4 without uploading anything (a check before a
run on data that is already in the bucket). `--download DIR` waits for the
run like `--wait`, then mirrors `runs/<id>/` of the output bucket into `DIR`.

**Download later.** `--download` is optional. Without it the command returns
the run id as soon as the run is queued, and the outputs are fetched whenever
you want them:

```bash
r4 workflow status  wf-XXXXXXXXXXXX                       # finished?
r4 workflow manifest EXEC_ID [--json] [--site SITE]       # native-file result manifest
r4 workflow outputs EXEC_ID [--json] [--site SITE]        # server-built outputs manifest
r4 workflow results wf-XXXXXXXXXXXX --download ./results  # outputs of that run
```

For `manifest` and `outputs`, `--site SITE` reads the manifest through the
registered site's gateway and credentials. The same selected client is used
for an explicit `manifest --download DIR`; without `--site`, the site is
chosen as for every `r4 workflow` command
([§13, Which site](13-cli-reference.md#workflows-r4-workflow)). These commands
only display manifest metadata by
default: no result bytes are stored locally unless a download option is
given.

`r4 workflow manifest EXEC_ID [--json]` reads the server-built native-file
result manifest. It shows each output's recorded `bucket` and `key`, together
with available metadata; it does not copy the files or assume that they share
one run prefix. `r4 workflow outputs EXEC_ID [--json]` reads the separate
server-built outputs manifest, including its per-source outputs and playback
candidates. Both commands inspect the existing execution records; they do not
create a new result store or require a new server capability.

Without `--download`, the `manifest` text view also reports output metadata
when the manifest records it:

- `media type:` is the output's media (MIME) type.
- `size:` is the output size in bytes. The command reads `size_bytes` first
  and falls back to `size` when `size_bytes` is absent.
- A checksum is printed under its algorithm label, such as `sha256:`. The
  label comes from `checksum.algorithm`, and the value from `checksum.value`.
- `verification state:` is the recorded verification state for the output.

This metadata display does not download output files. Use `--download DIR`
with `r4 workflow manifest`, or `r4 workflow results ... --download DIR`, to
fetch the files themselves.

To download the outputs later, use the existing native-file path
`r4 workflow results EXEC_ID [--json] [--download DIR]`; for example,
`r4 workflow results wf-XXXXXXXXXXXX --download ./results`. It reads the
native result manifest and downloads each listed output from its own recorded
bucket and key into `DIR`, preserving the key's path below that directory.
Without `--download`, `results` shows per-step output keys and extras. Thus
`manifest` and `outputs` are the inspection commands, while the existing
`results --download` command fetches the native outputs.

`results --download` takes the output locations from the run's own records, so
you need only the run id, not the bucket the setup created.

Limits:

- The check knows only what `stage_inputs` declares. A step that lists a
  bucket itself, or a model served outside UMRS, is not seen.
- Same size is the only skip rule; a changed file of equal size is not sent
  again. Remove it from the bucket or use another key.
- `--download` fetches what the steps wrote. Objects a model service writes
  beside the input keys are outside `runs/<id>/`.
- Uploading into a bucket that a workflow watches with an ingest trigger
  starts that workflow too.
- With `--site` (a run under your own HPC account) the setup pass runs, but
  `--download` does not.

### Running a workflow over many files

A workflow can take a selection of hundreds or thousands of files. Its author
declares this in `workflow.json`:

```json
"selection": {"param": "videos", "form": "refs", "accept": [".mp4"], "mode": "chunked"}
```

With `"mode": "chunked"` the server splits the selection into chunks and starts
one run per chunk, under one parent run. You start and follow the parent.

```bash
# upload a folder and give the upload a name
r4 intake push ./videos --bucket alice.mylab.videos --batch june-videos

# plan: nothing runs; the last line says how many runs it makes
r4 workflow plan video-features --input-batch june-videos -o plan.json
# plan written: plan.json
# chunks       : 3 runs for 450 objects (200, 200, 50)

r4 workflow commit video-features --plan plan.json
r4 workflow status <execution-id>
```

- **How it is split.** The site sets how many files (200 by default) and how
  many bytes one run takes; the workflow can set a lower limit with
  `chunk_items`, `max_items` or `max_total_bytes`. Only the plan knows the real
  number of runs. One selection holds at most 10,000 files and makes at most
  500 runs.
- **How many run at once.** The site limits the chunks of one person that run
  at the same time. The others wait as `submitted`.
- **Following it.** `status`, `watch` and `results` of the parent list each
  chunk with its number, files, status and run id. Use the run id of a chunk
  with the same commands to see its steps and outputs. `--json` adds `chunks`.
  When the list is longer than the terminal, `watch` shows the failed,
  cancelled and running chunks first and says how many more there are.
- **Exit code.** For a parent, `status`, `watch`, `results` and
  `trigger --wait` return 1 when the parent failed or was cancelled. The parent
  ends when every chunk has ended, and fails when one chunk failed.
- **After a failure.** `status` prints the command that runs only the failed
  and cancelled chunks again: `r4 job reproduce <parent-job-id>`.
- **Cancelling.** `r4 workflow cancel <execution-id>` of the parent cancels
  every chunk that has not ended.
- **Downloading.** `r4 workflow results <execution-id> --download DIR` of the
  parent fetches the outputs of every chunk. `trigger --download DIR` puts each
  chunk in its own folder, `DIR/chunk-0`, `DIR/chunk-1` and so on.

You can also name the files with `--select s3://BUCKET/KEY` (repeatable) or
`--select-from FILE`. In the web app, the **Run** pane of the Media page shows
the planned split, then the parent and a link to each run; **Refresh runs**
reads their status again.

**Files that are not checked yet (2026-12-25).** A run takes only files whose
checksum the platform has computed itself. Older files may have none, and the
check of a new upload may still be running. If you select such a file, `trigger`
and `commit` start no run. The platform queues the checks and answers
`selection.input_verifying` with the names of the check jobs.
`r4 workflow trigger` and `r4 workflow run` say so, wait up to 10 minutes and
start the run once the check is done. Ctrl-C stops the wait: no run was started,
and the check goes on. After `commit`, wait for the check, plan again and commit
the new plan.

- `plan` queues nothing and answers `selection.input_unverified`. Send the same
  selection with `r4 workflow trigger` once: it queues the checks, and it starts
  no run while a file is unchecked.
- One request checks at most 100 files. Send the selection again for the rest.
- A file whose check failed three times is refused for good, and the message
  gives the reason. Upload the file again.

**Where the results are recorded (2026-12-25).** The results of a run are added
to the project's own knowledge graph. To use another one, give its id or name:

```bash
r4 workflow trigger protein-analysis --graph screening-2026
r4 workflow plan protein-analysis --graph screening-2026 -o plan.json
```

It must be an active graph of the same project, or a personal one, and you must
be able to write it, both now and when the run ends. If not, the command says so
and starts nothing. A plan keeps the graph, so `commit` needs no option. An
older server does not know the option: `plan` and `trigger` then say so and
start nothing. From Python: `client.workflows.trigger(..., graph_id=...)`.

A chunked selection does not run under your own HPC account, because one
signature covers one run. A server that does not know chunked selections or
input batches refuses the plan and says so.

### Step Policy: retries and deadlines

Every step supports an optional execution policy, shared by both
executors (`workflow.json` pipeline step→executor and `WorkflowPipeline`):

```json
{
  "name": "analyze",
  "entrypoint": "my_module:AnalyzeStep",
  "max_retries": 3,
  "retry_delay": 30.0,
  "timeout_seconds": 3600
}
```

- `max_retries` (int, 0 = no retries) — re-run after a failure; each
  attempt is recorded.
- `retry_delay` (seconds) — backoff between attempts; a cancelled
  execution interrupts the wait immediately.
- `timeout_seconds` (soft deadline) — a step whose run exceeds the bound
  is failed at the deadline and counts as one attempt. The underlying
  worker's completion is discarded afterwards (soft, not a hard kill).

Attempt history remains visible in execution detail:
`steps[].extra.attempts` / `last_error` recorded via `r4 workflow status`.

### Human-in-the-loop gates

A step can wait for a human decision instead of executing code. Declare
a gate by setting `gate: true` (no `entrypoint` needed):

```json
{
  "name": "human-review",
  "gate": true,
  "gate_timeout_seconds": 86400
}
```

Life of a gate:

1. When the runner reaches the step it parks in `waiting_approval`
   (visible in `r4 workflow status` and on the dashboard).
2. A person decides with the CLI:

   ```bash
   r4 workflow approve <execution-id> human-review --comment "analysis looks good"
   r4 workflow reject  <execution-id> human-review --comment "rerun with correct params"
   ```

   The decision is yours (2026-12-30). The assistant's `workflow_approve_gate`
   tool takes effect only when you answer its approval card; in autopilot or
   under an "always" rule UMRS refuses it and the gate keeps waiting. The
   assistant cannot run `r4 workflow approve` or `reject` in its own shell.

3. Approved → the workflow continues to dependents. Rejected → the run
   fails with the decision recorded.
4. If nobody decides before `gate_timeout_seconds` (default 24 hours),
   the step fails on deadline expiry.
5. Decisions are audit-recorded in the execution (`results.gate_audit`) —
   durable, visible post-completion.

Rules: a gate is approval-driven — retries never fire on it; cancellation
wins over any parked wait.

### Event triggers (upload → workflow)

A workflow can fire automatically when files land in the catalog.
Declare subscriptions at the top level of the workflow file:

```json
"triggers": [
  {"on": "ingest", "bucket": "uploads", "prefix": "images/", "project": "proj-a"}
]
```

Every post-upload ingestion then launches the workflow (params include
`ingest_s3_key`, `bucket`, `project_id`). Empty fields match anything.
Introspect the subscriptions any time:

```bash
r4 workflow triggers protein-analysis
r4 workflow triggers protein-analysis --pin 1.1.0   # fire this version (ADR-113)
```

A workflow with several versions fires **once** per event: the pinned
version, else the default (highest) one. `r4 workflow triggers NAME@VERSION`
shows what that version declares; an adopted old name shows its triggers as
disabled. A version error prints the next step (for example, a version that
is not registered points to `r4 workflow versions NAME`).

The separate `r4 schedule add` command saves a cron-shaped definition in a local file; it neither schedules nor runs this workflow. See [Schedule Records](#schedule-records-local-metadata-only) for that non-executing record store.

### Monitoring Execution

```bash
# Check execution status
r4 workflow status <execution-id>

# Cancel a running workflow
r4 workflow cancel <execution-id>
```

*2026-12-30:* `r4 workflow cancel` says how far the cancel got (requested,
accepted by the scheduler, or cancelled); it no longer prints "Cancelled" for
a cancel that was only requested. See
[What a cancel tells you](#what-a-cancel-tells-you).

In the console (`r4`, 2026-10-24) you can watch a run as a live graph:

- While a workflow runs, the status bar shows a badge such as
  `▶ 1 workflow · ◐ 3/7`: how many executions are running, and how many
  steps of the most recent one are done out of its total (`3/7+` means the
  total is not known yet, only the steps started so far). It counts the
  runs of the current project, like `/work`; press `A` in `/work` to see
  every project. It is hidden when nothing runs and on terminals narrower
  than 100 columns.
- **Alt+W** opens the live graph of that most recent running execution:
  each step is a box with its status (✔ done, ◐ running, ○ pending,
  ✖ failed, ◌ waiting, ⚠ blocked or skipped), and the step list below gives
  wall time and measured GPU cost. `Shift+T` shows traces, `x` cancels, Esc
  closes. Close any open dialog (help, an approval prompt) first.
- `/workflow graph` opens the same view for the most recent running
  execution (or the most recent one when none runs); `/workflow graph <id>`
  opens a given execution, and the first characters of the id are enough.
  With no executions yet, it points you to `/work`, where Enter on an
  execution row opens the same view.

If the workflow's definition cannot be read, the graph links the reported
steps in order and its header says `linear (no definition)`. Details:
[TUI reference](../r4/TUI_REFERENCE.md).

### Serving status of a run

`r4 workflow status` (2026-12-05) also shows, for each step that runs on a
model endpoint, which endpoint the step uses, its state, and how long it
still serves. UMRS computes every fact, remaining times included; `r4`
formats them and reads no clock of its own.

```text
$ r4 workflow status 3f9c2a61
execution_id : 3f9c2a61
status       : running
workflow     : cell-seg@1.4.0
progress     : 40.0%

L0 ● [STEP] fetch
L1 ◐ [STEP] segment ← fetch
     └ serve: ● READY sam3.1/fp16 1h12m left
L1 ◐ [STEP] measure ← fetch
     └ serve: ◦ WAITING qwen3-32b · PROVISIONING · gives up in 40m
L2 ○ [STEP] report ← segment, measure
     └ serve: ◦ PLANNED any llm model

serving (2 endpoints · 1/2 ready)
  STATE           MODEL        REMAINING     KEEP           ORIGIN   ENDPOINT  STEPS
  ● READY         sam3.1/fp16  1h12m left    run            started  ep-7f3a   segment
  ◦ PROVISIONING  qwen3-32b    window@ready  run (default)  started  ep-91bc   measure
  extend: r4 endpoint extend ep-7f3a --by 30m
```

**How a badge reads.** `<glyph> <STATE> <model>[/<variant>] [<time>]`. The
state comes first, so a narrow terminal cuts the model name, never the
state. The time is one of:

- `1h12m left`: a hard-deadline endpoint whose window is running;
- `window@ready`: a hard-deadline endpoint that is still starting; its
  window starts when it is ready;
- `idle 40m`: an endpoint without a hard deadline, which expires after that
  much idle time;
- nothing, once the endpoint no longer serves.

A step that waits for its endpoint reads
`◦ WAITING <model> · <endpoint state> · gives up in 40m`. A step that only
asks for a capability reads `◦ PLANNED any llm model`. An endpoint line
adds, joined by ` · `: `keep:run`, `keep:window` or `keep:service`
(`(default)` when the workflow did not choose, `(kept)` once someone kept
it), `shared`, `reused`, and `release pending` or `releasing`.

**States.**

| Glyph | States | Meaning |
|---|---|---|
| `◦` | PENDING, PROVISIONING, STARTING, QUEUED, PLANNED, WAITING, DEFERRED | not serving yet |
| `●` | READY | serving |
| `⊘` | DEGRADED, NOT VISIBLE | serving badly, or not yours to see |
| `■` | DRAINING, EXPIRED, STOPPED, GONE, NOT RUN | no longer serving, or the step never ran |
| `✗` | FAILED, REFUSED, NO ROUTE, GAVE UP | the endpoint failed the step |
| `✓` | HOSTED | an external endpoint this run did not start |

A deferred step adds `· after <gate>`, the gates its endpoint waits for.

**Origin and visibility.** ORIGIN says what happened: `started` (this run
started the endpoint), `reused` (it was already serving), `planned`,
`refused`, `external`, `gone` or `unknown`. What you see of a row depends on
the run's rights over that endpoint:

- **full**: an endpoint of the run's project that the run's user may manage.
  Every field shows, the endpoint id and its error included.
- **shared**: an endpoint the run may use but does not own (another user's,
  or a service replica). Only its state and remaining time show; ORIGIN
  reads `shared` and ENDPOINT reads `-`.
- **hidden**: an endpoint the run may not use. Only the model name shows,
  as `⊘ NOT VISIBLE`.

An administrator sees what the run saw, never more. `r4` applies these rules
itself as well: if a server sent an endpoint id or an error on a shared or
hidden row, `r4` would still not print it.

**Table width.** At 100 columns or more the table has seven columns. From
70 to 99 it drops ORIGIN and ENDPOINT, and the KEEP cell then also says
`shared` or `reused`. Below 70 each endpoint takes two lines. At every
width the KEEP cell ends with `release pending` or `releasing` when that
applies (`run · release pending`). The error of a full row prints on an
indented `error:` line under it. The title counts the endpoints the run
serves and how many are ready; hosted (external) endpoints are counted
apart: `serving (2 endpoints · 1/2 ready · 1 hosted)`.

**Hints.** For your own hard-deadline endpoint whose window is running, the
table prints `extend: r4 endpoint extend <endpoint-id> --by 30m`. When the
run has ended and a row still has `keep:window` or a pending release, the
title ends in `(as of run end)` and `now: r4 endpoint list` follows: the
endpoint may still serve, and [Endpoint Lifecycle](06-endpoints.md#endpoint-lifecycle)
shows its state now. Every other serving line is cut to the terminal width;
the hint lines are not, so the command you copy from them is whole.

**Overrides at run time (2026-12-05).** `r4 workflow run|trigger` take two
flags for the endpoints the run starts. `--serve-for 2h` sets their serving
window, replacing each step's `serve`; a site with a cap refuses a window
above its ceiling when you trigger. `--keep-endpoints` makes them
`keep:window`: they serve until their window ends instead of stopping after
the run. To keep a single endpoint after the run has started, the endpoint's
owner (or an admin) runs `r4 endpoint keep <endpoint-id>`; it then serves to
its window and you can still `extend` or `down` it. A run never stops an
endpoint it did not start.

**The notices.** On a server that reports the view, a run with no serving
step prints no serving lines. Otherwise one line replaces the table when
the view is missing:

- `serving: not reported by this server`: the UMRS predates this view; the
  header and the DAG still print. Such a server never reports the view, so
  this line follows every `status`, serving run or not.
- `serving: newer format (v2), update r4`: the UMRS sends a newer form of
  the view than this `r4` reads.
- `serving: detail unavailable (run record not in memory)`: the run's record
  has left the UMRS memory.
- `serving: detail unavailable (server error)`: the UMRS failed to build the
  view; the rest of the status still prints.

**Restart limit.** The view is built from the run's record in UMRS memory.
After a UMRS restart, a run restored from the database shows
`run record not in memory`. The endpoints it started keep their windows;
`r4 endpoint list` shows them.

**Other commands.**

- `r4 workflow status --json` keeps its keys and adds `serving` (the server's
  block as sent, `null` from an older server) and `steps` (`name`,
  `status`, `depends_on`, `layer`, `serving`); a step's `status` is the
  server's word for it (`succeeded`, `running`, …).
- `r4 workflow status --watch` (or `r4 workflow watch`) re-renders the DAG
  with its badges and prints the serving table once, when the run ends.
  With `--no-graph` it lists the serving steps and their badges instead.
  `--json` prints one JSON object per poll (NDJSON).
- `r4 workflow logs` prints `endpoint for <model>: NO ROUTE`, `GAVE UP` or
  `REFUSED` under a step whose endpoint failed it, and one line on the
  step's wait for its endpoint: `waited 12m for an endpoint` when the step
  gave up waiting; `waited for an endpoint (the step time includes the wait)`
  when the endpoint came (the record keeps no end time for that wait);
  `waiting for an endpoint` while the step still waits.
- `r4 workflow show --graph` prints a step's endpoint policy under it:
  `└ serve: sam3.1 · serve:2h00m · start:after_gate lead:10m · keep:run`.

## Jobs

Jobs are the individual units of work tracked by UMRS's durable job system. Workflows create jobs, but jobs can also be standalone.

### Correlate a data-ready submission with durable work

After uploading objects to a bucket, declare them ready through UMRS's
existing **HTTPS** handoff. Repeat `--key`, `--size`, and `--sha256` together
for every object. For example, this declares one five-byte object and its
SHA-256 digest:

```console
$ r4 bucket ready my-user.my-project.inputs \
    --key inputs/hello.txt \
    --size 5 \
    --sha256 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
request_id: req-data-ready-123
job_id: job-data-ready-456
```

The stable `request_id` correlates this submission with later job views;
`job_id` identifies the linked durable job. Keep both identities: the request
ID does not replace the durable job ID. Add `--json` to `r4 bucket ready` to
print the complete response rather than the human summary.

Use these commands to find the same request identity and durable job state:

```bash
r4 job list --json
r4 job describe JOB_ID
```

Each object in the JSON job list includes `request_id` and `job_id`. Replace
`JOB_ID` with the returned job ID; `r4 job describe` prints `Request ID`
alongside `Status`, connecting the original submission to the durable job's
current state.

### Job Types

| Type | Description |
|------|-------------|
| `endpoint_provision` | Provision a model endpoint in the mini-RiVault model sandbox |
| `index_build` | Build RAG embeddings |
| `embedding_batch` | **Registered name only:** API submission is rejected because no durable dispatch backend exists |
| `pipeline_run` | **Registered name only:** API submission is rejected because no durable dispatch backend exists |
| `fine_tune` | **Registered name only:** API submission is rejected while its admission gate remains closed |
| `cleanup` | Resource teardown |

For implemented embedding work, use `KNOWLEDGE_EMBED` or RAG indexing; for implemented multi-step execution, use a UMRS workflow. The undispatchable names in this table are not available standalone job options.

### Job Commands

```bash
# List jobs
r4 job list
r4 job list --status running
r4 job list --type endpoint_provision
r4 job list --project mylab --limit 20

# Inspect a job
r4 job describe <job-id>

# Cancel a running job
r4 job cancel <job-id>

# Retry a failed job
r4 job retry <job-id>
```

There is no separate force-cancelling capability. `r4 job cancel --force` is
parsed for CLI compatibility but ignored; use the normal `r4 job cancel
<job-id>` command.

#### What a cancel tells you

*2026-12-30 (ADR-139 D-5):* a cancel that succeeds means the cancel was
**requested**. It does not by itself mean the work has stopped on the
cluster. `r4 job cancel` and `r4 workflow cancel` used to print "Cancelled"
in every case; they now say how far the cancel got, as the server reports it:

| The command says | `cancel_state` | What it means |
|------------------|----------------|---------------|
| `Cancel requested; the work may still be running.` | `cancel_requested` | The platform was asked to stop the work. Nothing confirms yet that it stopped. |
| `The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.` | `cancel_acknowledged` | The cluster's scheduler (Slurm) took the cancel. Its accounting has not yet reported the job as cancelled. |
| `Cancelled.` | `cancelled` | The scheduler's accounting reports the job cancelled, or the work never reached a scheduler. |
| `Cancel requested.` | (none) | The server named no state: it is older than this feature, or the run had already ended. R4 then makes no claim about the scheduler. |

```text
$ r4 job cancel job-3f9a2c
Job job-3f9a2c: The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.
  Status: cancelled
  Server message: Job cancelled: user_cancelled. ...
```

- The `Status` line is the platform's record of the job or run. It can read
  `cancelled` while the first line still says the work may be running: the
  record changes when you ask, the cluster follows.
- For a job, `Server message` is the server's own note, shown unchanged. It
  names what the scheduler said when there is something to say.
- `r4 job cancel --json` and `r4 workflow cancel --json` print `cancel_state`
  exactly as the server sent it (`null` when it sent none).
- A state is what was known when the command answered. It is not updated
  afterwards, so a running script often stays at `cancel_acknowledged`. To be
  sure work has stopped and no longer uses your allocation, look at the job
  (`r4 job describe <job-id>`) or at the cluster's own queue.
- The assistant's `job_cancel` and `workflow_cancel` tools report the same
  states, and its notice for a cancelled job says "cancel requested" instead
  of announcing the end until the scheduler has confirmed it.
- *2026-12-31:* the console says the same. A cancel from the workflow list
  (`c`) or the run overlay (`x`) answers with the sentence of the table above
  in place of `→ cancelled`, and the notice for a cancelled job reads
  `job <id>: Cancel requested; the work may still be running.` (or the
  scheduler sentence) until the cancel is confirmed. With a server that names
  no state the notice is unchanged. Editors on the ACP protocol get
  `cancel_state` and the sentence (`message`) in the answers of `jobs/cancel`
  and `workflows/cancel`.
- *2026-12-31:* the console's job viewer (`/job <id>`, or `logs` on a job row
  of Compute) shows the same sentence under the first line of a cancelled job,
  for example `Cancel requested; the work may still be running.`, when the
  server reports a state for that job. Without one (a job nobody cancelled, an
  older server) the line is absent and the viewer is unchanged.
- *2026-12-31:* in the VS Code extension, Cancel on a run in Studio now shows
  a notification with that sentence (`R4: Run <id>: ...`). It showed nothing,
  and the run's row read `cancelled` whether or not the work had ended. The
  palette commands `R4: Cancel Job` and `R4: Cancel Workflow Execution` are
  unchanged: they say `Cancel requested`, without the state.

#### What the receipt tells you

*2026-12-31 (ADR-139 D-6):* `r4 job receipt <job-id>` lists a job's results as
references (stored outputs, registered artifacts, the knowledge ingest it
started). With a server that records it, the receipt now also says who started
the job and how far a cancel got. These lines follow the other fields:

```text
$ r4 job receipt job-3f9a2c
Receipt for job: job-3f9a2c
  job_id: job-3f9a2c
  status: cancelled
  ...
  Started by: an assistant (the server recorded an agent marker)
  Session: sess-41c0
  Plan: plan-9b2e
  Approved by: user-7
  Cancel: The scheduler accepted the cancel; the end of the work is not confirmed yet, so it may still be running.
  Cancel requested by: user-7
  Cancel requested as: user
  Cancel requested at: 2026-12-31T01:02:03+00:00
  Cancel reason: wrong input file
  Scheduler job: 4711
```

| Line | What it means |
|------|---------------|
| `Started by: an assistant (the server recorded an agent marker)` | The start carried the marker an assistant's session sends. |
| `Started by: a person (the server recorded no agent marker)` | A plan commit, or a job type the server stamps itself, with no such marker. |
| `Started by: not recorded` | The server recorded no actor for this job. It does not mean a person started it. |
| `Session`, `Plan` | The session that named the job as its own, and the plan whose commit started it. Shown only when recorded. |
| `Approved by: <user id>` | The person whose approval the plan commit verified. |
| `Cancel: ...` | The sentence of [What a cancel tells you](#what-a-cancel-tells-you) for the stored cancel record, then who asked, as a person or an assistant (`Cancel requested as`), when, the reason they gave, the scheduler's job id, and the end the scheduler reported (`End reported as`) once it has. That end need not be a cancel: a job that completed before the cancel reached it reads `End reported as: COMPLETED`, and the first line still says the cancel was only accepted. |
| `Step <name>, scheduler job <id>: ...` | *2026-12-31:* only for a cancelled workflow run, one line per scheduler job of a step the server sent a cancel for: the same sentence for that job's own cancel record, why the cancel was sent (for the run's cancel, or by the step lane itself), and the times and the end the scheduler reported, as far as they are recorded. A step job can read "accepted" while the run's own line reads further, and the other way round. `r4 job describe` shows a job's own `Cancel:` line in the same words when the server sends its cancel state. |
| `Note (attribution): ...`, `Note (cancellation): ...` | The server's own words on why something in that section is not shown. |

- *2026-12-31:* a job script the assistant submits directly (its `hpc_submit`
  tool) now names the session that submitted it. It named none before, so its
  receipt had no `Session` line, and the notice of the job's end reached the
  assistant only while the process that submitted it kept running. Jobs
  submitted that way before this change stay without a session.
- **No `Approved by` line does not mean "not approved".** The server shows an
  approver only for a job that a plan commit provably started; otherwise it
  sends nothing, and R4 prints nothing. When the server withholds an approver
  it says why in a `Note (attribution)` line.
- Script jobs committed before 2026-12-31 show no approver: the server could
  not yet prove that a commit started them. The note says so.
- A retry or a reproduce hides the approver of the first start: the approval
  covered that start, not the new one. An automatic retry under the job's own
  restart policy is still the approved start and keeps its approver.
- A cancelled job with no cancel record prints no `Cancel` line, only the
  server's `Note (cancellation)` when it sent one. The record is shown as the
  server stored it; R4 derives nothing from it.
- The reason and every other text of the server are printed on one line with
  control characters removed.
- `r4 job receipt --json` prints the receipt exactly as the server sent it,
  with `attribution`, `cancellation` and `warnings` unchanged. The assistant's
  `job_receipt` tool and editors on the ACP protocol (`jobs/receipt`) get the
  same unchanged receipt and, beside it, the lines above as `summary_lines`.
- An older server sends neither section; the receipt then reads as it did
  before.

### Plan a job script before it runs

A plan shows what a job script would use before anything starts. UMRS signs
it, and only the signed plan can be committed. A project can require a plan
for every script job; submitting without one is then refused with
`jobs.plan_required`.

```bash
# Show the plan and save it. Nothing runs.
r4 job plan /work/run.sh \
  --sbatch-args="--partition=gpu --gpus=1 --time=02:00:00" \
  --max-attempts 2 --output plan.json

# Start the job of the saved plan
r4 job commit --plan plan.json
```

The path is the script's absolute path at the site; `r4` does not copy the
file. The plan names the site, the partition and account in your arguments,
the GPUs, the wall time and the GPU hours of all attempts together. Commit it
within 15 minutes. Committing the same plan again answers the same job, so
commit it again when an answer was lost.

`r4 job commit` shows the signed plan and asks before it starts the job. Pass
`--yes` when it does not run at a terminal.

- **The plan covers the path and the arguments, not the file's content.** Each
  attempt runs what the file holds when it is submitted.
- **UMRS does not read `#SBATCH` lines.** Name `--time`, `--partition` and one
  GPU request (`--gpus=0` for none) in the arguments. Otherwise
  `estimate_complete` is false and `r4` warns that the job may use more than
  `max_gpu_hours`.
- `cpus: not determined` means that the arguments do not say how many CPUs the
  job uses.

In a chat, the assistant does the same with its tools `job_plan` and
`job_commit`. `job_plan` runs without asking, also in plan mode. `job_commit`
shows you the signed plan and asks. In autopilot nobody is asked, so UMRS
starts the job only within the project's limit for automatic commits. The
assistant cannot run `r4 job commit` itself.

Committing a plan that the assistant made is your approval of it (2026-12-30).
`r4 job commit` and `r4 workflow commit` then show what UMRS signed and ask
before anything starts; `--yes` skips the question, and without a terminal the
command starts nothing unless `--yes` is given. A plan you made yourself is
committed without a question. In a project that starts workflows only from a
plan, `r4 workflow trigger` is refused with `workflows.plan_required`: plan,
read the plan, then commit.

*2026-12-31:* Run in the VS Code extension's Studio is refused the same way in
such a project. Studio now shows the refusal as the server worded it, with the
`r4 workflow plan` and `r4 workflow commit` commands to run in a terminal. It
used to begin with "Studio could not do that:" and was cut after 500
characters, which could lose the commands.

| Refusal | What to do |
|---------|------------|
| `jobs.plan_expired`, `jobs.plan_stale` | Plan again: the plan is too old, or what the job would use changed |
| `jobs.plan_invalid` | Plan again and do not edit the plan file |
| `jobs.plan_mismatch` | Plan again where you will commit it: the plan was made for another user or project, by another asker or session (a plan you made in your terminal cannot be committed by the assistant, and the reverse needs your approval), or the approval was for another plan |
| `jobs.auto_commit_refused`, `workflows.auto_commit_refused` | Nobody approved the commit, and the project has no limit for automatic commits or the plan's GPU-hours are over it. Approve the plan yourself: on the card in chat mode, or with `r4 job commit` / `r4 workflow commit` |
| `jobs.plan_unsupported` | The server is older than your `r4`: ask its operator to update UMRS |

### Job States

```
queued → running → completed
                 → failed (→ retry → running)
                 → cancelled
```

*2026-12-30:* `cancelled` here is the platform's record that the job was
cancelled. Whether the work has stopped on the cluster is a separate fact:
see [What a cancel tells you](#what-a-cancel-tells-you).

### Durable Job Semantics

The platform uses crash-safe durable job tracking:

- **Job** = user intent (immutable spec, one row per logical job)
- **Attempt** = one execution try (multiple attempts per job on retries)
- **Commit Pointer** = marks which attempt's outputs are "current"

Key guarantees:
- All outputs are scoped to attempts (`s3://…/jobs/<job_id>/attempt_<n>/…`)
- No concurrent attempts per job (Postgres advisory lock)
- On crash recovery: in-flight attempts are marked `LOST`, jobs are requeued if retries remain
- Execution authority (slurm/k8s/compose) never changes after job creation

## Pipeline SDK (Local)

For local development and testing, the Pipeline SDK lets you define and validate pipelines before uploading:

```python
from umrs.pipeline_sdk.builder import PipelineBuilder

workflow = (
    PipelineBuilder("my-analysis")
    .add_step("ingest", "steps/ingest.py:Ingest")
    .add_step("process", "steps/process.py:Process", depends_on=["ingest"])
    .add_step("report", "steps/report.py:Report", depends_on=["process"])
    .set_source("/path/to/steps/")
    .set_execution_mode("IN_PROCESS")          # IN_PROCESS | SUBPROCESS | SLURM | K8S
    .build()                                   # validates the DAG, returns a dict
)

import json
json.dump(workflow, open("workflow.json", "w"))   # bundle it and `r4 workflow upload`
```

## Recipe Management

Recipes are reusable pipeline templates that bundle a workflow definition with default parameters.

### Listing Recipes

```bash
r4 recipe list
```

### Validating a Recipe

```bash
r4 recipe validate ./my-recipe.yaml
```

### Showing One Recipe

```bash
r4 recipe show ./my-recipe.yaml
r4 recipe show ./my-recipe.yaml --json
```

`show` inspects one complete local recipe without executing it, creating a
companion session, or contacting UMRS. The text view includes the model,
tools, execution limits, typed parameters (requirements, defaults, and
descriptions), and the full instructions and prompt. `--json` emits the same
definition as one JSON object, including its source path. Use `r4 recipe list`
for summaries of all discovered recipes.

### Running a Recipe

```bash
# Run with default parameters
r4 recipe run ./my-recipe.yaml

# Override parameters
r4 recipe run ./my-recipe.yaml --param data_path=/projects/data.csv --param epochs=10
```

## Schedule Records (local metadata only)

`r4 schedule` edits cron-shaped definitions in a local JSON file. Add, pause,
resume and remove change that metadata only: **no worker executes these
records, and they are not synchronized to UMRS**. The names `connector_sync`,
`recipe_run` and `maintenance` do not make those work types dispatchable.
Execution ownership for any future scheduled lane remains an explicit design
decision; R4 is not a second scheduler.

Cron matching uses standard calendar-day semantics: day-of-week `0` is Sunday
and `1` is Monday. When both day-of-month and day-of-week are restricted
(neither is `*`), a date matches if either field matches. If either day field
is `*`, the other day field must match (standard AND behavior). Month, hour
and minute must always match as well.

### Listing Local Schedule Records

```bash
r4 schedule list
```

### Saving a Definition

```bash
# Save a cron-shaped definition; this does not launch recurring work
r4 schedule add --name "nightly-sync" \
  --cron "0 2 * * *" \
  --job-type recipe_run \
  --param recipe=protein-analysis
```

### Edit Local Metadata

```bash
r4 schedule pause <schedule-id>
r4 schedule resume <schedule-id>
r4 schedule remove <schedule-id>
```

## Python SDK

```python
from r4 import Client

client = Client()

# Workflows (2026-11-08: keyword names corrected to the SDK's
# `parameters=` and `execution_id`; versions per ADR-113)
workflows = client.workflows.list_workflows()          # .version, .versions per row
execution = client.workflows.trigger("my-pipeline@1.2.0", parameters={"key": "value"})
status = client.workflows.status(execution.execution_id)
print(status.workflow_version, status.source_sha256)

# Jobs: choose an ID only when the corresponding list contains a match
jobs = client.jobs.list(status="running")
if jobs:
    job_id = jobs[0].job_id
    job = client.jobs.get(job_id)
    client.jobs.cancel(job_id)

failed_jobs = client.jobs.list(status="failed")
if failed_jobs:
    client.jobs.retry(failed_jobs[0].job_id)
```

## UMRS Monitor TUI

For real-time job monitoring (operator access):

```bash
umrs monitor
```

The TUI provides multi-tab views for jobs, server status, models, workflows, and connections.

## Next Steps

- [Chapter 10 — Vision](10-vision.md)
- [Chapter 12 — Ask: Agent, Search & Teamup](12-ask.md)
