# 1. Introduction

## What is R4?

**R4** is pronounced _"are for"_ — as in "___ are for ___".

Both blanks are intentionally left open. **You** fill them:

- _Simulations_ **are for** _materials discovery_
- _Knowledge graphs_ **are for** _protein structure analysis_
- _Agentic workflows_ **are for** _climate modeling_
- _Your tools_ **are for** _your science_

R4 is the optional client for UMRS. Its CLI, SDK, and agents connect researchers' diverse, complex scientific methodologies to their specific targets. UMRS provides unified file transfer, workflow management, and AI inference on scientific HPC systems.

R4 and UMRS provide **flexible, customizable functions and submodules** that researchers compose to achieve their own objectives. They do not prescribe a single way of doing science; they provide the connective tissue so that each scientist's "___ are for ___" becomes a reality.

## Platform Components

| Component | Role | User-Visible? |
|-----------|------|---------------|
| **R4** | Optional client with a CLI, an SDK, and agents | Yes |
| **R4 session add-on** | Optional `umrs-r4` server package that hosts agent sessions | When installed |
| **r4-contracts** | Shared data schemas for clients and platform tooling | Developer-facing |
| **Gateway** | Auth, routing, rate limiting, and audit logging | Indirect |
| **UMRS** | Server for data, orchestration, jobs, workflows, and models | Indirect |
| **Object pipeline** | UMRS-owned pipeline that turns files in a bucket into vectors through a model | Indirect |
| **Knowledge service** | UMRS-owned service that turns documents into passages and knowledge graphs, and searches them | Indirect |
| **mini-RiVault** | Sandbox in which models run | No |
| **MCP Servers** | Platform and custom tool providers | Optional |

**R4 users only need the `r4` command.** UMRS also works without R4. UMRS owns the server-side platform services; mini-RiVault is the model sandbox.

## Naming Conventions

| Name | Meaning |
|------|---------|
| **R4** | The optional client and its agents, not the UMRS server |
| **r4** | The CLI command and Python package. See **R4** |
| **r4-contracts** | Shared stdlib-only DTOs, schemas, and validators |
| **R4 session add-on** | The optional `umrs-r4` server package that hosts agent sessions |
| **UMRS** | The server for data, orchestration, jobs, workflows, and models |
| **Object pipeline** | Bucket-file indexing through a model, not the **Knowledge service** |
| **Knowledge service** | Document passages, knowledge graphs, and search, not the **Object pipeline** |
| **mini-RiVault** | The model sandbox, not the whole platform |
| **Gateway** | Platform API gateway (NGINX + auth sidecar) |
| **genai** | UMRS deployment artifact name |

## Architecture at a Glance

```
┌───────────────────────────────────────────────────────────────┐
│                        Client Layer                           │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────────────┐   │
│  │ Jupyter │  │   r4    │  │   r4    │  │   MCP Clients   │   │
│  │Notebooks│  │   CLI   │  │   SDK   │  │                 │   │
│  └────┬────┘  └────┬────┘  └────┬────┘  └────────┬────────┘   │
│       └────────────┴────────────┴────────────────┘            │
└────────────────────────────┬──────────────────────────────────┘
                             │
               ┌─────────────▼─────────────┐
               │     Platform Gateway      │
               │  Auth · Routing · Audit   │
               └─────────────┬─────────────┘
                             │
         ┌───────────────────┼───────────────────┐
         ▼                   ▼                   ▼
┌─────────────────────┐  ┌───────────────────────────────────────┐
│        UMRS         │  │      mini-RiVault (per endpoint)      │
│ • Jobs & Files      │  │  ┌──────────┐  ┌──────────┐           │
│ • Object pipeline   │  │  │  LiteLLM │  │   vLLM   │           │
│ • Knowledge service │  │  │  :11434  │  │  :8000   │           │
│ • Orchestrator      │  │  └──────────┘  └──────────┘           │
│ • Model Reg.        │  │  Pre-staged models (read-only)        │
│ • Workflows         │  │                                       │
└─────────────────────┘  └───────────────────────────────────────┘
```

## Deployment Modes

UMRS runs on **Slurm** (HPC), **Kubernetes**, or **Docker Compose**, using standard APIs (OpenAI-compatible, S3, PostgreSQL). Inference runs on your hardware — no cloud required.

| Environment | Orchestrator | Container Runtime | Use Case |
|-------------|-------------|-------------------|----------|
| HPC / RCCS | Slurm | Singularity/Apptainer | Production research |
| Cloud / Server | Kubernetes | Docker / containerd | Multi-tenant production |
| Development | Docker Compose | Docker / Podman | Local testing |

## Endpoint Tiers

The platform supports three deployment tiers:

| Tier | Owner | Lifecycle | Egress | Use Case |
|------|-------|-----------|--------|----------|
| **System** | Admin | Warm pool (always-on) | None (offline) | Shared LLM for quick inference |
| **Project** | Project lead | On-demand | EgressGuard controlled | Team research with project data |
| **User** | Individual | On-demand | EgressGuard controlled | Personal experimentation |

## What You Get in 5 Minutes

| Goal | Commands | GPU? |
|------|----------|------|
| Full demo (chat, RAG) | `cd demos && ./run_all.sh --auto` | Yes |
| Jupyter notebook | `pip install "r4[jupyter]"`, then load the r4 magic in any notebook | Yes |
| Production deployment | `r4 auth login --gateway-url ...` + use SDK | Depends |

## Next Steps

- **Install and authenticate:** [Chapter 2 — Quick Start](02-quickstart.md)
- **Log in once for every site:** [Chapter 3 — Authentication](03-authentication.md#one-login-for-every-site)
- **Deploy infrastructure:** [Chapter 16 — Deployment Overview](16-deployment.md)
- **Explore demos:** [Chapter 22 — Demo Suite](22-demos.md)
