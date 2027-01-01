// F-16: answering a plan closes only that session's local card.
import assert from "node:assert/strict";
import { test } from "node:test";
import { initialAsks, reduceAsks } from "../webview-ui/src/state/asks.ts";

test("a local plan answer removes only the answered session's plan card", () => {
  const asks = {
    ...initialAsks,
    planConfirm: {
      answered: { request: "answer this plan", plan: "1. do it" },
      other: { request: "leave this plan open", plan: "1. wait" },
    },
  };

  const next = reduceAsks(asks, { type: "ui/planAnswer", sessionId: "answered" });

  assert.equal(next.planConfirm.answered, undefined);
  assert.deepEqual(next.planConfirm.other, asks.planConfirm.other);
});
