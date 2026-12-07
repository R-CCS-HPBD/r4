# R4 + UMRS — Introduction

> **Audience:** New users, evaluators, management, new developers
> **Status:** Design baseline 2026-09-22; targeted corrections verified 2026-12-03 (rewritten from [the design](../R4-UMRS-DESIGN.md))

---

## What it is

**Work in R4. Run through UMRS. Reuse what your group learns.**

<ol class="doc-step-flow" aria-label="R4 + UMRS in one view">
  <li data-owner="You">
    <span class="doc-step-flow__owner">You bring</span>
    <strong>Your science</strong>
    <span>Materials · tools · compute · goals</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">R4 · your workspace</span>
    <strong>Ask and supervise</strong>
    <span>Chat · agents · workflows · review</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">UMRS · infrastructure</span>
    <strong>Run the heavy work</strong>
    <span>Models · jobs · storage on your infrastructure</span>
  </li>
  <li data-owner="Catalog">
    <span class="doc-step-flow__owner">Scientific Catalog</span>
    <strong>Reuse the learning</strong>
    <span>Sources · knowledge graph · skills · provenance</span>
  </li>
</ol>

R4 + UMRS is for scientists who use HPC, GPU, imaging, robotics or instrument
workflows. You do not need to build an AI ingestion stack: the platform makes
your group's own knowledge and tools available to AI agents while keeping the
heavy work on institutional infrastructure.

## The problem it removes

A general-purpose assistant knows the public literature and nothing about
your group. Your group carries three kinds of knowledge it cannot reach:

| Kind of knowledge | Examples | What the agent needs |
|---|---|---|
| Domain materials | papers, theses, lab notes, datasets, measurement logs, images, video | ingestion into a retrieval index, a vector store and a knowledge graph |
| Tacit know-how | how this group runs an experiment, which parameters matter, what failure looks like | skills and a knowledge graph that capture procedures and relationships |
| Dedicated tools | robot controllers, instrument APIs, HPC job scripts, in-house analysis codes | custom MCP servers so the agent can call them safely |

Building that pipeline is a specialist engineering job most groups cannot
staff. The platform provides it as a product: you supply materials and
answer questions; the platform turns them into a **Scientific Catalog** the
agents can use, and keeps the catalog growing as you work.

## The pieces

| Piece | What it is | Where it runs |
|---|---|---|
| **R4** | The side you work in: a terminal console, the agent harness, skills, context control, multi-agent teams, local and remote sessions, projects and workflows, and the autonomous research loop. | Your workstation; remote sessions on the cluster front-end. |
| **UMRS** | The backbone behind it: accounts, secure data transfer, job and session scheduling, self-deployed LLM / Vision / VLM servers in sandboxes on the GPU cluster, S3 and Postgres + pgvector storage, the MCP registry. | The cluster front-end, dispatching to Slurm / Kubernetes / Podman. |
| **Scientific Catalog** | A portable bundle of everything a domain or project knows: materials, retrieval index and vectors, knowledge graph, skills, MCP server definitions, metadata. Exportable to share with other groups. | Built through R4 and UMRS; stored behind UMRS. |
| **Custom MCP servers** | Your tools wrapped once with Hatch. Local/Hatch and the default front-end runtimes are available today; a dedicated trusted host wired to an instrument remains a target, not a freely selectable runtime. | Local or front-end today; dedicated trusted host is still open. |

Projects are **sensitive by default**. Sensitive projects are restricted to
institutionally operated or site-allowlisted inference and loopback models;
public providers are refused. A project explicitly classified
`non_sensitive` may instead use public providers locally with the user's own
key or through the UMRS inference proxy. The stand-alone deployment documents
a separate `non_sensitive` default for its newly created projects.

## How a project moves through the platform

<ol class="doc-step-flow" aria-label="A research project in four stages">
  <li data-owner="R4">
    <span class="doc-step-flow__owner">Set up</span>
    <strong>Create and connect</strong>
    <span>Get an account → create a project → connect domain tools</span>
  </li>
  <li data-owner="UMRS">
    <span class="doc-step-flow__owner">Build knowledge</span>
    <strong>Import your material</strong>
    <span>Papers, protocols and data become searchable project knowledge</span>
  </li>
  <li data-owner="R4">
    <span class="doc-step-flow__owner">Research</span>
    <strong>Work, review, repeat</strong>
    <span>Agents run tasks; you review results and guide the research loop</span>
  </li>
  <li data-owner="Catalog">
    <span class="doc-step-flow__owner">Reuse and share</span>
    <strong>Carry knowledge forward</strong>
    <span>Review the output and export the catalog for another group</span>
  </li>
</ol>

**Available today:** account and project setup, material ingestion, MCP tools,
assisted tasks and the server-hosted research loop. **Still target design:** a
single fully portable Catalog object, every ask-the-scientist policy and
Catalog-grounded paper drafting. See
[the gap analysis](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md) for the exact state
of each capability.

## Try it

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
                                     # r4 and umrs from the newest release
                                     #   (macOS, Linux, Windows inside WSL2)
export PATH="$HOME/.local/bin:$PATH"
r4 auth login --api-key <TOKEN>      # token from your administrator
                                     #   …also adopts your server-visible
                                     #   projects (owned ∪ circle-affiliated)
                                     #   into this machine's registry
r4 tui install && r4 console         # the console
r4 project create mylab              # local project record
r4 project register mylab            # durable UMRS project
r4 project switch mylab              # do not inherit a token's old project
r4 project import ./papers           # ingest → understand → embed → verify
r4 knowledge ls                      # inspect the imported material
r4 chat "Summarise our standard defect-analysis protocol"
```

Full walkthroughs: [Quickstart](../QUICKSTART.md), [User guide](user-guide.md),
[Knowledge management](../user-manual/27-knowledge-management.md),
[Autonomous research](../user-manual/26-autonomous-research.md).

## Where next

- The design in full: [R4-UMRS-DESIGN.md](../R4-UMRS-DESIGN.md)
- What runs today: [R4-UMRS-PLATFORM-OVERVIEW.md](../R4-UMRS-PLATFORM-OVERVIEW.md)
- Operating a deployment: [Deployment overview](../user-manual/16-deployment.md), [stand-alone stack](../../deploy/standalone/README.md)
- Contributing: [CONSTITUTION.md](../../CONSTITUTION.md), [CONTRIBUTING.md](../../CONTRIBUTING.md)
