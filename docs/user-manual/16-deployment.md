# 16. Deployment Overview

This chapter covers the prerequisites, deployment modes, and site profiles for running the UMRS platform.

> **Corrected 2026-12-03:** the generic Slurm + Singularity deployment is retired
> ([ADR-061](../adr/061-mini-rivault-sandbox-profiles.md)). Current HPC examples
> use Podman sandboxes. The separately scoped AI4S Apptainer lane and direct
> SGLang Singularity service runners are exceptions, not a generic deployment
> option. These documentation corrections are not a new production-validation
> claim.

## Prerequisites

| Component | Version | Purpose |
|-----------|---------|---------|
| Python — full repository/server development | ≥ 3.11 | Full workspace, UMRS, edge, r4 development |
| Python — installable r4 client | ≥ 3.10 | User CLI and SDK |
| PostgreSQL | ≥ 15 (with pgvector) | Metadata, RAG embeddings, durable jobs |
| Object storage | SeaweedFS or another S3-compatible service | File storage and model artifacts; the MinIO adapter remains supported |
| Container runtime | Podman + Compose on HPC; Docker/Podman locally; containerd on K8s | Sandboxes and mini-RiVault containers |
| GPU driver | CUDA ≥ 12.0 where applicable | vLLM and other GPU inference |
| uv | Latest | Python package management |

### Additional by Deployment Mode

| Mode | Additional Requirements |
|------|------------------------|
| HPC | Slurm, Munge, Podman + Compose, CDI; the site-specific AI4S Apptainer exception has its own requirements |
| Kubernetes | K8s cluster, Helm 3 for the scoped mini-RiVault chart, GPU operator where needed |
| Docker/Podman Compose | Compose v2 and the stand-alone prerequisites in [Chapter 29](29-standalone-deployment.md) |

## Deployment Modes

| Mode | Scheduler configuration | Runtime | Use Case |
|------|-------------------------|---------|----------|
| **HPC from a front-end** | `scheduler.kind: slurm-remote` | Podman sandbox on the allocation | Front-end reaching Slurm through the site's declared SSH access |
| **HPC on a Slurm login host** | `scheduler.kind: slurm-podman` | Podman Compose | Local Slurm submission from the login host |
| **Kubernetes** | `scheduler.kind: k8s` | K8s Jobs/containerd | Separately assembled Kubernetes assets; see [Chapter 19](19-k8s-deployment.md) |
| **Docker Compose** | `scheduler.kind: compose` | Docker/Podman | Local development and testing |
| **Stand-alone** | `scheduler.kind: compose` | Podman/Docker | The whole platform on one host for one scientist ([Chapter 29](29-standalone-deployment.md)) |

The bare orchestrator name `slurm` and `SingularityWrapper` are retired; do not use
them in a new site profile. The two remaining Singularity-family exceptions are
narrow:

- **AI4S Apptainer:** the existing AI4S `runtime.kind: singularity` lane remains
  site-scoped while its Podman migration is pending.
- **Direct SGLang Singularity:** separately managed SGLang service drivers may
  select Singularity for their named recipe. This does not re-enable the generic
  Slurm + `SingularityWrapper` path.

## Component Architecture

```
┌─────────────────────────────────────────────────────┐
│  Login / Frontend Node                              │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────┐  │
│  │ NGINX +  │  │  UMRS    │  │  PostgreSQL      │  │
│  │ auth     │  │  Server  │  │  + pgvector      │  │
│  │ sidecar  │  │          │  │                  │  │
│  └──────────┘  └──────────┘  └──────────────────┘  │
│  ┌──────────────────────────────┐                   │
│  │ SeaweedFS / S3 object store  │                   │
│  └──────────────────────────────┘                   │
└─────────────────────────────────────────────────────┘
          │
          │ (Slurm / K8s / Compose)
          ▼
┌─────────────────────────────────────────────────────┐
│  Compute Node(s)                                    │
│  ┌──────────────────────────────────────────────┐   │
│  │         mini-RiVault (per endpoint)          │   │
│  │  ┌────────┐  ┌─────────┐  ┌──────────────┐  │   │
│  │  │  vLLM  │  │ LiteLLM │  │ MCP as       │  │   │
│  │  │        │  │         │  │ configured   │  │   │
│  │  └────────┘  └─────────┘  └──────────────┘  │   │
│  │  Pre-staged models (read-only mount)         │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

RAG indexing and retrieval are UMRS knowledge-service paths, not mini-RiVault endpoint services.

MinIO is a supported S3 adapter and the `mc` tooling remains a support lane;
it is not the default object store in current examples.

## Site Profiles

| Profile | Cluster | Description |
|---------|---------|-------------|
| `rccs-cloud` | RCCS Cloud | HPC with Podman + Slurm |
| `umrs-front` | RCCS Frontend | Multi-cluster bridge (RCCS + AI4S and other declared sites) |
| `hpbd-atom` | HPBD ATOM | Site-specific profile; its scheduler/runtime support cleanup is a separate owner action as of 2026-12-03, not a generic Singularity recipe |
| `ai4s` | AI4S | AI4S infrastructure; includes the scoped Apptainer exception |
| `compose-dev` | Local | Docker Compose development |
| `k8s-cluster` | Any K8s | Kubernetes execution authority, not a packaged full-stack deployment |

## Package Layout

| Package | Install Location | Purpose |
|---------|-----------------|---------|
| `r4` | User machines | CLI and SDK |
| `r4-contracts` | User and server | Shared DTOs and validators |
| `umrs` | Server and diagnostics client | Orchestration and data plane |
| `gateway` | Server only | NGINX + auth-sidecar edge, routing and policy |
| `mcp-servers` | Server only | Platform MCP tools |

### Server-Side Installation

Use Python 3.11 or newer for the full checkout:

```bash
python -m pip install -e ./umrs/protocol -e ./r4-contracts -e ./packages/r4-teamengine-spi \
  -e ./science -e ./r4 -e ./umrs/src
```

(2026-11-14: `umrs/protocol` goes first and the first-party siblings are named:
umrs-protocol, r4-teamengine-spi and r4-science are on no package index, so pip
must never resolve them by name. U2.0, ADR-117 D-2.)

### Client-Side Installation

The installable r4 client supports Python 3.10 or newer. The packages are not
published as a standalone `pip install r4` distribution; use a release installer
or a local clone as described in [Chapter 2](02-quickstart.md), for example:

```bash
./scripts/setup_r4_client.sh
```

## Quick Deployment Paths

- **Stand-alone / local evaluation:** `./r4-local up`; see [Chapter 29](29-standalone-deployment.md)
- **Docker Compose boundaries and legacy fixtures:** [Chapter 17](17-docker-deployment.md)
- **HPC with Slurm + Podman:** [Chapter 18](18-hpc-deployment.md)
- **Kubernetes asset scope:** [Chapter 19](19-k8s-deployment.md)

## Environment Configuration

Configuration is environment-driven. See
[Appendix B — Environment Variables](appendix-b-env-vars.md) for the reference.
Secrets belong in the site's secret environment, not committed `site.yaml` files.

## Next Steps

- [Chapter 17 — Docker/Compose Deployment](17-docker-deployment.md)
- [Chapter 20 — User & Access Management](20-user-management.md)
