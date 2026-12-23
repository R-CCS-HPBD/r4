# Appendix E — Glossary

| Term | Definition |
|------|-----------|
| **a2l** | Audio-to-LLM module for speech-based interaction with the platform |
| **Companion** | `r4 companion` — JS/Ink terminal-based interactive chat UI |
| **ComposeTarget** | ExecutionTarget implementation for Docker Compose (dev/test) |
| **Context Pack** | Assembled context (summary + recent messages + memory) for LLM requests |
| **Context Store** | UMRS subsystem for durable conversation history, summaries, and memory |
| **Durable Job** | A crash-safe Job/Attempt tracked in Postgres with retry semantics |
| **EgressGuard** | Mandatory proxy controlling all outbound network access from mini-RiVault |
| **Endpoint** | A model endpoint running in the mini-RiVault model sandbox, providing model inference and access to approved MCP tools. See **mini-RiVault** |
| **Execution Authority** | Immutable label (`slurm`, `k8s`, `compose`) assigned once per job |
| **ExecutionTarget** | Abstraction for resource allocation (SlurmTarget, K8sTarget, ComposeTarget) |
| **Gateway** | Platform proxy handling auth, routing, rate-limiting, and auditing |
| **GenAI** | UMRS deployment name |
| **HPC** | High-Performance Computing — primary deployment target (Slurm/Singularity) |
| **K8sTarget** | ExecutionTarget implementation for Kubernetes |
| **Knowledge service** | UMRS-owned service that turns documents into passages and knowledge graphs, and provides search over them. It is not the Object pipeline that indexes bucket files. |
| **LiteLLM** | OpenAI-compatible proxy in front of vLLM, providing model routing |
| **MCP** | Model Context Protocol — standard for tool-calling server integration |
| **Mini-RiVault** | Older spelling for the model sandbox. See **mini-RiVault** |
| **mini-RiVault** | UMRS's model sandbox for model execution and MCP tools provided by the MCP servers explicitly mounted into an endpoint. Only ADR-061's `model-server` profile is the mini-RiVault profile; it is the model-serving sandbox, not a general execution sandbox. Local stdio MCP servers belong to the R4 session add-on, while hardware MCP servers run on trusted hosts and are reached through UMRS. Workflow jobs and agent sessions have their own sandboxes: workflow jobs use scheduler-managed isolation, while agent sessions belong to the optional R4 session add-on. It is not the UMRS server, the R4 client, or a name for the whole platform. |
| **Model Registry** | UMRS subsystem for model metadata, ACLs, staging, and download jobs |
| **ModelRef** | Typed reference to a model location (`filesystem_path`, `pvc_ref`, `hf_repo_ref`) |
| **OIDC** | OpenID Connect — identity federation for enterprise SSO |
| **Object pipeline** | UMRS-owned pipeline that turns files in a bucket into vectors through a model. It uses buckets `X`, `X-vector`, and `X-output`. It is not the Knowledge service or a general-purpose workflow. |
| **Pipeline SDK** | Local Python SDK for building multi-step data processing pipelines. For bucket indexing, see **Object pipeline** |
| **Plugin** | User-defined computation unit registered and executed through UMRS |
| **Presigned URL** | Time-limited, unguessable S3 URL for file access without credentials |
| **R4** | R4 is the optional client for UMRS, with a CLI, an SDK, and agents. It is not the UMRS server, and UMRS can run models without it. |
| **R4 session add-on** | The R4 session add-on is the optional server package `umrs-r4` that hosts agent sessions. It is not the R4 client or a required part of UMRS. |
| **r4** | The CLI command and Python package for the optional client. See **R4** |
| **r4-contracts** | Shared DTOs and schemas between R4 and other packages |
| **RAG** | Retrieval-Augmented Generation — document-aware LLM responses. For document ingestion and search, see **Knowledge service** |
| **Reconciler** | UMRS component that recovers in-flight jobs after server restart |
| **RiVault** | Legacy identifier retained in `helm/rivault` and `rivault-*` names, not the platform's logical role or identity. The server is **UMRS**, the deployment name is **GenAI**, and the model sandbox is **mini-RiVault** |
| **RuntimeWrapper** | Abstraction for container launch inside an allocation |
| **SingularityWrapper** | RuntimeWrapper implementation for Singularity/Apptainer containers |
| **SlurmTarget** | ExecutionTarget implementation for Slurm HPC job scheduler |
| **Source** | External LLM provider (OpenAI, Gemini, etc.) registered via `r4 source` |
| **Tier** | Endpoint ownership level: `system`, `project`, or `user` |
| **UMRS** | Unified Model Runtime Service — the server owning the data plane, orchestration, and storage |
| **vLLM** | High-performance LLM inference engine running inside mini-RiVault |
| **Workflow** | Server-side registered computation graph uploaded via `r4 workflow upload` |
| **ZMQ** | ZeroMQ — data-plane transport for file and binary operations |
