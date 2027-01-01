# ADR-118: Project knowledge space — contributions, review, sharing scopes and the member lifecycle

**Status:** Accepted (2026-11-24, maintainer delegation "I accept all" with the dual-mode frame; decision KN-8 of decisions-2026-11-24.md §2.2, written by the agent. It is the ADR the knowledge-sharing plan asked for as K-2, with K-3, K-4, K-6, K-7, K-8, K-12, K-14, K-15 and K-16 as its decisions)
**Date:** 2026-11-24
**Relates to:**
- [ADR-080](080-one-access-guard-shareable-resources.md) (one access guard, access lists), [ADR-086](086-circles-project-scoped-context-audience.md) (circles are audiences, not membership), [ADR-097](097-live-project-membership.md) (live membership, account cascade).
- [ADR-084](084-growth-governance.md) (tiers; D-1…D-3 Accepted 2026-11-24): agents propose, humans establish.
- [ADR-062](062-model-locality-data-class.md) (`data_class`), [ADR-050](050-visibility-and-session-history-build.md) (visibility), [ADR-093](093-retrieval-for-small-local-models.md) (retrieval lanes, `graphs=`).
- [ADR-032](032-knowledge-package-portability-contract.md) (`r4-kb` bundles), [ADR-046](046-remote-session-credential-egress.md) (the remote-session proxy).
- Plan: knowledge-sharing plan §3, §5 (K-2…K-16).
- Gap rows D-35, D-60.

## Context

Verified on 2026-11-24 against the UMRS pin `a4ca841a`.

- **Contributions exist.** Migration `0129_knowledge_artifact_contributions.sql` records who added which artifact to which graph (plan K1.2). `readable_artifact_ids` (`umrs/src/umrs/knowledge/contributions.py:341`, `api/_artifact_scope.py:64`) joins it to the graph-readable predicate, and retrieval skips hidden graphs (`api/rag_retrieve.py:262`).
- **Sharing outside the project is open to any graph writer.** `PUT /umrs/knowledge/graphs/{id}/access` (`umrs/src/umrs/api/knowledge_graphs.py:499`) lets any caller for whom `graph_writable` holds replace the access list. There is no owner check and no `data_class` gate, so one call can expose a sensitive project's graph to another project.
  *2026-11-24 (KN-S4, umrs branch `wave/kn-s4-share-gate`, not yet merged or deployed):* the graph access PUT now applies D-8. An entry the request adds that reaches outside the graph's project (another project, another project's circle, `system`, a user who is not an ADR-097 live member) needs the project row's `owner_id` or an admin **and** `data_class = non_sensitive`; an absent or unreadable project row fails closed. Kept entries and in-project audiences stay open to every writer; project-less (personal, system) graphs keep their own ladder. The refusal is `knowledgegraphs.forbidden` (403) naming the entries and the class; the response adds `effective_readers` (tier plus each entry, circle rosters resolved). The catalog access PUT (`api/scientific_catalogs.py` `set_catalog_access`) still lets any project writer share outside the project; it is not in KN-S4's lane and stays open. *2026-11-24 (KN-S4 review):* a same-project `circle:` entry counts as inside only when every member of its active roster is the project owner or a live member (an unreadable roster is outside): anyone may create a personal circle in any project and a circle manager may add any user, so `circle:<project>/<outsider>` had passed the gate on a sensitive project. Residual, not closed at share time: a circle manager can add an outsider to an already-shared circle; closing that needs a read-time check in `api/_access.py` (outside KN-S4's lane).
- **The actor is a client header.** Agent writes are recognised by `x-r4-actor` / `x-umrs-actor` (`api/_knowledge_mutation_guard.py`). A client that omits it is recorded as a user (plan K-12), so the tier guarantees are client-honest today.
- **No restriction inside a project.** Circles are audiences (ADR-086); a graph readable only by a circle within its project cannot be expressed.
- **No member lifecycle.** Nothing says what happens to a member's personal graph and contributions when they leave a project, and exports carry contributor ids unchanged.

## Decision

**D-1 The project knowledge space.** A project's knowledge is its graphs, artifacts and the contributions that link them. The contributions table is the record of who added what to which graph; every artifact listing, delete and export goes through the graph-readable predicate over it.

*2026-12-26 (umrs #424; not deployed): the project export follows this rule.*

- A bundle holds only graphs that every member may read, whoever asks for it, because every member can download it. A personal graph stays out for its owner too; it has no export of its own.
- A document travels when a contribution in such a graph holds it. Without a contribution, all nodes made of it must be in such graphs. With neither it stays out, and only the server log counts it.
- The plane scan (`GET /umrs/knowledge/reconcile` and the manifest) reads only graphs its reader may read, so a private copy of a shared document changes neither state nor counts.
- *Limit:* a fact in a shared graph whose document is only in a personal graph names that document by id and hash, for the erasure check of D-6.
- Code: `umrs/src/umrs/knowledge/bundle_graphs.py`, `plane_reconciler.py`.

**D-2 Restricted graphs (K-3).** A project graph may carry `scope=restricted`: only its ADR-080 access list, plus the project owner and admins, may read it. It ships only after every artifact path uses the graph-readable predicate. Circles stay audiences, not membership.

**D-3 Catalog lists cascade read (K-4).** A Scientific Catalog's access list grants **read** on its `member_graph_ids`. Lifecycle writes stay on each family's own ladder. *2026-12-24 (umrs #331, pin `57adde9f`): built. The grant covers project graphs of the catalog's own project; readers outside need an entry the owner or an admin confirmed while the project was `non_sensitive` (migration 0169). The catalog access PUT has the D-8 gate.*

**D-4 Who may delete (K-6).** A contributor removes their own contribution; the artifact stays while others hold it. Deleting the artifact from every graph is for the project owner, a platform admin, or the sole contributor. Anyone else gets "retract (propose)". Every delete emits a `deleted` event. *2026-12-24 (umrs #329, pin `57adde9f`): built (migration 0168).*

**D-5 Default retrieval scope (K-7).** The default stays **the project minus hidden graphs** (today's retrieve verb). "Mine + shared with me", with graph labels and a `--project-only` switch, becomes the default only after a recall and latency benchmark of cross-project fan-out with pgvector post-filtering.

**D-6 Retention and erasure (K-8).** Tombstones and events are kept. Declined proposals are purged after 90 days, with a per-project override. An admin-only, audited **redaction** path replaces content and personal identifiers with a marker for erasure requests and keeps the tombstone. *2026-12-25 (umrs #359, pin `ce9940bd`): the purge is built (migration 0173). A route to set the override and the redaction path are open.* *2026-12-25 (umrs #402, pin `e4a3de98`): the project owner or an admin sets the override with `PATCH /umrs/projects/{project_id}`, action `set_proposal_retention`, `declined_proposal_retention_days` = 1 to 36500, or null for the default of 90. A request marked as an agent's, or made inside a work-level scope, is refused. Each change writes the audit event `project.proposal_retention_changed` with the value before and after, and the project answer shows the days in effect.* *2026-12-25 (umrs #414, pin `4868a9a0`; not deployed): the redaction path is built (migration 0178). `POST /umrs/knowledge/redactions` is for an admin in person; an agent and a work-level scope are refused. The target is an artifact, a node or a person's identifier in one project. The dry run answers the counts and a digest; the real run must name that digest and gets 409 when the target changed. Content and identifiers become `[redacted]`; ids, tombstones and events stay. Database triggers refuse the same document again, whichever writer tries. A person's identifier is matched exactly, as a whole word; other spellings are listed (`similar`), never replaced, because an erasure cannot be undone. Stored export bundles of the project are deleted. Not reached: downloaded exports, backups, object versions, logs, job and run records, chats, the rag endpoint's own index, and originals in a user's bucket. The full table is in `umrs/src/umrs/knowledge/redaction.py`.* *2026-12-26 (umrs #419 and #424; not deployed): a fact can travel in a bundle without its document. Its row then names the document in `left_out_documents`: id, content hash and scan id, without name or text. A project that erased those bytes, or holds them because they name an erased person, skips the fact, its edges and its vectors. A catalog row carries the hash of its file for the same check. The working directories of exports are inside the project's export folder, so an erasure still deletes them. Limits: a server from before this change ignores the field, and a project that imported such a fact and exports it again cannot name the document.*

**D-7 Server-derived actor (K-12).** The hosted remote-session proxy stamps the agent actor itself for agent-originated calls, and server-side writes from hosted sessions take `origin_actor` from the session, not the header. A local client stays client-honest (its owner is both client and server), and the docs say so. *2026-12-25 (KN-S13 second half, umrs #403 and #406, pin `e4a3de98`; not deployed): the hosted rail sends `agent` under both actor headers and never forwards the client's. Job submits, workflow starts and plan commits record `origin_actor` on the server; a client value can only lower the tier. The ingest of a run's outputs, the understand job and the embed job inherit it, so file, entity, chunk and run-record rows land proposed. The rule holds at the store: an upsert with the agent stamp never changes an established node or edge, and the job reports the count. An agent leaves an established document of the target graph whole when it reads it otherwise, may propose it in another graph, and never supersedes an IR that is not an agent's. `knowledge_embed` is queued by the server only. ZMQ names no actor: a client there can only lower itself.* *2026-12-25 (plan slice K5, umrs #410, pin `4868a9a0`): a workflow run may name the graph its outputs go to (`graph_id`). This gives an agent no new right: the graph must exist and be writable by the person the agent acts for, and the rows land proposed. The right is asked when the run is accepted and again when each job that writes starts. If it is gone, the outputs go to no graph, because the default graph has other readers; the failed job on the run's receipt gives the reason. Below `UMRS_PROJECT_MEMBERSHIP=enforce` (ADR-097 D-4) the second check does not see that a person left the project. Open: a run that itself fails is recorded in the default graph.*

(2026-12-25: r4 marks the runs an agent starts, not only its knowledge writes: job submit, commit and reproduce, workflow trigger and commit, and run-definition trigger, from the assistant's tools and shell, loops, team plans, research agents and every step of an `r4 agent run` plan. A run that a person approved stays the agent's: the approval allows it, the agent is its author (ADR-084 D-2). Code: `r4/src/r4/actor.py`; the server half is UMRS #403.)

**D-8 Sharing outside the project (K-14).** Only the project owner or a platform admin may add an audience outside the project, and only when the project's `data_class` allows it; a restricted class is refused by name. The response shows the effective readers, circle rosters included. This is pulled forward as a security fix (slice KN-S4).

*Read side (2026-11-24, slice KN-S4b).* The write-time gate sees a circle's roster only when the share is made, and a circle manager may add any user afterwards. So at read time an entry naming a circle of the graph's own project (`circle:<project>/<c>` on a graph of `<project>`) admits a reader only while that reader is inside the project: verified into it, an ADR-097 live member (its owner included) or an admin; unreadable membership is outside. `user:`, `project:`, `system` entries and circles of another project are unchanged. An owner who means to admit an outsider names them (`user:`), through the D-8 gate. Code: `umrs/src/umrs/api/_access.py` (`graph_access_admits`, `project_insider`), the one rule for the registry routes, listings, proposal stats, K3 graph selection and retrieval. *2026-12-25 (umrs #402, pin `e4a3de98`):* on a graph without a `project_id` (a personal graph), an entry `circle:<p>/<c>` admits a reader only while that reader is inside `<p>`, by the same test; unreadable membership is outside. Before, the roster alone decided, also for a person who had left `<p>`. `effective_readers` lists such roster members as `not_admitted`. Correction of the text of 2026-11-24: legacy project-kind rows without a project do not depend on their entries; the tier ladder lets every signed-in caller read them.

**D-9 A member leaves (K-15).** Their personal graph in that project is frozen (owner and admin read only); their contributions stay attributed; nothing is deleted automatically. Erasure goes only through D-6 redaction. The step follows the ADR-097 account cascade.

**D-10 Contributors in exports (K-16).** `r4-kb` bundles pseudonymize contributor ids by default; real ids only with the contributor's recorded consent. Every bundle carries an export-control label (gap D-40).

**Not decided here.** K-5 (project owners add members) belongs to the multisite W1 identity decision; K-11 (project-id cleanup) is a maintainer-run migration after a dry run; K-9 (RO-Crate/PROV export), K-10 (router default) and K-13 (external search, already behind a default-off flag) stay with the plan.

### Why

- D-8 closes an exfiltration path that exists today with one request.
- D-1/D-4 give every member a truthful answer to "who added this, and may I remove it".
- D-5 avoids a recall regression before it is measured.
- D-7 makes the tier rule (ADR-084) hold for hosted agents without trusting their headers.

## Consequences

**Hosted service.** The share gate (D-8) is a behaviour change on every front: a non-owner writer who shares outside the project gets 403. Its converge waits for a dry run of today's access lists **[H]**. Hosted agent writes land proposed even without the header (D-7).

**Self-hosted.**
- **P1 stand-alone:** one human is owner and admin, so D-8 never blocks them (acceptance of KN-S4: "stand-alone single owner can share"); D-7 is client-honest by construction.
- **P2:** as P1.
- **P3 institutional front:** the same rules as the hosted fleet, with the institution's own owners and admins; the redaction path is its own admin's act.

**Cost.** A `scope` flag, a cascade rule, a purge job and a pseudonymizing export path. Restricted graphs wait for the predicate to cover every artifact path.

## Alternatives Considered

- **Keep the writer-only access PUT** — any writer can move sensitive knowledge out of the project.
- **Restriction by circle membership** — circles are audiences (ADR-086); making them membership would fork the access model.
- **"Mine + shared with me" by default now** — unmeasured recall loss on cross-project fan-out.
- **Hard delete on member removal** — loses attribution and others' work; redaction covers erasure.
- **Real contributor ids in exports** — personal data leaving the site without consent.

## Rollout slices

From decisions-2026-11-24 §5: **KN-S4** (W1, D-8), **KN-S1** (W1, reads never write, the read side this ADR's listings rely on), **KN-S13** (W2, D-7 server-stamped actor plus tier badges). The remaining decisions (D-2, D-3, D-4, D-5 benchmark, D-6, D-9, D-10) are the knowledge-sharing plan's waves K2 and K4; they are not sliced in §5.

## Open legs

- **[H]** The access-list dry run before the KN-S4 converge; the K-11 migration; the K1.2 contributions backfill.
- The recall and latency benchmark that gates D-5.

## Related

- decisions-2026-11-24.md §2.2 KN-1, KN-6, KN-8; §4; §5
- knowledge-sharing-plan-2026-10-24.md
