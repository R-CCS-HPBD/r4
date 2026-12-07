# ADR-063: De-facto answers recorded — metadata home, KG home, identity mapping, session authority

**Status:** Accepted (recording decisions the tree already made)
**Date:** 2026-09-22 (maintainer sign-off, design reset wave)
**Relates to:** ADR-043 (attempt-scoped STS), ADR-049 (ontology typed contract), ADR-057 (chat-turn authority, Proposed), gap rows D-18 / D-42 / D-55 / D-56 and §9 of [docs/R4-UMRS-GAP-ANALYSIS-2026-09-22.md](../R4-UMRS-GAP-ANALYSIS-2026-09-22.md)

## Context

The design's open-questions list asks where the knowledge graph lives, where
metadata lives, how identity maps to Slurm/k8s/S3, and where session state
lives. The implementation already answered all four de facto; the gap
analysis §9 names them "record as decided". This ADR does the recording.

## Decision

| Question | Answer (recorded) | Evidence |
|---|---|---|
| Metadata home (D-18) | **Postgres** for jobs, catalog, knowledge, sessions, trust, grants, projects, audit, A2L lineage; S3 for blobs. Accounts move from JSON files into Postgres beside projects (D-06); chat-turn authority finishes with ADR-057. | Migrations 0009–0100 |
| Knowledge-graph home (D-42) | **Postgres relational tables** (`knowledge_nodes` / `knowledge_edges` + registry 0069 + ontology 0091, transitive closure via CTE, ADR-049 leg C); no dedicated graph DB, no graph extension. | D-42 row |
| Identity mapping (D-55) | **Per target:** Slurm = per-user `slurm_account` (`--account=`) with optional per-user SSH delegation, else the UMRS service connection; S3 = attempt-scoped STS (ADR-043); k8s = service account. Impersonation-by-account, not one blanket service account. | D-55 row |
| Session authority (D-56) | The **Postgres session journal is the authority** (migration 0080); SQLite is a read-model rebuilt from it. Companion chat-turn authority completes under ADR-057; remote sessions checkpoint per turn. | D-56 row |

## Consequences

- The four design open questions close; the design document is amended in
  the same wave.
- Remaining honest tails stay tracked on their own rows: accounts→Postgres
  (D-06), remote-session rail reach for knowledge/rag (D-42 partial),
  ADR-057 rollout (D-56 partial).

## Note (2026-11-24)

*2026-11-24 (decisions-2026-11-24.md §2.1 SH-D1, SH-D2, SH-D8):* Session authority row: [ADR-057](057-chat-turn-identity-and-durable-chat-authority.md) is Accepted with D-6…D-9. The Postgres journal row owns a session wherever a journal is reachable (hosted, institutional and stand-alone UMRS alike), with an integer revision compare-and-swap (typed 409 `companionsessions.revision_conflict`) and queue claim/ack; SQLite is authoritative only when r4 has no journal. The second local store `r4/src/r4/chat_core/session_store.py` is retired. Metadata home row: D-18 stays an umbrella that closes with D-06, D-56 and D-72; no new store. Status unchanged.

## Implementation correction (2026-11-08; synchronized 2026-12-03)

*2026-11-08 ([ADR-112](112-user-hpc-accounts-gated-delegation.md) D-1/D-2):* the Identity mapping row's Slurm answer is superseded. Sites now declare service/personal access modes, one identity resolver refuses work rather than falling back to another identity, and personal runs charge the person's verified allocation; the retired optional per-user-SSH delegation is not a current execution path. The S3 attempt-scoped STS and k8s service-account answers remain unchanged. This dated correction records the accepted ADR-112 implementation truth without erasing the September baseline or changing this ADR's Accepted status.
