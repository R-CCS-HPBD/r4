# Appendix C — Architecture Overview

## Platform Architecture

```
┌───────────────────────────────────────────────────────────────────────────┐
│                             Client Layer                                  │
│    ┌─────────┐     ┌─────────┐     ┌─────────┐     ┌─────────────────┐    │
│    │ Jupyter │     │   r4    │     │   r4    │     │   MCP Servers   │    │
│    │Notebooks│     │   CLI   │     │   SDK   │     │                 │    │
│    └────┬────┘     └────┬────┘     └────┬────┘     └────────┬────────┘    │
│         └───────────────┴───────────────┴───────────────────┘             │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     │
                       ┌─────────────▼─────────────┐
                       │     Platform Gateway      │
                       │  • Auth & Project Scoping │
                       │  • Rate Limiting          │
                       │  • Audit Logging          │
                       │  /gw/llm/* /gw/rag/*      │
                       └─────────────┬─────────────┘
                                     │
                 ┌───────────────────┼───────────────────┐
                 │                   │                   │
                 ▼                   ▼                   ▼
       ┌─────────────────┐  ┌─────────────────────────────────────────────────────────┐
       │      UMRS       │  │        mini-RiVault model sandbox (per endpoint)        │
       │ • File Handling │  │  ┌──────────┐  ┌──────────┐                             │
       │ • S3/MinIO      │  │  │  LiteLLM │  │   vLLM   │                             │
       │ • Embeddings    │  │  │  :11434  │  │  :8000   │                             │
       │ • RAG Pipeline  │  │  └──────────┘  └──────────┘                             │
       │ • Orchestrator  │  │  ┌──────────────────────────────────┐                   │
       │ • Durable Jobs  │  │  │           MCP Servers            │                   │
       │ • Model Registry│  │  │          (user-mounted)          │                   │
       │ • Workflows     │  │  └──────────────────────────────────┘                   │
       │ • Context Store │  │  ┌──────────────────────────────────┐                   │
       └─────────────────┘  │  │           EgressGuard            │                   │
                            │  │  (content scanner + allowlist)   │                   │
                            │  └──────────────────────────────────┘                   │
                            │  Pre-staged Models (read-only)                          │
                            └─────────────────────────────────────────────────────────┘
```

## Component Boundaries

### What Each Component Owns

| Component | Responsibilities |
|-----------|-----------------|
| **r4 (SDK/CLI)** | User experience, authentication, request wrappers |
| **r4-contracts** | Shared DTOs, schemas, local validators |
| **Gateway** | Auth, routing, rate limiting, audit, file fetch |
| **UMRS** | Jobs, files, endpoints, workflows, RAG execution, models, context |
| **mini-RiVault** | Model execution, mounted MCP servers |

Local stdio MCP servers belong to the R4 session add-on, not mini-RiVault.

### Import Boundaries

```
r4 ──depends on──▶ r4-contracts
         │
         ├──────────▶ Gateway (HTTP)
         │
         └──────────▶ UMRS (HTTP/ZMQ)

r4 NEVER imports umrs
r4 NEVER imports gateway
gateway NEVER imports umrs (proxy only)
```

## Data Flow

### Chat Request

```
User → r4 CLI → Gateway → UMRS → mini-RiVault → LiteLLM → vLLM → Response
```

### File Upload

Site policy selects between **UMRS relay** and **direct object-store transfer**;
a site may allow both modes and choose the default. Direct transfer is not the
universal upload path. UMRS authorizes and accounts for both alternatives.

**UMRS relay** (the default when direct transfer is not enabled):

```
User → r4 CLI → Gateway → UMRS: relay object upload
UMRS → S3: write object bytes
```

The file bytes pass through UMRS, over the site's HTTPS gateway or ZeroMQ
transport, and UMRS writes them to the object store.

**Direct object-store transfer** (only when site policy allows it):

```
User → r4 CLI → UMRS: request upload authorization
UMRS → r4 CLI: authorized object-scoped upload URL
r4 CLI → S3: direct object upload (direct mode only; no storage credentials)
```

The client uses the short-lived, object-scoped URL to move the bytes directly
to the object store; they do not pass through UMRS.

### RAG Query

```
User → r4 CLI → Gateway → UMRS knowledge service → pgvector → LLM → Response
```

## Hybrid Orchestration

Separate resource allocation from container launch:

| Concept | Purpose | Implementations |
|---------|---------|----------------|
| **ExecutionTarget** | Allocates resources | SlurmTarget, K8sTarget, ComposeTarget |
| **RuntimeWrapper** | Launches container | SingularityWrapper, DockerInJobWrapper, K8sJobWrapper |

| Deployment | ExecutionTarget | RuntimeWrapper |
|------------|----------------|----------------|
| Slurm HPC | SlurmTarget | SingularityWrapper |
| Kubernetes | K8sTarget | K8sJobWrapper |
| Development | ComposeTarget | DockerWrapper |

## Gateway Routes

```
/gw/llm/*   → UMRS → mini-RiVault LiteLLM → vLLM
/gw/rag/*   → UMRS knowledge service
/gw/mcp/*   → UMRS MCP registry/tool routing → MCP execution boundary (ADR-101 MCP/local-tool sandbox policy)
```

## Security Boundaries

```
User Request
     │
     ▼
┌─────────────────┐
│  Gateway        │  ← Auth, rate limit, routing, file fetch
└────────┬────────┘
         │
         ▼
┌──────────────────────────────────────────────┐
│  UMRS                                        │
│  • Job orchestration, durable tracking       │
│  • UMRS knowledge service: retrieval/RAG     │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────┐
│  mini-RiVault (Model-Serving Security Boundary)     │
│  ┌─────────┬─────────┬───────────────────────┐      │
│  │  vLLM   │ LiteLLM │ Mounted MCP Servers   │      │
│  └─────────┴─────────┴───────────────────────┘      │
│                       │                             │
│              ┌────────▼────────┐                    │
│              │  EgressGuard    │                    │
│              └────────┬────────┘                    │
└───────────────────────┼─────────────────────────────┘
                        │ (if allowed)
               [Allowlisted External]

┌─────────────────────────────────────────────────────┐
│  Non-mounted MCP Servers (UMRS / ADR-101)           │
│  UMRS registry/tool routing; execution follows the  │
│  ADR-101 MCP/local-tool sandbox policy              │
└─────────────────────────────────────────────────────┘
```

The **UMRS knowledge service** owns retrieval/RAG outside the mini-RiVault
model sandbox. EgressGuard restricts sandbox egress to allowlisted external
destinations.
