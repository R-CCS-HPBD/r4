/**
 * The note stage of the card (lane UX-S3, task s3-03): a one-line input
 * for the note of a Yes or a No, and for the free answer of a question.
 */

import { describe, expect, it } from "bun:test";
import { ANSWER_EMPTY_HINT, NOTE_EMPTY_HINT } from "../../src/shell2/dock/hint";
import { noteKey, notePaste } from "../../src/shell2/dock/note";
import { type DockState, NOTE_MAX } from "../../src/shell2/dock/types";
import { approval, focusedOn, freeQuestion, frozen, question } from "./helpers";

function noting(note = "", fields: Partial<DockState> = {}): DockState {
  return focusedOn(approval(), { stage: "note", selected: 2, pending: "reject", note, ...fields });
}

function typed(state: DockState, chords: readonly string[]): DockState {
  return chords.reduce((current, chord) => noteKey(current, approval(), chord).state, state);
}

describe("noteKey: not the note's key", () => {
  it("another stage, another Ask, no focus", () => {
    const choosing = focusedOn(approval());
    expect(noteKey(choosing, approval(), "a")).toEqual({ state: choosing, used: false });
    const confirming = focusedOn(approval(), { stage: "confirm" });
    expect(noteKey(confirming, approval(), "enter").used).toBe(false);
    const other = focusedOn(question(), { stage: "note" });
    const result = noteKey(other, approval(), "a");
    expect(result.used).toBe(false);
    expect(result.state).toBe(other);
  });

  it("shell chords pass through, but not ctrl+u", () => {
    const state = noting("abc");
    for (const chord of ["ctrl+g", "ctrl+o", "ctrl+c", "alt+enter", "pageup", "pagedown", "f1"]) {
      const result = noteKey(state, approval(), chord);
      expect(result.used).toBe(false);
      expect(result.state).toBe(state);
    }
    expect(noteKey(state, approval(), "ctrl+u")).toEqual({ state: noting(""), used: true });
  });
});

describe("noteKey: typing", () => {
  it("characters and space are appended", () => {
    const state = typed(noting(), ["u", "s", "e", "space", "v", "e", "n", "v", "?", "1", "é", "日"]);
    expect(state.note).toBe("use venv?1é日");
    expect(state.stage).toBe("note");
    expect(state.pending).toBe("reject");
  });

  it("every typing key is used", () => {
    expect(noteKey(noting(), approval(), "y")).toEqual({ state: noting("y"), used: true });
    expect(noteKey(noting(), approval(), "space").used).toBe(true);
  });

  it("y, n, a and digits are text here, never an answer", () => {
    for (const chord of ["y", "n", "a", "1", "3"]) {
      const result = noteKey(noting(), approval(), chord);
      expect(result.effect).toBeUndefined();
      expect(result.state.note).toBe(chord);
    }
  });

  it("backspace removes one code point; nothing on an empty note", () => {
    expect(noteKey(noting("ab😀"), approval(), "backspace").state.note).toBe("ab");
    expect(noteKey(noting("a"), approval(), "backspace").state.note).toBe("");
    const empty = noteKey(noting(""), approval(), "backspace");
    expect(empty.state.note).toBe("");
    expect(empty.used).toBe(true);
  });

  it("a note stops at NOTE_MAX code points", () => {
    const full = noting("😀".repeat(NOTE_MAX));
    const result = noteKey(full, approval(), "x");
    expect(result.used).toBe(true);
    expect(result.state.note).toBe(full.note);
    const almost = noting("a".repeat(NOTE_MAX - 1));
    expect(noteKey(almost, approval(), "b").state.note).toBe(`${"a".repeat(NOTE_MAX - 1)}b`);
  });

  it("named keys that are not text do nothing", () => {
    const state = noting("abc");
    for (const chord of ["up", "down", "left", "right", "tab", "shift+tab", "home", "delete"]) {
      const result = noteKey(state, approval(), chord);
      expect(result.used).toBe(true);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
    }
  });
});

describe("noteKey: enter", () => {
  const RELEASED: DockState = { stage: "choose", selected: 0, note: "", seen: ["approval:7"] };

  it("sends the option with the trimmed note and releases the focus", () => {
    const result = noteKey(noting("  use the venv "), approval(), "enter");
    expect(result).toEqual({ state: RELEASED, used: true, effect: { kind: "answer", askId: "approval:7", optionId: "reject", note: "use the venv" } });
  });

  // Finding persona-04 (2026-12-30): Tab then Enter approved a command.
  it("an empty note sends nothing and says so", () => {
    for (const pending of ["once", "reject"]) {
      const state = { ...noting("   "), pending };
      const result = noteKey(state, approval(), "enter");
      expect(result).toEqual({ state, used: true, hint: NOTE_EMPTY_HINT });
    }
    const asked = freeQuestion();
    const free = focusedOn(asked, { stage: "note", note: "" });
    expect(noteKey(free, asked, "enter")).toEqual({ state: free, used: true, hint: ANSWER_EMPTY_HINT });
  });

  it("the note of a refusal can only reject", () => {
    const result = noteKey(noting("yes do it, approve"), approval(), "enter");
    expect(result.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "reject", note: "yes do it, approve" });
  });

  it("a free answer is sent as the note, with no optionId key", () => {
    const asked = freeQuestion();
    const result = noteKey(focusedOn(asked, { stage: "note", note: " KMI " }), asked, "enter");
    expect(result.effect).toEqual({ kind: "answer", askId: "question:4", note: "KMI" });
    expect(result.effect && Object.hasOwn(result.effect, "optionId")).toBe(false);
    expect(result.state.focus).toBeUndefined();
  });

  it("an empty free answer is not sent", () => {
    const asked = freeQuestion();
    const state = focusedOn(asked, { stage: "note", note: "  " });
    const result = noteKey(state, asked, "enter");
    expect(result.used).toBe(true);
    expect(result.state).toBe(state);
    expect(result.effect).toBeUndefined();
  });
});

describe("noteKey: escape", () => {
  it("an Ask with options goes back to them; the note and the pending option are dropped", () => {
    const result = noteKey(noting("half a note"), approval(), "escape");
    expect(result).toEqual({ state: focusedOn(approval(), { selected: 2 }), used: true });
    expect(Object.hasOwn(result.state, "pending")).toBe(false);
    expect(result.effect).toBeUndefined();
  });

  it("an Ask with no option asks before it is dismissed; the note stays", () => {
    const asked = freeQuestion();
    const result = noteKey(focusedOn(asked, { stage: "note", note: "KM" }), asked, "escape");
    expect(result).toEqual({ state: focusedOn(asked, { stage: "confirm", note: "KM" }), used: true });
    expect(result.effect).toBeUndefined();
  });
});

describe("notePaste", () => {
  it("a paste is appended as one line", () => {
    expect(notePaste(noting("see: "), "line one\r\nline two\n\n\tend").note).toBe("see: line one line two end");
  });

  it("control characters are removed", () => {
    expect(notePaste(noting(), "a\u0007b\u001b[31mc\u007f").note).toBe("ab[31mc");
  });

  it("a paste is cut at NOTE_MAX code points", () => {
    const pasted = notePaste(noting("ab"), "😀".repeat(NOTE_MAX));
    expect([...pasted.note].length).toBe(NOTE_MAX);
    expect(pasted.note.startsWith("ab😀")).toBe(true);
  });

  it("outside the note stage, or with nothing to add, the same object comes back", () => {
    const choosing = focusedOn(approval());
    expect(notePaste(choosing, "text")).toBe(choosing);
    const confirming = focusedOn(approval(), { stage: "confirm", note: "x" });
    expect(notePaste(confirming, "text")).toBe(confirming);
    const state = noting("abc");
    expect(notePaste(state, "")).toBe(state);
    expect(notePaste(state, "\u0007")).toBe(state);
    const full = noting("a".repeat(NOTE_MAX));
    expect(notePaste(full, "more")).toBe(full);
  });

  it("keeps every other field", () => {
    expect(notePaste(noting("a"), "b")).toEqual(noting("ab"));
  });
});

describe("note.ts: purity", () => {
  it("does not change its arguments", () => {
    const target = frozen(approval());
    for (const chord of ["a", "space", "backspace", "ctrl+u", "enter", "escape", "up"]) {
      expect(() => noteKey(frozen(noting("abc")), target, chord)).not.toThrow();
    }
    expect(() => notePaste(frozen(noting("abc")), "def")).not.toThrow();
  });
});
