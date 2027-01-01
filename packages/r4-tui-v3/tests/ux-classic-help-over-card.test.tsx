/**
 * UX review 2026-12-30, tui-classic-rubric-24 (decisions D1, D8): help
 * opened over a waiting card is a search field, and what is typed into it
 * never answers the card behind it.
 *
 * Before this test, with a tool-approval card waiting and help open, "y"
 * typed into the search allowed the call once, and "a" then Enter allowed
 * the tool for the rest of the session: the card's key claim did not look
 * at what was drawn over it.
 */
import { describe, expect, it } from "bun:test";
import { actions, setWorkspace, workspace } from "../src/stores";
import { LETTER_WINDOW_MS, resetCardGuardForTests, settleCardGuardForTests } from "../src/lib/card-guard";
import { helpSearch } from "../src/lib/help-search";
import { keyClaimed } from "../src/keymap/key-claims";
import { installStabHarness, mountApp, recordingBridge, settle, type Setup } from "./helpers/stab-focus-harness";

installStabHarness();

/** A lone letter answers when its window ends (2027-01-01, lib/card-guard). */
const LETTER_WAIT_MS = LETTER_WINDOW_MS + 150;

const ALL = ["once", "always", "reject"] as const;

async function cardUnderHelp(size: [number, number] = [80, 24]): Promise<{ setup: Setup; calls: string[] }> {
  const calls: string[] = [];
  recordingBridge(calls);
  resetCardGuardForTests();
  const setup = await mountApp(size[0], size[1]);
  setWorkspace("toolApproval", {
    id: "t1",
    tool: "shell_exec",
    description: "Run shell command: echo fixture-approval-probe",
    options: [...ALL],
  });
  await settle(setup);
  settleCardGuardForTests();
  actions.openHelp();
  await settle(setup);
  return { setup, calls };
}

const answers = (calls: string[]) => calls.filter((c) => c.startsWith("respondApproval"));

async function closeHelp(setup: Setup): Promise<void> {
  // Esc clears the search, a second Esc closes help; neither rejects.
  setup.mockInput.pressEscape();
  await settle(setup, 250);
  setup.mockInput.pressEscape();
  await settle(setup, 250);
}

describe("help opened over a waiting approval card", () => {
  it("'y' typed into the search does not allow the call", async () => {
    const { setup, calls } = await cardUnderHelp();
    expect(setup.captureCharFrame()).toContain("On this screen");
    expect(keyClaimed("approval")).toBe(false);
    setup.mockInput.pressKey("y");
    await settle(setup);
    setup.mockInput.pressKey("n");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(helpSearch()).toBe("yn");
    expect(setup.captureCharFrame()).toContain("Search: yn");
    actions.closeHelp();
    setup.renderer.destroy();
  });

  it("'a' then Enter gives no standing grant; the card answers again once help is closed", async () => {
    const { setup, calls } = await cardUnderHelp();
    setup.mockInput.pressKey("y");
    await settle(setup);
    setup.mockInput.pressKey("a");
    await settle(setup);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual([]);
    expect(helpSearch()).toBe("ya");
    // Nothing typed into help reached the message box either.
    expect(workspace.chatDraft ?? "").toBe("");
    await closeHelp(setup);
    expect(workspace.helpOpen).toBe(false);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    expect(keyClaimed("approval")).toBe(true);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("> [y] Allow once");
    settleCardGuardForTests();
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual(["respondApproval(once)"]);
    setup.renderer.destroy();
  });

  it("the command palette over the card keeps its letters too", async () => {
    const { setup, calls } = await cardUnderHelp();
    actions.closeHelp();
    actions.openCommandPalette();
    await settle(setup);
    expect(keyClaimed("approval")).toBe(false);
    setup.mockInput.pressKey("y");
    await settle(setup, LETTER_WAIT_MS);
    expect(answers(calls)).toEqual([]);
    expect(workspace.toolApproval).not.toBeNull();
    actions.closeModalOverlays();
    setup.renderer.destroy();
  });
});

// Review round 2: the reject-with-feedback stage did not yield to help.
// Esc in help went to the stage behind it (the typed note was discarded,
// help stayed open), and after help closed typed text no longer reached
// the note.
describe("help opened over the card's reject-with-feedback stage", () => {
  async function noteUnderHelp(): Promise<{ setup: Setup; calls: string[] }> {
    const { setup, calls } = await cardUnderHelp();
    actions.closeHelp();
    await settle(setup);
    setup.mockInput.pressKey("n");
    await settle(setup, LETTER_WAIT_MS);
    await setup.mockInput.typeText("use ls");
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("use ls");
    actions.openHelp();
    await settle(setup);
    return { setup, calls };
  }

  it("Esc closes help only; the note stays, takes more text, and Enter sends it with the rejection", async () => {
    const { setup, calls } = await noteUnderHelp();
    expect(keyClaimed("text")).toBe(false);
    setup.mockInput.pressKey("y");
    await settle(setup);
    expect(helpSearch()).toBe("y");
    await closeHelp(setup);
    expect(workspace.helpOpen).toBe(false);
    expect(answers(calls)).toEqual([]);
    let frame = setup.captureCharFrame();
    expect(frame).toContain("Reject with feedback");
    expect(frame).toContain("use ls");
    await setup.mockInput.typeText("!");
    await settle(setup);
    frame = setup.captureCharFrame();
    expect(frame).toContain("use ls!");
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(answers(calls)).toEqual(["respondApproval(reject)"]);
    // No turn runs in this rig: the note waits in the message box, whole.
    expect(workspace.pendingChatDraft).toBe("use ls!");
    setup.renderer.destroy();
  });

  it("closing help with F12 gives the note its keys back", async () => {
    const { setup, calls } = await noteUnderHelp();
    actions.toggleHelp();
    await settle(setup, 250);
    expect(workspace.helpOpen).toBe(false);
    await setup.mockInput.typeText("QQ");
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("use lsQQ");
    // Esc is the stage's again: one layer back, to the card, unanswered.
    setup.mockInput.pressEscape();
    await settle(setup, 250);
    expect(answers(calls)).toEqual([]);
    expect(setup.captureCharFrame()).toContain("> [y] Allow once");
    setWorkspace("toolApproval", null);
    setup.renderer.destroy();
  });
});

describe("a command list opened over a waiting question card", () => {
  // Esc in the palette, the slash bar or a picker ran the modal sweep,
  // which answers a waiting question with "no answer".
  const SURFACES: ReadonlyArray<[string, () => void, () => boolean]> = [
    ["command palette", () => actions.openCommandPalette(), () => workspace.commandPaletteOpen],
    ["slash bar", () => actions.openSlashBar(), () => workspace.slashBarOpen],
  ];
  for (const [name, open, isOpen] of SURFACES) {
    it(`Esc in the ${name} closes it and leaves the question waiting`, async () => {
      const calls: string[] = [];
      recordingBridge(calls);
      const setup = await mountApp(80, 24);
      setWorkspace("askUser", { id: "q1", question: "Which cluster?", options: ["alpha", "beta"] });
      await settle(setup);
      open();
      await settle(setup);
      expect(isOpen()).toBe(true);
      setup.mockInput.pressEscape();
      await settle(setup, 250);
      expect(isOpen()).toBe(false);
      expect(calls.filter((c) => c.startsWith("respondAskUser"))).toEqual([]);
      expect(workspace.askUser).not.toBeNull();
      expect(setup.captureCharFrame()).toContain("Which cluster?");
      setup.mockInput.pressKey("2");
      await settle(setup);
      expect(calls.filter((c) => c.startsWith("respondAskUser"))).toEqual(["respondAskUser(beta)"]);
      setup.renderer.destroy();
    });
  }
});

describe("help opened over a waiting question card", () => {
  it("typing, Enter and Esc in help leave the question unanswered", async () => {
    const calls: string[] = [];
    recordingBridge(calls);
    const setup = await mountApp(80, 24);
    setWorkspace("askUser", { id: "q1", question: "Which cluster?", options: ["alpha", "beta"] });
    await settle(setup);
    actions.openHelp();
    await settle(setup);
    expect(setup.captureCharFrame()).toContain("On this screen");
    setup.mockInput.pressKey("2");
    await settle(setup);
    setup.mockInput.pressEnter();
    await settle(setup);
    expect(helpSearch()).toBe("2");
    await closeHelp(setup);
    expect(workspace.helpOpen).toBe(false);
    // Closing help is not an answer: the question still waits.
    expect(calls.filter((c) => c.startsWith("respondAskUser"))).toEqual([]);
    expect(workspace.askUser).not.toBeNull();
    expect(setup.captureCharFrame()).toContain("Which cluster?");
    setup.mockInput.pressKey("2");
    await settle(setup);
    expect(calls.filter((c) => c.startsWith("respondAskUser"))).toEqual(["respondAskUser(beta)"]);
    setup.renderer.destroy();
  });
});
