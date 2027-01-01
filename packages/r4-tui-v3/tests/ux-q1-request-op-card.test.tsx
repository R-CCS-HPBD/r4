/**
 * UX-Q1 (ui-overhaul-plan-2026-11-24 §7, wave 1a): the `request-op` card
 * shows its one gate line only. The catch-all branch of the card view did
 * not list `request-op`, so every answered approval also printed the card
 * type and its payload as raw JSON under the gate line.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { MgmtCardView } from "../src/components/mgmt-card";
import { actions, resetWorkspace } from "../src/stores";
import type { MgmtCard } from "../src/types";

beforeEach(() => {
  process.env.R4_TUI_BACKEND = "offline";
  resetWorkspace();
  actions.closeAllOverlays();
});
afterEach(() => {
  resetWorkspace();
});

async function frameOf(card: MgmtCard): Promise<string> {
  const setup = await testRender(() => <MgmtCardView card={card} />, { width: 100, height: 12 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

test("a request-op card shows the gate line and no raw JSON", async () => {
  const frame = await frameOf({
    v: 1,
    type: "request-op",
    payload: { tool: "shell_exec", decision: "once", subject: "$ make test", at: "2026-11-24T00:00:00.000Z" },
  });
  // UX review 2026-12-30 (rubric-29): the line keeps the command; "gate"
  // is not a word the person uses.
  expect(frame).toContain("✓ approved once");
  expect(frame).toContain("shell_exec · $ make test");
  expect(frame).not.toContain("gate");
  expect(frame).not.toContain('"decision"');
  expect(frame).not.toContain("{");
  expect(frame).not.toContain("☰ request-op");
});

test("an unknown card type still falls back to its payload", async () => {
  const frame = await frameOf({ v: 1, type: "mystery", payload: { answer: 42 } });
  expect(frame).toContain("☰ mystery");
  expect(frame).toContain('"answer":42');
});
