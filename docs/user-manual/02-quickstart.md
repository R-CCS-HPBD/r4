# 2. Quick Start

**Goal:** chat with a working model in about 5 minutes. Have the gateway address or the token from your administrator ready; the site and its model infrastructure should already be deployed.

UMRS owns accounts, projects, model execution, storage, and durable jobs; R4 is the optional agent client.
On HPC deployments, UMRS runs model servers in the mini-RiVault model sandbox.
The stand-alone local model service is not a separate mini-RiVault.

<ol class="doc-step-flow" aria-label="Quickstart at a glance">
  <li data-owner="R4">
    <a href="#step-1-install-the-client">
      <span class="doc-step-flow__owner">Install</span>
      <strong>Get the R4 client</strong>
      <span>One installer for CLI, SDK and console</span>
    </a>
  </li>
  <li data-owner="R4">
    <a href="#step-2-authenticate">
      <span class="doc-step-flow__owner">Authenticate</span>
      <strong>Log in to your site</strong>
      <span>In the browser, or with a token</span>
    </a>
  </li>
  <li data-owner="R4">
    <a href="#step-3-verify">
      <span class="doc-step-flow__owner">Verify</span>
      <strong>Check the connection</strong>
      <span>Run health and model checks before continuing</span>
    </a>
  </li>
  <li data-owner="UMRS">
    <a href="#step-4-use-the-platform">
      <span class="doc-step-flow__owner">Use</span>
      <strong>Chat or build knowledge</strong>
      <span>Start with one question; add a project when ready</span>
    </a>
  </li>
</ol>

> **New user? Need an account first?** See [Chapter 0 — Account Creation & Onboarding](00-onboarding.md).
>
> **No server yet?** Try the [stand-alone stack](../../deploy/standalone/README.md) on one machine, or ask an operator to follow [Chapter 16 — Deployment Overview](16-deployment.md).

## Step 1: Install the Client

The R4 client consists of three lightweight packages:

| Package | Purpose | CLI |
|---------|---------|-----|
| `r4-contracts` | Shared schemas (stdlib, zero deps) | — |
| `r4` | Primary user CLI/SDK | `r4` |
| `umrs` | UMRS diagnostics & control plane | `umrs` |

### Recommended: One-Command Installer

macOS and Linux; on Windows, run it inside
[WSL2](https://learn.microsoft.com/windows/wsl/install):

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
export PATH="$HOME/.local/bin:$PATH"   # only if the installer says so
```

Since 2026-11-07 the installer installs the newest release (release
candidates included) as a [uv](https://docs.astral.sh/uv/) tool. It uses your
`uv` or installs it with the official installer, downloads the release's
client bundle `r4-client-<tag>.tar.gz`, checks each package against the
bundle's `SHA256SUMS` (a mismatch aborts), installs `r4` and `umrs` from those
local files only (Python 3.12), and runs `r4 tui install` for the console
binary of the same release.

| Task | Command |
|------|---------|
| Pin a release | `curl -fsSL .../install-r4.sh \| R4_VERSION=v0.2.0-rc2 bash` |
| Upgrade | run the install command again |
| Uninstall | `uv tool uninstall r4`; `rm -f ~/.local/share/r4/bin/r4-tui` removes the console binary (`$R4_TUI_HOME/bin/r4-tui` when `R4_TUI_HOME` is set; the rest of `~/.local/share/r4` holds the delete-guard trash) |
| Skip the console binary | `R4_SKIP_TUI=1` |
| Install from source instead | `R4_FROM_SOURCE=1` (with `R4_BRANCH=<branch or tag>`) |

When no release publishes a client bundle yet, or with `R4_FROM_SOURCE=1`,
the installer falls back to the source install: a clone in `~/.r4/src` and a
virtual environment in `~/.r4/venv` (needs `git` and Python 3.10+). All
settings are listed at the top of `scripts/install-r4.sh`.

The packages are not on PyPI (`r4` depends on workspace packages of this
repository), so `pip install r4` does not work; use the installer or a local
clone.

### From a Local Clone

```bash
git clone --recurse-submodules https://github.com/R-CCS-HPBD/r4.git
cd r4
make install-client              # r4 + r4-contracts + umrs client
# or
make install                     # full monorepo install (developers)
```

### Optional Extras

Install extras from the clone, into the active virtual environment:

```bash
pip install -e "./r4[chat]"              # Chat command extras
pip install -e "./r4[jupyter]"           # Jupyter notebook integration
pip install -e "./r4[umrs]"              # Optional direct ZMQ; gateway HTTP file/data works too
pip install -e "./r4[mcp-use]"           # MCP protocol support (Python 3.11+)
pip install -e "./umrs/src[client-full]" # ZMQ/CURVE + S3 transport for umrs
```

### No Server Yet? Run the Stand-Alone Stack

From a repository clone, `./r4-local up` starts the core UMRS services in
containers using the prebuilt `ghcr.io/r-ccs-hpbd/r4-standalone-umrs` image.
The model backend is Ollama: Linux defaults to a container Ollama, while
supported macOS hosts with Ollama installed use the native host Ollama. Thus
the model is not always another container; `STANDALONE_MODEL_HOST` records or
overrides that choice. See [the stand-alone stack](../../deploy/standalone/README.md).

## Step 2: Authenticate

### One Login for Every Site

If your administrator gave you a gateway address, start here. Where the gateway
names a login service, you log in once in the browser, and r4 can use every site
where you have an account:

```bash
r4 login --gateway-url "https://HOST/SITE"
```

### Login With a Token

Replace `TOKEN` with the token your administrator sent. A token minted on the
front carries the site's gateway URL and your project (2026-10-03), so the
token alone is enough:

```bash
r4 login --api-key TOKEN

# Extended setup — prompts for model, scaffolds R4.md, runs health checks
r4 login --api-key TOKEN --full
```

If the token carries no gateway URL (an older token, or one minted with
`--no-gateway-url`), name it explicitly — the site's public URL, `https://HOST/SITE`:

```bash
r4 login --gateway-url "https://HOST/SITE" --project PROJECT_ID --api-key TOKEN
```

[Chapter 3](03-authentication.md) describes these and the other ways: a security
key, and OIDC with an identity provider of your deployment.

### Get a Token

Ask your administrator to create your account and issue a token. Run inside
the site's UMRS server container, the token embeds that site's public gateway URL from `UMRS_PUBLIC_GATEWAY_URL`;
elsewhere pass `--gateway-url "https://HOST/SITE"`:

```bash
# Admin runs on the UMRS server (USERNAME, PROJECT_ID: your values):
umrs-server admin user add USERNAME --project PROJECT_ID --issue-token

# Or generate a token separately:
umrs-server admin token generate-jwt \
  --user USERNAME \
  --project PROJECT_ID \
  --days 30
```

## Step 3: Verify

```bash
r4 config show        # Show saved profile
r4 auth status        # Verify credentials
r4 health             # Platform health check
r4 model list         # First authenticated call
```

If `r4 model list` returns `Authentication failed`, the gateway does not accept your login. `r4 auth status` says why; then run `r4 auth login` again, with a new token if you use one.

## Step 4: Use the Platform

### Bring Up an Endpoint

```bash
# List available endpoints
r4 endpoint list

# Provision a new endpoint
r4 endpoint up --model Qwen/Qwen2.5-7B-Instruct --wait

# Or use a public cloud endpoint (no UMRS required)
r4 up --public openai --api-key sk-xxxx --model gpt-4o
```

### Chat

```bash
# One-shot
r4 chat "What is quantum computing?"

# Streaming
r4 chat "Count from 1 to 10." --stream

# Interactive session
r4 chat -i
```

### Interactive Console v3

```bash
r4 tui install   # once per machine or client update
r4 console
```

The installed Console v3 binary does not require Node.js. Inside the console, use `/models` to select a model, `/mode` to change interaction mode, `/trust` to adjust tool approval, and `/quit` (or Ctrl+Q twice) to exit.

### Create a project and ask a cited question

```bash
r4 project create mylab        # local project record
r4 project register mylab      # durable UMRS project
r4 project switch mylab        # make subsequent commands target mylab
r4 project import ./papers     # durable ingest → understand → embed → verify
r4 knowledge ls
r4 rag docs list --project mylab
r4 rag query "What are the key findings?" --project mylab
```

`r4 project import` already runs the durable ingestion chain; do not run the deprecated local-manifest `r4 project init` afterward.

### Python SDK

```python
from r4 import Client

client = Client()
response = client.chat("What is quantum computing?")
print(response.content)
```

## Step 5: Run the Demo Suite (repository checkout only)

If you cloned the R4 repository, run this from its root. This step is not needed after the release installer.

```bash
bash demos/run_all.sh --auto
```

## Quick Troubleshooting

| Problem | Solution |
|---------|----------|
| `r4` not found | `export PATH="$HOME/.local/bin:$PATH"` |
| Authentication failed | Regenerate token: `umrs-server admin token generate-jwt` |
| Connection refused | Check `r4 config show` for correct Gateway URL |
| No models available | Verify endpoint is running: `r4 endpoint list` |
| Timeout errors | Check `r4 health` for service status |

## Next Steps

- [Chapter 3 — Authentication](03-authentication.md) for detailed auth options
- [Chapter 4 — Chat & Companion](04-chat.md) for interactive features
- [Chapter 6 — Endpoints](06-endpoints.md) for endpoint management
