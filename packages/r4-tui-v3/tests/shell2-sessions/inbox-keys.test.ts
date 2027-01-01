/** The keys of the Sessions inbox (task s5-04). Acceptance at the unit
 * level: Ctrl+K opens and closes, Enter switches to (resumes) the selected
 * session, a new session and a rename are asked for as effects. */

import { describe, expect, it } from "bun:test";
import { chordOf, keyOf } from "../../src/shell2/composer";
import { applyInboxKey, closeInbox, initialInbox, openInbox, selectedRow } from "../../src/shell2/sessions/inbox-keys";
import { type InboxKeyResult, type InboxRow, type InboxState, INBOX_KEYS, INBOX_PAGE, INBOX_TEXT_MAX } from "../../src/shell2/sessions/types";
import { inboxState, row } from "./helpers";

const ROWS: readonly InboxRow[] = [row("a", { title: "alpha" }), row("b", { title: "beta", current: true }), row("c", { title: "gamma" })];

function many(count: number): InboxRow[] {
  return Array.from({ length: count }, (_, index) => row(`r${index}`));
}

/** Feed chords one after another; the last result. */
function press(state: InboxState, chords: readonly string[], rows: readonly InboxRow[] = ROWS): InboxKeyResult {
  let result: InboxKeyResult = { state };
  for (const chord of chords) result = applyInboxKey(result.state, chord, rows);
  return result;
}

describe("open and close", () => {
  it("starts closed and empty", () => {
    expect(initialInbox()).toEqual({ open: false, selectedId: "", filter: "", rename: null });
  });

  it("opens with no filter, no rename and no selection", () => {
    const stale: InboxState = { open: false, selectedId: "c", filter: "old", rename: "half" };
    expect(openInbox(stale)).toEqual({ open: true, selectedId: "", filter: "", rename: null });
    expect(stale.filter).toBe("old");
  });

  it("closeInbox keeps the filter and the selection, and ends a rename", () => {
    expect(closeInbox(inboxState({ selectedId: "b", filter: "be", rename: "x" }))).toEqual({ open: false, selectedId: "b", filter: "be", rename: null });
  });

  it("a closed inbox ignores every key", () => {
    const closed = initialInbox();
    for (const chord of ["enter", "escape", "down", "a", INBOX_KEYS.new, INBOX_KEYS.toggle, INBOX_KEYS.rename, "backspace"]) {
      const result = applyInboxKey(closed, chord, ROWS);
      expect(result.state).toBe(closed);
      expect(result.effect).toBeUndefined();
    }
  });

  it("Ctrl+K and Esc close it", () => {
    for (const chord of [INBOX_KEYS.toggle, "escape"]) {
      const result = applyInboxKey(inboxState({ selectedId: "b" }), chord, ROWS);
      expect(result.state).toEqual({ open: false, selectedId: "b", filter: "", rename: null });
      expect(result.effect).toEqual({ kind: "close" });
    }
  });

  it("Esc clears a filter first, then closes", () => {
    const first = applyInboxKey(inboxState({ filter: "al", selectedId: "a" }), "escape", ROWS);
    expect(first.state).toEqual({ open: true, selectedId: "a", filter: "", rename: null });
    expect(first.effect).toBeUndefined();
    expect(applyInboxKey(first.state, "escape", ROWS).effect).toEqual({ kind: "close" });
  });
});

describe("selection", () => {
  it("selectedRow falls to the first row", () => {
    expect(selectedRow(inboxState({ selectedId: "c" }), ROWS)?.id).toBe("c");
    expect(selectedRow(inboxState(), ROWS)?.id).toBe("a");
    expect(selectedRow(inboxState({ selectedId: "gone" }), ROWS)?.id).toBe("a");
    expect(selectedRow(inboxState({ selectedId: "c" }), [])).toBeUndefined();
  });

  it("down and up move one row and stop at the ends", () => {
    expect(press(inboxState(), ["down"]).state.selectedId).toBe("b");
    expect(press(inboxState(), ["down", "down"]).state.selectedId).toBe("c");
    expect(press(inboxState(), ["down", "down", "down", "down"]).state.selectedId).toBe("c");
    expect(press(inboxState({ selectedId: "c" }), ["up"]).state.selectedId).toBe("b");
    expect(press(inboxState({ selectedId: "b" }), ["up", "up", "up"]).state.selectedId).toBe("a");
  });

  it("a move from a selection that is gone starts at the first row", () => {
    expect(press(inboxState({ selectedId: "gone" }), ["down"]).state.selectedId).toBe("b");
    expect(press(inboxState({ selectedId: "gone" }), ["up"]).state.selectedId).toBe("a");
  });

  it("PgUp, PgDn, Home and End", () => {
    const rows = many(25);
    expect(press(inboxState(), ["pagedown"], rows).state.selectedId).toBe(`r${INBOX_PAGE}`);
    expect(press(inboxState(), ["pagedown", "pagedown", "pagedown"], rows).state.selectedId).toBe("r24");
    expect(press(inboxState({ selectedId: "r12" }), ["pageup"], rows).state.selectedId).toBe("r2");
    expect(press(inboxState({ selectedId: "r12" }), ["pageup", "pageup"], rows).state.selectedId).toBe("r0");
    expect(press(inboxState({ selectedId: "r12" }), ["end"], rows).state.selectedId).toBe("r24");
    expect(press(inboxState({ selectedId: "r12" }), ["home"], rows).state.selectedId).toBe("r0");
  });

  it("a move with no rows, or one that goes nowhere, returns the same state", () => {
    const empty = inboxState({ filter: "zzz" });
    for (const chord of ["up", "down", "pageup", "pagedown", "home", "end"]) expect(applyInboxKey(empty, chord, []).state).toBe(empty);
    const atEnd = inboxState({ selectedId: "c" });
    expect(applyInboxKey(atEnd, "down", ROWS).state).toBe(atEnd);
    expect(applyInboxKey(atEnd, "end", ROWS).state).toBe(atEnd);
  });

  it("a move has no effect and keeps the inbox open", () => {
    const result = applyInboxKey(inboxState({ filter: "a" }), "down", ROWS);
    expect(result.effect).toBeUndefined();
    expect(result.state).toEqual({ open: true, selectedId: "b", filter: "a", rename: null });
  });
});

describe("Enter", () => {
  it("opens the selected session and closes the inbox", () => {
    const result = press(inboxState(), ["down", "down", "enter"]);
    expect(result.effect).toEqual({ kind: "open", id: "c" });
    expect(result.state.open).toBe(false);
  });

  it("with no selection opens the first row", () => {
    expect(applyInboxKey(inboxState(), "enter", ROWS).effect).toEqual({ kind: "open", id: "a" });
  });

  it("on the session on screen only closes", () => {
    const result = applyInboxKey(inboxState({ selectedId: "b" }), "enter", ROWS);
    expect(result.effect).toEqual({ kind: "close" });
    expect(result.state.open).toBe(false);
  });

  it("with no rows does nothing", () => {
    const state = inboxState({ filter: "zzz" });
    const result = applyInboxKey(state, "enter", []);
    expect(result.state).toBe(state);
    expect(result.effect).toBeUndefined();
  });
});

describe("verbs", () => {
  it("switch project: an effect, and the inbox closes", () => {
    const result = applyInboxKey(inboxState({ selectedId: "c", filter: "g" }), INBOX_KEYS.project, ROWS);
    expect(result.effect).toEqual({ kind: "project" });
    expect(result.state).toEqual({ open: false, selectedId: "c", filter: "g", rename: null });
  });

  it("new session: an effect, and the inbox stays open until the session is there (C4)", () => {
    const state = inboxState({ selectedId: "c", filter: "g" });
    const result = applyInboxKey(state, INBOX_KEYS.new, ROWS);
    expect(result.effect).toEqual({ kind: "new" });
    expect(result.state).toBe(state);
  });

  it(". opens the verb menu on an empty filter; p is a pin verb for the selected row (C9)", () => {
    const opened = applyInboxKey(inboxState({ selectedId: "c" }), ".", ROWS);
    expect(opened.state.menu).toBe(true);
    expect(opened.effect).toBeUndefined();
    const pinned = applyInboxKey(opened.state, "p", ROWS);
    expect(pinned.effect).toEqual({ kind: "verb", verb: "pin", id: "c" });
    expect(pinned.state.menu).toBeUndefined();
    expect(applyInboxKey(opened.state, "escape", ROWS).state.menu).toBeUndefined();
    expect(applyInboxKey(opened.state, "q", ROWS).state).toBe(opened.state);
  });

  it(". typed into a filter is text; closing the inbox closes the menu", () => {
    expect(applyInboxKey(inboxState({ filter: "v1" }), ".", ROWS).state.filter).toBe("v1.");
    const menu = applyInboxKey(inboxState({ selectedId: "c" }), ".", ROWS).state;
    expect(closeInbox(menu).menu).toBeUndefined();
  });

  it("refresh: an effect, the same state", () => {
    const state = inboxState({ selectedId: "c" });
    const result = applyInboxKey(state, INBOX_KEYS.refresh, ROWS);
    expect(result.effect).toEqual({ kind: "refresh" });
    expect(result.state).toBe(state);
  });

  it("the verb chords are not typed into the filter", () => {
    for (const chord of Object.values(INBOX_KEYS)) expect(applyInboxKey(inboxState(), chord, ROWS).state.filter).toBe("");
  });
});

describe("the filter", () => {
  it("typing filters", () => {
    expect(press(inboxState(), ["f", "i", "t"]).state.filter).toBe("fit");
    expect(press(inboxState(), ["F", "?", "7", "é", "."]).state.filter).toBe("F?7é.");
  });

  it("space is a blank, but not at the start", () => {
    expect(press(inboxState(), ["space", "a", "space", "b"]).state.filter).toBe("a b");
    const state = inboxState();
    expect(applyInboxKey(state, "space", ROWS).state).toBe(state);
  });

  it("backspace removes one character, a whole emoji at once", () => {
    expect(press(inboxState({ filter: "fit" }), ["backspace"]).state.filter).toBe("fi");
    expect(press(inboxState({ filter: "a🙂" }), ["backspace"]).state.filter).toBe("a");
    const empty = inboxState();
    expect(applyInboxKey(empty, "backspace", ROWS).state).toBe(empty);
  });

  it("stops at the cap", () => {
    const full = inboxState({ filter: "x".repeat(INBOX_TEXT_MAX) });
    expect(applyInboxKey(full, "y", ROWS).state).toBe(full);
    const emoji = inboxState({ filter: "🙂".repeat(INBOX_TEXT_MAX - 1) });
    expect([...applyInboxKey(emoji, "y", ROWS).state.filter]).toHaveLength(INBOX_TEXT_MAX);
  });

  it("typing keeps the selection id and has no effect", () => {
    const result = applyInboxKey(inboxState({ selectedId: "c" }), "g", ROWS);
    expect(result.state).toEqual({ open: true, selectedId: "c", filter: "g", rename: null });
    expect(result.effect).toBeUndefined();
  });

  it("keys that are not text change nothing", () => {
    const state = inboxState({ filter: "a" });
    for (const chord of ["tab", "left", "right", "f1", "ctrl+a", "alt+x", "shift+tab", "delete", "", "\x1b", "\x7f", "ab"]) {
      const result = applyInboxKey(state, chord, ROWS);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
    }
  });

  it("takes the chords the composer's chordOf names", () => {
    const chords = [keyOf("a"), keyOf("space"), keyOf("b"), keyOf("down"), keyOf("enter")].map(chordOf);
    const result = press(inboxState(), chords);
    expect(result.state.filter).toBe("a b");
    expect(result.effect).toEqual({ kind: "close" });
  });
});

describe("rename", () => {
  it("Ctrl+R starts with the selected row's title", () => {
    const result = applyInboxKey(inboxState(), INBOX_KEYS.rename, ROWS);
    expect(result.state).toEqual({ open: true, selectedId: "a", filter: "", rename: "alpha" });
    expect(result.effect).toBeUndefined();
    expect(applyInboxKey(inboxState({ selectedId: "c", filter: "g" }), INBOX_KEYS.rename, ROWS).state).toEqual({ open: true, selectedId: "c", filter: "g", rename: "gamma" });
  });

  it("with no row does nothing", () => {
    const state = inboxState();
    expect(applyInboxKey(state, INBOX_KEYS.rename, []).state).toBe(state);
  });

  it("a long title is cut to the cap", () => {
    const long = [row("x", { title: "🙂".repeat(INBOX_TEXT_MAX + 5) })];
    expect([...(applyInboxKey(inboxState(), INBOX_KEYS.rename, long).state.rename ?? "")]).toHaveLength(INBOX_TEXT_MAX);
  });

  it("typing edits the name, not the filter", () => {
    const result = press(inboxState({ filter: "al" }), [INBOX_KEYS.rename, "backspace", "backspace", "space", "2"]);
    expect(result.state).toEqual({ open: true, selectedId: "a", filter: "al", rename: "alp 2" });
  });

  it("Enter asks for the rename with the trimmed name", () => {
    const result = press(inboxState({ selectedId: "c" }), [INBOX_KEYS.rename, "space", "2", "space", "enter"]);
    expect(result.effect).toEqual({ kind: "rename", id: "c", name: "gamma 2" });
    expect(result.state).toEqual({ open: true, selectedId: "c", filter: "", rename: null });
  });

  it("Enter on an unchanged or empty name only ends the rename", () => {
    const same = press(inboxState(), [INBOX_KEYS.rename, "enter"]);
    expect(same.effect).toBeUndefined();
    expect(same.state.rename).toBeNull();
    const padded = press(inboxState(), [INBOX_KEYS.rename, "space", "enter"]);
    expect(padded.effect).toBeUndefined();
    const emptied = press(inboxState(), [INBOX_KEYS.rename, ...Array<string>(5).fill("backspace"), "enter"]);
    expect(emptied.effect).toBeUndefined();
    expect(emptied.state).toEqual({ open: true, selectedId: "a", filter: "", rename: null });
  });

  it("Enter with the row gone ends the rename and says so", () => {
    const result = applyInboxKey(inboxState({ selectedId: "a", rename: "new name" }), "enter", []);
    expect(result.effect).toEqual({ kind: "gone", what: "rename" });
    expect(result.state.rename).toBeNull();
  });

  it("Esc cancels the rename and keeps the inbox open", () => {
    const result = press(inboxState({ filter: "al" }), [INBOX_KEYS.rename, "x", "escape"]);
    expect(result.state).toEqual({ open: true, selectedId: "a", filter: "al", rename: null });
    expect(result.effect).toBeUndefined();
  });

  it("the other keys do nothing while a rename is open", () => {
    const state = inboxState({ selectedId: "a", rename: "alpha" });
    for (const chord of ["up", "down", "pagedown", "home", "end", INBOX_KEYS.new, INBOX_KEYS.toggle, INBOX_KEYS.project, INBOX_KEYS.refresh, INBOX_KEYS.rename, "tab"]) {
      const result = applyInboxKey(state, chord, ROWS);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
    }
  });

  it("the name stops at the cap", () => {
    const full = inboxState({ selectedId: "a", rename: "x".repeat(INBOX_TEXT_MAX) });
    expect(applyInboxKey(full, "y", ROWS).state).toBe(full);
  });
});

describe("purity", () => {
  it("never changes the state it was given", () => {
    const state = Object.freeze(inboxState({ selectedId: "a", filter: "a" }));
    const rows = Object.freeze(ROWS.map((one) => Object.freeze({ ...one })));
    for (const chord of ["down", "x", "backspace", "escape", "enter", INBOX_KEYS.rename, INBOX_KEYS.new]) {
      expect(() => applyInboxKey(state, chord, rows)).not.toThrow();
    }
    expect(state).toEqual({ open: true, selectedId: "a", filter: "a", rename: null });
  });
});
