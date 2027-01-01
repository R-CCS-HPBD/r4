/**
 * UX review 2026-12-30 (tui-classic-rubric-29): the transcript keeps what
 * was approved or answered. On the base the record was "◔ gate approved
 * (once) · shell_exec" or "◔ gate rejected · shell_exec": no command, the
 * same glyph and colour for both outcomes; an answered question left no
 * line at all.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { MgmtCardView } from "../src/components/mgmt-card";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { respondToolApproval, resetApprovalMirrorsForTests } from "../src/bridge/approval-bridge";
import { askUserRecord, respondAskUser } from "../src/bridge/ask-user-bridge";
import { approvalSubject } from "../src/lib/approval-preview";
import { requestOpLine } from "../src/lib/mgmt-card-format";
import type { MgmtCard } from "../src/types";

beforeEach(() => {
  process.env.R4_TUI_BACKEND = "offline";
  resetWorkspace();
  actions.closeAllOverlays();
  resetApprovalMirrorsForTests();
  setCompanionBridgeForTests({
    request: async () => ({}),
    respondApproval: () => undefined,
    respondAskUser: () => undefined,
    on: () => undefined,
  } as never);
});
afterEach(() => {
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

const records = () =>
  workspace.chatMessages.filter((m) => m.mgmtCard?.type === "request-op").map((m) => m.mgmtCard!);

function answer(decision: "once" | "always" | "reject", description: string): MgmtCard {
  actions.setAmbientCardsEnabled(true);
  actions.openToolApproval({ id: `${decision}-1`, tool: "shell_exec", description, sessionApprovalAllowed: true });
  expect(respondToolApproval(decision)).toBe(true);
  return records().at(-1)!;
}

async function frameOf(card: MgmtCard): Promise<string> {
  const setup = await testRender(() => <MgmtCardView card={card} />, { width: 100, height: 6 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

describe("the record of an answered approval", () => {
  test("it keeps the command", async () => {
    const card = answer("once", "Run shell command: echo fixture-approval-probe");
    expect((card.payload as { subject?: string }).subject).toBe("$ echo fixture-approval-probe");
    const frame = await frameOf(card);
    expect(frame).toContain("approved once · shell_exec · $ echo fixture-approval-probe");
  });

  test("approved and rejected differ by glyph and words, and neither says 'gate'", async () => {
    const ok = await frameOf(answer("once", "Run shell command: make test"));
    const no = await frameOf(answer("reject", "Run shell command: make test"));
    expect(ok).toContain("✓ approved once");
    expect(no).toContain("✗ rejected · shell_exec · $ make test");
    expect(ok).not.toContain("✗");
    expect(no).not.toContain("✓");
    expect(ok + no).not.toContain("gate");
    expect(requestOpLine({ tool: "t", decision: "once" }).glyph).not.toBe(requestOpLine({ tool: "t", decision: "reject" }).glyph);
  });

  test("a session grant says so; a long command says how much more there was", async () => {
    const frame = await frameOf(answer("always", "Run shell command: echo one\necho two\necho three"));
    expect(frame).toContain("approved for this session");
    expect(frame).toContain("$ echo one (+2 more rows)");
    expect(approvalSubject({ tool: "file_write", description: "Write file: src/a.py" })).toBe("path src/a.py");
  });

  test("an older record without the command still reads", () => {
    expect(requestOpLine({ tool: "shell_exec", decision: "yes" })).toEqual({
      approved: true,
      glyph: "✓",
      status: "approved",
      subject: "shell_exec",
    });
  });
});

describe("the record of an answered question", () => {
  const notices = () => workspace.chatMessages.filter((m) => m.role === "system").map((m) => m.content);

  test("the chosen answer is in the transcript", () => {
    actions.openAskUser({ id: 5, question: "Which velocity model?", options: ["PREM", "ak135"] });
    respondAskUser("ak135");
    expect(workspace.askUser).toBeNull();
    expect(notices()).toContain('you answered "Which velocity model?": ak135');
  });

  test("a cancelled question says no answer was sent", () => {
    actions.openAskUser({ id: 6, question: "Which velocity model?", options: [] });
    respondAskUser(null);
    expect(notices()).toContain('no answer sent to "Which velocity model?" (cancelled)');
    expect(askUserRecord("  ", "x")).toBe('you answered "the question": x');
  });
});
