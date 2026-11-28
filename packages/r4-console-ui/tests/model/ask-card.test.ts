import { describe, expect, test } from "vitest";

import type { Ask } from "../../src/core";
import { askCardFor, askCardKey, askCommand, noteAllowed, startStage } from "../../src/model/ask-card";
import { type AskCardState, type AskKeyResult, type KeyPress, NOTE_MAX } from "../../src/types";

function ask(fields: Partial<Ask> = {}): Ask {
  return {
    id: "approval:7",
    sessionId: "s1",
    kind: "approval",
    prompt: "Run this command?",
    options: [
      { id: "once", label: "Yes, once" },
      { id: "always", label: "Yes, always for shell_exec this session" },
      { id: "reject", label: "No, tell R4 what to do instead" },
    ],
    allowNote: true,
    state: "open",
    openedAt: 0,
    ...fields,
  } as Ask;
}

const question = (fields: Partial<Ask> = {}) =>
  ask({ id: "question:3", kind: "question", prompt: "Which model?", options: [{ id: "a", label: "1-D" }, { id: "b", label: "3-D" }], allowNote: false, ...fields });
const freeQuestion = () => question({ options: [] });

const k = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, ...mods });

function fresh(a: Ask): AskCardState {
  return askCardFor(undefined, a);
}

/** Press `list` in order from `start`; the result of the last key. */
function keys(a: Ask, list: string[], start: AskCardState = fresh(a)): AskKeyResult {
  let state = start;
  let last: AskKeyResult = { state, used: false };
  for (const key of list) {
    last = askCardKey(state, a, k(key));
    state = last.state;
  }
  return last;
}

describe("helpers", () => {
  test("startStage and noteAllowed", () => {
    expect(startStage(ask())).toBe("choose");
    expect(startStage(freeQuestion())).toBe("note");
    expect(noteAllowed(ask({ allowNote: false }))).toBe(true);
    expect(noteAllowed(question())).toBe(true);
    expect(noteAllowed(ask({ kind: "plan", allowNote: false }))).toBe(false);
    expect(noteAllowed(ask({ kind: "plan", allowNote: true }))).toBe(true);
  });

  test("askCardFor keeps its own state and resets another Ask's", () => {
    const a = ask();
    const state = fresh(a);
    expect(state).toEqual({ askId: "approval:7", stage: "choose", selected: 0, note: "" });
    expect("pending" in state).toBe(false);
    const moved = { ...state, selected: 2 };
    expect(askCardFor(moved, a)).toBe(moved);
    expect(askCardFor(moved, question())).toEqual({ askId: "question:3", stage: "choose", selected: 0, note: "" });
    expect(fresh(freeQuestion()).stage).toBe("note");
  });
});

describe("askCardKey: not the card's key", () => {
  test("another Ask's state and chords are unused, state kept", () => {
    const a = ask();
    const other = fresh(question());
    const r1 = askCardKey(other, a, k("1"));
    expect(r1).toEqual({ state: other, used: false });
    expect(r1.state).toBe(other);
    const state = fresh(a);
    for (const mod of [{ ctrl: true }, { alt: true }, { meta: true }]) {
      const r = askCardKey(state, a, k("g", mod));
      expect(r.used).toBe(false);
      expect(r.state).toBe(state);
    }
  });
});

describe("askCardKey: choose", () => {
  test("a digit answers with that option", () => {
    const a = ask();
    const r = askCardKey(fresh(a), a, k("2"));
    expect(r.used).toBe(true);
    expect(r.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
    expect(r.state).toEqual(fresh(a));
  });

  test("a digit with no option, and 0, do nothing", () => {
    const a = ask();
    const state = fresh(a);
    for (const key of ["4", "9", "0"]) {
      const r = askCardKey(state, a, k(key));
      expect(r).toEqual({ state, used: true });
      expect(r.state).toBe(state);
    }
  });

  test("arrows move and stop at the ends; Enter answers the selected", () => {
    const a = ask();
    expect(keys(a, ["ArrowUp"]).state.selected).toBe(0);
    expect(keys(a, ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"]).state.selected).toBe(2);
    const r = keys(a, ["ArrowDown", "Enter"]);
    expect(r.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
  });

  test("y, a, n alias the approval options", () => {
    const a = ask();
    expect(askCardKey(fresh(a), a, k("y")).effect).toEqual({ kind: "answer", askId: a.id, optionId: "once" });
    expect(askCardKey(fresh(a), a, k("a")).effect).toEqual({ kind: "answer", askId: a.id, optionId: "always" });
    expect(askCardKey(fresh(a), a, k("n")).effect).toEqual({ kind: "answer", askId: a.id, optionId: "reject" });
  });

  test("aliases do nothing on a question or without the option", () => {
    const q = question();
    expect(askCardKey(fresh(q), q, k("y"))).toEqual({ state: fresh(q), used: true });
    const twoOptions = ask({ options: [{ id: "once", label: "Yes" }, { id: "no", label: "No" }] });
    expect(askCardKey(fresh(twoOptions), twoOptions, k("a")).effect).toBeUndefined();
    expect(askCardKey(fresh(twoOptions), twoOptions, k("n")).effect).toBeUndefined();
  });

  test("Tab opens a note for the selected option; Shift+Tab is left to the browser", () => {
    const a = ask();
    const r = keys(a, ["ArrowDown", "Tab"]);
    expect(r.state).toEqual({ askId: a.id, stage: "note", selected: 1, pending: "always", note: "" });
    const state = fresh(a);
    expect(askCardKey(state, a, k("Tab", { shift: true }))).toEqual({ state, used: false });
  });

  test("Tab that opens no note is left to the browser (no keyboard trap)", () => {
    const plan = ask({ kind: "plan", allowNote: false, options: [{ id: "go", label: "Go" }] });
    const state = fresh(plan);
    expect(askCardKey(state, plan, k("Tab"))).toEqual({ state, used: false });
    const a = ask();
    const noting = keys(a, ["Tab"]).state;
    expect(askCardKey(noting, a, k("Tab"))).toEqual({ state: noting, used: false });
    const confirming = keys(a, ["Escape"]).state;
    expect(askCardKey(confirming, a, k("Tab"))).toEqual({ state: confirming, used: false });
  });

  test("Escape asks for a confirmation and sends nothing", () => {
    const a = ask();
    const r = askCardKey(fresh(a), a, k("Escape"));
    expect(r.state.stage).toBe("confirm");
    expect(r.effect).toBeUndefined();
    expect(r.used).toBe(true);
  });

  test("other keys are used and do nothing", () => {
    const a = ask();
    const state = fresh(a);
    const r = askCardKey(state, a, k("x"));
    expect(r).toEqual({ state, used: true });
    expect(r.state).toBe(state);
  });
});

describe("askCardKey: note", () => {
  test("typing, Backspace by code point, Enter with the note", () => {
    const a = ask();
    const r = keys(a, ["Tab", "u", "s", "e", " ", "v", "😀", "Backspace", "Backspace", " ", " ", "Enter"]);
    expect(r.effect).toEqual({ kind: "answer", askId: a.id, optionId: "once", note: "use" });
    expect(r.state).toEqual(fresh(a));
  });

  test("an empty note answers without one", () => {
    const a = ask();
    const r = keys(a, ["Tab", " ", "Enter"]);
    expect(r.effect).toEqual({ kind: "answer", askId: a.id, optionId: "once" });
    expect(r.effect && "note" in r.effect).toBe(false);
  });

  test("the note stops at NOTE_MAX code points", () => {
    const a = ask();
    const start: AskCardState = { askId: a.id, stage: "note", selected: 0, pending: "once", note: "é".repeat(NOTE_MAX) };
    const r = askCardKey(start, a, k("x"));
    expect(r.state.note).toBe(start.note);
    expect(r.used).toBe(true);
  });

  test("named keys other than the ones listed do nothing", () => {
    const a = ask();
    const start: AskCardState = { askId: a.id, stage: "note", selected: 0, pending: "once", note: "ab" };
    expect(askCardKey(start, a, k("ArrowLeft"))).toEqual({ state: start, used: true });
  });

  test("Escape goes back to the options and drops the note", () => {
    const a = ask();
    const r = keys(a, ["ArrowDown", "Tab", "h", "i", "Escape"]);
    expect(r.state).toEqual({ askId: a.id, stage: "choose", selected: 1, note: "" });
    expect("pending" in r.state).toBe(false);
  });

  test("a free answer is sent trimmed; empty sends nothing", () => {
    const q = freeQuestion();
    const r = keys(q, [" ", "a", "k", " ", "Enter"]);
    expect(r.effect).toEqual({ kind: "answer", askId: q.id, note: "ak" });
    const empty = keys(q, [" ", "Enter"]);
    expect(empty.effect).toBeUndefined();
    expect(empty.used).toBe(true);
  });

  test("Escape on a free answer asks to dismiss, keeping the text", () => {
    const q = freeQuestion();
    const r = keys(q, ["h", "Escape"]);
    expect(r.state).toEqual({ askId: q.id, stage: "confirm", selected: 0, note: "h" });
  });
});

describe("askCardKey: confirm", () => {
  test("Enter and y reject", () => {
    const a = ask();
    for (const key of ["Enter", "y"]) {
      const r = keys(a, ["Escape", key]);
      expect(r.effect).toEqual({ kind: "reject", askId: a.id });
      expect(r.state).toEqual(fresh(a));
    }
  });

  test("Escape and n go back, keeping the selection", () => {
    const a = ask();
    for (const key of ["Escape", "n"]) {
      const r = keys(a, ["ArrowDown", "Escape", key]);
      expect(r.state).toEqual({ askId: a.id, stage: "choose", selected: 1, note: "" });
      expect(r.effect).toBeUndefined();
    }
  });

  test("a free answer goes back to its text", () => {
    const q = freeQuestion();
    const r = keys(q, ["h", "Escape", "Escape"]);
    expect(r.state).toEqual({ askId: q.id, stage: "note", selected: 0, note: "h" });
  });

  test("other keys do nothing", () => {
    const a = ask();
    const confirm = askCardKey(fresh(a), a, k("Escape")).state;
    expect(askCardKey(confirm, a, k("1"))).toEqual({ state: confirm, used: true });
  });
});

describe("askCommand", () => {
  test("answer with option and note", () => {
    expect(askCommand("s1", ask(), { kind: "answer", askId: "approval:7", optionId: "once", note: "venv" })).toEqual({
      kind: "ask.answer",
      sid: "s1",
      askId: "approval:7",
      askKind: "approval",
      optionId: "once",
      note: "venv",
    });
  });

  test("answer carries only what it has", () => {
    const command = askCommand("s1", freeQuestion(), { kind: "answer", askId: "question:3", note: "ak135" });
    expect(command).toEqual({ kind: "ask.answer", sid: "s1", askId: "question:3", askKind: "question", note: "ak135" });
    expect("optionId" in command).toBe(false);
  });

  test("reject", () => {
    expect(askCommand("s2", question(), { kind: "reject", askId: "question:3" })).toEqual({
      kind: "ask.reject",
      sid: "s2",
      askId: "question:3",
      askKind: "question",
    });
  });
});
