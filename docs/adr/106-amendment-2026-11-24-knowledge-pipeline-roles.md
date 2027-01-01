# ADR-106 amendment (2026-11-24): knowledge pipeline stages on service roles

**Status:** Accepted (2026-11-24, maintainer delegation "I accept all" with the dual-mode frame; decision DEC-108W5-106AM of decisions-2026-11-24.md §2.5, written by the agent)
**Amends:** [ADR-106](106-service-model-tier.md) D-1 (role aliases) and D-10 (implicit roles), for server-side knowledge pipeline stages
**Relates to:** [ADR-108](108-level-hierarchy-worktrees-umrs-scopes.md) W5 (this is the amendment W5 names), [ADR-083](083-embedding-spaces.md) (embedding spaces, Accepted 2026-11-24), [ADR-084](084-growth-governance.md) (judgements land proposed), [ADR-116](116-knowledge-ingest-v2.md) (ingest v2), DEC-063 (one gated registry resolver), gap rows D-14, D-15, D-60

## Context

Verified on 2026-11-24 against the UMRS pin `a4ca841a`.

- **Roles are hard-coded in the ingest chain.** Knowledge extraction picks its model from `_EXTRACT_ROLE_ORDER = ("svc-fast", "svc-chat")` and avoids `("svc-vision", "svc-vision2", "svc-ocr")` (`umrs/src/umrs/jobs/knowledge_adapters.py:3203-3204`). No site file key maps a stage to a role.
- **Fronts differ.** The hosted fleet serves the `svc-*` roles on some fronts only; a stand-alone stack serves one local model and none of the roles; an institutional front may serve a different set.
- **ADR-108 W5 planned `svc-embed` with a re-embed migration** because the vector size changes. A migration would block every upgrade on a full re-embed and cannot resume.
- **Embedding spaces become a registry** (ADR-083, decision KN-3): e5-base-v2 stays the default text space; other encoders are candidates that must win the retrieval eval.

## Decision

1. **Stages declare a role.** Each server-side knowledge pipeline stage (extraction, OCR, captions, embedding) declares the role it needs: extraction `svc-fast` then `svc-chat`, OCR `svc-ocr`, captions `svc-vision`, embedding a registered ADR-083 space.
2. **Roles resolve through the site file.** A `service_roles` map in the site file maps a role to registry rows; resolution goes through `resolve_registry_endpoint` (DEC-063), so the ADR-062 class gate applies and there is one model seam. The hard-coded order becomes the map's default.
3. **A missing role is a named skip.** When a role does not resolve, the stage records `skipped: role_unavailable` with the role name, and ingest continues with the stages that can run. It never substitutes another model silently.
4. **Outputs of model stages are judgements.** OCR text and captions land as proposed (ADR-084).
5. **`svc-embed` is a new embedding space, filled by a job.** It is registered as a candidate ADR-083 space and filled by a durable, resumable per-project re-embed **job**, not a migration. Old vectors stay untouched; spaces never mix. It becomes a project default only after it wins the recorded retrieval eval; a default flip without that record is refused.

## Consequences

**Hosted service.** Fronts declare the roles they serve in their site files (r4-ops); a front without `svc-ocr` records skipped OCR stages instead of failing ingest. Re-embedding is an ordinary job per project that can stop and resume.

**Self-hosted.**
- **P1 stand-alone:** with no roles declared, ingest succeeds and lists its skipped stages; text embedding uses the bundled e5-base-v2 space with no admin step.
- **P2:** as P1, unless the user's own HPC serves models registered as rows and mapped in `service_roles`.
- **P3 institutional front:** maps whatever models it serves to roles in its own site file; nothing in code names a front.

**Cost.** One more site-file block to validate; ingest results must show skipped stages so users understand partial results.

**Not in scope.** Choosing the image↔text model (KN-7, by benchmark); an audio stage (svc-asr does not exist); flipping any default space.

## Alternatives Considered

- **Keep the hard-coded role order** — every front must serve the same roles, and stand-alone fails stages it cannot run.
- **Fall back to any available model** — silent substitution changes extraction quality without a trace.
- **Re-embed as a migration (ADR-108 W5 text)** — blocks upgrades and cannot resume.

## Rollout slices

From decisions-2026-11-24 §5: **S-W5a** (W4, role resolution through the site map and `resolve_registry_endpoint`; named skips), **S-W5b** (W5, OCR stage on `svc-ocr`, after S-D63-2), **S-W5c** (W5, captions on `svc-vision`), **S-W5d** (W5, `svc-embed` candidate space and the resumable re-embed job; registered through KN-S5).

*2026-12-25, S-W5b built (umrs #405, pin `e4a3de98`; not deployed).* The OCR stage is a `KNOWLEDGE_INGEST` job of its own, one per PDF, with the source kind `scanned_pdf`. Only the understand job may queue it; a client spec that names it is refused. A retry of the understand job finds the OCR job it queued before. The text is a separate artifact, `<name>.ocr.md`, with the model and the pages in `metadata.ocr`. Its rows are always proposed, and each chunk carries `pages`. OCR runs only for a PDF without text on any page. Limits: 50 pages and 300 s per document. What was not read is named in `skipped_stages`. There is no new switch: an empty `service_roles.knowledge_ocr` list turns the stage off, unless the server still sets the older `KNOWLEDGE_OCR_BASE_URL` or `KNOWLEDGE_OCR_MODEL`, which are read first. Without a map the stage takes a READY row of type `ocr`, else `vlm`.

## Open legs

- The retrieval eval that decides any svc-embed or me5b default flip (eval receipts).
- Per-front `service_roles` blocks in r4-ops site files **[H]**.
