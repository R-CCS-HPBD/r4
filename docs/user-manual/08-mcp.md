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
Mini-RiVault container or share one blanket EgressGuard rule. The mounted
custom-manifest requirements below are specific to that path.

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
