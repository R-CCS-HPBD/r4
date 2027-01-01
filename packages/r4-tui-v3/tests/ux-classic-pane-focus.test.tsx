/**
 * Classic console, where the keys are (UX review 2026-12-30, decisions D7
 * and D8; findings tui-classic-persona-09, tui-classic-persona-23,
 * tui-classic-rubric-11 and the focused-pane part of tui-classic-rubric-22).
 *
 * What the review saw:
 *  - after Tab into the Work pane, a typed "/workflow" produced nothing: no
 *    character in the composer, no command list, no notice; the only sign
 *    of focus was the header "Work · Tab to focus" turning into "Work";
 *  - "Research · click to focus" told a keyboard user to click;
 *  - at 80x24 a pane covers the whole screen, the header still said
 *    "Settings · Tab to focus", the keys stayed in the hidden composer
 *    (typing "/infra" + Enter there replaced the pane) and no line named Esc.
 */
import { describe, expect, it } from "bun:test";
import {
  PANE_FOCUS_KEY,
  PANE_FOCUS_MARK,
  PANE_TITLES,
  paneOpenHelp,
  paneTitle,
  sheetBackRow,
  sheetStatusNote,
} from "../src/lib/pane-title";
import { defaultBindings } from "../src/keymap";
import {
  STRAY_ENTER_GUARD_MS,
  clearPaneStrayNotice,
  handlePaneStrayKey,
  paneStrayNotice,
  strayNoticeText,
  strayVerdict,
} from "../src/lib/pane-stray-keys";
import { handleTerminalKey } from "../src/terminal/interceptor";
import { actions, activeTab, setWorkspace, workspace } from "../src/stores";
import { installStabHarness, mountApp, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

const VIEWS = Object.keys(PANE_TITLES);

describe("pane titles name a key and mark focus (persona-23, rubric-22)", () => {
  it("no title tells the user to click", () => {
    for (const view of VIEWS) {
      for (const focus of [false, true]) {
        for (const sheet of [false, true]) {
          expect(paneTitle(view, focus, { sheet })).not.toMatch(/click/i);
        }
      }
    }
  });

  it("an unfocused pane names the key that focuses it", () => {
    expect(paneTitle("work", false)).toBe("Work · Tab to focus");
    expect(paneTitle("research", false)).toBe("Research · F8 to focus");
    expect(paneTitle("knowledge", false)).toBe("Knowledge · F8 to focus");
    expect(paneTitle("term", false)).toBe("Terminal · F8 to focus");
  });

  it("a focused pane carries the mark and the key back, in words", () => {
    expect(paneTitle("work", true)).toBe("Work [keys here] · Tab: back to chat");
    // Research, Knowledge and the terminal take Tab themselves;
    // Infrastructure and Settings use it inside once focused.
    for (const view of ["research", "knowledge", "term", "infrastructure", "settings"]) {
      expect(paneTitle(view, true)).toBe(`${PANE_TITLES[view]} [keys here] · F8: back to chat`);
    }
    expect(paneTitle("settings", true, { sheet: true })).toBe("Settings [keys here] · Esc: back to chat");
    expect(paneTitle("term", true, { sheet: true })).toBe("Terminal [keys here] · F8: back to chat");
  });

  it("a narrow title drops words, never the mark", () => {
    for (const view of VIEWS) {
      for (const width of [24, 30, 36, 44]) {
        const title = paneTitle(view, true, { width });
        expect(title).toContain(PANE_FOCUS_MARK);
        expect(paneTitle(view, false, { width })).toMatch(/· (Tab|F8)/);
      }
    }
    expect(paneTitle("work", true, { width: 30 })).toBe("Work [keys here] · Tab: chat");
  });

  it("F8 is bound to the pane-focus command and to nothing else", () => {
    const rows = defaultBindings().filter((b) => b.key === PANE_FOCUS_KEY);
    expect(rows.map((b) => b.cmd)).toEqual(["pane.focus.key"]);
  });

  it("a focused terminal lets F8 through to the console, and nothing else new", () => {
    const stopped: string[] = [];
    const key = (name: string) => ({
      name,
      ctrl: false,
      meta: false,
      shift: false,
      stopPropagation: () => stopped.push(name),
    });
    handleTerminalKey(key("f8"));
    expect(stopped).toEqual([]);
  });

  it("the command list names the pane by its title", () => {
    expect(paneOpenHelp("work")).toBe("Open the Work pane (jobs, endpoints, workflows)");
    expect(paneOpenHelp("infrastructure")).toBe("Open the Infrastructure pane");
  });
});

describe("the sheet's rows (rubric-11)", () => {
  it("name the key back at every width", () => {
    for (const width of [20, 40, 60, 78, 98]) {
      const row = sheetBackRow("settings", width);
      expect(row).toContain("Esc: back to chat");
      if (width >= 20) expect(row.length).toBeLessThanOrEqual(Math.max(width, "Esc: back to chat".length));
    }
    expect(sheetBackRow("settings", 78)).toBe(
      "Full-screen pane · Esc: back to chat · F1–F7: other panes · /: commands",
    );
    // The terminal's shell takes Esc and "/": its way back is the chord.
    expect(sheetBackRow("term", 78)).toBe("Full-screen terminal · F8: back to chat");
    expect(sheetBackRow("catalog", 78)).not.toContain("/: commands");
    expect(sheetStatusNote("settings")).toBe("Esc: chat");
    expect(sheetStatusNote("term")).toBe("F8: chat");
  });
});

function frame(setup: Setup): string {
  return setup.captureCharFrame();
}

describe("a pane at 80x24 holds the keys and shows the way back (rubric-11)", () => {
  it("opening Settings focuses it; typed text does not reach the hidden composer", async () => {
    const setup = await mountApp(80, 24);
    actions.openPane("settings");
    await settle(setup, 150);
    expect(workspace.paneFocus).toBe(true);
    const text = frame(setup);
    expect(text).toContain("Settings [keys here] · Esc: back to chat");
    expect(text).not.toContain("to focus");
    expect(text).toContain("Full-screen pane · Esc: back to chat · F1–F7: other panes");
    expect(text).toContain("Esc: chat");
    expect(text).not.toContain("pane: sheet");
    const bellBefore = workspace.completionBellEnabled;
    const bellRow = text.split("\n").find((line) => line.includes("Completion bell"))!.trim();
    for (const ch of "infra") setup.mockInput.pressKey(ch);
    setup.mockInput.pressEnter();
    await settle(setup, 150);
    expect(workspace.paneView).toBe("settings");
    expect(activeTab().chatDraft ?? "").toBe("");
    // …the stray letters said where the keys are, and the Enter that ended
    // them did not act on the selected row (it toggled the completion bell).
    const told = frame(setup).replace(/[┃\s]+/g, " ");
    expect(told).toContain("The Settings pane has the keys: what you typed went nowhere and Enter did nothing.");
    expect(told).toContain("Esc closes it; / opens the command list.");
    expect(frame(setup)).toContain(bellRow);
    expect(workspace.completionBellEnabled).toBe(bellBefore);
    setup.mockInput.pressEscape();
    await settle(setup, 150);
    expect(workspace.paneView).toBeNull();
    expect(workspace.paneFocus).toBe(false);
    setup.renderer.destroy();
  });

  it("'/' closes the sheet and opens the command list on what is typed", async () => {
    const setup = await mountApp(80, 24);
    actions.openPane("settings");
    await settle(setup, 150);
    for (const ch of "/infra") setup.mockInput.pressKey(ch);
    await settle(setup, 200);
    expect(workspace.paneView).toBeNull();
    expect(workspace.commandPaletteOpen).toBe(true);
    expect(frame(setup)).toContain("›infra");
    expect(frame(setup)).toContain("/infra — Open");
    setup.renderer.destroy();
  });

  for (const [cols, rows, sheet] of [[80, 24, true], [120, 40, false]] as const) {
    it(`${cols}x${rows}: 'a' on a task hands its draft to a composer the user can see`, async () => {
      const task = { id: "task-ux-1", goalId: "goal-1", title: "fit the residuals", status: "pending" };
      const setup = await mountApp(cols, rows);
      setWorkspace("tasks", [task] as never);
      actions.openPane("tasks");
      setWorkspace("selectedObjectId", task.id);
      setWorkspace("paneFocus", true);
      await settle(setup, 150);
      setup.mockInput.pressKey("a");
      await settle(setup, 200);
      expect(activeTab().chatDraft).toContain("Help with this research task: fit the residuals");
      // 80x24: the Overview opened as the next full-screen pane, with the
      // keys, and the draft lay unseen under it until Esc.
      expect(workspace.paneView).toBe(sheet ? null : "dashboard");
      expect(workspace.paneFocus).toBe(false);
      const text = frame(setup).replace(/[│┃\s]+/g, " ");
      // (a one-row composer shows the end of a long draft)
      expect(text).toContain("how to advance it via /project run.");
      expect(text).not.toContain("[keys here]");
      setup.renderer.destroy();
    });
  }

  it("a docked pane widened to a sheet takes the keys; F8 closes the sheet", async () => {
    const setup = await mountApp(120, 30);
    actions.openPane("work");
    await settle(setup, 150);
    expect(workspace.paneFocus).toBe(false);
    setup.resize(80, 24);
    await settle(setup, 200);
    expect(workspace.paneFocus).toBe(true);
    setup.mockInput.pressKey("F8");
    await settle(setup, 150);
    expect(workspace.paneView).toBeNull();
    setup.renderer.destroy();
  });
});

describe("keys a focused pane has no use for (persona-09)", () => {
  const bindings = defaultBindings();

  it("tells a pane's verbs from stray letters", () => {
    const key = (ch: string) => ({ name: ch.toLowerCase(), sequence: ch });
    // Work: its own verbs, then letters of "/workflow" it has no verb for.
    for (const ch of ["r", "c", "t", "v", "x", "A"]) expect(strayVerdict("work", key(ch), bindings)).toBeNull();
    for (const ch of ["w", "o", "k", "f", "l", "q"]) expect(strayVerdict("work", key(ch), bindings)).toBe("stray");
    expect(strayVerdict("work", key("/"), bindings)).toBe("slash");
    // Sessions' verbs live in the keymap; the Activity log's digits too.
    for (const ch of ["n", "r", "p", "d", "x", "t", "s", "v", "A"]) expect(strayVerdict("sessions", key(ch), bindings)).toBeNull();
    expect(strayVerdict("sessions", key("q"), bindings)).toBe("stray");
    expect(strayVerdict("logs", key("1"), bindings)).toBeNull();
    // Not watched: views with typed inputs of their own; the terminal.
    for (const view of ["research", "knowledge", "catalog", "term"]) {
      expect(strayVerdict(view, key("q"), bindings)).toBeNull();
    }
    expect(strayVerdict("catalog", key("/"), bindings)).toBeNull();
    expect(strayVerdict("term", key("/"), bindings)).toBeNull();
    // Modified and named keys are never stray.
    expect(strayVerdict("work", { name: "q", sequence: "q", ctrl: true }, bindings)).toBeNull();
    expect(strayVerdict("work", { name: "down" }, bindings)).toBeNull();
    expect(strayNoticeText("work", false)).toBe(
      "The Work pane has the keys and does not use that one. Tab returns to the message box; / opens the command list.",
    );
    expect(strayNoticeText("infrastructure", false)).toContain("F8 returns to the message box");
  });

  it("Tab into Work, then 'q': the pane says it has the keys; the notice leaves with focus", async () => {
    clearPaneStrayNotice();
    const setup = await mountApp(120, 40);
    actions.openPane("work");
    await settle(setup, 150);
    expect(frame(setup)).toContain("Work · Tab to focus");
    setup.mockInput.pressTab();
    await settle(setup, 150);
    expect(frame(setup)).toContain("Work [keys here] · Tab: back to chat");
    expect(paneStrayNotice()).toBe("");
    setup.mockInput.pressKey("q");
    await settle(setup, 150);
    expect(paneStrayNotice()).toContain("The Work pane has the keys");
    const text = frame(setup).replace(/\s+/g, " ");
    expect(text).toContain("The Work pane has the keys");
    expect(text).toContain("Tab returns to the");
    expect(activeTab().chatDraft ?? "").toBe("");
    setup.mockInput.pressTab();
    await settle(setup, 150);
    expect(workspace.paneFocus).toBe(false);
    expect(paneStrayNotice()).toBe("");
    setup.renderer.destroy();
  });

  it("typing '/workflow' at the focused Work pane opens the command list with it", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("work");
    await settle(setup, 150);
    setup.mockInput.pressTab();
    await settle(setup, 150);
    expect(workspace.paneFocus).toBe(true);
    for (const ch of "/workflow") setup.mockInput.pressKey(ch);
    await settle(setup, 250);
    // The keys are back at the composer, the pane stays open beside it.
    expect(workspace.paneFocus).toBe(false);
    expect(workspace.paneView).toBe("work");
    const text = frame(setup);
    expect(text).toContain("workflow");
    expect(text).toMatch(/\/workflows — Open the Work pane/);
    setup.renderer.destroy();
  });

  it("with a draft in the composer, '/wo' at the pane joins the draft whole", async () => {
    clearPaneStrayNotice();
    const setup = await mountApp(120, 40);
    actions.setPendingChatDraft("half a question");
    await settle(setup, 150);
    actions.openPane("work");
    setWorkspace("paneFocus", true);
    await settle(setup, 150);
    // The stray-key line does not promise a command list "/" cannot open.
    setup.mockInput.pressKey("q");
    await settle(setup, 150);
    expect(paneStrayNotice()).toBe("The Work pane has the keys and does not use that one. Tab returns to the message box.");
    for (const ch of "/wo") setup.mockInput.pressKey(ch);
    await settle(setup, 250);
    expect(workspace.paneFocus).toBe(false);
    // Nothing typed is lost (the "/" was dropped: "half a questionwo").
    expect(activeTab().chatDraft).toBe("half a question/wo");
    expect(frame(setup)).toContain("half a question/wo");
    setup.renderer.destroy();
  });

  it("Enter is the pane's again once the stray run is over", () => {
    clearPaneStrayNotice();
    actions.openPane("work");
    setWorkspace("paneFocus", true);
    const enter = { name: "return", sequence: "\r" };
    // No stray key came first: Enter is the pane's.
    expect(handlePaneStrayKey(enter, bindings)).toBe(false);
    expect(handlePaneStrayKey({ name: "q", sequence: "q" }, bindings)).toBe(false);
    expect(handlePaneStrayKey(enter, bindings)).toBe(true);
    expect(paneStrayNotice()).toContain("Enter did nothing");
    // A second, deliberate Enter is not held back.
    expect(handlePaneStrayKey(enter, bindings)).toBe(false);
    // Nor is one that comes after the guard.
    expect(handlePaneStrayKey({ name: "q", sequence: "q" }, bindings)).toBe(false);
    const realNow = Date.now;
    Date.now = () => realNow() + STRAY_ENTER_GUARD_MS + 1;
    try {
      expect(handlePaneStrayKey(enter, bindings)).toBe(false);
    } finally {
      Date.now = realNow;
    }
    clearPaneStrayNotice();
    actions.closePane();
  });

  it("v in Sessions names the server by the chooser's word, on the chip and in the notice (rubric-25)", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("sessions");
    setWorkspace("paneFocus", true);
    await settle(setup, 150);
    setup.mockInput.pressKey("v");
    await settle(setup, 150);
    setup.mockInput.pressKey("v");
    await settle(setup, 200);
    // The stored value is the wire's; the words on screen are the user's.
    expect(workspace.sessionFilters.venue).toBe("frontend");
    const text = frame(setup).replace(/[│┃\s]+/g, " ");
    expect(text).toContain("[v] venue: server");
    const notices = activeTab().chatMessages.map((m) => m.content).filter((c) => c.includes("venue filter"));
    expect(notices).toEqual(["sessions venue filter → local", "sessions venue filter → server"]);
    expect(text).not.toContain("frontend");
    actions.closePane();
    setup.renderer.destroy();
  });

  it("F8 moves the keys into a docked Research or Terminal pane and back (persona-23)", async () => {
    const setup = await mountApp(120, 40);
    for (const view of ["research", "term"] as const) {
      actions.openPane(view);
      await settle(setup, 150);
      expect(workspace.paneFocus).toBe(false);
      expect(frame(setup)).toContain(`${PANE_TITLES[view]} · F8 to focus`);
      setup.mockInput.pressKey("F8");
      await settle(setup, 150);
      expect(workspace.paneFocus).toBe(true);
      expect(frame(setup)).toContain(`${PANE_TITLES[view]} [keys here] · F8: back to chat`);
      setup.mockInput.pressKey("F8");
      await settle(setup, 150);
      expect(workspace.paneFocus).toBe(false);
      expect(workspace.paneView).toBe(view);
    }
    actions.closePane();
    setup.renderer.destroy();
  });
});
