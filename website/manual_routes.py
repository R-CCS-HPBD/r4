"""Route map for the static R4 + UMRS manual.

Source Markdown remains canonical. This file controls presentation order and
which dated material receives an explicit operational-reference warning.
"""

SECTION_ORDER = [
    "start",
    "concepts",
    "guide",
    "research",
    "reference",
    "operations",
    "developers",
    "status",
]

SECTIONS = {
    "start": {
        "title": "Get started",
        "description": "Install R4, understand the platform, authenticate and complete your first research tasks.",
    },
    "concepts": {
        "title": "Concepts & architecture",
        "description": "The R4/UMRS ownership model, target design, protocol, security boundaries and shared vocabulary.",
    },
    "guide": {
        "title": "Researcher guide",
        "description": "Day-to-day console, companion, project, model, workflow, vision and MCP tasks.",
    },
    "research": {
        "title": "Research & knowledge",
        "description": "RAG, knowledge graphs, Scientific Catalogs, autonomous research and remote research sessions.",
    },
    "reference": {
        "title": "CLI, SDK & API reference",
        "description": "Exact client commands, Python interfaces, HTTP lanes, protocol, environment variables and function status.",
    },
    "operations": {
        "title": "Operations & deployment",
        "description": "Stand-alone bring-up, deployment profiles, user administration, UMRS operations and production readiness.",
    },
    "developers": {
        "title": "Architecture & contributors",
        "description": "Code-map orientation, documentation governance, developer onboarding and architecture decisions.",
    },
    "status": {
        "title": "Current state & design gaps",
        "description": "Current platform evidence, the canonical D-row gap analysis and the distinction between code and rollout.",
    },
}

DATED = "Dated operational reference. It may describe pre-design-reset components or retired topology. Use the current design, newest ADR rollout and deployed-site configuration to resolve any conflict."

# url, source, section, description, optional warning
ROUTES = [
    # Get started
    (
        "start/introduction.html",
        "docs/getting-started/introduction.md",
        "start",
        "What R4 + UMRS is, who it serves and how a research project moves through the platform.",
        None,
    ),
    (
        "start/onboarding.html",
        "docs/user-manual/00-onboarding.md",
        "start",
        "Administrator account creation followed by the researcher's first login.",
        None,
    ),
    (
        "start/quickstart.html",
        "docs/user-manual/02-quickstart.md",
        "start",
        "Install the client, authenticate and reach a working model in minutes.",
        None,
    ),
    # The older undated platform quickstart is intentionally not published as current.
    (
        "start/authentication.html",
        "docs/user-manual/03-authentication.md",
        "start",
        "API-key, OIDC and connection-profile authentication.",
        None,
    ),
    (
        "start/troubleshooting.html",
        "docs/getting-started/troubleshooting.md",
        "start",
        "Diagnose common installation, authentication, console, transport and deployment problems.",
        DATED,
    ),
    # Concepts and architecture
    (
        "concepts/platform.html",
        "docs/R4-UMRS-DESIGN.md",
        "concepts",
        "Canonical target design: R4, UMRS, Scientific Catalog, research loop, MCP and deployment topology.",
        "This is the canonical target adopted 2026-09-22, not an implementation-status claim. Use the gap analysis and newest ADR rollouts for current behavior.",
    ),
    (
        "concepts/architecture.html",
        "ARCHITECTURE.md",
        "concepts",
        "Target architecture and the repository locations that implement each platform pillar.",
        None,
    ),
    (
        "concepts/security.html",
        "docs/architecture/design/security.md",
        "concepts",
        "Security architecture, trust boundaries, transport, isolation, storage and tool access.",
        DATED,
    ),
    (
        "concepts/glossary.html",
        "docs/architecture/design/glossary.md",
        "concepts",
        "Canonical platform terms and the relationship between design and implementation vocabulary.",
        None,
    ),
    # Researcher guide
    (
        "guide/chat-companion.html",
        "docs/user-manual/04-chat.md",
        "guide",
        "One-shot chat, streaming, companion operation and session interaction.",
        "Mixed-date chapter. References to the retired JS/Ink companion UI are historical; use the separate Console v3 reference for the current interactive surface.",
    ),
    (
        "guide/console.html",
        "docs/r4/TUI_REFERENCE.md",
        "guide",
        "Current Console v3 routes, keyboard controls, slash commands, sessions and approvals.",
        None,
    ),
    (
        "guide/projects-models.html",
        "docs/user-manual/05-projects-models.md",
        "guide",
        "Project lifecycle, data classes, model discovery, staging and registration.",
        None,
    ),
    (
        "guide/endpoints.html",
        "docs/user-manual/06-endpoints.md",
        "guide",
        "Provision, inspect, share and manage institutional and external model endpoints.",
        None,
    ),
    (
        "guide/mcp-tools.html",
        "docs/user-manual/08-mcp.md",
        "guide",
        "Discover, register, package and safely invoke Model Context Protocol tools.",
        None,
    ),
    (
        "guide/workflows-jobs.html",
        "docs/user-manual/09-workflows-jobs.md",
        "guide",
        "Author workflows, trigger durable runs, inspect jobs and use the pipeline SDK.",
        None,
    ),
    (
        "guide/vision.html",
        "docs/user-manual/10-vision.md",
        "guide",
        "Vision endpoints, asynchronous tasks and SAM3, MAE and custom model workflows.",
        None,
    ),
    (
        "guide/sources.html",
        "docs/user-manual/11-sources.md",
        "guide",
        "Route among institutional, local and explicitly permitted OpenAI-compatible providers.",
        None,
    ),
    (
        "guide/agent-search-teams.html",
        "docs/user-manual/12-ask.md",
        "guide",
        "Agentic tasks, multi-step search and multi-agent collaboration.",
        None,
    ),
    # Unvalidated demo tours are intentionally held out of the launch documentation.
    # Research and knowledge
    (
        "research/rag.html",
        "docs/user-manual/07-rag.md",
        "research",
        "Upload documents, build retrieval indexes and ask evidence-grounded questions.",
        None,
    ),
    (
        "research/autonomous-loop.html",
        "docs/user-manual/26-autonomous-research.md",
        "research",
        "Create a project, seed knowledge, start and supervise an autonomous research loop.",
        "Refreshed section-by-section on 2026-09-24, not wholly revalidated today. Publication delivery and several governed plan features remain open in the gap register.",
    ),
    (
        "research/knowledge.html",
        "docs/user-manual/27-knowledge-management.md",
        "research",
        "Explore, query, verify, export and restore project knowledge and Scientific Catalog material.",
        "Refresh scope is section-specific: export/import sections were revised 2026-09-24 and ingest-model notes added 2026-11-12/13. Earlier sections keep their original verification date.",
    ),
    (
        "research/knowledge-visibility.html",
        "docs/user-manual/28-knowledge-catalogue-visibility.md",
        "research",
        "Knowledge planes, visibility scopes, operation modes, ontology and write flows.",
        DATED,
    ),
    # The retired separate-A2L-sidecar guide is intentionally not presented as current.
    (
        "research/remote-sessions.html",
        "docs/user-manual/30-frontend-venue.md",
        "research",
        "Remote companion workers, sealed sources, web policy, checkpoints and durable approvals.",
        "Availability depends on an enabled front-end venue. The chapter's 'available since' statement is not a current deployment receipt.",
    ),
    (
        "research/hpc-accounts.html",
        "docs/user-manual/31-own-hpc-accounts.md",
        "research",
        "Use your own HPC login and allocation through signed, gated delegation and grants.",
        "This chapter deliberately mixes merged, staged, undeployed and acceptance-pending status lines. Do not present every gated-delegation function as live for every researcher.",
    ),
    # Reference
    (
        "reference/cli.html",
        "docs/user-manual/13-cli-reference.md",
        "reference",
        "Complete R4 command tree, ownership boundaries, flags and task-oriented examples.",
        None,
    ),
    (
        "reference/sdk.html",
        "docs/user-manual/14-sdk-reference.md",
        "reference",
        "Python SDK installation, client methods, sub-clients and integration examples.",
        None,
    ),
    (
        "reference/api.html",
        "docs/architecture/design/apis.md",
        "reference",
        "Edge routes, UMRS families and v1-stable, v1beta and internal lanes.",
        None,
    ),
    (
        "reference/protocol.html",
        "docs/R4-UMRS-PROTOCOL.md",
        "reference",
        "Versioned R4–UMRS protocol, ZeroMQ handshake, HTTP lanes and bridge contracts.",
        None,
    ),
    (
        "reference/environment.html",
        "docs/user-manual/appendix-b-env-vars.md",
        "reference",
        "Environment variables grouped by client, server, deployment and runtime component.",
        DATED,
    ),
    # Operations and deployment
    (
        "operations/standalone.html",
        "deploy/standalone/README.md",
        "operations",
        "Run the whole R4 + UMRS platform on one host and register it as an R4 source.",
        None,
    ),
    (
        "operations/standalone-manual.html",
        "docs/user-manual/29-standalone-deployment.md",
        "operations",
        "Detailed prerequisites, one-command bring-up, registration and known stand-alone limitations.",
        "Contains dated tests and some older image-availability claims. The stand-alone operator README and newest ADR rollout take precedence; development/evaluation use does not imply sensitive-data readiness.",
    ),
    (
        "operations/deployment.html",
        "docs/user-manual/16-deployment.md",
        "operations",
        "Deployment modes, prerequisites and site-profile concepts.",
        DATED,
    ),
    (
        "operations/docker.html",
        "docs/user-manual/17-docker-deployment.md",
        "operations",
        "Local Docker or Podman Compose deployment.",
        DATED,
    ),
    (
        "operations/hpc.html",
        "docs/user-manual/18-hpc-deployment.md",
        "operations",
        "HPC deployment concepts and scheduler integration; legacy Singularity detail is dated.",
        DATED,
    ),
    (
        "operations/kubernetes.html",
        "docs/user-manual/19-k8s-deployment.md",
        "operations",
        "Kubernetes deployment and operational configuration.",
        DATED,
    ),
    (
        "operations/users-access.html",
        "docs/user-manual/20-user-management.md",
        "operations",
        "Enroll users, issue tokens, bind Slurm accounts and manage project membership.",
        None,
    ),
    (
        "operations/umrs.html",
        "docs/user-manual/21-umrs-operations.md",
        "operations",
        "UMRS server management, diagnostics, monitoring and maintenance.",
        DATED,
    ),
    (
        "operations/admin-guide.html",
        "docs/admin/admin-guide.md",
        "operations",
        "Administrator deployment, configuration, identity, monitoring and backup guide.",
        DATED,
    ),
    (
        "operations/readiness.html",
        "docs/admin/operations/PRODUCTION_READINESS_GATE.md",
        "operations",
        "Production-readiness checks and the evidence expected before operation.",
        DATED,
    ),
    (
        "operations/platform-contract.html",
        "PLATFORM_CONTRACT.md",
        "operations",
        "Operational transport, storage, authentication and deployment contracts.",
        DATED,
    ),
    # Developers and architecture governance
    (
        "developers/documentation-map.html",
        "docs/README.md",
        "developers",
        "Canonical documentation reading order, source precedence and status vocabulary.",
        None,
    ),
    (
        "developers/onboarding.html",
        "docs/onboarding/developer.md",
        "developers",
        "Developer setup, first green gate, test workflow and contribution conventions.",
        None,
    ),
    (
        "developers/adrs.html",
        "docs/adr/README.md",
        "developers",
        "Architecture Decision Records, their current status and dated rollout evidence.",
        None,
    ),
    # Current state and gaps
    (
        "status/current-state.html",
        "docs/R4-UMRS-PLATFORM-OVERVIEW.md",
        "status",
        "Implementation snapshot verified 2026-09-22, where code lives and the durable planes, with later dated notes.",
        "This is a named implementation snapshot with a 2026-09-22 basis, not a live-status audit. Use the current gap rows and newest ADR rollout evidence for newer behavior.",
    ),
    (
        "status/gap-analysis.html",
        "docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md",
        "status",
        "Canonical D-row comparison between target design and current source-tree evidence.",
        "Use row-level statuses and the function catalogue's aggregates. Top-level summary counts can lag later D-row additions and reopenings.",
    ),
]
