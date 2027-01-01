/**
 * Wave C slice B — plan card verbs + plan-mode state semantics.
 */

import { describe, expect, test, beforeEach } from "bun:test";
import { planKeyAction } from "../src/lib/plan-card-model";
import { setWorkspace, workspace } from "../src/stores";

// UX review 2026-12-30 (D1): the card's single-letter verbs a / m / e / n
// are gone (planVerbToAction): the composer stays live under the card, so a
// letter is the start of a sentence. The card is a marked list.
describe("plan card keys", () => {
  const idle = { selected: "ask" as const, draftEmpty: true, guarded: false };
  test("no letter answers the card", () => {
    for (const key of ["a", "m", "e", "n", "y", "x"]) {
      expect(planKeyAction(key, idle)).toEqual({ kind: "pass" });
    }
  });
  test("Enter confirms the marked row; the arrows mark; Esc keeps planning", () => {
    expect(planKeyAction("return", idle)).toEqual({ kind: "confirm", row: "ask" });
    expect(planKeyAction("down", idle)).toEqual({ kind: "select", row: "auto" });
    expect(planKeyAction("return", { ...idle, selected: "auto" })).toEqual({ kind: "confirm", row: "auto" });
    expect(planKeyAction("escape", idle)).toEqual({ kind: "confirm", row: "keep" });
  });
});

describe("plan awaiting state", () => {
  beforeEach(() => {
    setWorkspace("planAwaitingConfirmation", false);
    setWorkspace("planPendingRequest", "");
  });

  test("pending request arrives non-empty when awaiting", () => {
    // Contract: TUI never renders the card for an empty queue, so no compound
    // decision renders accidentally.
    setWorkspace("planAwaitingConfirmation", true);
    setWorkspace("planPendingRequest", "refactor auth");
    expect(workspace.planAwaitingConfirmation).toBe(true);
    expect(workspace.planPendingRequest).toBe("refactor auth");
  });
});
