/**
 * The console view contract, v1: six nouns and the seq-numbered ops that
 * build them (UI overhaul plan 2026-11-24, sections 3.1 and 3.2; ADR-119).
 *
 * The types are generated. `types.gen.ts` comes from
 * `contracts/view/v1/view.schema.json`; after a schema change run
 * `python scripts/view_contract_gen.py --write`. This file re-exports them
 * and adds the one place where the folded state is narrower than the wire.
 *
 * Read side only: sending a turn, answering an Ask or stopping a Task goes
 * through the existing bridge RPCs and owner routes, never through an op.
 */

import type { Ask as WireAsk } from "./types.gen";

export * from "./types.gen";

/** An Ask in the folded state. `openedAt` is optional on the wire; the
 * reducer always sets it (from the Ask, or from the `at` of the op that
 * carried it), so "the oldest open Ask" has an order. */
export interface Ask extends WireAsk {
  openedAt: number;
}
