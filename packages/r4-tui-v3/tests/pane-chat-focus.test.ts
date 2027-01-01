/**
 * Pane/chat focus model (user report 2026-10-06): a docked pane must NOT
 * disable the composer. Chat keeps the keys until the user explicitly
 * moves focus into the pane (Tab / click); pane-scoped verbs fire only
 * while the pane owns the keys (whenPaneFocused), so letters typed into
 * chat can never collide with pane shortcuts.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { actions, resetWorkspace, setWorkspace, workspace } from "../src/stores";
import { chatInputFocused } from "../src/lib/chat-input-focus";
import { paneTitle } from "../src/lib/pane-title";

beforeEach(() => {
  resetWorkspace();
  actions.closeAllOverlays();
});

describe("composer availability with a docked pane", () => {
  test("pane open (unfocused): composer keeps focus", () => {
    expect(chatInputFocused()).toBe(true);
    actions.openPane("sessions");
    expect(workspace.paneView).toBe("sessions");
    expect(workspace.paneFocus).toBe(false);
    expect(chatInputFocused()).toBe(true);
  });

  test("focus INTO the pane blurs the composer; toggling out restores it", () => {
    actions.openPane("sessions");
    actions.togglePaneFocus();
    expect(workspace.paneFocus).toBe(true);
    expect(chatInputFocused()).toBe(false);
    actions.togglePaneFocus();
    expect(workspace.paneFocus).toBe(false);
    expect(chatInputFocused()).toBe(true);
  });

  test("terminal view: Tab does not move its focus (F8 or a click does)", () => {
    actions.openPane("term");
    expect(chatInputFocused()).toBe(true);
    actions.togglePaneFocus(); // Tab's toggle: refused, the shell owns Tab
    expect(workspace.paneFocus).toBe(false);
    expect(chatInputFocused()).toBe(true);
    // …once focused (F8, a click) the composer yields.
    setWorkspace("paneFocus", true);
    expect(chatInputFocused()).toBe(false);
  });

  test("closing a focused pane returns the composer", () => {
    actions.openPane("codeview");
    actions.togglePaneFocus();
    expect(chatInputFocused()).toBe(false);
    actions.closePane();
    expect(workspace.paneView).toBe(null);
    expect(workspace.paneFocus).toBe(false);
    expect(chatInputFocused()).toBe(true);
  });
});

describe("pane title affordance (honest hints)", () => {
  // UX review 2026-12-30 (tui-classic-rubric-22, tui-classic-persona-23):
  // focus is said in words, and every hint names a key.
  test("focused pane: the title carries the mark and the key back", () => {
    expect(paneTitle("sessions", true)).toBe("Sessions [keys here] · Tab: back to chat");
  });
  test("unfocused, Tab-free views advertise Tab", () => {
    expect(paneTitle("sessions", false)).toBe("Sessions · Tab to focus");
    expect(paneTitle("codeview", false)).toBe("Code view · Tab to focus");
    expect(paneTitle("work", false)).toBe("Work · Tab to focus");
  });
  test("Tab-consuming views advertise the focus chord (research/knowledge own Tab)", () => {
    expect(paneTitle("research", false)).toBe("Research · F8 to focus");
    expect(paneTitle("knowledge", false)).toBe("Knowledge · F8 to focus");
  });
  test("the terminal names the chord too (its shell takes Tab)", () => {
    expect(paneTitle("term", false)).toBe("Terminal · F8 to focus");
  });
});
