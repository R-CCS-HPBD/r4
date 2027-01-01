# ADR-140: Planner-owned work graphs and bounded graph rescue

**Status:** Accepted
**Date:** 2026-12-27
**Relates to:** ADR-126 (extends D-13c; supersedes the D-29h exhaustion and size exceptions), ADR-134 (worker continuation), maintainer request of 2026-12-27

## Context

ADR-126 lets the planning seat split new work into dependency-ordered tasks, but the supervisor only gives it queued titles. A replacement cannot depend on an existing open issue, and closing a replaced issue can release its old downstream successors before every replacement finishes. Task assignments are implicit rather than part of the plan.

Issue mnagaso/r4#4709 demonstrated the retry failure: successive attempts expanded an authorization-boundary implementation from 515 to 1,066 changed lines. The measured results show reviews finding new contract defects even after hundreds of focused tests passed. ADR-126 D-29h nevertheless excluded a review rejection from graph splitting because older, ordinary review repairs usually succeeded. Those measurements remain useful for bounded fixes, but they are not a safe answer for an overgrown or exhausted graph.

The maintainer directed that the planner must build the work graph and assign its nodes; the supervisor must not decide the design of replacement tasks.

## Decision

- **D-1. The planner owns graph construction.** Its prompt receives the current open nodes, repository and implementation lane, state, and `after` edges. Its `tasks` proposals are graph nodes. `after` may name a new node by title or an existing open issue by exact unique title or `#number`. Replacement graphs are filed atomically, as before.
- **D-2. The planner assigns implementation lanes.** Every proposed node names `owner`: `client`, `server`, `contracts`, `verification`, `documentation`, or `tooling`. These are roles of the one implementing work seat, not extra agent runtimes or approvers. A missing owner defaults to repository/scope; the independent review seat is never assigned by the worker or planner as its own approver.
- **D-3. The supervisor validates and executes, never designs.** It refuses unknown edges, duplicate/ambiguous title references, invalid owners, cycles through a replaced node, partial splits, oversized nodes, and held-file overlaps. Each replacement's `roots` are derived from the replaced issue's recorded ancestry, not accepted from model output. Closing a predecessor releases a successor only after every open replacement **in every generation** of that predecessor is closed. Replacement nodes are created blocked and held with `REWRITE`, so failed relabels and restart reclamation cannot activate them accidentally. Publication is quarantined creation → confirmed original-target closure → durable pending-activation state → checked activation. A failed creation or closure activates nothing. Once every old target is confirmed closed, `autodev:activate` requests are retried idempotently from freshly read issue state until their complete graph activates. GitHub issues, settings, labels and marker comments remain the sole durable queue; no second graph store or scheduler is added.
- **D-4. Measured escape closes the old graph.** One counted `exhausted` result requires graph replanning. A counted `review_rejected` result does so when the whole kept change reaches `limits.rescue_diff_lines` (default 300) or at least `limits.rescue_growth_factor` (default 2) times the planner's nonzero estimate. Zero disables the corresponding size bound. Small bounded review fixes continue normally, preserving D-29h's successful retry path.
- **D-5. Rescue retains safety and atomicity.** A trailing infrastructure result is a free retry, never evidence for either trigger. An already published change is fixed on its PR. A replacement step is not split recursively. Two planner turns that cannot produce a valid replacement attach durable `autodev:graph-hold` state and leave the graph blocked for the maintainer; the old graph is not automatically resumed unchanged, including after a supervisor restart. A trusted retry resets that graph history for later, independent failure handling. False-premises and ordinary rewrite handling retain their existing rules.
- **D-6. Replanning is prompt but capped.** Only an unprocessed `autodev:graph-replan` request starts a planning turn without waiting for queue low water or the planning timer; an ordinary rewrite keeps its old cadence. At most one planner is in flight, and an infrastructure failure releases the graph request for retry without consuming an implementation attempt. Daily issue and model-token budgets still apply, and ordinary queue refill receives at most one slot in that turn. The planner reads the applicable ADR, current base, reviewer findings and kept diff, then constructs invariant-scoped nodes with negative tests and legacy/recovery conditions.

### Why

Autonomy needs a bounded way to recognize that its plan, not merely the latest implementation, is wrong. Replacing that graph is a planning function; encoding slices in supervisor rules would only move design errors into another layer. Explicit ownership and dependency validation allow concurrent lanes without sacrificing review, compatibility, ownership or merge gates.

## Consequences

- Security-heavy and other large tasks obtain a fresh, reviewable graph after measured escape instead of repeated growth.
- Existing successors cannot overtake a partially created replacement graph.
- More planning turns and issues may be needed for a rescue; conservative blocking remains the outcome when two replanning turns fail.
- This does not authorize implementation without tests, weaken gates, change protected merge holds, add agents outside the existing seats, or operate a live platform.

## Alternatives Considered

- **More attempts or longer turns:** continue spending context on the same defective graph; rejected.
- **Supervisor-authored fixed templates:** convenient for common cuts but makes deterministic code choose security/design semantics; rejected except for measuring trigger conditions.
- **A separate graph database or agent-team engine:** unnecessary state and ownership duplication; rejected.
- **Treat every review rejection or every large change as a split:** discards ADR-126's measured success with bounded repairs and completed code; rejected.

## Rollout-status (2026-12-27)

- D-1 to D-6 are implemented on `wave/autodev-rescue-controller`; no production service configuration or live host is changed.
- `tests/test_autodev.py` adds 22 focused regression cases (21 net after replacing the obsolete size-only test): graph compilation, existing and multi-generation inherited dependencies, invalid/ambiguous references and target authorization, assigned lanes, quarantined publication, closure/activation failure, overlapping planning requests, rescue classification, infrastructure retry, no recursive splitting, terminal hold and historical isolation.
- Full suite after review hardening: 467 passed and the same three failures reproduced on the unmodified base (host Bash diagnostic line numbering and one expected lint-finding string). No failure, gate, baseline or coverage requirement is waived by this decision. The required changed-file gate prints `ALL CHECKS PASSED` with zero warnings, including complexity ≤9 for all new/touched functions. Hosted CI remains required before landing.

## Related

- [ADR-126](126-unattended-development-line.md): development-line state, planner, attempt and merge boundaries.
- [ADR-134](134-worker-teamwork.md): measured worker reports and bounded continuation.
- Autodev operator guide.
