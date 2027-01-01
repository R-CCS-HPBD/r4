# 8. MCP Tools

MCP (Model Context Protocol) tools extend LLM capabilities with external actions like file access, database queries, web fetching, and code execution.

## Overview

| Term | Meaning |
|------|---------|
| **MCP Server** | Backend tool provider |
| **MCP Tool** | Individual action exposed by a server |
| **MCP App** | Optional UI extension rendered in MCP-enabled hosts |

## Registered and Optional MCP Servers

Installed server and tool names are deployment-specific. The frontend default
bootstrap registers its selected Hatch packages as `default-<package>`;
`hatch-<package>` names come from separately connecting and registering a
package through the canonical Hatch path. Neither is a universal
`filesystem`/`database`/`webfetch`/`code` set. Discover the current
installation with `r4 mcp list --servers`.

The `r4-mcp` package also provides the following **optional** servers. They
require configuration and are not deployment defaults:

| Server | Capability | Configuration and limits |
|--------|------------|--------------------------|
| `filesystem` | Read files beneath a configured local root | Paths must stay under `--root`; read-only mode is optional, and this is not project S3 access |
| `database` | Query PostgreSQL | Read-only mode and parameterized queries |
| `webfetch` | Fetch URLs | Domain allowlist |
| `code` | Python sandbox execution | Configured isolation and resource limits |

Runtime security follows the registration path: mounted custom servers,
remote-registered servers and frontend Hatch packages do not all run in one
mini-RiVault container or share one blanket EgressGuard rule. The mounted
custom-manifest requirements below are specific to that path.

## UMRS MCP for Other AI Agents

`umrs-mcp` is the native, per-user adapter in the `umrs` distribution; it has
no R4 packages or separate MCP SDK runtime. Configure any external host
according to its own current instructions for a local stdio MCP server. Supported MCP features and setup remain host- and
version-specific; this is not a promise of compatibility with every MCP host.

### Connect from a source checkout

From the platform source checkout (the directory containing `umrs/`), configure
the host to launch:

```bash
cd umrs
uv pip install -e protocol/ -e "src[client]"
umrs login <per-user-JWT>
umrs-mcp
```

The selected UMRS profile stores the individual user's URL and token. Explicit
configuration can instead use `UMRS_GATEWAY_URL` with `UMRS_API_KEY` or
`UMRS_JWT`. Never put the token in command arguments or checked-in host
configuration. Each stdio-only process
serves exactly one user and one gateway/site; use separate processes for other
sites. There is no cross-site failover. The gateway URL must use HTTPS except
for loopback development.

### Safe defaults and explicit elevation

The default safe profile exposes these discovery and read operations:

| Area | Operations |
|------|------------|
| Project brief | `agent_brief` |
| Models and endpoints | `model_list`, `model_get`, `endpoint_list`, `endpoint_status` |
| Workflows | `workflow_list`, `workflow_describe`, `workflow_status`, `workflow_executions`, `workflow_results` |
| Durable jobs | `job_list`, `job_status`, `job_receipt`, `job_events` |
| Retrieval | `rag_list_documents`, `rag_query` |
| Planning | `workflow_plan`, `job_plan` — non-mutating; a readable plan neither starts work nor proves that execution is allowed |

Elevated operations require explicit operator opt-in. Launching with
`--allow-elevated` (or setting `UMRS_MCP_MAX_RISK=elevated`) exposes
the existing mutations, including workflow run/cancel/upload, job cancel/retry,
endpoint provision/stop, governed knowledge mutation and registered MCP
invocation. The user must separately request the specific mutation. Elevation
is local tool exposure, not authorization; gateway and UMRS policy remain
authoritative. The native full set is 33 safe tools by default and 44 with
elevation. Multipart `rag_upload` is not exposed even with elevation;
`workflow_upload` remains a separate ZIP-only adapter confined by
`UMRS_MCP_UPLOAD_ROOTS`.

### Human-only CLI for a generic saved plan

Neither `workflow_commit` nor `job_commit` is an MCP tool. The command below
accepts a `workflow_plan` result only; a person starts a script job with
[`r4 job plan` and `r4 job commit`](09-workflows-jobs.md#plan-a-job-script-before-it-runs).
For an ordinary plan
that can use generic plan/commit, save the exact MCP `structuredContent`
object returned by `workflow_plan` as `PLAN_FILE`: the complete
`ok`/`http_status`/`platform_error_code`/`request_id`/`result` envelope, not the
MCP `CallToolResult` wrapper and not only `result`. A human operator then runs
`umrs-mcp workflow commit PLAN_FILE` from the same source checkout:

```bash
umrs-mcp workflow commit PLAN_FILE
```

Both stdin and stderr must be interactive TTYs. The operator reviews the full
signed object, digest, plan id, expiry, envelope request id, unverified
intent/grant metadata, and every quoted step, then enters
`COMMIT <full-digest>` exactly; there is no `--yes` bypass. An agent must not
run this command, answer its prompt, or turn a `require_plan` plan into
execution without this human interaction.

TTY confirmation is only a local process boundary, **not human authentication
or server-recorded approval**; `require_plan` and `auto: false` do not establish
independent human proof. The generic command refuses a plan without explicit
`requires_intent: false` or with any non-null `grant_id`. Own-account intent
execution and every grant-based delegation remain separate, exclusively trusted
[ADR-112](../adr/112-user-hpc-accounts-gated-delegation.md) flows. UMRS's
server-side verification and admission checks remain authoritative.

### Skills, limits, and R4 differences

List and export the curated text-only Agent Skills from the same checkout:

```bash
umrs-mcp skills list
umrs-mcp skills export /explicit/destination/skills
```

The package provides `platform`, `workflows`, `knowledge`, and `compute`.
Export refuses to overwrite existing skill directories and does not edit agent
configuration automatically. Apart from the constrained `workflow_upload`
adapter, this surface has no generic file/knowledge/RAG upload, model or image
staging, raw job submission,
hosted MCP listener, agent-resume/completion service, or hosted third-party
skill publication.

R4's own `r4-mcp platform` is a different adapter. It retains R4-specific
residual tools (including endpoint lifecycle, `workflow_upload`,
`workflow_wait`, `workflow_trigger`, `model_get`, `platform_guide`,
`platform_health`, and, for external data sources, `source_tree` and
`source_import`) and its existing workflow policy, configuration, transport,
and result behavior. Sharing the `umrs_protocol` manifest/schema/path builder
does not make the two adapters' personalities or safety behavior identical.

See the [native client guide](../../umrs/doc/agent_mcp.md) for the
exact plan-envelope and failure semantics and
[ADR-124](../adr/124-umrs-external-agent-client.md) for the design boundaries.

## MCP Commands

```bash
# List registered MCP servers
r4 mcp list --servers

# List all available tools
r4 mcp list --tools

# List tools from a specific server
r4 mcp list --tools --server filesystem

# Check server health
r4 mcp health <server-id>

# Get server details
r4 mcp info <server-id>
```

## Registering Custom MCP Servers

### Remote Registration

During `r4 mcp register`, the registering client calls `discover_tools()` to
request `GET <url>/tools`, then includes the discovered definitions in the
registration. UMRS later invokes tools with JSON-RPC
`POST <url>/tools/call`. The URL must therefore be reachable from both the
registering client and UMRS. A generic streamable-HTTP `/mcp` endpoint is not
that contract. Bridge a standard remote MCP server with the R4/Hatch remote
proxy, or provide it through a supported mount/Hatch runtime instead:

```bash
# Run the proxy somewhere both your client and UMRS can reach:
r4-mcp remote-proxy \
  --name context7 \
  --url https://mcp.context7.com/mcp \
  --port 50800

# Register the path-prefixed proxy URL, not the upstream /mcp URL:
r4 mcp register context7 \
  --url http://<proxy-host>:50800/context7 \
  --description "Up-to-date library documentation (bridged)"
```

`localhost` works only when both the registering client and UMRS can reach the
proxy at that address (for example, when all three run on the same host).
Otherwise, use an address both can reach. The bridge exposes each upstream's
`GET /<name>/tools` and `POST /<name>/tools/call` behavior while translating
standard MCP to and from the upstream.

### Mount-Based Registration

Mount a custom MCP server when provisioning an endpoint:

```bash
r4 endpoint up --model my-qwen \
  --mount-mcp /home/user/my-mcp-server:/mcp-servers/my-mcp
```

Mounted servers must include a `config.json` manifest:

```json
{
  "name": "my-custom-mcp",
  "version": "1.0.0",
  "entry_point": "python server.py",
  "capabilities": {
    "tools": ["search_database", "fetch_api"],
    "tool_capabilities": {
      "search_database": ["STANDARD_USER"],
      "fetch_api": ["WRITE_REMOTE"]
    },
    "egress": {
      "domains": ["api.example.com"],
      "protocols": ["https"]
    }
  },
  "sandbox": {
    "network": "egress_guard",
    "filesystem": "read_only",
    "max_memory_mb": 512,
    "max_runtime_sec": 30
  }
}
```

### Unregistering

```bash
r4 mcp unregister <server-id>
```

## Hatchling MCP Packages

R4 integrates with [Hatchling](https://github.com/CrackingShells/Hatchling) for streamlined MCP server development and sharing.

### Create a New MCP Package

```bash
r4 mcp hatch create my-tool --description "My custom tool"
```

This scaffolds a new MCP package with the `@hatch_mcp.tool()` decorator pattern.

### Install from Registry

```bash
r4 mcp hatch install chem-tools --from registry
```

### Share Packages

```bash
# Share within your project via UMRS storage
r4 mcp hatch share my-tool --project team-alpha
```

### Search, List, Connect, Disconnect

```bash
r4 mcp hatch search chemistry   # Search available packages
r4 mcp hatch registry list      # Inspect configured registries
r4 mcp hatch list
r4 mcp hatch connect my-tool
r4 mcp hatch disconnect my-tool
r4 mcp hatch uninstall my-tool
```

## Security Model

### Capability Declarations

Mounted custom MCP server manifests must declare capabilities:

- `tools`: List of tool names provided
- `tool_capabilities`: Required permission flags per tool
- `egress.domains`: Allowlisted external domains
- `sandbox.network`: Must be `egress_guard`
- `sandbox.filesystem`: Must be `read_only`

### Restrictions

- Entry point may NOT invoke a shell (`sh`, `bash`, etc.)
- Entry point script path must stay within the mounted directory
- Zero/negative memory or runtime limits are rejected
- Missing `capabilities` or empty `tools` list causes load-time failure

## Python SDK

```python
from r4 import Client

client = Client()

# List servers
servers = client.mcp.list_servers()

# List tools
tools = client.mcp.list_tools()

# Invoke a registered tool by its unqualified name; arguments are keywords
result = client.mcp.invoke("read_file", path="/data/results.json")

# Direct invocation above is supported. The current chat_with_tools() helper is
# incomplete: it forwards an unsupported tools argument to Client.chat() and
# expects a dictionary response. Use R4 console/companion chat for agent-tool
# selection, with exact unqualified tool names such as query and read_file.
```

## Next Steps

- [Chapter 9 — Workflows & Jobs](09-workflows-jobs.md)
- [Chapter 12 — Ask: Agent, Search & Teamup](12-ask.md)
