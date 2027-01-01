/**
 * UX review 2026-12-30: the plan card (tui-classic-rubric-01, -03).
 *
 * On the base, at 80x24 the card was the one line "Plan awaiting
 * confirmation" with no keys; typing "also check the residuals" accepted
 * the plan on its first letter and switched the session to autopilot; `m`
 * ran the plan with text already in the composer; n / Esc / e closed the
 * card without a word in the transcript.
 */
import { describe, expect, it } from "bun:test";
import { actions, setWorkspace, workspace } from "../src/stores";
import { setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { resetCardGuardForTests, settleCardGuardForTests } from "../src/lib/card-guard";
import {
  PLAN_ROWS,
  planCardLayout,
  planGuardHint,
  planKeyAction,
  planLegend,
  planModeHint,
  planRowText,
  planTextRows,
} from "../src/lib/plan-card-model";
import { proposedPlanText } from "../src/components/plan-card";
import { setDemoMode } from "../src/lib/console-mode";
import { MODE_MATRIX_LINES } from "../src/lib/mode-badge";
import { formatRulesListing } from "../src/lib/settings-rules";
import { truncate } from "../src/lib/text";
import { installStabHarness, mountApp, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

function planBridge(calls: string[]): void {
  setCompanionBridgeForTests({
    alive: true,
    ensureStarted: async () => {},
    shutdown: async () => {},
    cancelTurn: () => {},
    abortInFlightSend: () => {},
    respondAskUser: () => {},
    respondApproval: () => {},
    on: () => {},
    off: () => {},
    request: async (method: string, params: unknown) => {
      calls.push(`${method}:${JSON.stringify(params ?? {})}`);
      return {};
    },
  } as never);
}

const PLAN = "Proposed plan: 1) read the data 2) fit the model. PLAN-PROPOSED";

async function withPlanCard(width: number, height: number): Promise<{ setup: Setup; calls: string[] }> {
  const calls: string[] = [];
  planBridge(calls);
  resetCardGuardForTests();
  const setup = await mountApp(width, height);
  setWorkspace("chatMessages", [
    { id: "a1", role: "assistant", content: PLAN, timestamp: new Date().toISOString() },
  ]);
  actions.setInteractionModeState({ planAwaitingConfirmation: true, planPendingRequest: "fx plan" });
  await settle(setup);
  return { setup, calls };
}

const confirms = (calls: string[]) => calls.filter((c) => c.startsWith("confirm_plan"));
const notices = () => workspace.chatMessages.filter((m) => m.role === "system").map((m) => m.content);

describe("plan card layout", () => {
  it("80x24: every choice, the keys and the plan's text are on screen", async () => {
    const { setup } = await withPlanCard(80, 24);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Plan awaiting confirmation");
    expect(frame).toContain("> Run the plan, ask me before each tool");
    expect(frame).toContain("Run the plan on autopilot: tools run without asking");
    expect(frame).toContain("Edit my request");
    expect(frame).toContain("Keep planning");
    expect(frame).toContain("Enter confirms");
    expect(frame).toContain("Esc keeps planning");
    // What is being approved: the plan itself, not only the request.
    expect(frame).toContain("1) read the data 2) fit the model");
    // The composer says the card is waiting.
    expect(frame).toContain("Plan waiting");
    setup.renderer.destroy();
  });

  it("the layout always keeps the heading, the four rows and the key line", () => {
    for (const rows of [14, 18, 24, 40, 50]) {
      const layout = planCardLayout(rows);
      expect(layout.textRows).toBeGreaterThanOrEqual(0);
      expect(layout.padding === 0 || layout.padding === 1).toBe(true);
    }
    expect(planCardLayout(24).textRows).toBeGreaterThan(0);
    // A short terminal gives its title, padding and blank rows to the card
    // (rubric-28): at 17 rows the plan's text is on the card (it had none).
    expect(planCardLayout(17).textRows).toBeGreaterThan(0);
    expect(planCardLayout(10)).toEqual({ padding: 0, request: false, textRows: 0 });
    expect(planCardLayout(50).textRows).toBe(8);
  });

  it("narrow rows and legends drop words, never a choice or a key", () => {
    for (const width of [20, 40, 70, 120]) {
      for (const row of PLAN_ROWS) expect(planRowText(row, width).length).toBeGreaterThan(0);
      const legend = planLegend(width);
      expect(legend).toContain("Enter");
      expect(legend).toContain("Esc");
      expect(legend).toMatch(/↑\/?↓/);
    }
    expect(planLegend(30).length).toBeLessThanOrEqual(30);
    expect(planRowText("auto", 30)).toBe("Run on autopilot");
  });

  it("a long plan is cut with a count and where the rest is", () => {
    const text = Array.from({ length: 9 }, (_, i) => `step ${i + 1}`).join("\n");
    expect(planTextRows(text, 60, 3)).toEqual(["step 1", "step 2", "… 7 more lines: the whole plan is in the message above (PgUp)"]);
    expect(planTextRows(text, 60, 0)).toEqual([]);
    expect(proposedPlanText([{ role: "assistant", content: "p1" }, { role: "user", content: "u" }])).toBe("p1");
  });
});

describe("plan card keys", () => {
  it("typing a sentence answers nothing: it lands in the composer", async () => {
    const { setup, calls } = await withPlanCard(80, 24);
    settleCardGuardForTests();
    await setup.mockInput.typeText("also check the residuals");
    await settle(setup);
    expect(confirms(calls)).toEqual([]);
    expect(workspace.planAwaitingConfirmation).toBe(true);
    expect(workspace.chatDraft).toBe("also check the residuals");
    setup.renderer.destroy();
  });

  it("no single letter answers, with an empty composer either (a / m / e / n)", async () => {
    const { setup, calls } = await withPlanCard(80, 24);
    settleCardGuardForTests();
    for (const key of ["a", "m", "e", "n"]) {
      setup.mockInput.pressKey(key);
      await settle(setup, 20);
      expect(confirms(calls)).toEqual([]);
      setup.mockInput.pressBackspace();
      await settle(setup, 20);
    }
    expect(workspace.planAwaitingConfirmation).toBe(true);
    setup.renderer.destroy();
  });

  it("Enter right after the card appears is not an answer, and the card says so", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(confirms(calls)).toEqual([]);
    expect(setup.captureCharFrame()).toContain("Not answered: the card had just appeared");
    setup.renderer.destroy();
  });

  it("Enter confirms the preselected narrowest choice (ask before each tool)", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    settleCardGuardForTests();
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(confirms(calls)).toEqual(['confirm_plan:{"action":"execute_ask"}']);
    expect(notices().some((n) => n.includes("plan accepted") && n.includes("asks before each tool"))).toBe(true);
    setup.renderer.destroy();
  });

  it("autopilot needs its own marked row: Down, then Enter", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    settleCardGuardForTests();
    setup.mockInput.pressArrow("down");
    await settle(setup);
    expect(confirms(calls)).toEqual([]);
    expect(setup.captureCharFrame()).toContain("> Run the plan on autopilot");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(confirms(calls)).toEqual(['confirm_plan:{"action":"execute_auto"}']);
    expect(notices().some((n) => n.includes("autopilot") && n.includes("tools run without asking"))).toBe(true);
    setup.renderer.destroy();
  });

  it("Esc on an empty composer keeps planning and the transcript says so", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    setup.mockInput.pressEscape();
    await settle(setup);
    expect(confirms(calls)).toEqual(['confirm_plan:{"action":"keep_planning"}']);
    expect(notices().some((n) => n.includes("plan not run: still planning"))).toBe(true);
    setup.renderer.destroy();
  });

  it("with text in the composer, Esc clears the text and the card stays", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    settleCardGuardForTests();
    await setup.mockInput.typeText("x");
    await settle(setup);
    setup.mockInput.pressEscape();
    await settle(setup);
    expect(confirms(calls)).toEqual([]);
    expect(workspace.chatDraft).toBe("");
    expect(workspace.planAwaitingConfirmation).toBe(true);
    setup.renderer.destroy();
  });

  it("the edit row puts the request back in the composer and says so", async () => {
    const { setup, calls } = await withPlanCard(100, 30);
    settleCardGuardForTests();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    await settle(setup);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(confirms(calls)).toEqual(['confirm_plan:{"action":"keep_planning"}']);
    expect(workspace.chatDraft).toBe("fx plan");
    expect(notices().some((n) => n.includes("your request is back in the composer"))).toBe(true);
    setup.renderer.destroy();
  });

  it("the model: text in the composer makes every key the composer's", () => {
    const typing = { selected: "ask" as const, draftEmpty: false, guarded: false };
    for (const key of ["return", "escape", "up", "down", "m"]) {
      expect(planKeyAction(key, typing)).toEqual({ kind: "pass" });
    }
    expect(planKeyAction("return", { selected: "ask", draftEmpty: true, guarded: true })).toEqual({ kind: "ignored" });
  });
});

describe("review round 1", () => {
  it("no help text still names the letters that no longer answer a card", () => {
    const matrix = MODE_MATRIX_LINES.join("\n");
    expect(matrix).not.toContain("a → autopilot");
    expect(matrix).not.toContain("m → chat");
    expect(matrix).toContain("plan card: Enter runs it asking before each tool; ↓ then Enter runs it on autopilot");
    const rules = formatRulesListing({ projectId: "", rules: [] });
    expect(rules).not.toContain(`card's "a" lasts`);
    expect(rules).toContain("a then Enter lasts this session");
  });

  it("the plan's text is wrapped inside its indent: no row is cut", () => {
    const line = "1) read the seismograms from the archive";
    const width = line.length; // the card's row width
    // The card renders two cells of indent, then the row, cut to `width`.
    for (const row of planTextRows(line, width - 2, 5)) {
      expect(truncate(`  ${row}`, width)).not.toContain("…");
    }
    // The old call wrapped to the whole width and lost the last letters.
    expect(truncate(`  ${planTextRows(line, width, 5)[0]}`, width)).toContain("…");
  });

  it("60 columns: a plan line that fills the width is shown whole", async () => {
    const calls: string[] = [];
    planBridge(calls);
    resetCardGuardForTests();
    const setup = await mountApp(60, 24);
    // 52 text cells at 60 columns: this line is exactly that long.
    const exact = "2) fit every station against the model and report it";
    expect(exact.length).toBe(52);
    setWorkspace("chatMessages", [{ id: "a1", role: "assistant", content: exact, timestamp: new Date().toISOString() }]);
    actions.setInteractionModeState({ planAwaitingConfirmation: true, planPendingRequest: "fx plan" });
    await settle(setup);
    const card = setup.captureCharFrame().split("Plan awaiting confirmation")[1] ?? "";
    expect(card).toContain("and report");
    expect(card).toMatch(/^\W*it\b/m);
    // Between the request line and the first choice: the plan, uncut.
    expect((card.split("fx plan")[1] ?? "").split("Run")[0]).not.toContain("…");
    setup.renderer.destroy();
  });

  it("a resize while the card waits lays its rows out again", async () => {
    const { setup } = await withPlanCard(100, 30);
    expect(setup.captureCharFrame()).toContain("Run the plan on autopilot: tools run without asking (mode: autopilot)");
    setup.resize(50, 30);
    await settle(setup);
    await settle(setup);
    const narrow = setup.captureCharFrame();
    expect(narrow).toContain("Run on autopilot");
    expect(narrow).not.toContain("tools run without asking (");
    expect(narrow).toContain("↑↓ Enter · Esc keep");
    setup.resize(120, 30);
    await settle(setup);
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("or type a message to change the plan");
    setup.renderer.destroy();
  });

  it("with text in the composer the key line says what Enter and Esc do now", async () => {
    const { setup } = await withPlanCard(100, 30);
    settleCardGuardForTests();
    await setup.mockInput.typeText("also check the residuals");
    await settle(setup);
    const typing = setup.captureCharFrame();
    expect(typing).toContain("Enter sends your message");
    expect(typing).toContain("Esc clears it");
    expect(typing).not.toContain("Esc keeps planning");
    setup.mockInput.pressEscape();
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("Esc keeps planning");
    setup.renderer.destroy();
  });

  it("the key line and the guard hint fit narrow cards with their keys", () => {
    for (const width of [24, 40, 72, 120]) {
      const typing = planLegend(width, false);
      expect(typing.length).toBeLessThanOrEqual(width);
      expect(typing).toContain("Enter sends");
      expect(typing).toContain("Esc clears");
      const guard = planGuardHint(width);
      expect(guard.length).toBeLessThanOrEqual(width);
      expect(guard).toContain("Enter again");
    }
    expect(planLegend(72, true)).toContain("Esc keeps planning");
  });
});

describe("Shift+Tab while a plan waits (verifier, 2027-01-01)", () => {
  // On b1eb606fa one Shift+Tab cleared the pending plan and switched the
  // mode (plan -> autopilot) with only "pending plan cleared (left plan
  // mode)" / "mode -> autopilot": a standing permission with no question.
  const switches = (calls: string[]) => calls.filter((c) => c.startsWith("set_interaction_mode"));
  /** The harness mounts offline, where Shift+Tab only says it needs a
   * backend; these tests need the rotation to reach the bridge. (The
   * harness's afterEach puts the variable back.) */
  const live = (): void => {
    process.env.R4_TUI_BACKEND = "cli";
    setDemoMode(false);
  };

  it("the mode and the card stay, and the key line names the keys that answer", async () => {
    const { setup, calls } = await withPlanCard(120, 40);
    actions.setInteractionModeState({ interactionMode: "plan" });
    settleCardGuardForTests();
    live();
    setup.mockInput.pressTab({ shift: true });
    await settle(setup);
    setup.mockInput.pressTab({ shift: true });
    await settle(setup);
    expect(switches(calls)).toEqual([]);
    expect(confirms(calls)).toEqual([]);
    expect(workspace.planAwaitingConfirmation).toBe(true);
    expect(workspace.interactionMode).toBe("plan");
    expect(notices().join("\n")).not.toContain("mode");
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Mode not changed: a plan is waiting");
    expect(frame).toContain("Enter confirms");
    expect(frame).toContain("Esc keeps planning");
    expect(frame).toContain("> Run the plan, ask me before each tool");
    setup.renderer.destroy();
  });

  it("the next key takes the line away; autopilot is still its own row and Enter", async () => {
    const { setup, calls } = await withPlanCard(120, 40);
    settleCardGuardForTests();
    live();
    setup.mockInput.pressTab({ shift: true });
    await settle(setup);
    setup.mockInput.pressArrow("down");
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("Mode not changed");
    expect(frame).toContain("> Run the plan on autopilot");
    expect(confirms(calls)).toEqual([]);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(confirms(calls)).toEqual(['confirm_plan:{"action":"execute_auto"}']);
    setup.renderer.destroy();
  });

  it("without a plan card Shift+Tab rotates the mode as before", async () => {
    const calls: string[] = [];
    planBridge(calls);
    resetCardGuardForTests();
    const setup = await mountApp(120, 40);
    live();
    setup.mockInput.pressTab({ shift: true });
    await settle(setup);
    expect(switches(calls)).toEqual(['set_interaction_mode:{"mode":"plan"}']);
    setup.renderer.destroy();
  });

  it("the hint fits narrow cards with its keys", () => {
    for (const width of [120, 76, 56, 36, 19]) {
      const hint = planModeHint(width);
      expect(hint.length).toBeLessThanOrEqual(width);
      expect(hint).toContain("Enter");
      expect(hint).toContain("Esc");
    }
    expect(planModeHint(200)).toContain("autopilot is its own row");
    expect(planModeHint(16)).toBe("\u2191\u2193 Enter \u00b7 Esc keep");
  });
});
