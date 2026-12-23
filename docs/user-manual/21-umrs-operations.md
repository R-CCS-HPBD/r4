# 21. UMRS Operations

UMRS (Unified Model Runtime Service) is the data plane and orchestration backend. This chapter covers operator-facing management tasks.

## UMRS Client

The `umrs` CLI provides direct diagnostics and operations. Select a configured
connection with the root-level `--profile` option (or use the configured/server
connection flags before the action). The current CLI has no `--url` option:

```bash
umrs --help
umrs --profile <profile> info
```

### Connectivity

```bash
# Check server readiness
umrs --profile <profile> ping

# Server status
umrs --profile <profile> status all
```

### File Operations

```bash
umrs --profile <profile> data upload <file> <bucket-alias>
umrs --profile <profile> data dir-upload <dir> <bucket-alias>
umrs --profile <profile> data download <bucket-alias> <local-path>
umrs --profile <profile> bucket list
```

### Model Registry

```bash
umrs --profile <profile> model list
umrs --profile <profile> model register <name> <path>
umrs --profile <profile> model download <huggingface-repo-id>
```

### Job Operations

```bash
umrs --profile <profile> job submit <type>
umrs --profile <profile> job status <job-id>
umrs --profile <profile> job list
umrs --profile <profile> job cancel <job-id>
```

### Workflow Operations

```bash
# Upload a directory containing workflow.json and its step scripts
umrs --profile <profile> workflow upload <dir>
umrs --profile <profile> workflow run <name>
umrs --profile <profile> workflow list
```

## Monitoring

### TUI Monitor

Live multi-tab dashboard:

```bash
umrs --profile <profile> monitor
```

Tabs: Jobs | Status | Models | Workflows | Connection

### Server Maintenance

```bash
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" check
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" recompute
umrs --profile <profile> --admin-token "$UMRS_ADMIN_TOKEN" reload
```

## REST API Endpoints

UMRS exposes a FastAPI surface for platform integration:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/umrs/endpoints/provision` | POST | Provision an endpoint in the mini-RiVault model sandbox |
| `/umrs/endpoints/{id}` | GET/DELETE | Inspect/teardown endpoint |
| `/umrs/mcp/servers` | GET/POST | MCP server management |
| `/umrs/mcp/invoke` | POST | Invoke MCP tool (alias of `/call`) |
| `/umrs/mcp/call` | POST | Invoke MCP tool (same handler as `/invoke`) |
| `/umrs/components/{chunkers,embedders,rerankers}` | GET | RAG component registry (the `/umrs/pipelines` CRUD was deleted 2026-10-18) |
| `/umrs/llm/v1/models` | GET | List available LLM models |
| `/umrs/llm/v1/chat/completions` | POST | Chat completion |
| `/umrs/llm/v1/embeddings` | POST | Text embeddings |
| `/umrs/files/upload` | POST | Upload a file |
| `/umrs/files/download/{path}` | GET/HEAD | Download/stream a file |
| `/umrs/files/list` | GET | List files |
| `/umrs/files/{file_id}` | DELETE | Delete a file |
| `/umrs/egress/audit` | GET | Egress audit logs |

## Durable Job System

### Job States

```
queued → running → completed
                 → failed (→ retry → running)
                 → cancelled
                 → lost (crash recovery)
```

### Crash Recovery

On UMRS restart:
1. All in-flight attempts are marked `LOST`
2. Parent jobs are requeued (if retries remain)
3. New attempts created from scratch
4. No backend cleanup needed — relies on isolation

### Job/Attempt Separation

- **Job** = user intent (immutable spec)
- **Attempt** = one execution try (multiple per job on retries)
- **Commit Pointer** = marks which attempt's outputs are current
- All outputs scoped to `s3://…/jobs/<job_id>/attempt_<n>/…`

## Orchestration Backends

| Backend / workflow lane | Target | Runtime | Environment |
|-------------------------|--------|---------|-------------|
| `slurm` | SlurmTarget / allocation | Podman via `slurm-remote` or `slurm-podman` | HPC |
| `k8s` | K8sTarget | K8sJobWrapper | Kubernetes |
| `compose` | ComposeTarget | Docker/Podman Compose | Stand-alone and development |

The workflow `slurm` lane maps onto the site's Podman scheduler, not the retired
`SingularityWrapper`. The bare orchestrator backend name `slurm` is itself
retired by ADR-061: explicitly configure `scheduler.kind: slurm-remote` on a
front-end or `slurm-podman` on a local Slurm host. AI4S Apptainer and
direct-SGLang Singularity remain separately scoped exceptions; neither restores
a generic Slurm + Singularity backend.

## Deployment Validation

### Site profile

```bash
cd umrs/deploy/<site-profile>
set -o allexport && source .env && set +o allexport
export UMRS_SITE_CONFIG="$PWD/site.yaml"

# Run validation
./validate_harness.sh --case text

# Manual LiteLLM check
curl -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  http://<compute-node>:8001/v1/models
```

### Change and redeploy

Test changes locally, commit and push them, then use the repository converge
workflow: run `mode=check` for the reviewed commit, inspect its result, and only
then perform an authorized `mode=apply`. The converge uses the site's Ansible
playbooks and owns service restart, migration, and readiness checks. For a
single-host deployment, use [deploy/standalone](../../deploy/standalone/README.md)
or the site's own configuration management instead.

Converged host checkouts are read-only inputs. Do not run `git pull` there,
hand-copy uncommitted source, or use `stop.sh && start.sh` as a quick production
redeployment path. Read-only diagnostics do not change that boundary.

## Context Storage

UMRS stores conversations and memory durably:

| Table | Purpose |
|-------|---------|
| `conversations` | Thread of messages with cache-invalidation `rev` |
| `messages` | Single turn: role, content, token_count, seq |
| `conversation_summaries` | Compacted older messages |
| `memory_items` + `memory_vectors` | Long-term retrievable facts (pgvector) |

## Security Invariants

| Invariant | Rule |
|-----------|------|
| Controlled egress | `MODEL_DOWNLOAD` and `KNOWLEDGE_INGEST` are the controlled public-egress job classes; ordinary inference is offline |
| Execution authority | Never changes after job creation |
| User file transfer | UMRS streamed transfers and appropriate internal presigned compute paths enforce their respective authorization and size checks; the removed sidecar-presign/X-Accel chain is not current |
| RAG placement | UMRS knowledge adapters own indexing and embedding; retrieval runs in the UMRS retrieval core; text embedding uses the UMRS process by default or a site's opt-in embedding-job sandbox |
| MCP placement | Mounted/local/frontend Hatch and remote servers exist; defaults may be host processes, so sandboxing is route-specific |

## Durability & Migrations (2026-08 wave)

All research-layer state, workflow executions, and connector sync state are
**Postgres-backed** when the environment provides a database. Semantics are
env-driven per store (`pg|memory|auto`, default `auto` — PG when
`DB_HOST`/`DATABASE_URL` present, else in-memory). See
[Appendix B — UMRS Store Backends](appendix-b-env-vars.md#umrs-store-backends-durability-2026-08)
for the full env-var list and
[docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)
for per-module connectivity.

**Apply migrations on a new or explicitly unmanaged host:**

```bash
# From a UMRS container on the cluster (python has psycopg2 inside):
python -m umrs.migrations --db-url postgresql://user:pass@host:5432/umrs_db

# Or status check only:
python -m umrs.migrations --db-url .../umrs_db --status
```

**Rebuild + redeploy after a backbone change:** on the R-CCS converge-managed
sites, commit/push the reviewed change and use `check` then `apply`; the
converge owns migrations, service restarts and readiness checks. Do **not**
repeat those steps manually afterward. On a new or explicitly unmanaged host,
use [deploy/standalone](../../deploy/standalone/README.md) or that site's own
configuration management; only that path may apply pending migrations and
perform a tooling-managed restart when required. Host checkouts remain
read-only deployment inputs. The managed-site runbook is
.github/instructions/deployment-operations.instructions.md,
which is not part of the public tree.

**Canonical identity backfill (one-off per installation, 2026-09-24):**
artifacts ingested before 2026-09-24 carry no
`metadata.canonical_identity`, so a bundle import cannot recognise them as
the same document. New ingests stamp themselves. Run the backfill once after
the deploy that ships it, dry-run first. Servers that share one database and
one bucket need a single run from any one server container (an operator
step, as the deploy user):

```bash
podman exec <umrs-server-container> python -m umrs.knowledge.identity_backfill          # dry-run: counts only
podman exec <umrs-server-container> python -m umrs.knowledge.identity_backfill --apply  # write
# optional: --project-id <project> to limit the run
```

The output is one JSON line (`scanned`, `stamped`, `unreadable`,
`no_object`, `by_normalization`). `no_object` counts rows minted without
bytes (legacy `rag://` corpus rows, loop findings); they are skipped
without a fetch. The run pages by artifact id and never overwrites an
existing stamp, so re-running is safe. Rows whose bytes are unreadable, or
over 64 MiB, stay unstamped on purpose; export computes their identity on
the fly.

**Canonical durable stores now live:**

| Module | Tables |
|--------|--------|
| scientific_memory | `scientific_memory_entries` |
| evidence | `evidence_items` |
| experiment_registry | `experiments`, `experiment_results` |
| embeddings_api | `sat_embeddings` (pgvector) |
| knowledge graph (canonical) | `knowledge_nodes`, `knowledge_edges` — migration 0089 removed the retired `sat_kg` compatibility tables |
| knowledge_model | `sat_knowledge_objects` (+versions+tombstones) |
| tenants | `sat_tenants` |
| hypothesis_lifecycle | `hypotheses`, `hypothesis_history` |
| knowledge core | `knowledge_artifacts` (a2l + store), `knowledge_ir`, `knowledge_nodes`, `knowledge_edges`, `readiness_approvals` |
| workflow executions | `workflow_executions` |
| connector sync | `connector_sync_state`, `connector_seen_hashes` |

Restart/failover recovery: each factory warms local cache from Postgres on
first read (read-through); no behavioral warm-up step needed from
operators.

## Next Steps

- [Chapter 22 — Demo Suite](22-demos.md)
- [Appendix B — Environment Variables](appendix-b-env-vars.md)
