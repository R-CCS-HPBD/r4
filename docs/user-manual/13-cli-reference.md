# 13. CLI Reference

Complete command tree for the `r4` CLI. For exact flags on any command, use `r4 <command> --help`. (Project-loop, knowledge-transport and skill-review entries refreshed 2026-09-24; `r4 project storage` added 2026-10-01; `r4 bucket`, `r4 files list/--bucket/--recursive`, `r4 workflow results` added 2026-10-02; access verbs — `endpoint/graph/catalog/workflow/bucket access`, `rag corpus-access` — and the `r4 circle` / `r4 grant` sections added 2026-10-03; groups renamed to project-scoped circles 2026-10-05; `r4 model scale` added 2026-10-10; `r4 project data-class` added 2026-10-16; `r4 rag ingest` retired 2026-10-18; `r4 --sandbox` and `r4 config sandbox` added 2026-10-30; `r4 workflow export` added 2026-11-07; workflow versions — `NAME@VERSION` / `--version`, `r4 workflow versions`, `adopt`, `list --all-versions`, `triggers --pin/--unpin` — added 2026-11-08; `r4 files tree` and `r4 files stat` added 2026-11-27; `r4 project owned` and `r4 project retire` added 2026-12-04; `r4 workflow status --watch/--no-graph` and its serving table, `watch --json` added 2026-12-05; `r4 sources` added 2026-12-24.)

## Command Ownership

| CLI | Audience | Boundary |
|-----|----------|----------|
| `r4` | End users | Gateway-mediated user workflows |
| `umrs` | Users and operators | Standalone UMRS client for model, data, workflow and result operations; direct diagnostics |
| `umrs-server admin` | Site admins | Offline administration on trusted hosts |

## Interactive TUI (no subcommand)

```bash
r4                              # Launch JS companion TUI
r4 companion                    # Same
r4 -p "hello"                   # One-shot prompt
r4 -p "hello" --effort high     # With a reasoning effort the model lists
r4 --mode plan                  # Launch in planning mode
r4 --yolo                       # Auto-approve tool calls
r4 --fs-root .                  # Enable filesystem tools
r4 --secure                     # Content scan mode
r4 --sandbox on                 # Run the agent's shell, Python and MCP servers in the local tool sandbox
r4 --worktree feat              # Work in an isolated git worktree (.r4/worktrees/feat, branch r4/feat)
```

`r4 --worktree NAME` (2026-11-03) starts the
console in an isolated git worktree of the current repository, modeled on
Claude Code's. If NAME is new, it is created from your current state, including
uncommitted and untracked files. Your checkout, its branch and its index
are not changed. If NAME exists, the console enters it. In the console,
`/worktree <name>` does the same, `/worktree exit` leaves it and
`/worktree list` shows them all; the status bar shows `wt:<name>`. See
[Worktrees](#worktrees-r4-worktree) below.

`r4 --sandbox on|off` (2026-10-30; see
[Appendix D](appendix-d-security.md#local-tool-sandbox-on-your-workstation)) sets the local tool sandbox
for the session this launch opens, in the console, `r4 -p` and the REPL.
The sandbox is off by default and every local session says so in one line
(on stderr for `r4 -p` and the REPL; those two have no `/sandbox` command,
so turn it on there with `r4 --sandbox on`, `R4_SANDBOX=on` or `r4 config
sandbox on`). With it on, the processes the agent
starts can write only to the workspace and a per-session temp directory,
cannot read `~/.config/r4`, `~/.ssh` or other credential stores, lose API
keys and tokens from their environment, and reach the network only through
r4's loopback proxy, which follows the session's web access (`--web`). A
resumed session that was on stays on; `--sandbox off` does not loosen it
(use `/sandbox off` in the console). When no backend works (no bubblewrap,
user namespaces blocked), `on` refuses commands rather than run them
unconfined, and the notice names the fix. Full description:
[TUI reference §7](../r4/TUI_REFERENCE.md#7-sessions-local-and-remote) and
[Appendix D](appendix-d-security.md#local-tool-sandbox-on-your-workstation).

`--effort LEVEL` (2026-12-24) sets the model's reasoning effort for `r4 -p`,
[`r4 chat MESSAGE`](#chat-r4-chat) and [`r4 worker run`](#workers-r4-worker).
Nothing is sent unless you ask. The levels are the model's own: one its catalog
entry does not list is refused with the list, and a model the catalog says
nothing about takes `minimal`, `low`, `medium`, `high`, `xhigh` or `max` with a
notice. Ollama and Bedrock routes refuse it. `default` sends none. Without the
flag, the model's own default ([`r4 model effort`](#model-effort)) applies,
then `R4_COMPANION_REASONING_EFFORT`. When the server itself rejects the
setting, R4 says so once and sends the request again without it. In the console,
use [`/effort`](../r4/TUI_REFERENCE.md#5-command-palette-and-slash-commands) (2026-12-25);
`--effort` without `-p` is refused and says so.

## Complete Command Tree

### Authentication (`r4 auth`)

```
r4 auth login [--gateway-url URL]
              [--api-key-stdin | --api-key-env VAR | --api-key TOKEN | --oidc | --key [PATH]]
              [--oidc-issuer URL] [--oidc-client-id ID] [--timeout SECS]
              [--profile NAME] [--project ID] [--model NAME] [--umrs-username NAME] [--full]
r4 auth logout [--profile NAME] [--revoke-server-session]   # local, but ends one login at its service; see ch. 3
r4 auth status [--profile NAME]
r4 auth refresh [--profile NAME]                            # one login: sites again, new tokens
```

Without a key flag, r4 asks the host of the gateway for a login service and logs
you in there, once for every site. If the host names none, r4 asks for a token or
uses OIDC. [Chapter 3](03-authentication.md) describes every way to log in.

Key flags (2026-10-15). They have the same meaning as for `r4 source add`:

- `--api-key-stdin` reads the token from a pipe, or from a hidden prompt on a
  terminal. It is never echoed.
- `--api-key-env VAR` reads the token from an environment variable.
- `--api-key TOKEN` still works, but it warns that the token stays in shell
  history and process lists.

When the token is a JWT, the following claims are auto-extracted if the
corresponding flag is not set: `gateway_url`, `project_id`, `profile`.
This allows a single-flag login:
`printf '%s' "$JWT" | r4 auth login --api-key-stdin`.

`--key [PATH]` (2026-12-25) logs in at a login service with a FIDO2 security key
and its PIN. The key file is `~/.ssh/id_umrs_login` unless you name another. It
cannot be combined with another way to log in. The keys of your account:

```
r4 auth key add [PATH] [--profile NAME]
r4 auth key list [--profile NAME]
r4 auth key remove SHA256:... [--profile NAME]
```

`--key`, `key add` and `key remove` need a terminal and refuse in the assistant's
shell. See [chapter 3](03-authentication.md#logging-in-with-a-security-key).

### Chat (`r4 chat`)

```
r4 chat [MESSAGE] [--model NAME] [--system PROMPT] [--stream]
        [--temperature FLOAT] [--max-tokens INT] [--effort LEVEL] [--interactive | -i]
        [--companion] [--resume SESSION_ID]
        [--skill NAME] [--fs-root PATH] [--task HINT] [--agent HINT]
        [--source NAME] [--secure] [--no-discover]
        [--knowledge BUNDLE]                       # Load .kb bundle/project for RAG
```

### Configuration (`r4 config`)

```
r4 config show
r4 config init [--profile NAME] [--gateway-url URL] ...
r4 config context [--project ID] [--umrs-username NAME]
                   [--clear-project] [--clear-user]
r4 config context list [--json]
r4 config sandbox [on|off|show]   # Local tool sandbox default for this profile (2026-10-30)
```

`r4 config sandbox on|off` writes the profile default `sandbox_default` in
`config.json` (never in a repository's `.r4/` files, so a cloned project
cannot switch it off) and moves local MCP servers with it. `on` first
checks that a backend works here (the same probe and self-test as
`/sandbox on`); when it does not, it writes nothing, says why on stderr and
exits 1 (2026-10-30). It prints the
stdio servers it restarted, and exits 1 with a line on stderr when the
running MCP daemon could not follow. `off` takes MCP servers out of the
sandbox only once no stored profile default is on. `show` (the default)
prints the default, whether a backend (`bwrap` or `seatbelt`) works here,
your `sandbox_policy` additions (`extra_write_paths`,
`extra_deny_read_paths`, `env_keep`) and what the sandbox confines. Order for a session: `r4 --sandbox`, the session's own earlier
choice, `R4_SANDBOX`, this default, else off; a launch `off` never loosens
a session that is already on.

### Login (`r4 login`)

The same login as `r4 auth login`, with `--provider` in addition.

```
r4 login [--gateway-url URL]
         [--api-key-stdin | --api-key-env VAR | --api-key TOKEN | --oidc | --key [PATH]]
         [--oidc-issuer URL] [--oidc-client-id ID]
         [--provider {gakunin|orcid|github}] [--timeout SECS]
         [--profile NAME] [--project ID] [--model NAME]
         [--umrs-username NAME] [--full]
```

Flags:
- `--full` — Extended setup: model prompt, `R4.md` project scaffolding, and health checks
- `--provider` — OIDC provider preset (`gakunin`, `orcid`, `github`); fills issuer/scope
- `--umrs-username` — Set the default UMRS username for job/data operations

When the token (from any key flag) is a JWT, `gateway_url`, `project_id`, and
`profile` claims are auto-extracted if the corresponding flag is not provided.

### Health (`r4 health` / `r4 doctor`)

```
r4 health                         # Default: quick check
r4 health quick [--direct-umrs] [--json] [--all-sources]
r4 health full [--json] [--all-sources]
r4 health account [--json] [--all-sources]
r4 doctor [--json] [--verbose] [--all-sources] [--sovereignty]
```

`r4 doctor` is a standalone diagnostics command (gateway, UMRS, local env,
toolkit). `--sovereignty` emits the data-sovereignty report — offline
inference, gateway auth, egress guard, audit trail, and credential hygiene
with a one-word verdict. Since 2026-10-30 `r4 doctor` also runs an
informational local tool sandbox check, nested in the local checks: `r4
doctor --json` reports it as `local.checks.sandbox` (`backend`,
`available`, `default`, and `message`: `sandbox: bwrap available`, or
`seatbelt`, or `sandbox: unavailable (<reason>)`). The plain text output
prints the same line with the profile default (`sandbox: bwrap available ·
default: off`; the text line since 2026-10-30); the check never fails it.
`r4 config sandbox show` prints the same backend status as text.

Subcommands:
- `quick` — Fast Gateway readiness probe (default when no subcommand given)
- `full` — Comprehensive diagnostics across Gateway, UMRS, endpoints, and storage
- `account` — Validate local credentials against the Gateway
- `--direct-umrs` — Also probe UMRS health directly, bypassing the Gateway
- `--all-sources` — Run checks against all registered sources, not just the active one

### Projects (`r4 project`)

```
r4 project list
r4 project create ID [--name NAME] [--gateway URL] [--model NAME]
                      [--security-level LEVEL]
r4 project register PROJECT_ID [--name NAME] [--data-class {sensitive|non_sensitive}]
r4 project switch ID
r4 project current
r4 project delete ID

# Research project commands (see 26. Autonomous Research)
r4 project import [ID] PATH...      # Seed papers/code/notebooks/data (ID defaults to active project)
r4 project ingest ID PATH...        # [DEPRECATED] alias of import
r4 project init [ID]                # Extract knowledge + build graph
r4 project understand [ID]          # [DEPRECATED] alias of init
r4 project verify ID QUESTION       # Verify knowledge with evidence
r4 project verify_job ID QUESTION   # Verification as a durable job (k2)
r4 project readiness ID [--approve] # Gap report; --approve gates research runs
r4 project plan ID GOAL [--emit-workflow FILE]
r4 project emit_workflow ID         # Emit a workflow draft from a plan
r4 project status ID
r4 project ask ID QUESTION          # Ask with citations
r4 project findings ID
r4 project transition ID FINDING_ID STATUS
r4 project approve ID
r4 project lineage ID
r4 project loop {start|status|list|iterations|watch|stop|pause|resume}
                  [--workflow NAME] [--approve] [--max-iterations N]
                  [--session SESSION] [--runtime {umrs|local|hybrid}]
                  [--requires JSON] [--tracks N]
                                          # start: --workflow names the registered
                                          # workflow each experiment runs; omit when
                                          # exactly one is registered (UMRS uses it);
                                          # --tracks 1–4 parallel hypothesis tracks
r4 project loop approvals [LOOP_ID]          # Pending ask-mode gates (durable inbox)
r4 project loop decide APPROVAL_ID --decision {once|always|no}
r4 project ask_policy [ID] [--stage {bootstrapped|learning|competent|autonomous}
                        | --mode {auto|ask|profile} [--triggers A,B] | --clear]
                                    # When loops pause for you (ch. 26)
r4 project sessions                 # Durable research sessions
r4 project storage {show|set|check|clear} [ID]
                     [--env-file FILE|-] [--s3-url-file F] [--postgres-uri-file F]
                     [--s3-url URL] [--postgres-uri URI] [--unset-s3] [--unset-postgres]
                     [--no-check]
                                    # Keep the project's objects / Postgres outside the
                                    # front-end: locators are sent once, sealed
                                    # server-side, never shown back; set probes first
r4 project owned [--all] [--json]   # Projects you own on the platform (server rows)
r4 project retire ID [--yes] [--keep-local]
                                    # Owner/admin: remove a project from the platform
                                    # (tombstone: data kept, id not reusable, frees an
                                    # active-project slot); asks you to type the id
r4 project data-class get [ID] [--json]
                                    # The project's data class and what it allows
r4 project data-class set [ID] {sensitive|non_sensitive}
                     [--confirm 'ID CLASS'] [--json]
                                    # Owner/admin. Widening (→ non_sensitive) needs the
                                    # typed confirmation naming project and class;
                                    # narrowing needs none (ch. 5, "Data class")
r4 project export [ID] [--strict] [--with-raw [--acknowledge-sensitive]]
                                    # Signed server export job → .kb.tar.gz (ch. 27)
```

`r4 project register PROJECT_ID [--name NAME]` creates the project on the
connected platform and makes the signed-in user its owner. `--data-class` sets
the project's initial data class (default `sensitive`). `r4 project create` only
creates local client configuration; registration is the separate `register`
command, not a flag on `create`.

### Models (`r4 model`)

```
r4 model list [--scope {system|project|user}] [--type {llm|embedding|vision}]
              [--project ID] [--status {staging|available|deprecated}] [--limit N]
r4 model info NAME
r4 model stage HF_REPO [--name NAME] [--scope SCOPE] [--project ID]
                        [--type TYPE] [--token TOKEN] [--revision REV]
                        [--description TEXT] [--tags TAGS]
r4 model register NAME --path PATH [--scope SCOPE] [--project ID]
                        [--type TYPE] [--backend BACKEND] [--service-kind KIND]
r4 model publish NAME --project ID
r4 model detect [NAME]              # Detect capabilities from model files
r4 model use NAME                   # Set the active model for chat
r4 model route NAME TARGET          # Bind model to a named source for cross-source routing
r4 model delete NAME [--force]
r4 model scale [MODEL] [--source S] [--refresh] [--json]
                                    # Detected size class (small/medium/large) and retrieval profile
r4 model scale set MODEL small|medium|large [--source S] [--params B] [--active B] [--note T]
r4 model scale unset MODEL [--source S]
r4 model scale list [--json]        # Pins and cached detections
r4 model effort set MODEL LEVEL [--source S]
                                    # Default reasoning effort of a model ('default' sends none)
r4 model effort unset MODEL [--source S]
r4 model effort list [--json]
```

#### Model scale

*Added 2026-10-10.* R4 sizes retrieval for the model that
reads the passages: how many passages, how many tokens, and whether to expand
the query. `r4 model scale` shows the class it detected for MODEL (default:
the active model) on its source (`--source`, or `MODEL@SOURCE`; default: the
source the model routes to). The probe depends on the source:

- ollama: `/api/show`, which gives the parameter count and, for MoE models,
  the expert counts;
- platform: the model registry;
- OpenAI-compatible endpoints such as rikyu, vLLM or LiteLLM: `/v1/models`;
- bedrock and anthropic: large.

When the probe cannot tell, R4 falls back to the name rule. The output names
the `basis` and the `detail` of each step. A model of `unknown` scale reads
with the `medium` profile, and the console tells you once per session how to
set it. `set` pins a class in `<config>/model_scales.json` under
`<source>/<model>`, or `*/<model>` without a source. A pin wins over every
probe and applies to a running session at once. `--params` and `--active`
record the total and active size in billions. `R4_MODEL_SCALE=<class>` pins
every model for one process. Probe results are cached for 7 days;
`--refresh` probes again.

#### Model effort

*Added 2026-12-24.* `r4 model effort set` stores the reasoning effort R4 sends
to MODEL when you give no `--effort` and no `/effort`: in the console, `r4 -p`,
`r4 chat MESSAGE` and `r4 worker run`. The level is checked like `--effort`;
one that cannot be sent is exit 2 and stores nothing. The defaults are in
`<config>/model_efforts.json` under `<source>/<model>`, or `*/<model>` without
a source; the first wins. They win over `R4_COMPANION_REASONING_EFFORT` and
apply to a running session at its next request. A sub-agent on another model
uses that model's own default. `set MODEL default` sends none to
that model, whatever the environment says; `unset` removes the entry.


### Endpoints (`r4 endpoint` / `r4 up` / `r4 down`)

`r4 up` is a quick shortcut (single endpoint = `r4 endpoint up ... --wait`;
or a guided pool with `--pool-file`). The full flag surface lives on
`r4 endpoint up`.

```
r4 up [--model NAME] [--source NAME] [--max-model-len N]
      [--ttl-sec N] [--for DURATION] [--timeout SECS] [--json]
      [--pool-file FILE] [--dry-run] [--continue-on-error] [--sequential]
      [--public URL_OR_PROVIDER] [--api-key KEY]
      [--aws-region REGION] [--aws-profile PROFILE]
      [--knowledge BUNDLE] [--local]

r4 down [INSTANCE_ID] [--all] [--pool-file FILE]
        [--continue-on-error] [--force] [--json]
r4 down --public

r4 endpoint up [--model NAME] [--tier {system|project|user}] [--wait]
               [--mount-mcp SRC:DST] [--mount-data SRC:DST] [--mount-rag SRC:DST]
               [--egress-domains DOMAINS] [--max-model-len N]
               [--gpu-count N] [--node-count N]
               [--partition NAME] [--nodelist NODES]
               [--parallel-strategy {tp_pp|tep}]
               [--ttl-sec N] [--for DURATION] [--container-image IMAGE]
               [--vision-adapter NAME] [--vision-task TASK] [--env-var K=V]
               [--backend {vllm|bentoml}] [--service-kind KIND]
               [--launch-profile NAME] [--co-locate-vllm]
               [--source NAME] [--access SCOPE ...]

r4 endpoint list [--source NAME] [--all-sources] [--tier TIER] [--all] [--json]
r4 endpoint describe ID
r4 endpoint status ID
r4 endpoint logs ID [--tail N]
r4 endpoint upgrade ID --model NAME   # Rolling model-version upgrade (no downtime)
r4 endpoint extend ID --by DURATION   # more serving time for a --for endpoint, up to the ceiling
r4 endpoint keep ID                   # a run-started endpoint serves to its window after the run
r4 endpoint down ID [--force]
r4 endpoint access ID [--set SCOPE ...] [--private]   # who may use it
```

`SCOPE` is `user:<id>`, `project:<id>`, `circle:<project>/<id>` or `system` (every
authenticated user; admin only). The owning project always keeps access.
The same grammar drives the access lists on graphs, catalogs,
workflows, buckets, and RAG corpora below.

`DURATION` is a number with `s`, `m` or `h` (`90s`, `30m`, `2h`) or plain
seconds. `--for` gives an endpoint a serving window on every site; the
ceiling is the site's cap (RIKYU: 1 h default, 4 h ceiling; admins are not
capped) or else its Slurm time limit. The window starts when the endpoint is
READY; at the deadline the endpoint stops. See
[Chapter 6](06-endpoints.md#serving-windows).

### RAG (`r4 rag`)

```
r4 rag upload FILE [--project ID]           # single file per call
r4 rag bulk-upload DIR [--project ID]       # all supported files in a directory
r4 rag stats [--project ID]
r4 rag query TEXT --project ID [--top-k N] [--threshold FLOAT] [--no-sources]
r4 rag docs list [--project ID]
r4 rag docs delete ID [--project ID] [--yes]
r4 rag corpus-access PROJECT [--set SCOPE ...] [--private]
                                            # corpus read-sharing
r4 rag ingest ...                           # retired 2026-10-18: prints the replacement
r4 rag retriever {list|show|create|update|delete} ...
                                            # retirement stubs: print the reason,
                                            # make no request and exit 2
r4 rag retriever components {chunkers|embedders|rerankers}
                                            # the only current retriever operation
```

### Vision (`r4 vision`)

```
r4 vision submit IMAGE --model NAME [--adapter NAME]
                [--config KEY=VALUE] [--config-json JSON]
                [--key KEY] [--output-bucket BUCKET] [--endpoint-id ID] [--json]
r4 vision status TASK_ID --model NAME [--endpoint-id ID] [--json]
r4 vision get TASK_ID --model NAME [--output PATH] [--endpoint-id ID] [--json]
r4 vision cancel TASK_ID --model NAME [--endpoint-id ID] [--json]
r4 vision ui [--model NAME]                 # Local Gradio inference UI
```

### Jobs (`r4 job`)

```
r4 job list [--project ID] [--status STATUS] [--type TYPE] [--limit N]
r4 job describe ID
r4 job cancel ID [--force]
r4 job retry ID
r4 job plan SCRIPT [--sbatch-args="ARGS"] [--max-attempts N] [--output FILE] [--json]
r4 job commit --plan FILE [--yes] [--json]
```

### Workflows (`r4 workflow`)

```
r4 workflow list [--scope SCOPE] [--name NAME] [--all] [--all-versions]   # --all: full catalog, admin only
r4 workflow versions NAME [--json]     # every registered version; * = the default
r4 workflow access NAME [--set SCOPE ...] [--private]   # who may run it (every version)
r4 workflow export NAME[@VERSION] [--version V] [-o PATH] [--force] [--extract DIR] [--json]   # download a workflow you can see as a verified zip
r4 workflow upload WORKFLOW_DIR|.zip [--name NAME] [--scope {user,system}]   # --scope system: admin only
r4 workflow run WORKFLOW_DIR|.zip [--param KEY=VALUE ...] [--wait]   # upload + trigger
                         [--serve-for DURATION] [--keep-endpoints]   # window / keep for its endpoints
                         [--data [DEST=]PATH ...] [--bucket-alias ALIAS] [--setup] [--plan-setup]
                         [--download DIR]   # one command: bucket + upload + check + run + outputs
r4 workflow lint PATH                  # Check a bundle against the upload contract (description, depends_on), offline
r4 workflow vendor DIR PACKAGE... [--arch {aarch64,x86_64}] [--json]
r4 workflow vendor DIR --remove PACKAGE [--json]   # wheel-only packages in source.path; offline
r4 workflow adopt OLD_NAME --as NAME --version V   # re-register a name-versioned workflow as NAME@V
r4 workflow delete NAME[@VERSION] [--version V] [--yes]   # one version, or every version
r4 workflow trigger NAME[@VERSION] [--version V] [--param KEY=VALUE] [--params-file FILE]
                         [--params-json JSON] [--input-file FILE_ID_OR_S3]
                         [--project ID] [--wait] [--serve-for DURATION] [--keep-endpoints]
                                       # window / keep for the endpoints the run starts
                         [--graph GRAPH]   # knowledge graph for the results; also on `workflow plan`
                         [--data [DEST=]PATH ...] [--bucket-alias ALIAS] [--setup] [--plan-setup]
                         [--download DIR]
                                       # one command (2026-12-15): create the bucket when none is given,
                                       # upload PATH under the prefix or parameter the workflow stages,
                                       # refuse a run whose staged prefix is empty, run, fetch runs/<id>/
r4 workflow trigger NAME[@VERSION] --site SITE [--project ID] [--param KEY=VALUE]
                         [--params-file FILE] [--params-json JSON]
                         [--input-file FILE_ID_OR_S3] [--listed-input STEP S3_URI FILE]
                         [--show-inputs] [--yes]
                                       # sign one run under my own account at SITE (chapter 31)
r4 workflow status EXEC_ID [--json] [-w|--watch [--interval SEC]] [--no-graph]
                                       # Status, step DAG with serve badges, serving table
r4 workflow manifest EXEC_ID [--json] [--site SITE]
                                       # Native-file result manifest (recorded bucket/key per output)
r4 workflow outputs EXEC_ID [--json] [--site SITE]
                                       # Server-built outputs manifest and playback candidates
r4 workflow results EXEC_ID [--json] [--download DIR]   # Per-step output keys + extras, and the
                                       # `r4 files download … --recursive` line
r4 workflow watch EXEC_ID [--interval SEC] [--json]   # --json: one object per poll (NDJSON)
r4 workflow show NAME[@VERSION] [--version V] [--graph [--mermaid]]
r4 workflow triggers NAME[@VERSION] [--pin VERSION | --unpin] [--owner USER] [--json]
r4 workflow approve EXEC_ID STEP [--approver NAME] [--comment TEXT]
r4 workflow reject EXEC_ID STEP [--comment TEXT]
r4 workflow cancel EXEC_ID
```

- `vendor` is local: it resolves dependencies for Python 3.11 and the selected
  node architecture, using pip or `uv`, and installs wheels directly into the
  directory named by `source.path`. Packages already in the step image are
  skipped; version conflicts and PyTorch/CUDA/GPU packages are refused by name.
  It writes `vendored.json`, reports the 500 MB zipped, 1 GiB/20,000-file
  unpacked and 200 MiB personal-HPC limits, and never overwrites an unrecorded
  user file. `--remove` deletes only unchanged, unshared files recorded in that
  manifest. See [Add Python packages to the workflow folder](../guides/custom-workflows.md#add-python-packages-to-the-workflow-folder).
- `upload` takes a workflow **directory or .zip bundle** (containing
  `workflow.json` + sources), not a single YAML file. Without `--name` it is
  registered under the `name` in workflow.json, not under the folder or file
  name.
- `upload --scope system` (2026-12-04) registers the workflow in the `system`
  catalog scope: every user lists it (`r4 workflow list --scope system`) and
  may read, export and run it. UMRS accepts it from admins only and refuses
  it from anyone else. The default is `--scope user`. A `system` upload
  always goes over the Gateway HTTP route.
- `export` writes `./NAME.zip` (or `DIR/NAME.zip` when `-o` is a directory or ends in `/`;
  a missing `DIR/` is created)
  for any workflow you can see — own, `system`, or shared with you or your
  active project. The zip holds the source tree, `workflow.json` and
  `EXPORT.json` (sha256 per file, excluded secret-shaped paths); container
  images are not included. It is verified before it is renamed into place;
  `--force` overwrites, `--extract DIR` unpacks and refuses paths that
  escape `DIR` (§9, Exporting a workflow).
- `--input-file` is a repeatable **input file ID or S3 key**; pass run
  parameters with `--param`, `--params-file`, or `--params-json`.
- Versions: without `@VERSION` / `--version` a command takes the
  highest registered version; `run` triggers the version it just uploaded;
  `status`, `results` and `watch` print `NAME@VERSION` and the code digest
  (§9, Workflow versions).
- **`trigger --site SITE`: a signed run under my own account**
  (B2/C/D merged and deployed; personal-account acceptance remains open). For a site that offers
  `user_account` — all four fronts since 2026-12-04 — where I have an active account and a link for the
  project (`r4 hpc add`, `r4 hpc link`). Unlinked projects keep the service-account default on
  rccs/bdrt/octopus; AI4S permits unlinked work only in the separately reviewed named `demo-commons`
  project. Every other AI4S project needs an active personal account and allocation link, including
  admins, with no service-account fallback; active personal links always win. The first non-maintainer grant-backed run,
  direct-verified cancel and usage witness are still pending, and no signed production release exists. See
  [Chapter 31 §31.7](31-own-hpc-accounts.md#317-run-work).
  - `SITE` is named as for `r4 hpc status`. Without `--site`, a plain
    trigger that UMRS answers with `hpcaccess.signature_required` starts
    the same flow; there `--yes` does not apply and r4 always asks
    (2026-11-08 review).
  - `@VERSION` / `--version` pick a registered version, as for a
    plain trigger; the summary shows `workflow@version`.
  - r4 asks the site for a proposed intent
    (`POST /umrs/workflows/{name}/intent-proposal`), downloads the export
    of that exact version, hashes every file itself, and recomputes the
    steps, their order and dependencies, chained inputs and each step's
    configuration. On any difference, or a login, allocation, parameter,
    site-profile or time-window mismatch, it refuses with a diff and signs
    nothing.
  - It then shows the summary: site, login, allocation, project,
    `workflow@version`, run id, expiry, and the run's time limit; the
    trusted platform image; and per step the entrypoint, image (reference
    and id), partition, CPUs, memory, GPUs, time, model endpoint or
    "no network", changed configuration keys, and inputs labelled
    *chosen by you*, *data chosen by UMRS* or *outputs of step `<p>`*.
    Above 20 inputs it shows counts per label; `--show-inputs` lists all.
  - `--listed-input STEP s3://BUCKET/KEY FILE` (repeatable) names an input
    of `STEP` that I choose: r4 hashes my local copy `FILE` itself, the site
    checks the object against that digest, and the summary labels it
    *chosen by you*.
  - It asks `y/N`. `--yes` skips only that question; the signing key still
    needs a touch, a PIN or a passphrase. It signs the intent
    (namespace `umrs-intent-v1@<signing domain>`) and triggers with
    `intent` and `signature`. The answer adds `intent_id`.
  - It refuses in the assistant's shell (`R4_COMPANION_SESSION`) and
    without a terminal. Through the shell, `r4 workflow trigger|run …
    --site` asks in chat/plan; autopilot only auto-answers that local prompt
    and still cannot sign or bypass the assistant-shell refusal (2026-11-09,
    the autopilot policy update).

- `r4 workflow show --graph` — layered ASCII DAG of the step dependencies
  (with step-type icon and status glyph). A step that declares an
  `endpoint` policy shows it under the step:
  `└ serve: sam3.1 · serve:2h00m · start:after_gate lead:10m · keep:run`.
- `r4 workflow show --graph --mermaid` — same DAG emitted as a Mermaid
  flowchart (pasteable for docs/web).
- `r4 workflow watch` — live poll of the execution, re-rendering the DAG
  with per-step status until terminal (advisory-lock durability: executions
  are restored from Postgres on UMRS restart). It reads the workflow's
  describe once; the last frame adds the serving table. `--json` prints one
  JSON object per poll (NDJSON) instead of frames: `execution_id`, `status`,
  `progress`, `error`, `workflow_name`, `workflow_version`, `source_sha256`,
  `steps` and `serving`.
- `r4 workflow status` (2026-12-05) — the status lines, the step DAG with
  each serving step's badge under it (`└ serve: ● READY sam3.1/fp16 1h12m left`),
  then the serving table. The table has the columns STATE, MODEL, REMAINING,
  KEEP, ORIGIN, ENDPOINT and STEPS at 100 terminal columns or more, drops
  ORIGIN and ENDPOINT from 70 to 99, and prints two lines per endpoint below
  70. `--no-graph` skips the DAG and lists the serving steps under the table;
  `-w`/`--watch` runs `watch` (with `--interval`). `--json` keeps its keys
  and adds `steps` (`name`, `status`, `depends_on`, `layer`, `serving`) and
  `serving` (the server's block as sent, `null` from an older server). The
  wording, the states and the notices are in
  [§9, Serving status of a run](09-workflows-jobs.md#serving-status-of-a-run).
- `r4 workflow manifest` and `r4 workflow outputs` accept `--site SITE` to
  read the selected registered site's manifest with that site's URL and
  credentials. An
  explicit `manifest --download DIR` uses the same selected client; by
  default these commands display metadata only and do not store result bytes
  locally.
- `r4 workflow logs` — under a step whose endpoint failed it,
  `endpoint for <model>: NO ROUTE`, `GAVE UP` or `REFUSED`, and the step's
  wait for its endpoint (`waited 12m for an endpoint`, `waited for an
  endpoint (the step time includes the wait)`, or `waiting for an endpoint`).
- `r4 workflow approve|reject EXEC STEP` — decision for a waiting manual
  gate step (`gate: true` steps park in `waiting_approval` until approval,
  deadline expiry, or cancel; outcomes land in the execution's gate audit).
- `r4 workflow triggers NAME` — the workflow's declared event
  subscriptions (`triggers: [{on: ingest, project|bucket|prefix}]`.
  Ingest events fire matching workflows automatically post-upload.
- **Which site (2026-12-25).** Every `r4 workflow` and `r4 job` command goes to
  one site, chosen in this order: `--site SITE` on the commands that take an
  execution id (on `trigger` it asks for a signed run), or `r4 --source NAME …`
  on any command; `R4_SOURCE` or `R4_GATEWAY_URL`; the profile's default venue
  when it is `cluster:SITE` (`r4 login` saves the login's site,
  `r4 config context --default-venue` changes it); the platform in use. A
  default venue that is only the login's own site gives way to a platform
  selected with `r4 source use` or `r4 hpc use`. When the default venue takes
  a command away from the platform in use, one line on stderr names the site.
  A default venue you set yourself stops the command (exit 1) when r4 cannot
  find its site: no registered site has that name, several have it, or a site
  did not answer; the message says which. To get past it, name the site with
  `r4 --source NAME …`, or remove the default with
  `r4 config context --clear-default-venue`. For a venue saved by an
  r4 from before 2026-12-25, r4 does not know who set it: it then prints a note
  and stays on the platform in use. The console's own job and log commands
  (`/workflow logs`) ask the site of its session, not the default venue. When an execution or a job is
  not found, the message names the site that was asked. `r4 files` and
  `r4 bucket` do not read the default venue.

### Buckets and files (`r4 bucket`, `r4 files`)

```
r4 bucket create PROJECT ALIAS          # Your <user>.<project>.<alias> + its -output pair
r4 bucket list                          # Personal and provisioned buckets you own
r4 bucket access BUCKET [--set SCOPE ...] [--private]
                                        # who may read/write objects (system = admin)
r4 files upload PATH [--key KEY] [--bucket B]          # One file (streams; no size cap)
r4 files upload DIR --bucket B --recursive [--key PFX] # A whole folder, layout kept
r4 files list --bucket B [--prefix P] [--json]         # Objects in your bucket
r4 files tree --bucket B [--prefix P] [--provenance]   # One folder level (folders, then objects)
r4 files stat KEY --bucket B [--json]                  # Raw-key size, type, ETag, server SHA-256
r4 files download KEY [-o PATH] [--bucket B]           # One object (streams to disk)
r4 files download PFX --bucket B --recursive -o DIR    # Everything under PFX
```

- A workflow run on an HPC lane stages only the run owner's buckets: create
  one, upload inputs there, and pass it as the workflow's `bucket` param;
  results land in `<bucket>-output` under `runs/<execution>/<step>/`.
- UMRS performs every S3 call — no credentials or presigned URLs reach r4.
- `tree` and `stat` (added 2026-11-27) work on a bucket you own or
  one shared with you (`r4 bucket access`); anyone else gets 403. `tree
  --provenance` shows each object's server-side SHA-256 state: `verified`
  (the server hashed the bytes it stored), `pending`, or `legacy` (written
  before provenance existed). `stat` takes the key exactly as the bucket
  holds it, e.g. `runs/<execution>/<step>/clip.mp4` in a `-output` bucket.
- Without `--bucket`, `upload` keeps the project namespace of the shared
  catalog (cross-object dedup by SHA256, hard-linked originals).

### External data sources (`r4 sources`)

```
r4 sources add NAME URL [--username USER] [--root PATH] [--scope user|project]
                                        # Connect a WebDAV source; asks for the password, no echo
r4 sources ls                           # Sources you may use, with their lane
r4 sources tree SOURCE [PATH]           # One folder of a server-lane source
r4 sources import SOURCE PATH... --bucket B [--prefix P] [--follow]
                                        # The server copies files into your bucket
r4 sources pull URL REMOTE_DIR [--source-id ID]        # This machine fetches and uploads
r4 sources rm SOURCE                    # Disconnect; the stored credential is erased
```

- There are two lanes. On the **server lane** UMRS reads the source and imports
  from it (`tree`, `import`); on the **client lane** this machine does
  (`pull`). A site can switch the server lane off or not list the source's
  host: the command then prints the server's message and names `pull`.
- No flag takes a password or token. `add` asks for it without echo, or reads
  it from `--credential-file FILE` or `--credential-stdin`; use `--auth token`
  for a token. It is sent once and sealed by the server; R4 does not keep it.
- `import` prints a job id and returns. `--follow` waits and names every file
  that did not land; stopping it does not stop the import. It exits 0 only when
  every file landed, and 130 when you stop it. `import` needs a bucket you own:
  `--bucket`, or `R4_SOURCES_BUCKET`.
- The console has the same server lane under **Media → Sources**.

### Circles (`r4 circle`) — project-scoped audiences

```bash
r4 circle enter PROJECT                      # join: your personal cell (casual)
r4 circle mine [--include-retired]           # my circles + derived projects
r4 circle list PROJECT                       # circles of one project
r4 circle create PROJECT ID [--name TEXT] [--for-user UID]
r4 circle show PROJECT ID
r4 circle members PROJECT ID
r4 circle member-add PROJECT ID USER [--role member|admin]
r4 circle member-remove PROJECT ID USER
r4 circle retire PROJECT ID                  # owner-or-admin; tombstone
```

Circles are project-scoped cells used as `circle:<project>/<id>` targets in
the access lists (endpoint/graph/catalog/workflow/bucket/RAG corpus)
— the boundary keeping work contexts apart inside one project and the
smallest sharing audience. A user may join any number of circles; every
membership counts at decision time. Retire stops the circle's grants
resolving *everywhere immediately*
(the resolver only sees `active` groups) — no converge, no restart.
Only an admin may create a group for another user (`--for-user`).

### Grants (`r4 grant`) — model family read grants

```bash
r4 grant create ASSET_KIND ASSET_ID {--user UID | --project PID} [--expires TS]
r4 grant list ASSET_KIND ASSET_ID    # writers on that asset only
r4 grant mine                        # grants addressed to you/projects
r4 grant revoke ASSET_KIND ASSET_ID {--user UID | --project PID}
```

Grants authorize **reads only**, are version-pin-capable and tombstone on
revoke (the audit trail survives). They remain the **model registry's**
read-share mechanism. For knowledge graphs, endpoints, workflows,
catalogs, buckets and RAG corpora use the `access` verbs above —
grant rows for those kinds are creatable for compatibility but the access
lists, not grants, guard them.
  bucket (`r4-data/<project>/<key>`), as before.

### Knowledge (`r4 knowledge`)

```
r4 knowledge export-download JOB_ID|ARCHIVE_KEY [--output PATH]
                                    # Fetch a finished `r4 project export`
r4 knowledge import BUNDLE [--allow-unsigned] [--no-raw] [--json]
                                    # .kb.tar.gz or directory → your current project
r4 knowledge export [PROJECT] --output PATH
                                    # Client-side projection (graph + catalog, unsigned)
r4 knowledge bundles                # local .kb bundles (alias: list; K1.3 2026-10-24)
r4 knowledge info BUNDLE            # .kb, .kb.tar.gz or directory
r4 knowledge validate BUNDLE
r4 knowledge restore BUNDLE_DIR [--retarget PROJECT_ID] [--no-verify] [--json]
                                    # Admin only: bundle already on the server
r4 knowledge query Q [PROJECT] [--scope all|catalog|knowledge_graph|embeddings|rag]
                               [--limit N] [--graphs G1,G2]
                               [--exclude-graphs G3] [--json]
r4 knowledge explore [PROJECT]

# Multigraph management
r4 knowledge graphs [--project-id ID] [--all] [--query Q] [--json]
r4 knowledge graph ID_OR_NAME [--json]
r4 knowledge graph-create NAME [--description TEXT] [--project-id ID] [--kind KIND]
                           [--ontology ID[@VERSION]]
r4 knowledge graph-archive ID_OR_NAME      # soft delete (archive is the only delete)
r4 knowledge graph-access ID_OR_NAME [--set SCOPE ...] [--private]
                                        # who may read the graph
r4 knowledge graph-ingest ID_OR_NAME [--file PATH]... [--url URL]...
r4 knowledge graph-bind ID_OR_NAME ONTOLOGY_ID[@VERSION] [--json]
                                    # Bind a graph to an ontology (2026-11-12)
r4 knowledge allowlist [--check URL] [--project ID] [--json]
                                    # Web sites URL/repo ingest may fetch here

# Ontologies (2026-11-12)
r4 knowledge ontology register FILE [--format linkml|json] [--global] [--project ID] [--json]
r4 knowledge ontology list [--all] [--project ID] [--json]
r4 knowledge ontology show ID[@VERSION] [--project ID] [--json]
r4 knowledge ontology retire ID@VERSION [--yes] [--project ID] [--json]

# Review proposed knowledge (K1.5, 2026-10-24)
r4 knowledge review [--project ID] [--graph G] [--rows] [--json]
r4 knowledge review show NODE_ID                    # text, evidence and links of one proposed node
r4 knowledge review approve|reject PROPOSAL_ID      # no project needed
r4 knowledge review establish ROW_ID | --run RUN_ID
r4 knowledge merge LEVEL [-p ID] [--include-beneath]  # what a loop, team run or worktree proposed
r4 knowledge discard LEVEL [-p ID] [--reason WHY]

# What the project knows, with who added it (K1.3, 2026-10-24)
r4 knowledge ls [--project ID] [--mine | --by USER] [--graph G] [--kind K]
                [--status S] [--since 7d|ISO] [--limit N] [--page N] [--json]

# Delete
r4 knowledge delete ARTIFACT_ID [--project ID] [--yes] [--json]
                                    # Artifact + everything derived; asks unless --yes

# Corpus verbs (same surface as `r4 rag upload/docs/stats`)
r4 knowledge upload FILE [--project ID]
r4 knowledge bulk-upload DIR [--project ID]
r4 knowledge docs {list|delete} [--project ID]
r4 knowledge stats [--project ID]
r4 knowledge inventory [--project ID]      # Catalogue rows with canonical badges
r4 knowledge health                        # Plane reconciliation health per asset
```

- `r4 knowledge ls` — the project's knowledge newest first: who added each
  item, when, kind, size, whether retrieval can find it yet (INDEXED: yes,
  pending, stale) and the graphs it sits in. The same server list
  (`/k2/artifacts`) backs `r4 knowledge docs list`, `r4 knowledge stats` and
  the TUI Knowledge pane; another member's personal-graph item is never
  listed. `r4 knowledge list` now lists local bundles under its new name
  `bundles` (the old name stays an alias). WHO marks how each person added
  an item: `(kept)` an answer they kept (proposed), `(vouched)`, `(agent)`
  (proposed). Usage errors (a bad `--since`, `--mine` with no user id) exit
  2; under `--json` errors print as `{"error", "exit_code"}`.
- `r4 knowledge query` (the corpus verb) sends no `--threshold` unless given:
  the server's adaptive cut and sufficiency verdict decide (it forced 0.7 until
  2026-10-24).
- `r4 knowledge restore` — serverside `.kb` bundle restore with manifest
  integrity verification (hash + HMAC when configured); idempotent
  re-runs; `--retarget` re-scopes all rows into another project (DR path).
- `r4 knowledge query` — unified search through the K3 facade
  (`wired_backends` + `unavailable_backends` report coverage honestly).
- `r4 knowledge delete` — deletes one artifact of the project in one
  server-side transaction: its row, every node derived from it (file, chunk
  and semantic nodes, the chunks a rag upload minted), their vectors and
  edges, its IR rows and verification findings. Its events stay, unlinked.
  Then its stored bytes go, unless another artifact still references them;
  a failed object delete is named in the output and the rows stay deleted.
  Prints the rows deleted per kind and one line per object. Asks to confirm
  unless `--yes`. Another project's id, an unknown id or an already-deleted
  id is a 404; agents cannot delete. `r4 knowledge docs delete DOC_ID` runs
  the same delete on the artifact a corpus document id names.
- `r4 knowledge allowlist` (2026-10-25) — the web sites the UMRS server may
  fetch for URL and git-repo ingest, as the site applies them
  (`site.yaml` `extra.knowledge_ingest.allowed_domains`; `[*.]x.org` is
  x.org and its subdomains), or that every public site is allowed, the
  networks the site never fetches (`denied_networks`), and how to get the
  list changed (ask the UMRS operator). `--check URL` says
  whether that URL's host and port are on the list (exit 0) or not (exit 1;
  a scheme other than http/https and the scp form `git@host:repo` are
  refused, as the fetch would);
  the address, size and content checks run when a fetch happens. A usage
  error exits 2. Since 2026-10-25 it also prints your web policy in the
  current project (`-p ID` for another): off, allowlist
  (with the sites both lists admit) or public, and the rule that set it;
  `--check` applies both.
- `r4 knowledge ontology` (2026-11-12) — register an ontology from
  a LinkML YAML file (`.yaml`/`.yml`) or the plain ontology JSON (`.json`);
  `--format` overrides the guess from the extension. An ontology belongs to
  the current project (write access needed) unless `--global` (admins
  only). Agents cannot register or retire one. `list` shows id, version,
  scope (`builtin`, a project id or `global`), status and the class and
  relation counts; `--all` adds retired versions. `show ID` without a
  version shows the highest live version (the one `graph-bind` pins).
  `retire ID@VERSION` needs the version and asks to confirm unless `--yes`;
  no graph can bind it afterwards; graphs already bound to it keep using it.
  `graph-create --ontology` and `graph-bind` take `ID` or `ID@VERSION`;
  without a version the server pins the highest live version. `graph-bind`
  takes the graph's id or name. Each project (and the global scope) has its
  own ontology ids; a project's own record comes before a global one with
  the same id and version. Server refusals print one line naming the cause:
  invalid file, id and version already registered in this scope, not
  allowed, or no such live ontology. Usage errors exit 2; under `--json` errors print as
  `{"error", "exit_code"}`. Guide: [27 Knowledge Management, Ontologies
  (LinkML)](27-knowledge-management.md#ontologies-linkml).
- `r4 knowledge explore` — interactive three-pane TUI: section tree
  (artifacts/findings/memory/plans with readiness badges), documents,
  detail/evidence pane (A2L lineage for artifacts); `e` exports the
  project's `.kb` bundle, `r` refreshes, `q` quits.

### Scientific Catalogs (`r4 catalog`)

```
r4 catalog access ID [--set SCOPE ...] [--private]
                                        # who may read the catalog
```

(Not the data catalog — that lives under `r4 data catalog`.)

### Data (`r4 data`)

```
r4 data intake
r4 data catalog search [query] [--modality M] [--state S] [--tag T] [--prefix P] [--limit N] [--json]
r4 data catalog read <s3_key> [--offset N] [--length N] [--source auto|raw|extracted] [--json]
r4 data catalog stats [--json]
```

Connector intake board: probe cards (available/errored with detail), per-
connector sync state (status @ last_sync_at, docs/errors/DLQ), plus a
jobs/workflows summary footer.

`r4 data catalog` is the catalogue plane (what physically exists).
Search/read rows carry the server-hydrated `links` block (`document=… ·
chunk_nodes=… · vector row(s)…`); rows without a canonical mint render
`links: none (no canonical document minted)` — absence of links is never an
error. Stats include downstream plane counts (`canonical_documents`,
`chunk_nodes`, `vector_rows`) when the server can compute them (added on the
2026-09-09 science-catalog wave; `null` = not computable, not zero).

### Dashboard (`r4 dashboard`)

```
r4 dashboard [--section {jobs|models|health|workflows|connectors}] [--json]
```

Unified ops board: system health glyph + jobs, models, workflows, and
connectors sections in one view. `--section` renders one block only.

All workflow/data/dashboard commands accept `--json` for machine-readable
output.

### MCP (`r4 mcp`)

```
r4 mcp list [--servers | --tools] [--server NAME] [--healthy]
r4 mcp register NAME --url URL [--description TEXT]
                     [--auth-type TYPE] [--auth-token TOKEN]
r4 mcp unregister SERVER_ID
r4 mcp info SERVER_ID
r4 mcp health SERVER_ID
r4 mcp hatch create NAME [--description TEXT] [--output PATH]
r4 mcp hatch install PATH [--name NAME]
r4 mcp hatch search QUERY
r4 mcp hatch registry list
r4 mcp hatch connect NAME
r4 mcp hatch disconnect NAME
r4 mcp hatch uninstall NAME
r4 mcp hatch share NAME --project ID
r4 mcp hatch list
r4 mcp hatch start NAME --placement frontend
r4 mcp hatch stop INSTANCE_ID --placement frontend
r4 mcp hatch restart INSTANCE_ID --placement frontend
```

### Agent (`r4 agent`) — Legacy SciWorkflow Agent

```
r4 agent [OBJECTIVE]                     # No subcommand: routes how-to -> chat, actions -> run
r4 agent chat [--mode interactive]
r4 agent run OBJECTIVE                   # Plan and run a workflow from natural language
r4 agent create DESCRIPTION              # Create a workflow from description
r4 agent sessions
r4 agent tools [--search QUERY]
r4 agent scan PATH                       # Scan content for sensitive data
r4 agent audit                           # Show this user's egress audit trail
```

`r4 team` and `r4 acp` use the Research Companion instead for new work.

### Search (`r4 search`)

```
r4 search QUERY [--project ID]
                [--scope {rag_only|web_only|code_only|lab_only|all}]
                [--depth {shallow|moderate|deep}] [--max-steps N]
                [--max-sources N] [--no-citations]
                [--no-web] [--no-rag] [--no-code]
                [--stream] [--json] [--source NAME]
```

### Team (`r4 team`)

```
r4 team create NAME [--code PATH] [--goal TEXT] [--roles pm,se,pg] [--hardware H]
                                   # The HPC optimisation preset (PM/SE/PG/CD session)
r4 team list
r4 team crews                      # Each crew and what it runs
r4 team status ID
r4 team run ID [--iterations N]
r4 team pause ID
r4 team resume ID
r4 team cancel ID
r4 team logs ID
r4 team report ID
r4 team engines                    # List installed team engines
r4 team launch NAME --spec FILE    # Spec-driven run via engine SPI (supersedes create+run)
r4 team launch NAME --team research --goal TEXT [--dry-run]
                                   # The research crew's plan (research-round)
r4 team create NAME --crew CREW [--goal TEXT] [--start]
                                   # A plan crew: shows its plan; --start runs it
r4 team hardware                   # List hardware profiles
r4 team plan list|show|validate|run|resume|result|cancel|clean   # Team plans
r4 team plan run REF --venue server --source NAME[,NAME] [--detach]
                                   # Hosted by a sandboxed worker on the UMRS site (slice 8)
```

**Server venue.** `--venue server` hands the run to the
UMRS site: UMRS records it and starts one sandboxed frontend-venue worker
that runs the plan with your pushed `--source` for its models. The
CLI follows it through its record; `result`, `resume --venue server` and
`cancel` reach it by run id from any machine. Its gates wait in the UMRS
approvals inbox (`r4 project loop decide <approval_id> --decision once|no`).
A site without the frontend venue refuses with
`plan_iteration_needs_server_venue` and the settings it lacks.
`--source site` (alone or beside a pushed source) gives the run the site's
own models, named `model@site` in the plan (slice 8b). A research loop on
the UMRS runtime with a plan runs each iteration this way
(`research_loop_start(plan=…, sources=[…])`).

**Crews.** A crew is a name for a team shape. `hpc` is the
HPC optimisation preset: the PM/SE/PG/CD session that `r4 team create` opens,
with its SOTA files, hardware profile and ChangeLog, advanced with
`r4 team run`. Every other crew is an alias for a built-in plan template and
runs through the plan engine, exactly as `r4 team plan run <template>`:

| Crew (aliases) | Template | Agents, in order |
|---|---|---|
| `research` (`science`, `research-team`) | `research-round` | planner → experimenters → analysts → reviewer panel |
| `code` (`coding`, `dev`, `development`, `claude-code`) | `code` | architect → rounds of implementer → tester → reviewer, until a review finds nothing new |
| `paper-writing` (`paper`, `manuscript`) | `paper-writing` | editor → a drafter per section → a verifier per section → copy editor |
| `kakenhi-report` (`kaken`, `reporting`) | `kakenhi-report` | lead → writers (progress, deliverables map, future plan) → checker → lead fits the form |
| `peer-review` (`review`, `referee`) | `peer-review` | chair → auditors (methods, results, reproducibility) → chair writes the review |

`r4 team create NAME --crew CREW` binds `--goal` (or NAME) to the template's
first text parameter and shows the plan; add `--start` to run it. The CLI runs
plan agents fail-closed (safe tools only); from the chat, `teamup_start(crew=…)`
asks you with the plan's approval card first.

What changed for crew users: before slice 4 these crews re-used the four HPC
slots (paper-writing, kakenhi-report and peer-review ran the HPC role
prompts) in an iteration loop. Each now runs its own prompts in its
template's order as one bounded plan run; `research`'s roles keep their
prompts. The compute `--budget` and `--target-perf` options are retired:
nothing ever charged the budget or recorded the target.

### Admin (`r4 admin`)

`r4 admin` is operator-only: `analytics` (governance dashboard) and `trace`
(request audit trail). Source management moved to the top-level `r4 source`
command; endpoint rosters to `r4 pool`.

#### Analytics

```
r4 admin analytics [--project ID] [--since SINCE] [--json]
```

#### Governance

```
r4 governance quotas PROJECT_ID [--json]
r4 governance ownership [--owner OWNER] [--project PROJECT]
                        [--resource-type TYPE] [--json]
r4 governance audit [--project PROJECT] [--since SINCE] [--limit N] [--json]
r4 governance shares [--resource-type TYPE] [--resource-id ID] [--json]
```

#### Trace

```
r4 admin trace [REQUEST_ID] [--event EVENT] [--actor ACTOR] [--limit N]
               [--since SINCE] [--until UNTIL] [--json] [--summary]
```

#### Pool (`r4 pool`)

```
r4 pool up ROSTER_FILE [--continue-on-error] [--json] [--dry-run] [--sequential]
r4 pool down ROSTER_FILE [--continue-on-error] [--force] [--json]
```

### Run / Agent Executions (`r4 run`)

```
r4 run list [--agent NAME] [--status {pending|running|completed|failed|cancelled}]
            [--project ID] [--user ID] [--limit N] [--offset N] [--json]
r4 run show EXEC_ID [--json]
r4 run create --agent NAME [--version V] [--model REF] [--prompt-hash SHA256]
              [--params JSON] [--project ID]
r4 run update EXEC_ID [--status {running|completed|failed|cancelled}]
              [--error TEXT] [--trace JSON]
r4 run ledger JOB_ID [--json]
```

> **UMRS-native ledger.** `r4 run` and `r4 artifact` use `/gw/a2l/*`, rewritten by the gateway to `/umrs/a2l/ledger/*` (also used directly in direct-UMRS mode). The current path has no separate A2L service, poller or database; `A2L_HOST`/`A2L_PORT` only select the gateway's UMRS upstream.

> **Note (2026-10-17):** `r4 run create` / `update` take no `--input`,
> `--output` or `--json` — the ledger records no artifact links on an
> execution. Record lineage with `r4 artifact derive --parent <id>`.

### Sessions (`r4 session`)

```
r4 session [list|show|archive|remove|delete|prune|conclude|pull|reconcile|live|send] [SESSION_ID]
           [--kind {all|agent|companion|teamup}] [--endpoint ID]
           [--project ID] [--venue CSV] [--state CSV] [--no-remote]
           [--include-archived] [--include-empty] [--limit N]
           [--older-than-days N] [--yes] [--json]
```

> **Empty drafts (2026-11-23):** a console start saves its new session before
> you type anything. Until it holds a message, a rename, a pin, a state or a
> session setting (system prompt, queued prompt, sandbox), that session is an
> *empty draft*: `r4 session list`, `/sessions` and the console picker hide it
> (`--include-empty` shows it), and resuming it by id still works.
> `r4 session prune [--older-than-days N]` lists the drafts older than N days
> (default 7, at least 1) and skips any whose console is still running on
> this machine; add `--yes` to remove them.

> **Venue + state (2026-09-09):** companion sessions carry a venue
> (`local` | `frontend` | `cluster:<name>`) and a recorded state
> (`ongoing` | `stopped` | `completed` | `error`; `archived` is computed from
> the archive tombstone and requires `--include-archived`). `r4 session list`
> merges the local SQLite store with the server snapshot journal — the SYNC
> column shows `local-only` / `remote-only` / `mirrored` / `degraded`; add
> `--no-remote` to skip the journal. `r4 session conclude <id>` records
> `completed` (explicit verb only — the engine never sets it). Set a
> per-profile default venue with `r4 config context --default-venue VENUE`
> (`--clear-default-venue` to remove). `r4 session pull <id>` fetches a
> `remote-only` row from the server journal into the local store — local
> rows always win, it never overwrites an existing id.

For messaging between your own running sessions:

```
r4 session live [--json]
r4 session send <session-id|unique-prefix|name> <message…> [--json]
```

Interactive console tabs and Rich REPL sessions advertise their presence while
running. A one-shot `r4 -p "…"` run deliberately does not appear in `session live`
and cannot use the session-messaging tools; direct calls are refused rather than
creating a temporary presence entry. A REPL does not start work when a message
arrives: its next explicit user turn carries an unread count and sender names, and
the agent reads message text with `session_inbox`. Set `R4_SESSION_BUS=0` to keep an
interactive session off the bus as well.

### Memory (`r4 memory`)

*Added 2026-11-07.* Your private saved memory, the notes the agent reads each
turn (see [4. Chat](04-chat.md#saved-memory)). Local files only; the project
scope follows the active profile's project, else the current repository.

```
r4 memory [list]
r4 memory show <name>
r4 memory add [--user] [--type user|feedback|project|reference] [--expires YYYY-MM-DD] <text>
r4 memory forget <name> [--user]
r4 memory lessons [clear | forget <n>]
r4 memory promote <name> briefing              # append to R4.md, then review and commit
r4 memory promote <name> knowledge <graph>     # stage a knowledge proposal
r4 memory path
```

Not to be confused with `r4 evidence memory`, the project's scientific memory
(failed experiments, retractions) on the platform.

### Skills (`r4 skill`)

```
r4 skill list
r4 skill test NAME                  # Run the skill's tests/run.sh (exit 0 = green)
r4 skill pending [--json]           # Proposals awaiting review
r4 skill approve ID [--skill-dir DIR] [--note N] [--timeout S]
                                    # Merge only when the suite is green
r4 skill reject ID [--note N]
r4 skill search QUERY
r4 skill install NAME
r4 skill uninstall NAME
r4 skill info NAME
r4 skill scan PATH                  # Security-scan a skill directory
r4 skill update                     # Update installed skills from sources
r4 skill github REPO                # Install from any GitHub repository
r4 skill skills-sh                  # Browse/install Skills.sh marketplace
r4 skill nvidia                     # Browse/install NVIDIA Agent Skills
```

### Artifacts (`r4 artifact`)

```
r4 artifact list [--type TYPE] [--status {pending|running|completed|failed}]
                 [--project ID] [--user ID] [--limit N] [--offset N] [--json]
r4 artifact show ARTIFACT_ID [--json]
r4 artifact create --type TYPE --uri URI [--metadata JSON] [--project ID]
r4 artifact derive --type TYPE --uri URI --parent ID [--parent ID ...]
                   [--metadata JSON] [--project ID]
r4 artifact status ARTIFACT_ID {running|completed|failed} [--error MSG]
r4 artifact lineage ARTIFACT_ID [--direction {up|down|both}]
                                 [--depth N] [--json]
```

> **Lineage rule:** Agents and automated pipelines MUST use `r4 artifact derive`
> (not `create`) to preserve the provenance chain.



Inspect the audit trail for a request/correlation ID. Supports relative
timestamps (`1h`, `30m`, `2d`).

### Explain (`r4 explain`)

```
r4 explain ERROR_ID          # e.g. r4 explain auth.failed
r4 explain --list            # List all known error IDs
r4 explain --list --json     # JSON output
```

### Map (`r4 map`)

```
r4 map [--dot] [--json] [--from-file PATH]
```

Render a connection map showing user → gateway → endpoint(s) → external domains,
with security-boundary-crossing edges highlighted. Output formats: human-readable
table (default), Graphviz DOT (`--dot`), or JSON (`--json`).

### Recipe (`r4 recipe`)

```
r4 recipe list
r4 recipe show FILE [--json]
r4 recipe validate FILE
r4 recipe run FILE [--param KEY=VALUE ...]
```

`r4 recipe show` is read-only: it loads one local recipe and displays its
complete definition without running it or creating a companion session. Text
output includes typed parameter requirements, defaults and descriptions, the
model, tools, execution limits, and the full instructions and prompt. `--json`
prints the same metadata as one JSON object, including `source_path`. The
`list` command continues to print recipe summaries.

### Schedule (`r4 schedule`)

```
r4 schedule list
r4 schedule add --name NAME --cron EXPR --job-type TYPE [--param KEY=VALUE ...]
r4 schedule pause SCHEDULE_ID
r4 schedule resume SCHEDULE_ID
r4 schedule remove SCHEDULE_ID
```

Job types: `connector_sync`, `recipe_run`, `maintenance`.

### Onboard (`r4 onboard`)

```
r4 onboard [--profile PROFILE]
```

Guided interactive setup wizard for first-time users.

### Console (`r4 console`)

```
r4 console [--demo] [--offline] [--backend {cli|offline}] [--fresh]
```

Console v3 — Research Workspace / Mission Control TUI (catalog, knowledge,
research loops). `--demo`/`--offline` run against fixture data without a
gateway. On start the console restores the previous chat-tab layout and
resumes the sessions (auto-resume, 2026-10-05); `--fresh` starts clean.
Closing the console always finalizes bridge processes; durable jobs,
workflows and venue leases keep running and refresh on resume.

### Web console (`r4 web`)

*Added 2026-11-27.*

```
r4 web [--port N] [--static DIR] [--fs-root DIR]
```

Serves the console in your browser from this machine. `r4 web` starts a
small HTTP server on `127.0.0.1` only (nothing listens on other
addresses) and one local bridge process per session, the same bridge the
TUI runs. It prints one URL that carries a one-time launch token: open it
in your browser. The first visit exchanges the token for a cookie and
drops it from the address bar; keep the URL private until then. Requests
whose `Host` or `Origin` is not this server are refused.

| Option | Description |
|--------|-------------|
| `--port N` | Port to listen on (default: a free one) |
| `--static DIR` | Directory of the built web app (default: `R4_WEB_STATIC`; without either, a placeholder page) |
| `--fs-root DIR` | Workspace of the sessions (default: the current directory) |

The sessions routes are the hosted ones (`/gw/companion/sessions/...`), so
the web app talks to `r4 web` and to a hosted gateway the same way. The
session list shows the sessions this `r4 web` run opened. Ctrl+C stops the
server and its bridge processes.

### Guide (`r4 guide`)

```
r4 guide                  # Print the agent tool playbook
r4 guide tools            # Companion-relevant tools with contract descriptions
r4 guide install          # Write generated editor playbook files into cwd
```

### ACP (`r4 acp`)

```
r4 acp
```

Start the Agent Client Protocol JSON-RPC server (stdin/stdout,
newline-delimited JSON) for editor integration. Streams the companion loop,
including `shell_output` events.

### Worktrees (`r4 worktree`)

*Added 2026-11-03.*

```bash
r4 worktree list                # Every worktree, its parent, branch and whether it has changes
r4 worktree create feat         # Make one (from the current worktree's state when run inside one)
r4 worktree create feat --base default   # From the default branch instead of HEAD
r4 worktree merge feat          # Merge its branch here, then the knowledge proposed in it
r4 worktree remove feat         # Remove it and its branch (refused while it has changes)
r4 worktree remove feat --discard        # ...also when it has changes
r4 worktree clean               # Remove every unchanged worktree that has none made from it
```

- **Where it lives.** Each worktree is a real `git worktree` at `.r4/worktrees/<name>` on branch `r4/<name>`. `.r4/` is excluded locally (`.git/info/exclude`), so it never shows in `git status`.
- **What it starts from.** A worktree made inside another one starts from that one's state, uncommitted work included. That work is saved as a snapshot commit on `refs/r4/snap/<name>`; the parent's branch and index are not moved.
- **Keeping the work.** `r4 worktree merge feat` merges the branch into the checkout you are in (a worktree made from another one goes into that one). You can also merge it yourself (`git merge r4/feat`). Leaving or cleaning never removes a worktree with changes unless you say `--discard`.
- **The knowledge goes with the branch** (2026-12-25). What loops and team runs started in the worktree propose stays with it. `r4 worktree merge` moves it on after git has merged; on a conflict it stays where it is, so resolve, commit and run the command again. `r4 worktree remove --discard` archives it and asks why (`--reason` answers in advance). If the branch is merged already, its knowledge moves on instead, unless you give a `--reason`. Only you decide this: after the agent's discard, r4 names the command for you. See [Knowledge of loops, team runs and worktrees](27-knowledge-management.md#knowledge-of-loops-team-runs-and-worktrees).
- **Coming next.** Teams and research loops get worktrees of their own in a later wave.

**The agent can make the worktree itself** (2026-11-04).

```bash
r4 config worktree auto         # Profile default: the agent isolates its writes by itself
r4 config worktree off          # Back to manual (the default)
R4_WORKTREE=auto r4             # This shell only
```

- **What auto does.** Before the agent's first writing tool call (a file write or edit, a patch, a shell or Python command) in a git repository, the session moves into worktree `auto-<session>` and says so in one line. Reads never trigger it.
- **Where it applies.** The console, `r4 -p`, the REPL and VS Code alike; in the console `/worktree mode auto` sets it for one session.
- **After the move.** Relative paths resolve in the worktree. A write to an absolute path in your checkout is refused (reads still work), so the agent cannot write your checkout even by naming it.
- **The agent's tools.** The agent also has `worktree_enter` / `worktree_exit`, for when you ask it to work in a worktree.
- **When the session ends.** A worktree with no changes is removed; one with changes is kept, so you can review and merge it.

### Workers (`r4 worker`)

*Added 2026-11-26.*

A worker runs **one bounded task** as one headless agent turn on the model you choose, in its own git worktree, and leaves a measured report. You (or another agent) plan the task, read the diff and decide what to take. The worker is not meant to commit, merge or push: deny rules refuse the git verbs that write history (after options such as `-C`, through `env`, `bash -c` and absolute paths), and git measures any commit or moved ref afterwards. With `--sandbox off` (or a git directory the turn can write) a push to a remote cannot be ruled out: the rules are a filter over command text, and a push leaves no local ref to measure.

```bash
r4 worker run --task-file task.md --model MODEL --validate "pytest -q tests/test_x.py"
r4 worker run --task-file task.md --id fix-readme --base origin/main --json
r4 worker report fix-readme --json   # The report again (running / interrupted while it has none)
r4 worker validate fix-readme        # Run the checks again on the worktree as it is now
r4 worker list                       # Every task of this repository
r4 worker watch fix-readme           # Follow a running task, then print its report
r4 worker tell fix-readme "use the helper in x.py"   # Read before its next model call
r4 worker stop fix-readme --reason "the plan changed"  # Hand over and end (--now: cancel at once)
r4 worker run --continue fix-readme --task-file review.md   # Go on from what it read and did
r4 worktree remove w-fix-readme --discard   # Drop the worker's worktree when you are done
```

**What `run` does.**

1. Makes the worktree `.r4/worktrees/w-<id>` on branch `r4/w-<id>` (the same worktrees as [`r4 worktree`](#worktrees-r4-worktree)).
2. Runs the task file as one `r4 -p` turn there, in autopilot: deny rules hold, a deletion of your files is refused.
3. Measures the result with git and runs the checks.
4. Writes the record to `.r4/workers/<id>/` and prints the report.

**Options of `run`.**

| Option | Meaning |
|---|---|
| `--task-file F` | The task as text. Say what to change, where, and how you will check it. |
| `--id ID` | The task id (letters, digits, `.`, `_`, `-`). Generated when omitted. An id is never reused: a re-run takes a new one. |
| `--model M`, `--source S` | The model and the source to run on. Defaults: the session's usual choice. |
| `--effort LEVEL` | The model's [reasoning effort](#interactive-tui-no-subcommand); `default` sends none. A level that cannot be sent is exit 2. With `--continue`, the value task `ID` recorded is kept unless you give one; a value that was only a configured default is kept on the same model and source, and another model uses its own default. |
| `--base REF` | Where the worktree starts: `head` (default: your current state, uncommitted work included), `default` (the default branch) or any commit, branch or tag. |
| `--validate CMD` | A command that checks the result. It runs with `bash -c` in the worktree, 600 s limit. |
| `--no-validate` | Do not run the checks now (`r4 worker validate` runs them later). |
| `--timeout SEC` | Stop the turn after this long (default 900). |
| `--continue ID` | Start from the conversation of task `ID`, so that nothing has to be read twice. The task file says what to do now. Works in the first task's worktree with the first base (the report measures the whole change), or in `--worktree`. |
| `--worktree PATH` | Work in this existing linked work tree of this repository instead of making one. It must be clean (exit 2 otherwise, so your own edits are never counted as the worker's); its HEAD is the base, so `--base` is refused with it. The checkout that holds `.r4/workers/` is refused: the turn could write its own record. |
| `--sandbox on\|off` | The [local tool sandbox](appendix-d-security.md#local-tool-sandbox-on-your-workstation). Default **on**. Without a working backend `run` refuses; it never falls back to off. |
| `--json` | Print the report as JSON. |

**The record** (`.r4/workers/<id>/`, never shown by `git status`):

| File | Content |
|---|---|
| `task.json`, `task.md` | What was asked. Written once. |
| `report.json` | The report (below). |
| `patch.diff` | The worker's change against the base commit, untracked files included. |
| `conversation.json` | What the agent read and did, file contents included; `--continue` starts from it. |
| `inbox.jsonl` | Messages sent with `tell` and `stop` (only when there were any). |
| `answer.txt`, `activity.log` | The agent's final answer; one line per tool call and result. |
| `validate-task.log`, `validate-gate.log` | Output of the checks. |

**The report.** Every field is measured by the command, not taken from the model:

- `status` (`completed`, `error`, `timeout`, `exhausted` when the turn ran out of tool rounds or time to work, or says that work remains, `stopped` by `r4 worker stop`), `exit_code`, `seconds`, `model`, `source`, `effort` (what the requests carried; `null` for none), `session_id`
- `worktree` (`path`, `branch`, `base_commit`, `removed`), `sandbox`
- `modified_files`, `diff_stat`, `patch_sha256`, `commits_ahead`, `refs_changed` (from git)
- `measure_error`: why git could not measure the worktree (empty when it could). Then `modified_files` is only what `git status` names (empty when the worktree is gone) and the patch is empty; never read an empty list as "nothing changed" without it
- `tool_calls`, `tool_errors`, `tool_blocked`, `usage` (from the session)
- `validation`: one entry per check with `ran`, `passed`, `exit_code`, `log`
- `issues`: `turn_error`, `timeout`, `rounds_exhausted`, `time_exhausted`, `work_remains`, `stopped`, `measure_failed`, `no_files_modified`, `worker_committed`, `refs_changed`, `validation_failed`, `sandbox_off`, `patch_changed`
- `claimed.summary`: the end of the agent's own answer. This is a claim, not evidence.
- `claimed.handoff`: what the agent says it leaves behind: `state` (`done`, `partial`, `blocked`), `done`, `failed`, `remaining`, `findings`, `blockers`. A claim too; `null` when it gave none.
- `unfinished`: why an `exhausted` turn did not finish (`rounds`, `time`, or its `handoff` says so)
- `continues`, `messages`: the task it continued; what `tell` and `stop` sent and whether it was read
- `requires_review`: always `true`

The JSON schemas are in `contracts/worker/v1/`. `schema_version` is `1`.

**Exit codes.**

| Code | `run` | `validate` |
|---|---|---|
| 0 | The turn completed and every check passed (or there was none) | Every check passed |
| 1 | The turn failed, was stopped or left work unfinished, or its change could not be measured (`measure_failed`) | The worktree could not be measured |
| 2 | Not started: a bad id, task file, base, effort or worktree; the id exists; no sandbox backend | Unknown id, worktree gone, nothing to run |
| 3 | The turn completed, a check failed | A check failed or ran out of time |
| 124 | Timeout | |

Exit 0 says the turn ended and the checks passed. It does not say the change is right: read `patch.diff`.

**The repository gate.** A repository can name one command that every worker result must pass, in `.r4/worker.json`:

```json
{"schema_version": 1, "gate": {"command": "ruff check {files}", "timeout_sec": 600}}
```

- `{files}` is replaced by the modified files, shell-quoted.
- The file is read from the task's **base commit**, never from the worktree, so a worker cannot loosen its own gate.
- `.r4/` is excluded locally, so add the file with `git add -f .r4/worker.json`.
- The gate runs after the task's `--validate` command, in the same sandbox as the turn.

**While it runs.** `watch` prints each tool call and exits with the task's exit code. A message from `tell` is read between two model calls, never in the middle of a command. `stop` gives the worker up to 5 minutes to leave the files consistent and hand over. The worker is told its time limit at the start and again when 30 % and 15 % of it are left; in the last 5 %, at least the last 90 seconds, it can only write its answer (from 10 minutes up). Once the turn has ended and its checks run, `tell` and `stop` are refused.

**Good to know.**

- A worker's session is an ordinary session named `worker:<id>`: `r4 session` lists it and the console can open it. Set `R4_COMPANION_DB` to keep worker sessions in a file of their own.
- A worker that changed nothing has its worktree removed at once. A changed worktree stays until you remove it.
- Several workers at the same time are several `r4 worker run` processes. R4 does not coordinate them; coordinated agents are a [team plan](#team-r4-team).
- The command needs no server feature: it works with the hosted service, a self-hosted one, or a plain OpenAI-compatible endpoint.

### Traces (`r4 traces`)

```
r4 traces list [--job ID | --execution ID]
r4 traces show TRACE_ID
r4 traces lineage TRACE_ID      # ancestor chain
r4 traces children TRACE_ID
```

Step-level execution traces for durable jobs — DAG of steps, models,
artifacts, durations. Distinct from `r4 admin trace` (request audit trail).

### Sweep (`r4 sweep`)

```
r4 sweep templates [--template-dir DIR]       # List installed sweep templates
r4 sweep show TEMPLATE [--template-dir DIR]   # Inspect one template
r4 sweep render ... [--template-dir DIR]      # Render parameterized sbatch bundles
r4 sweep preview ... [--template-dir DIR]     # Print the plan; never writes a bundle
```

All four actions accept `--template-dir DIR` to read project-local YAML sweep
templates (`.yaml` or `.yml`) from an existing directory. The built-in pack is
retained alongside the project templates, with a same-named project template
taking precedence. The option is explicit: omitting it uses the installed
built-in template pack, and no user-level template directory is searched
implicitly. For example, a project can keep `project-only.yaml` in
`./sweep-templates` and render it without changing the R4 installation:

```
r4 sweep render project-only \
  --template-dir ./sweep-templates \
  --param model=m1,m2 \
  --out ./sweep-bundle
```

An explicit directory must already exist and be a directory; invalid paths are
reported as CLI errors before template loading or bundle writing.

`preview` accepts the same template, `--param` grid, `--combos`, `--max-jobs`,
`--sample`, `--seed`, and `--job-name-prefix` options as `render`, but does not
require `--out`. An optional `--out` is accepted for render-compatible callers
and is ignored. Preview expands and renders entirely in memory: no directories
or files are created, no jobs are submitted, and no cluster is contacted. Human
output includes every job's parameters, script, and digest. With `--json`, the
`jobs` array contains `name`, `params`, `script`, and `digest` for each job;
the digest is the SHA-256 of the UTF-8 script content.

### Course (`r4 course`)

```
r4 course create ...      # Scaffold a university course kit on the platform
```

### Completion (`r4 completion`)

```
r4 completion bash            # Print bash completion script
r4 completion zsh             # Print zsh completion script
r4 completion install         # Install into shell RC file
r4 completion uninstall       # Remove from shell RC file
```

### Usage (`r4 usage`)

```
r4 usage                    # token usage summary, grouped by model
r4 usage -g day             # …grouped by day (model | day | user | user_model | project | model_day)
r4 usage --records          # raw records (--limit, default 100)
r4 usage --billing          # per-user billing aggregation (admin)
r4 usage --json             # JSON for scripting
```

Filters: `--since/--until` (dates), `--user` (admin), `--project`,
`--model`. Paths ride the client's mode prefix (`/gw/usage/*` behind the
edge, `/umrs/usage/*` direct); there is no `--cost` (that endpoint is not
implemented; `billing/` is frozen).

### HPC sites (`r4 hpc`)

Several HPC sites from one profile (multi-HPC plan S2/S3, 2026-10-24); see
[Chapter 11](11-sources.md#several-hpc-sites-in-one-session-2026-10-24).

```
r4 hpc sites [--json] [--refresh]   # every site: health, access mode, own account, capabilities
r4 hpc jobs [--json] [--status S] [--limit N]   # my jobs at every site, each once (<id>@<site>)
r4 hpc cancel <id>[@<site>]         # through the gateway of the site that runs the job
r4 hpc retry <id>[@<site>]
r4 hpc capabilities [site] [--json] [--refresh] [--partition NAME] [--modules TEXT]   # what a site measured about itself
r4 hpc checkup [site]               # a site admin measures the site again (at a terminal)
r4 hpc drift [site] [--json]        # a site admin reads where the declared profile and the record disagree
r4 hpc build <workflow>[@version] --site S --partition P --system cmake|make [options]   # sign and start one build of a workflow version's source (at a terminal)
```

A site is a registered platform source or the profile's own gateway. Site
details come from `GET /gw/sites/me` (verified identity; a gateway without
the route shows `unknown`).

**My own account at a site** (2026-11-08; [Chapter 31](31-own-hpc-accounts.md)). These need a
site that offers `user_account` in `hpc_access.modes_allowed`; elsewhere
the site refuses with `hpcaccess.mode_undeclared`. See
[Chapter 31](31-own-hpc-accounts.md).

```
r4 hpc add <site> [--ssh HOST] [--key-type sk|ed25519]   # signing key, transport key, gate install over my own ssh, then verify
r4 hpc add <site> --manual --home <dir>   # print the three gate files and the authorized_keys line instead
r4 hpc verify <site> --login <login>      # the site reaches my gate (probe, then hello) and stores my allocations
r4 hpc status [site] [--json]             # my account and links; warns when the site's gate sha differs from this r4's
r4 hpc link --project <id> --account <allocation> [--site <site>]
r4 hpc unlink --project <id> [--site <site>]
r4 hpc revoke <site> [--remove-line --ssh HOST]   # the site destroys my transport key; optionally remove the line
r4 hpc rotate <site> [--ssh HOST] [--manual --home <dir>]   # new transport key; the line is replaced, then verify
r4 hpc profile <site>                     # (wave B2) show, diff and reinstall the site profile only, then verify
r4 hpc status <site> --witness            # (wave B2) check the gate's log chain over my own ssh; flag intents r4 did not sign
r4 hpc status <site> --witness --ack ID   # (wave B2) clear an unsigned intent I checked; it is flagged on every witness until then
r4 hpc status <site> --live               # (wave B2) ask the site for a live hello of my gate: version, site profile, log head
```

*(2026-12-03: B2 and C/D are merged and deployed; gate-v3 setup and the first non-maintainer grant/cancel/usage-witness receipts are separate acceptance steps.)* `add` re-run upgrades
the gate to version 2: it replaces the gate and `gate.json`, writes the
site profile `~/.umrs/gate/site.json` (0600, shown with a diff first, its
hash recorded in `~/.config/r4/hpc/sites/<site>.json`), and keeps
`allowed_signers`, `state/` and `log/`. Signed runs:
`r4 workflow trigger NAME --site SITE` (Workflows, above).

- **Signing key.** `add` creates a dedicated key under
  `~/.config/r4/hpc/signing/` (directory 0700): `ed25519-sk` with
  `verify-required` (a FIDO2 key with a PIN; OpenSSH 8.2 or newer), or with
  `--key-type ed25519` a passphrase-protected key (OpenSSH 8.1 or newer). A
  key left without a passphrase is refused. Signing runs
  `ssh-keygen -Y sign -f <key>` on the key file, never through an agent.
- **The person's act.** Every account command except `status` refuses in
  the assistant's shell (`R4_COMPANION_SESSION`), and so do the r4 client
  calls behind them (`python -c` gets the same refusal); UMRS refuses a
  request marked as an agent's. `add`, `revoke` and `rotate` also need a
  terminal and ask before they change anything. Through the shell,
  `r4 hpc add|rotate|revoke|sign|grant|grant-cancel|profile|checkup|drift|build|sweep` (quoted or expanded verbs too;
  `checkup` since 2026-12-29, `drift` since 2026-12-30, `build` and `sweep` since 2026-12-31 (`sweep show` and `sweep list` ask too), and `r4 hpc` under `xargs`, which takes the verb from its input) and
  any command that touches `R4_COMPANION_SESSION` asks in chat/plan;
  autopilot auto-answers only that local prompt (2026-11-09, amendment 3),
  and no assistant tool wraps or signs these commands. These
  guards catch mistakes and ordinary misuse; they are not a sandbox, which
  is why the gate trusts only your signature. *(2026-11-08 review: this
  item said agent tools cannot run them at all.)*
- **Which signing key.** `add` records the key kind it installed for the
  site (`~/.config/r4/hpc/sites/<site>.json`); `verify` and `rotate` use
  it. With both an `sk` and an `ed25519` key and no record, they ask for
  `--key-type`.
- **Rotate asks first.** `rotate` asks before UMRS makes the new key. If
  the line cannot be replaced over SSH afterwards, it prints the exact
  swap to make by hand.
- **What r4 checks.** The server's transport key must be exactly
  `ssh-ed25519 <key> umrs-transport-<site>-<key_id>` (one line, no options,
  a 32-byte key). The `authorized_keys` and `allowed_signers` lines are
  built locally from checked parts. The gate's sha256 must equal the gate
  this r4 ships, else `add` stops with a version-skew message.
- **Install.** `add` runs fixed scripts over `ssh <HOST>` (default: the
  site name). Everything variable travels on stdin, never on the command
  line. It writes `~/.umrs/gate/` (0700) with `umrs_gate.py`, `gate.json`
  and `allowed_signers` (0600), and appends the line to
  `~/.ssh/authorized_keys` (0600) only if it is absent.
- **Revoke in B1.** The site has no route yet that forwards a signed
  control to the gate. `revoke` therefore asks the site to destroy its key,
  then prints the comment of the line to delete. With `--remove-line` it
  removes that line over your own ssh session instead.

**Standing permissions (grants) and usage** (waves C and D; merged and deployed on all fronts;
[Chapter 31](31-own-hpc-accounts.md)). A grant
lets UMRS start runs of the workflow versions you list, at one site, under
your own login, within limits you set, until it expires or you cancel it.
Your gate checks every run against it. All four fronts declare
`user_account` since 2026-12-04 (bdrt, rccs and ai4s read back live). Unlinked
projects keep the service-account default on rccs/bdrt/octopus; AI4S permits
unlinked work only in the separately reviewed named `demo-commons` project. Every
other AI4S project needs an active personal account and allocation link,
including admins, with no service-account fallback; active personal links always
win. The first non-maintainer grant-backed run, direct-verified cancel and usage witness
remain pending, and there is no signed production release.

```
r4 hpc grant --site S --project P --workflow NAME[@VERSION] [--workflow ...]
             --max-jobs N --max-gpu-hours H --days D
             [--max-core-hours C] [--max-concurrent K]
             [--inputs listed|chained|any] [--listed-input FILE ...] [--yes]
r4 hpc grants [--site S] [--json]          # my grants: status, limits against live usage, warnings
r4 hpc grant-cancel ID [--site S] [--direct] [--ssh HOST]   # sign, verify, optionally deliver directly over my own ssh
r4 hpc usage [--site S] [--since DATE] [--json] [--witness] [--ssh HOST]   # my usage, totals, optional gate-log evidence
r4 hpc usage --project P [--site S] [--since DATE] [--json] [--witness] [--ssh HOST]   # project usage/budget; witness needs S
r4 hpc status S --witness --clear-fork     # after investigating a fork, accept the log as the new baseline
```

- **Defaults.** `--max-core-hours 0` means no core-hour limit (the summary
  says so); `--max-concurrent` defaults to 4, and never more than
  `--max-jobs`; `--inputs chained`; `--days` is 1 to 30.
- **Site versus SSH destination.** `--site S` selects the site's gateway and
  its recorded signer. `r4 hpc add S --ssh HOST` records the physical gate's
  destination and venue. A later `add` cannot redirect that signer to another
  physical gate, and another site record cannot claim the same venue: use a
  genuinely separate site/venue or keep the existing record for cancel/revoke.
  These are refusals, never a new signing route. For cancellation or evidence,
  `--ssh HOST` defaults to the site name and is only the destination for my own
  gate verification or direct delivery.
- **What r4 checks before you sign.** For each workflow, r4 reads the export
  of the exact version and recomputes the code manifest, the step graph and
  configs, and the parameter schema itself, and refuses with a diff when
  the site's proposal differs. Every image must be one a step declares, or
  the platform image. r4 refuses, naming the parameter, a parameter that
  could carry code: a type other than `string`, `integer`, `number` or
  `boolean`; a keyword such as `format`, `pattern`, `items` or `$ref`; or a
  name such as `script`, `cmd`, `path`, `url`, `prompt` or `api_base`. A
  text parameter without a declared length gets 1024 characters; a decimal
  bound is narrowed to a whole number; both are shown.
- **Separate image roles.** Step images are in `images`; the helper/posture
  images are separately pinned in `trusted_images`, and each helper must also
  be in `images`. The gate never substitutes a step image for that helper.
  A legacy one-image grant remains readable/cancellable; an older multi-image
  grant without `trusted_images` must be revoked and reissued.
- **The data rule.** `listed`: only the files you hashed with
  `--listed-input`. `chained` (the default): those files, if any, and
  outputs of runs under this permission, which UMRS picks. `any`: the
  summary says "Under a standing permission you give, UMRS chooses the data
  your approved workflows run on."
- **What UMRS still decides.** The summary lists it: whether and when to
  start runs (up to your limits), the parameter values within the bounds
  shown, the data per the rule above, each step's partition, CPUs, memory,
  GPUs and walltime within the installed site profile, and which listed
  account and project a run uses. UMRS also sees every output. It cannot run
  other code or images, change the pinned steps, call a model endpoint,
  exceed your limits, or run anything after expiry, a cancel or a
  re-enrolment. A run still going at expiry stops there.
- **The person's act.** `grant` and `grant-cancel` refuse in the assistant's
  shell and without a terminal, and are always asked in the permission
  ladder. The times are set after you confirm, just before signing. r4 keeps
  a record of each grant it signed in `~/.config/r4/hpc/grants/<id>.json`.
  `grants` and `usage` are read only and run anywhere.
- **Cancelling with evidence.** `grant-cancel` signs a five-minute cancel
  and first tries the site's relay. That relay counts only when the cancel it
  claims is found at the same head of the gate log read over your own SSH.
  Otherwise `--direct` sends a fresh signed control straight to your gate
  (with `--ssh HOST` when its destination differs) and checks its receipt.
  Without either proof, the command exits 1 and names the pending/unconfirmed
  UMRS mirror; retry, or use `--direct`. Running jobs are not stopped:
  cancel them with `r4 hpc cancel`.
- **Re-enrolment.** `add` for an account the site reports as absent or
  revoked also writes `~/.umrs/gate/state/grants/epoch` over your own ssh;
  your gate then refuses every grant signed before it. An upgrade of an
  active account writes none.
- **The witness.** `status S --witness` also lists grant submits and
  cancels since the last check, flags a grant this r4 did not sign (until
  `--ack ID`), counts each grant's submits over the whole log and flags
  `OVER CAP` above the jobs you signed, and checks that the site's view of
  the log head lies on the log r4 read. A rewritten log or a split view is
  a fork: it prints `✗ FORK` lines, exits 1, and r4 then signs no run, grant
  or `rotate` for that site until you investigate and run
  `--clear-fork`. `grant-cancel` and `revoke` still work. `status S --live`
  reports a fork when the live head is behind the one r4 witnessed.
  Independently, `usage --witness [--ssh HOST]` verifies that the returned
  usage rows join to logged submits and that recorded GPU/core charges are not
  below the gate's evidence. Missing rows, a broken chain or under-reporting
  is an error. With `--project`, it requires an explicit `--site`.
- **Usage.** Rows come from the site's usage ledger; a row marked
  `(estimate)` is not settled yet. A project budget is in GPU-hours over the
  project's lifetime, summed over every site. On a personal usage endpoint,
  `limit` caps only returned rows, not totals: totals still cover every
  matching current row. If required pricing is absent or malformed, submit
  stops with `hpcaccess.ledger_unavailable` rather than using a cheaper
  estimate. An `hpc_script` estimate is parsed from its `sbatch_args`; r4 and
  UMRS do not read the script's body to derive resource requests.

#### Site capabilities (2026-12-29)

What a site measured about itself: its partitions and their limits,
one compute node of each surveyed partition, modules, compilers and tools, and
file systems. The names below are invented. (Corrected 2026-12-30: how
`GPUS` is counted, what the lower-bound count covers, a partition that is
not in the listing, and the text of an entry measured before a failed
attempt.)

```
r4 hpc capabilities                       # every site
r4 hpc capabilities examplehpc --partition gpu-a   # one partition in full, with its node's facts
r4 hpc capabilities examplehpc --modules gcc       # module names that contain "gcc" (at most 50)
r4 hpc capabilities --json [--refresh]    # {"sites": {name: record}, "errors": {name: text}}
r4 hpc checkup examplehpc                 # a site admin starts a new measurement
```

```
examplehpc: measured 2026-12-29 (collector login-survey/1)
  flags:        single_node
  not offered:  arrays
  not stated:   multi_node, mpi, cancel_verification, queue_estimate, accounting_receipt
  scheduler:    slurm 24.05.1
  PARTITION  STATE  MAX-TIME    NODES  CPUS  MEM-GB  GPUS  COMPUTE-NODE
  gpu-a      up     2-00:00:00      8    64     512     4  measured 2026-12-29: 2 sockets, 32 cores, 502 GB, GPU Example-GPU-X100 (seen by the survey job)
  cpu        up     infinite       40   128     256     0  not measured (queue), tried 2026-12-29
  debug      down   30:00           1     8      32     0  not surveyed
  modules:      412 names (lmod) (list with --modules TEXT)
  tools:        gcc 13.2.0 (compiler)
  filesystems:  home nfs 40 GB free of 100 GB
  Measured facts say what the cluster has, as the surveying account sees it. They grant nothing: the site's policy and UMRS decide what a job may ask.
```

- **Facts grant nothing.** The record says what the cluster has, as the
  account that ran the survey sees it. What a job may ask is decided by the
  site's policy and by UMRS. r4 refuses nothing, chooses nothing and fills in
  no value from a record.
- **Record status.** The first line of each site names it:

  | Status | Meaning |
  |---|---|
  | `measured` | the site serves a record, with the date it was measured |
  | `STALE, measured <date>` | the site marks its record as old; the facts are shown with that mark |
  | no capability record | none was measured, or the site's store did not answer; nothing is known about the site, and this says nothing about what it has |
  | does not serve a capability record | an older server without the route; nothing was measured |
  | could not be read | the request failed or the answer was not a record; nothing is known from it |

  The command exits 1 only when every site's record could not be read.
- **Flags.** `flags` lists what the site states it supports for
  service-account step runs, `not offered` what it states it does not, and
  `not stated` the flags it says nothing about. A flag that is not stated is
  unknown, not refused.
- **Columns.** `NODES`, `CPUS`, `MEM-GB` and `GPUS` come from the scheduler's
  listing on the login node. `NODES` is the number of nodes over all of the
  partition's node groups; `CPUS`, `MEM-GB` and `GPUS` are the largest per
  node over those groups. `GPUS` is read from a group's `gres`: the counts
  of its typed GPU entries are added (`gpu:x100:4` and `gpu:x200:2` are 6
  per node); an entry without a type beside them (`gpu:6`) names the same
  GPUs, so the larger of the two is taken, not their sum. `?` means unknown,
  never zero. `0` under `GPUS` means a complete listing names no GPU. `<1`
  under `MEM-GB` is a memory above zero and under 1 GB. A partition of which
  the listing holds no node group (it has a compute-node entry only) prints
  `?` for its state and every count; `--json` gives such a row
  `"listed": false` and `null` for those values.
- **Lower bounds.** When the site could not read some rows of its login
  survey, a line under the table header says `(lower bounds: N rows of the
  login survey unreadable at the site)`. `N` is the site's one count for the
  whole login survey (module lines, tool rows and file-system rows as well
  as partition rows), so the unread rows may or may not be partition rows;
  r4 treats the table with caution all the same. The line reads `(lower
  bounds: some rows could not be read)` when the site gave no number (r4
  dropped a row of the listing at its own check, or the record lacks a list
  it should hold). The counts are then lower bounds, an unknown GPU count
  prints `?`, and a partition or GPU missing from the table proves nothing. `--partition NAME` then prints `?` in place of
  `none listed` for a `gres` or `features` line that names nothing.
- **A partition that is not in the record.** `--partition NAME` for a name
  the record does not list says so, and that this proves nothing about the
  site: the survey sees what its account sees.
- **`COMPUTE-NODE`.** What one node of the partition answered to a short
  survey job:

  | Text | Meaning |
  |---|---|
  | `measured <date>: …` | sockets, cores, memory and the GPU model the job saw. There is no GPU count here: the job asks for at most one GPU, so its allocation is not the node. Other node groups of the partition can differ. `; last attempt <date> (<reason>)` after it means that a later survey job gave no facts (for example `queue`: it did not start in time) and the site kept the earlier ones: the facts shown are those of `<date>` after `measured`, not of the last attempt. This is what a site prints after a check-up whose job failed on a partition measured before |
  | `pending` | the survey job has not answered yet; `pending (facts from <date>)` is what a pending entry prints when the facts of an earlier check-up are still held |
  | `not measured (<reason>), tried <date>` | the job did not give facts and the entry holds none it can show as measured. This says nothing about the nodes. `; facts from <date>` after it is printed for an entry of this shape that still holds the facts of an earlier check-up: `--partition NAME` prints them under that date, and they are not this attempt's |
  | `not surveyed` | the site runs no survey job on this partition. This says nothing about its nodes either |
  | `?` | r4 could not read some compute-node entries of the record (a line under the table says how many), so a partition without an entry may have a survey after all |

- **A part that was not measured.** When the login survey could not read a
  part (the scheduler, the modules, the tools, the file systems), that line
  prints `not measured` instead of an empty value. `--partition NAME` does the
  same for each part of a node (`cpu`, `memory`, `gpus`, `interconnect`,
  `scratch`). A single value of a node that is unknown prints `?`, `memory
  unknown`, `rate unknown`, `size unknown`, `free space unknown` or
  `unknown`, never `0`: a node's count or size of zero is unknown, and so is
  a scratch free space of zero in facts of which r4 or the site dropped a
  value. A known size is not rounded down to zero either: a size under 1 GB
  prints in MB (`<1 MB` below that), on the file systems line too. One case
  remains (2026-12-29): the scratch free space of a node whose facts are
  complete except that this one number is missing prints `0 GB free`, as a
  full scratch does. Under the same node and its date, `--partition NAME`
  prints one line on build isolation (2026-12-30): `an isolated build
  namespace could be made on the surveyed node (bubblewrap and unshare)`
  (or one of the two tools) when the survey job made a namespace that hides
  the home directory, `an isolated build namespace could not be made on the
  surveyed node: no build job there` when it tried both tools and neither
  made one, and `build isolation: not measured` when the record does not
  say, which is neither yes nor no; the line states what one node answered
  and allows nothing. `none in this record` on the modules, tools or file
  systems line means the record holds no entry there; it does not say that
  the site has none.
- **Modules.** The view prints the number of module names only; `--modules
  TEXT` lists up to 50 names that contain `TEXT`. When the site cut its list,
  the line says how many names are not shown: a name missing from a cut list
  proves nothing.
- **What r4 prints.** Every value is checked against a fixed form before it is
  printed (a name's characters, a whole number, a date, a known word); a
  value that does not fit is dropped and counted, and the view says how many.
  `--json` returns the same checked values with notes on how to read them
  (at most 32 partition rows; `--partition NAME` gives one row in full).
  Every partition row has `"listed"`: `false` for a partition that has no
  node group in the scheduler's listing as the survey account sees it, whose state and
  counts are then `null` (unknown), never `false` or `0`.
  `"truncated": true` means that lists, or a row's `facts`, were cut to keep
  the answer short: what is missing from such an answer is not missing at
  the site. Whole numbers can be as large as 2^63-1 (byte counts); a reader
  that keeps numbers as doubles rounds those above 2^53.
  `--json --raw` adds the answer exactly as the site served it under `raw`;
  it is for a person's terminal and is refused in the assistant's shell.
- **Cache.** Each `r4 hpc capabilities` command reads the record from the
  site. Inside one running r4 process (a session) a record is kept in memory
  for some minutes and `--refresh` reads it again. Nothing is written to disk.

**`r4 hpc checkup [site]`** asks the site to measure itself again. It is a
site admin's own act: it needs a terminal, asks for confirmation (there is
no `--yes`), and refuses in the assistant's shell. The site runs a read-only
survey on its login node during the request (up to about three minutes) and
then one two-minute job per partition of its step lane, under the site's
service account. The command prints the new record; the compute-node entries
read `pending` until those jobs end, so read
`r4 hpc capabilities <site> --refresh` a few minutes later. A new record
replaces the earlier one only when the survey could read the partitions.

| Refusal | Meaning |
|---|---|
| only an admin of the site starts a check-up | your account is not an admin there; ask the site's operator |
| the site took this for an assistant's or a work level's request | run it in your own terminal, outside a work level |
| a check-up is running or began less than ten minutes ago | read its progress with `r4 hpc capabilities <site> --refresh` |
| the site has no connected-HPC step lane | there is nothing to survey |
| the cluster's survey failed or could not read the partitions | the earlier record is kept; the cause is in the site's server log |
| the site's database does not answer | nothing was measured |
| the site's server has no check-up route | an older server |
| no answer within 200 s | the check-up may still be running at the site; read the record in a few minutes and do not start another |

**A plan beside the record (2026-12-30).** After UMRS answers `r4 job plan`,
r4 compares the answer with the site's measured record and prints one
warning line on stderr for each value that disagrees, then one line that
says how to read them. The names below are invented:

```
! site record (measured, measured 2026-12-29): partition cpu lists no GPU in the scheduler's listing (2026-12-29).
! These are warnings from the site's measured record, not refusals: the plan above stands and the site's policy decides. A value the record does not hold was not checked.
```

A warning is not a refusal. r4 changes no value, and the plan, the plan
file, standard output and the exit code are the same with or without a
warning; the site's policy decides whether the job may run. Three things are
compared: the partition (it is not in the measured listing, or it was down
when measured), the CPUs of one attempt (counted over all its nodes) against
all the CPUs the partition can hold (its largest node times its nodes), and
a GPU asked of a partition whose complete listing names none. The planned
time is not compared: the plan states the time of every array task together,
not that of one job. A value the record does not hold is not checked (no
record, a partition without a listed node group, a listing with lower
bounds, partitions the survey could not read), so a plan without a warning
is not confirmed by the record. The
assistant's `job_plan` and `workflow_plan` tools carry the same warnings
under `site_check`; for a workflow they say when a step asks for more than
one node, or for MPI, and the site states that it does not offer that. When the
site refuses a plan, that is the site's policy: a measured value is not the
allowed limit.

**In the console (2026-12-30).** `/hpc` prints the same view as
`r4 hpc capabilities` (`/hpc capabilities [site]` with `--partition`,
`--modules` and `--refresh`), and `/hpc sites` prints `r4 hpc sites`. It
starts no check-up: `/hpc checkup` only names the terminal command.

**Drift report (2026-12-30).** `r4 hpc drift [site] [--json]` shows a site
admin where the site's declared profile (its `site.yaml`) and its measured
record disagree. The site compares, because the declaration exists only
there; r4 re-checks every value it is served and writes each sentence
itself. The names below are invented:

```
r4 hpc drift examplehpc            # the report for a person
r4 hpc drift examplehpc --json     # the same values, re-checked by r4
```

```
examplehpc: declared profile against the record measured 2026-12-29
  partition gpu-a (step, profile):
    - the declared GPU count for a job on partition gpu-a is 8; the largest count a node there lists is 4 (2026-12-29).
    compared and agreed: time_above_max, nodes_above_partition
    not compared (no compute node of the partition was surveyed): arch_differs, gpu_vendor_differs
  This report changes nothing: the declared profile stays the site's policy, and a measured value is not the allowed limit.
```

- **It changes nothing.** The report is computed when it is read. Nothing is
  stored, no job is started, and no limit moves: the declared profile stays
  the site's policy, and a measured value is not the allowed limit. Every
  report ends with that sentence.
- **Who reads it.** A person who is an admin of the site, never an assistant.
  The command refuses in the assistant's shell, the r4 client refuses before
  any request where an assistant acts, the request is marked so that the
  site refuses it too, and through the shell `r4 hpc drift` asks first.
  There is no assistant tool and no `/hpc drift` in the console. Unlike
  `checkup` it asks no question and needs no terminal.
- **Eight kinds.** `partition_not_listed` (a declared partition is not in
  the scheduler's listing), `time_above_max` (the step lane's time limit
  against the partition's maximum time), `gpu_not_listed` (the step lane
  asks a GPU where the listing names none), `gpus_above_node` (the declared
  GPU count against the largest count a node lists), `gpu_type_not_listed`
  (the GPU type of the profile's gres), `nodes_above_partition` (the nodes a
  step may span against the partition's nodes), `arch_differs` and
  `gpu_vendor_differs` (the effective profile against the one compute node
  the survey job saw). Not compared: CPUs and memory per node (the listing
  gives a minimum there), GPU memory, and the gate's own override block.
- **Three answers per kind.** For each declared partition a kind is a
  finding, `compared and agreed`, or `not compared` with the reason (no
  record, a listing that was not read in full, a partition that is not
  listed, no value to compare, no profile entry, no surveyed node, a survey
  that is pending or did not measure the node, a part the survey could not
  read, a record without a compute-node part, or a declaration that asks
  nothing to compare). A kind that is not compared is never shown as agreed.
- **Never "no drift".** A site that declares no partition prints
  `nothing declared to compare`. When the site could not read its own
  declaration the report says so and compares nothing. A line about the
  site's execution flags or its step-lane partitions is printed only when
  they changed since the record was measured; nothing is printed when they
  did not.
- **What r4 could not read.** A value that does not fit r4's own check (a
  name outside the partition charset, a number that is not a whole number,
  a word outside the closed sets) is dropped, and the report says how many:
  `3 entries could not be read`. A dropped entry is not a finding and not an
  agreement. The site counts the partition names it could not serve, and
  those past its limit of 64, in the same way.
- **`--json`** prints one object of the re-checked values: `status`,
  `measured_at`, `digest`, `declaration`, `complete_listing`, `partitions`
  (each with `lanes`, `findings`, `agreed`, `unknown` and `dropped`), the
  counts and `nothing_declared`. `flags_changed` and `targets_changed` are
  present only when true. The answer as the site served it is never printed.

| Refusal | Meaning |
|---|---|
| the drift report is for a site admin | your account is not an admin there; ask the site's operator |
| the site took this for an assistant's or a work level's request | run it in your own terminal, outside a work level |
| the site's database does not answer | nothing was compared |
| the site's server has no drift report | an older server |

**Signed build (2026-12-31; gate version 6).** `r4 hpc build` compiles the
source tree of a registered workflow version on a compute node, under your
own HPC account. You sign one build message; your gate checks the signature
and writes the job script from its own template. The names below are
invented:

```
r4 hpc build wf@1.0 --site examplehpc --partition cpu --system cmake \
    --module gcc/13.2.0 --module openmpi/4.1.6 --cc mpicc \
    --cflag=-O2 --define DEMO_FAST=ON --target demo --cpus 8 --time 1800
```

| Option | Meaning |
|---|---|
| `<workflow>[@version]` | the registered version whose source is built (without a version: the default one) |
| `--site S`, `--partition P` | the site, and one of its build partitions |
| `--system cmake\|make` | the build system |
| `--project P` | the project (default: the active project) |
| `--source-dir DIR` | the directory of the tree to build (default: `.`) |
| `--module NAME/VERSION` | a module to load; repeat it, the order is kept |
| `--cc`, `--cxx`, `--fc NAME` | the compiler or MPI wrapper for C, C++ and Fortran |
| `--cflag=F`, `--cxxflag=F`, `--fflag=F`, `--ldflag=F` | one flag each; repeat them. A flag begins with `-`, so write it with `=` |
| `--define NAME=VALUE` | a definition for the build system; repeat it |
| `--target T` | a build target; repeat it |
| `--no-install` | do not run the install step |
| `--cpus N`, `--mem M`, `--time SECONDS` | resources; what you leave out the site proposes |

- **Before you can build.** The site must offer builds on that partition,
  and its check-up must have measured that a compute node there can make
  the build's namespace. (A site that cannot survey its compute nodes plans
  on its declared profile; the job checks again when it starts and stops
  before any of your commands if it cannot make the namespace.) Your gate must be version 6: run `r4 hpc add`
  again after the site moved to it, then `r4 hpc profile`. Each module and
  compiler must be in the site's measured record
  (`r4 hpc capabilities <site> --modules TEXT`). The site refuses by name
  what it cannot run, and nothing is planned then.
- **What r4 checks before it asks you.** r4 asks the site for a plan and
  for the build message of that plan. It downloads the version's source
  itself and hashes every file. It compares every field of the message
  with what you typed, with what it recorded at `r4 hpc add` and
  `r4 hpc profile`, and with the file list it hashed. Any difference
  refuses, and nothing is signed. The refusal names the field only
  (`build.flags: the proposed build is not what you asked for or what r4
  computed itself`); it never repeats a value the site sent.
- **What r4 cannot recompute.** The source digest is the site's digest of
  the registered version; r4 pins the tree by the file list it hashed
  itself. Who registered the version and when, and the date of the site's
  record, are not signed: the card says so beside them.
- **The card.** r4 prints the site, your login and account, the project,
  the workflow and version, the source digest and the number of files, who
  registered the version, the build id, every build file of the tree
  (`CMakeLists.txt`, `*.cmake`, `Makefile*`, `*.mk`, `configure*`) with its
  size and digest, the build system, modules, compilers, flags, definitions
  and targets, the partition, CPUs, memory and time, the plan digest, the
  record and the expiry. Every string on the card fits one of r4's own
  patterns first. Then this paragraph, always the same:

  > UMRS stores nothing that can act as you without your signature. Signing approves this one build as shown: the source tree is pinned by digest, and the modules, compilers, flags and steps are exactly those listed. The build files listed above are programs. r4 checked that they are the registered version, not who wrote them or what they do. They run under your account on a compute node, inside a namespace where your home directory (your gate and your keys) is absent, the source is read-only and there is no network. If the node cannot make that namespace, nothing of the build runs. Staged files have no executable bits and no links. The log and the built files go to the project's storage, where project members and UMRS operators can read them. The same team publishes r4 and the gate.

- **Your act only.** r4 asks `Sign this build with your signing key?` and
  there is no `--yes`. The command refuses in the assistant's shell and
  without a terminal, the r4 client refuses the commit where an assistant
  acts, the site refuses a marked request, and through the shell
  `r4 hpc build` asks first. A build is never started under a grant. There
  is no assistant tool for it.
- **The witness.** r4 keeps the id of every build it signed.
  `r4 hpc status <site> --witness` lists the builds in your gate's log and
  flags one this r4 did not sign (`✗ build … was not signed by this r4`),
  until you clear it with `--ack`.
- **The receipt.** `r4 job receipt <job>` prints a `Build` block under
  three headings, so one kind of statement is never read as another:
  `You signed` (the build message), `Recorded by UMRS` (the job, the
  outputs UMRS hashed over the bytes it received, the site's record, and
  what your gate answered, marked as not checked by UMRS), and
  `Reported by the job (not checked)` (the tool versions, the modules
  loaded and the CPU, as the job itself reported them). About the outputs
  it says: "A file listed here came out of the job; UMRS did not check
  that it was built from the source above." r4 builds every value again
  against its own patterns; a value that does not fit is left out or shown
  as `unknown`, and the block ends with their count. `--json` prints the
  same re-checked values.

**Toolchain sweep (2026-12-31).** `r4 hpc sweep` builds one registered
workflow version 2 to 16 times, each time with another toolchain, so that
you can compare them. Every build of a sweep is an ordinary signed build:
your gate sees 2 to 16 build messages and knows nothing of a sweep. r4
shows one card for all of them and asks once. The names below are invented:

```
r4 hpc sweep <workflow>[@version] --site S --partition P --system cmake|make [build options] --variant 'LABEL:key=value;key=value' ...
r4 hpc sweep show <workflow> <sweep_id> [--json]
r4 hpc sweep list <workflow>
```

```
r4 hpc sweep wf@1.0 --site examplehpc --partition cpu --system cmake \
    --module gcc/13.2.0 --module openmpi/4.1.6 --cc mpicc \
    --cflag=-O2 --define DEMO_FAST=ON --target demo --cpus 8 --time 1800 \
    --variant gcc-o2 \
    --variant 'o3-native:cc=gcc;cflags=-O3 -march=native;define=DEMO_FAST=ON;define=DEMO_OPTS=a=1,b=2'
```

- **The base build and its variants.** The options before `--variant` are
  those of `r4 hpc build` and describe the base build. Each `--variant` is
  the base build with some toolchain keys replaced. Give 2 to 16.
- **How a variant is written.** `LABEL`, or `LABEL:key=value;key=value`.
  The label is your own name for the variant: 1 to 32 letters, digits,
  `.`, `_`, `+` or `-`, starting with a letter or a digit, and no two
  variants share one. After the first `:` come `key=value` parts separated
  by `;`. A value ends at the next `;` only, so it may hold `=` and `,`.
  Quote the whole variant: `;` and spaces mean something to your shell.

  | Key | Value |
  |---|---|
  | `modules` | the modules to load, in order, separated by commas: `modules=gcc/13.2.0,openmpi/4.1.6` |
  | `cc`, `cxx`, `fc` | the compiler or MPI wrapper for C, C++ and Fortran |
  | `cflags`, `cxxflags`, `fflags`, `ldflags` | the flags of one kind, separated by spaces: `cflags=-O3 -march=native` |
  | `define` | one definition, `define=NAME=VALUE`; write the key again for another |

  A key replaces the base build's value for that key whole: `cflags=-O3`
  drops the base's C flags and keeps its link flags, and one `define=`
  drops all the base's definitions. A key the variant does not name is the
  base's. `LABEL` alone is the base build as it is. The source directory,
  the build system, the targets, the install step and the resources are
  the same in every build.
- **What r4 refuses before it asks the site.** A variant it cannot read,
  by its position, counted from 0 as the site counts them, and never by
  repeating your text: `--variant 1: an unknown key; the keys are modules,
  cc, cxx, fc, cflags, cxxflags, fflags, ldflags, define`. Also fewer than 2
  or more than 16 variants, a label given twice, and two variants that are
  the same build.
- **What r4 checks before it asks you.** r4 asks the site for one plan of
  the whole sweep and for the build message of each variant. It checks
  every one of them exactly as `r4 hpc build` checks its one message,
  against the build r4 made itself from the base and your variant. It also
  checks what belongs to the sweep: the planned builds are your variants in
  your order, everything but the toolchain is the same in every build, and
  the sweep's id and bound are what r4 computes from the builds. Any
  difference refuses the whole sweep, and nothing is signed. The refusal
  names the field and the variant only: `build.flags: the proposed build is
  not what you asked for or what r4 computed itself (variant 1, o3-native)`.
  The site refuses in the same way what it cannot run, and names the
  variant by its position.
- **The card.** One card for the whole sweep. First, once, what is the
  same in every build: the site, your login and account, the project, the
  workflow and version, the source digest and the number of files, the
  build files with size and digest, the build system, the targets, the
  resources, the record and the expiry. Then one block for each variant
  with only the lines that differ: the build id, the modules, compilers,
  flags or definitions, and the plan digest. Then the bound in plain
  numbers, the paragraph of the single build's card, and what your answer
  signs:

  > Bound: 2 builds × 8 cpus × 1800 seconds each = 28800 CPU-seconds in total. Each build is charged to your allocation.
  >
  > Confirming signs 2 build messages, one for each variant above.

  The bound is the most the sweep can use; a build that ends sooner is
  charged less. The date of the site's record is not part of a sweep's
  plan yet, so the card shows it as `unknown`.
- **Your act only.** r4 asks once, `Sign these 2 builds with your signing
  key?`, and there is no `--yes`. It then signs each build message with
  your key (a security key asks for a touch each time). If a signature
  fails, r4 sends nothing and says how many it had signed. Starting a
  sweep refuses in the assistant's shell and without a terminal, the r4
  client refuses the commit where an assistant acts, the site refuses a
  marked request, and there is no assistant tool for it. Each build id is
  kept for the witness as a single build's is.
- **When the site queues only a part.** The site checks every build before
  it queues any. If it still cannot queue one, r4 says
  `✗ not queued: <labels>`, lists the job of each build that has one, and
  exits with 1. The builds that were queued run and are charged.
- **The table.** `r4 hpc sweep show <workflow> <sweep_id>` prints one row
  for each variant under the three headings of the build receipt, so one
  kind of statement is never read as another: `You signed` (modules,
  compilers, flags, definitions), `Recorded by UMRS` (the job, its status,
  the outcome, and the digest and size UMRS took of the artefact it
  received) and `Reported by the job (not checked)` (the compiler versions
  and the seconds of each build stage, as the job itself reported them).
  A variant without a job reads `not queued`; what is not known yet reads
  `unknown`, never 0. The table ends with: "Build seconds are the job's own
  report of how long each build stage took. They are not the speed of the
  built code, and nothing here is ranked." Which variant is best for your
  code is for you to measure and to note in your project. r4 builds every
  value again against its own patterns; `--json` prints the same re-checked
  values. `r4 hpc sweep list <workflow>` lists your sweeps of a workflow,
  newest first. Both take `--site S` (default: your home site).
- **Reading through the assistant.** `show` and `list` only read, and r4
  runs them in the assistant's shell too. The shell fence still asks you
  first for every `r4 hpc sweep` command, because it cannot tell a `show`
  from a sweep of a workflow whose quoted name begins with `show`.

### Sources (`r4 source`)

User-level source management (the admin `source` group was removed — this is
the only entry point).

The model-source lifecycle is available under both spellings below. They
share the same handlers and source store:

| Spelling | Lifecycle commands |
|----------|--------------------|
| Singular | `r4 model source add\|list\|use\|remove` |
| Plural | `r4 model sources add\|list\|use\|remove` |

Use the top-level `r4 source` commands to add or manage **platform** sources;
platform additions are refused through either model-source spelling.

```
r4 source list [--json]           # --json rows: default_model, project, has_api_key (never the key)
r4 source add NAME --url URL [--kind {platform|public}]
              [--api-key KEY]             # plain flag — warns (history/ps leak; prefer stdin/env)
              [--api-key-env VAR]         # read key from environment variable (preferred)
              [--api-key-stdin]           # read key from stdin/prompt (preferred)
              [--allow-insecure-http]     # permit credentialed http:// (off by default)
              [--provider {bedrock|anthropic|openai-compatible}]
              [--aws-region REGION] [--aws-profile PROFILE]
              [--description TEXT]
              [--zmq-host HOST] [--zmq-port PORT] [--zmq-tunnel]
              [--default-model NAME]      # model used for this source when none is named
              [--project ID]              # X-Project-ID sent to this source
              [--replace]                 # drop the old row and its stored credentials
r4 source add-ollama [--use]      # Add a local Ollama source (OpenAI-compatible)
r4 source set NAME [--api-key-stdin | --api-key-env VAR | --api-key KEY]
              [--allow-insecure-http] [--default-model NAME] [--project ID]
                                  # change the named fields; every other field is kept
r4 source remove NAME             # removes the local source and its UMRS profile
                                  # JSON, .token, auth-store row and CURVE session
                                  # file (audit G-2); see remote-unpush rule below
r4 source use [NAME]              # Omit NAME to clear; a public source keeps the platform in use
r4 source push NAME [--allow-paths P,..] [--yes] [--json]   # public, non-loopback sources only
r4 source unpush NAME [--json]
r4 source audit NAME [--limit N] [--json]
```

Credential hygiene (2026-09-09, audit G-1/G-2/G-4): `source add` refuses to
store a credential for a non-localhost `http://` URL unless
`--allow-insecure-http` is passed with intent; source removal no longer
leaves plaintext key material behind on disk.

Per-source isolation (2026-10-15). See
[chapter 11](11-sources.md#each-source-gets-only-its-own-credential-and-identity-2026-10-15).

- A request to a source carries only that source's own credential, project
  and user. If the source has no credential of its own, no `Authorization`
  header is sent. The CLI then prints the
  `printf '%s' "$TOKEN" | r4 source set NAME --api-key-stdin` line that gives
  it one and keeps every other field of the row.
- `r4 login` / `r4 auth login` record which deployment the login was made for
  (`login_gateway_url` in the profile); the login, its project and its user
  never reach another deployment (the active source, `R4_GATEWAY_URL`; one
  legacy exception for logins that record nothing is in chapter 11). An
  explicit `R4_SOURCE` wins over `R4_GATEWAY_URL`.
- A login that names no gateway (no `--gateway-url`, no `gateway_url` claim,
  Enter at the prompt) keeps the deployment the login it replaces recorded.
  A token refresh while another source is active stays with its own
  deployment, and the CLI says how to move it (`--gateway-url URL`). With
  nothing recorded before, it records `R4_GATEWAY_URL` or the active source.
  The built-in `http://localhost:8080` is never recorded unless one of those
  two names it (2026-10-15). After `r4 init --gateway-url URL` that stored no
  credential, the next login that names no gateway goes to `URL`.
- `--source` also moves the ZMQ data plane to that source; `r4 --source NAME`
  with no subcommand opens Console v3 on it.
- `NAME` may not be `site` or `local`. These names are reserved, in any
  letter case, for every writer of `sources.json`.
- `--default-model` is used when a command names no model. `--model`,
  `model@source` and `R4_MODEL` win.
- `--project` is sent as `X-Project-ID`. `R4_PROJECT_ID` wins on the active
  deployment.
- Without `--replace`, adding an existing `NAME` updates the row as before.
  `--replace`, or an update that points `NAME` at another deployment, also
  deletes the credentials stored for the old row. It never touches your
  profile's own login.
- `source push` refuses, before any network call: a platform source; a
  source whose URL is this machine in any spelling (including the IDNA full
  stops `。．｡`); a public row on a registered platform source's deployment;
  a key that is a token naming a gateway.
- `source remove` is local-only for sources that can never be pushed (platform
  and loopback sources): no gateway unpush or ZMQ-session revoke is attempted.
  For a public source that may have been pushed, it also makes a **best-effort**
  remote unpush: a sealed-source tombstone and revocation of referencing venue
  leases. A remote error is reported but does not undo the completed local
  removal.
- Recovery hints read the token from a pipe:
  `printf '%s' "$TOKEN" | r4 auth login --api-key-stdin`.

## Renamed Commands

The following commands have been **removed**. Use the new form:

| Old Form | Current Form |
|----------|--------------|
| `r4 init` | still works (hidden); prefer `r4 auth login` or `r4 login` |
| `r4 config init` | still works; `r4 login` preferred for first-time setup |
| `r4 logout` | `r4 auth logout` |
| `r4 sessions` | `r4 session` |
| `r4 ask search` | `r4 search` |
| `r4 ask agent` | `r4 agent` |
| `r4 ask teamup` | `r4 team` |
| `r4 ask companion` | `r4` (no args) |
| `r4 admin source` (removed) | `r4 source` |
| `r4 trace` | `r4 admin trace` |
| `r4 admin pool` (removed) | `r4 pool` |
| `r4 agent-exec` | `r4 run` |

## Smoke Test Sequence

```bash
r4 config show
r4 auth status
r4 health
r4 doctor --json
r4 model list --limit 10
r4 endpoint list
r4 source list
r4 knowledge graphs
r4 project list
r4 artifact list --limit 5
r4 session list
r4 chat "hello"
```
