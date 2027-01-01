import { describe, expect, test } from "vitest";

import { type Ask, askOptions } from "../../src/core";
import {
  askCardFor,
  askCardKey,
  askCardKeys,
  askCardLabel,
  askCardMark,
  askCardNoteText,
  askCardOpenNote,
  askCardPick,
  askCardPress,
  askCommand,
  isStandingGrant,
  noteAllowed,
  nothingMarked,
  startSelected,
  startStage,
} from "../../src/model/ask-card";
import {
  ASK_BURST_MS,
  ASK_GUARD_HINT,
  ASK_GUARD_MS,
  ASK_NOTE_HINT,
  ASK_NOTE_KEYS,
  ASK_NOTE_UNMARKED_HINT,
  ASK_NOTE_UNMARKED_KEYS,
  ASK_UNMARKED_HINT,
  type AskCardState,
  type AskKeyResult,
  type KeyPress,
  NO_SELECTION,
  NOTE_MAX,
} from "../../src/types";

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

/** The card appeared at 0; `LATER` is past its guard. */
const LATER = 10_000;

function fresh(a: Ask): AskCardState {
  return askCardFor(undefined, a, 0);
}

/** Press `list` in order from `start`, all at LATER; the result of the last key. */
function keys(a: Ask, list: string[], start: AskCardState = fresh(a)): AskKeyResult {
  let state = start;
  let last: AskKeyResult = { state, used: false };
  for (const key of list) {
    last = askCardKey(state, a, k(key), LATER);
    state = last.state;
  }
  return last;
}

describe("helpers", () => {
  test("startStage and noteAllowed", () => {
    expect(startStage(ask())).toBe("choose");
    expect(startStage(freeQuestion())).toBe("note");
    expect(noteAllowed(question())).toBe(true);
    expect(noteAllowed(ask({ kind: "plan", allowNote: false }))).toBe(false);
    expect(noteAllowed(ask({ kind: "plan", allowNote: true }))).toBe(true);
  });

  test("an approval takes no note: its route would throw it away", () => {
    expect(noteAllowed(ask({ allowNote: true }))).toBe(false);
    expect(noteAllowed(ask({ allowNote: false }))).toBe(false);
    expect(askCardOpenNote(fresh(ask()), ask())).toEqual(fresh(ask()));
  });

  test("askCardFor keeps its own state and resets another Ask's", () => {
    const a = ask();
    const state = askCardFor(undefined, a, 1000);
    expect(state).toEqual({ askId: "approval:7", stage: "choose", selected: NO_SELECTION, note: "", guardUntil: 1000 + ASK_GUARD_MS });
    expect("pending" in state).toBe(false);
    expect("hint" in state).toBe(false);
    expect(askCardFor(state, a, 5000)).toBe(state);
    const moved = { ...state, selected: 2 };
    expect(askCardFor(moved, a, 5000)).toBe(moved);
    expect(askCardFor(moved, question(), 5000)).toEqual({ askId: "question:3", stage: "choose", selected: NO_SELECTION, note: "", guardUntil: 5000 + ASK_GUARD_MS });
    expect(askCardFor(state, ask({ id: "approval:8" }), 5000).guardUntil).toBe(5000 + ASK_GUARD_MS);
    expect(fresh(freeQuestion()).stage).toBe("note");
  });

  test("no choice is marked at first, and Tab never enters the options at a standing grant", () => {
    expect(isStandingGrant({ id: "always", label: "Yes, always" })).toBe(true);
    expect(isStandingGrant({ id: "auto_approve", label: "Stop asking" })).toBe(true);
    expect(isStandingGrant({ id: "x", label: "Always allow this tool" })).toBe(true);
    expect(isStandingGrant({ id: "once", label: "Yes, once" })).toBe(false);
    const alwaysFirst = ask({ options: [{ id: "always", label: "Yes, always" }, { id: "once", label: "Yes, once" }, { id: "reject", label: "No" }] });
    expect(startSelected(alwaysFirst)).toBe(1);
    expect(fresh(alwaysFirst).selected).toBe(NO_SELECTION);
    expect(nothingMarked(fresh(alwaysFirst), alwaysFirst)).toBe(true);
    expect(nothingMarked({ selected: 1 }, alwaysFirst)).toBe(false);
    expect(startSelected(ask({ options: [{ id: "always", label: "Always" }, { id: "no", label: "No" }] }))).toBe(1);
    expect(startSelected(ask({ options: [{ id: "always", label: "Always" }] }))).toBe(0);
    expect(startSelected(question())).toBe(0);
  });

  test("a word that only begins like one is no standing grant", () => {
    expect(isStandingGrant({ id: "automatic", label: "Automatic picking" })).toBe(false);
    expect(isStandingGrant({ id: "autocorrelation", label: "Autocorrelation" })).toBe(false);
    expect(isStandingGrant({ id: "x", label: "Switch to autopilot" })).toBe(true);
    expect(isStandingGrant({ id: "x", label: "Auto-approve the rest" })).toBe(true);
  });

  test("a plan's autopilot answer is a standing grant: not marked at first, not sent by its digit (D1)", () => {
    // The ids and labels of the core's plan Ask (project/session.ts PLAN_OPTIONS).
    const plan = ask({
      id: "plan:1",
      kind: "plan",
      prompt: "Run this plan?",
      allowNote: false,
      options: [
        { id: "execute_auto", label: "accept — switch to autopilot and run" },
        { id: "execute_ask", label: "accept — switch to chat (manual approval) and run" },
        { id: "keep_planning", label: "keep planning — revise with the next message" },
      ],
    } as Partial<Ask>);
    expect(plan.options.map(isStandingGrant)).toEqual([true, false, false]);
    expect(startSelected(plan)).toBe(1);
    // A bare Enter answers nothing (task D-25): no answer is marked yet.
    const bare = keys(plan, ["Enter"]);
    expect(bare.effect).toBeUndefined();
    expect(bare.state.hint).toBe(ASK_UNMARKED_HINT);
    // The digit 1 only marks autopilot; Enter after that sends it.
    const marked = keys(plan, ["1"]);
    expect(marked.effect).toBeUndefined();
    expect(marked.state.selected).toBe(0);
    expect(marked.state.hint).toBe('"accept — switch to autopilot and run" is marked, not sent. Press Enter, or Confirm, to send it.');
    expect(keys(plan, ["Enter"], marked.state).effect).toEqual({ kind: "answer", askId: "plan:1", optionId: "execute_auto" });
    expect(askCardPick(fresh(plan), plan, "execute_auto").effect).toBeUndefined();
  });

  test("the keys line names every key of the stage", () => {
    const a = ask();
    expect(askCardKeys(fresh(a), a)).toBe("1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    expect(askCardKeys(fresh(question()), question())).toBe("1–2 answer · ↑ ↓ then Enter · Esc to dismiss");
    expect(askCardKeys(fresh(a), ask({ options: [{ id: "once", label: "Yes" }] }))).toBe("1 answer · ↑ ↓ then Enter · Esc to refuse");
    expect(askCardKeys(keys(a, ["Escape"]).state, a)).toBe("Enter refuses · Esc goes back");
    expect(askCardKeys(keys(question(), ["Escape"]).state, question())).toBe("Enter dismisses · Esc goes back");
    expect(askCardKeys(askCardOpenNote(keys(question(), ["ArrowDown"]).state, question()), question())).toBe(ASK_NOTE_KEYS);
    expect(ASK_NOTE_KEYS).toBe("Enter sends · ↑ ↓ on a choice changes the answer · Esc back to the choices");
    // No option marked yet: Enter sends nothing there, so the line does not say it does.
    expect(askCardKeys(askCardOpenNote(fresh(question()), question()), question())).toBe(ASK_NOTE_UNMARKED_KEYS);
    expect(ASK_NOTE_UNMARKED_KEYS).toBe("↑ ↓ on a choice marks the answer, then Enter sends · Esc back to the choices");
    expect(askCardKeys(fresh(freeQuestion()), freeQuestion())).toBe("Enter sends · Esc to dismiss");
  });

  test("the card's name says what it is", () => {
    expect(askCardLabel(ask())).toBe("Approval needed: Run this command?");
    expect(askCardLabel(question())).toBe("Question: Which model?");
    expect(askCardLabel(ask({ kind: "plan" }))).toBe("Your answer is needed: Run this command?");
  });
});

describe("askCardKey: not the card's key", () => {
  test("another Ask's state, a chord, Tab, a key with a name", () => {
    const a = ask();
    const state = fresh(a);
    expect(askCardKey(state, ask({ id: "approval:8" }), k("1"), LATER)).toEqual({ state, used: false });
    expect(askCardKey(state, a, k("1", { ctrl: true }), LATER)).toEqual({ state, used: false });
    expect(askCardKey(state, a, k("PageDown"), LATER)).toEqual({ state, used: false });
    expect(askCardKey(state, a, k("Shift"), LATER)).toEqual({ state, used: false });
  });

  test("Tab never changes the card: it moves the focus (web-next-persona-05)", () => {
    for (const a of [ask(), question(), freeQuestion()]) {
      for (const state of [fresh(a), keys(a, ["Escape"]).state, askCardOpenNote(fresh(a), a)]) {
        expect(askCardKey(state, a, k("Tab"), LATER)).toEqual({ state, used: false });
        expect(askCardKey(state, a, k("Tab", { shift: true }), LATER)).toEqual({ state, used: false });
      }
    }
  });
});

describe("askCardKey: choose", () => {
  test("a digit answers its option", () => {
    const a = ask();
    expect(keys(a, ["1"]).effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
    expect(keys(a, ["3"]).effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "reject" });
    expect(keys(question(), ["2"]).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "b" });
  });

  test("a digit on a standing grant only marks it; Enter then sends it (web-next-rubric-08)", () => {
    const a = ask();
    const marked = keys(a, ["2"]);
    expect(marked.effect).toBeUndefined();
    expect(marked.used).toBe(true);
    expect(marked.state.selected).toBe(1);
    expect(marked.state.hint).toBe('"Yes, always for shell_exec this session" is marked, not sent. Press Enter, or Confirm, to send it.');
    const sent = keys(a, ["Enter"], marked.state);
    expect(sent.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
    expect(sent.state.hint).toBeUndefined();
  });

  test("y, a and n are no aliases: a letter never answers (web-next-rubric-08)", () => {
    const a = ask();
    for (const letter of ["y", "a", "n", "x", " "]) {
      const result = keys(a, [letter]);
      expect(result.effect, letter).toBeUndefined();
      expect(result.used, letter).toBe(true);
      expect(result.state.hint, letter).toBe("That key is not an answer. 1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    }
    expect(keys(a, ["7"]).state.hint).toBe("That key is not an answer. 1–3 answer · ↑ ↓ then Enter · Esc to refuse");
  });

  // Task D-25 (main). Adapted to the wave's decisions: the keys carry the
  // time of the press, Enter on an unmarked card says so in a hint, and the
  // digit of a standing grant marks it instead of sending it.
  test("Enter requires an explicit selection", () => {
    const a = ask();
    const state = fresh(a);
    expect(askOptions(a, state.selected).map((option) => option.selected)).toEqual([false, false, false]);
    const entered = askCardKey(state, a, k("Enter"), LATER);
    expect(entered).toEqual({ state: { ...state, hint: ASK_UNMARKED_HINT }, used: true });
    expect(entered.effect).toBeUndefined();
    expect(askCardPress(state, a, k("Enter")).effect).toBeUndefined();

    expect(keys(a, ["3"]).effect).toEqual({ kind: "answer", askId: a.id, optionId: "reject" });
    expect(keys(a, ["2", "Enter"]).effect).toEqual({ kind: "answer", askId: a.id, optionId: "always" });

    const moved = askCardKey(state, a, k("ArrowDown"), LATER);
    expect(moved.state.selected).toBe(0);
    expect(askOptions(a, moved.state.selected).map((option) => option.selected)).toEqual([true, false, false]);
    expect(askCardKey(moved.state, a, k("Enter"), LATER).effect).toEqual({ kind: "answer", askId: a.id, optionId: "once" });
  });

  test("arrows move and stop at the ends; Enter answers the selected", () => {
    const a = ask();
    expect(keys(a, ["ArrowUp"]).state.selected).toBe(0);
    expect(keys(a, ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"]).state.selected).toBe(2);
    const r = keys(a, ["ArrowDown", "ArrowDown", "Enter"]);
    expect(r.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
  });

  test("y, a, n do not answer without an explicit selection", () => {
    const a = ask();
    const state = fresh(a);
    for (const key of ["y", "a", "n"]) {
      const result = askCardKey(state, a, k(key), LATER);
      expect(result.effect, key).toBeUndefined();
      expect(result.used, key).toBe(true);
      expect(result.state.selected, key).toBe(NO_SELECTION);
      expect(result.state.stage, key).toBe("choose");
    }
  });

  test("aliases do nothing on a question or without the option", () => {
    const q = question();
    expect(askCardKey(fresh(q), q, k("y"), LATER).effect).toBeUndefined();
    const twoOptions = ask({ options: [{ id: "once", label: "Yes" }, { id: "no", label: "No" }] });
    expect(askCardKey(fresh(twoOptions), twoOptions, k("a"), LATER).effect).toBeUndefined();
    expect(askCardKey(fresh(twoOptions), twoOptions, k("n"), LATER).effect).toBeUndefined();
  });

  test("arrows move the mark without wrapping and clear the hint; Enter answers the marked option", () => {
    const a = question();
    expect(keys(a, ["ArrowUp"]).state.selected).toBe(0);
    expect(keys(a, ["ArrowDown", "ArrowDown", "ArrowDown"]).state.selected).toBe(1);
    expect(keys(a, ["x", "ArrowDown"]).state.hint).toBeUndefined();
    expect(keys(a, ["ArrowDown", "ArrowDown", "Enter"]).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "b" });
    expect(keys(a, ["ArrowDown", "Enter"]).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "a" });
    expect(keys(a, ["Enter", "ArrowDown"]).state.hint).toBeUndefined();
  });

  test("an effect keeps the state", () => {
    const a = question();
    const result = keys(a, ["ArrowDown", "ArrowDown", "Enter"]);
    expect(result.state).toEqual({ ...fresh(a), selected: 1 });
  });
});

describe("askCardKey: the guard (D1)", () => {
  test("a key just after the card appeared is not an answer", () => {
    const a = ask();
    const state = askCardFor(undefined, a, 1000);
    for (const key of ["1", "3", "Enter"]) {
      const early = askCardKey(state, a, k(key), 1000 + ASK_GUARD_MS - 1);
      expect(early.effect, key).toBeUndefined();
      expect(early.used, key).toBe(true);
      // Enter has nothing to send on a fresh card (task D-25), so its hint says that.
      expect(early.state.hint, key).toBe(key === "Enter" ? ASK_UNMARKED_HINT : ASK_GUARD_HINT);
      expect(early.state.selected, key).toBe(NO_SELECTION);
    }
    expect(askCardKey(state, a, k("1"), 1000 + ASK_GUARD_MS).effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
  });

  test("Enter on a marked option inside the guard is not an answer (D1)", () => {
    const a = ask();
    const state = askCardFor(undefined, a, 1000);
    const marked = askCardKey(state, a, k("ArrowDown"), 1100);
    expect(marked.state.selected).toBe(0);
    const early = askCardKey(marked.state, a, k("Enter"), 1200);
    expect(early.effect).toBeUndefined();
    expect(early.used).toBe(true);
    expect(early.state.hint).toBe(ASK_GUARD_HINT);
    expect(early.state.selected).toBe(0);
    // The same Enter after the guard and a pause sends the marked option.
    const late = askCardKey(marked.state, a, k("Enter"), 1000 + ASK_GUARD_MS + ASK_BURST_MS);
    expect(late.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
  });

  test("a burst that began inside the guard is not an answer either", () => {
    const a = ask();
    let state = askCardFor(undefined, a, 0);
    // "hello" then Enter, a key every 200 ms, the first inside the guard.
    let at = ASK_GUARD_MS - 100;
    for (const key of ["h", "e", "l", "l", "o", "Enter", "1"]) {
      const result = askCardKey(state, a, k(key), at);
      expect(result.effect, key).toBeUndefined();
      state = result.state;
      at += ASK_BURST_MS - 100;
    }
    // A pause ends the burst.
    const after = askCardKey(state, a, k("1"), at + ASK_BURST_MS);
    expect(after.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
  });

  test("a guarded Escape, Enter does not refuse", () => {
    const a = ask();
    const escaped = askCardKey(askCardFor(undefined, a, 0), a, k("Escape"), 100);
    expect(escaped.state.stage).toBe("confirm");
    const entered = askCardKey(escaped.state, a, k("Enter"), 200);
    expect(entered.effect).toBeUndefined();
    expect(entered.state.hint).toBe(ASK_GUARD_HINT);
  });

  test("a key that is not the card's does not feed the burst", () => {
    const a = ask();
    const state = askCardFor(undefined, a, 0);
    expect(askCardKey(state, a, k("Tab"), 100)).toEqual({ state, used: false });
  });

  test("the card's own buttons are not behind the guard", () => {
    const a = ask();
    const state = askCardFor(undefined, a, 0);
    const marked = askCardMark(state, a, "once");
    expect(askCardPress(marked, a, k("Enter")).effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
    expect(askCardPick(state, a, "reject").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "reject" });
  });
});

describe("clicks", () => {
  test("a click answers, but only marks a standing grant", () => {
    const a = ask();
    expect(askCardPick(fresh(a), a, "once").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
    const marked = askCardPick(fresh(a), a, "always");
    expect(marked.effect).toBeUndefined();
    expect(marked.state.selected).toBe(1);
    expect(marked.state.hint).toContain("is marked, not sent");
    expect(askCardPick(fresh(a), a, "nope")).toEqual({ state: fresh(a), used: false });
    expect(askCardPick(keys(a, ["Escape"]).state, a, "once").used).toBe(false);
  });

  test("a focused option is the marked one", () => {
    const a = ask();
    expect(askCardMark(fresh(a), a, "reject").selected).toBe(2);
    const state = fresh(a);
    const once = askCardMark(state, a, "once");
    expect(once.selected).toBe(0);
    expect(askCardMark(once, a, "once")).toBe(once);
    expect(askCardMark(state, a, "nope")).toBe(state);
  });
});

describe("the note (web-next-persona-05, web-next-rubric-11)", () => {
  test("Add a note keeps the marked option and names it as pending", () => {
    const a = question();
    const marked = keys(a, ["ArrowDown", "ArrowDown"]).state;
    const noted = askCardOpenNote(marked, a);
    expect(noted).toEqual({ ...marked, stage: "note", pending: "b" });
    expect(askCardOpenNote(noted, a)).toBe(noted);
  });

  test("Enter sends exactly the option the note was opened for", () => {
    const a = question();
    const noted = askCardNoteText(askCardOpenNote(keys(a, ["ArrowDown", "ArrowDown"]).state, a), "  use the newer grid ");
    expect(noted.note).toBe("  use the newer grid ");
    expect(keys(a, ["Enter"], noted).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "b", note: "use the newer grid" });
    const bare = askCardOpenNote(keys(a, ["ArrowDown"]).state, a);
    expect(keys(a, ["Enter"], bare).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "a" });
  });

  test("a note opened before an option is marked sends nothing until one is marked (task D-25)", () => {
    const a = question();
    const noted = askCardNoteText(askCardOpenNote(fresh(a), a), "why");
    expect(noted.stage).toBe("note");
    expect("pending" in noted).toBe(false);
    expect(askCardKeys(noted, a)).toBe(ASK_NOTE_UNMARKED_KEYS);
    const entered = keys(a, ["Enter"], noted);
    expect(entered.effect).toBeUndefined();
    expect(entered.state).toEqual({ ...noted, hint: ASK_NOTE_UNMARKED_HINT });
    expect(askCardPress(noted, a, k("Enter")).effect).toBeUndefined();
    const picked = askCardPick(entered.state, a, "b");
    expect(picked.effect).toBeUndefined();
    expect(picked.state).toEqual({ ...noted, selected: 1, pending: "b" });
    expect(keys(a, ["ArrowDown"], noted).state).toEqual({ ...noted, selected: 0, pending: "a" });
    expect(askCardMark(noted, a, "b")).toEqual({ ...noted, selected: 1, pending: "b" });
    expect(keys(a, ["Enter"], picked.state).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "b", note: "why" });
    const back = keys(a, ["Escape"], noted);
    expect(back.state).toEqual({ ...fresh(a), note: "why" });
  });

  test("a click or the focus on another option moves the note to it, and sends nothing", () => {
    const a = question();
    const noted = askCardNoteText(askCardOpenNote(keys(a, ["ArrowDown"]).state, a), "why");
    const moved = askCardPick(noted, a, "b");
    expect(moved.effect).toBeUndefined();
    expect(moved.state).toEqual({ ...noted, selected: 1, pending: "b" });
    expect(askCardMark(noted, a, "b")).toEqual({ ...noted, selected: 1, pending: "b" });
    expect(keys(a, ["Enter"], moved.state).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "b", note: "why" });
  });

  test("in the note stage the arrows change the answer the note goes with (web-next-persona-05)", () => {
    const a = question();
    const noted = askCardNoteText(askCardOpenNote(keys(a, ["ArrowDown", "ArrowDown"]).state, a), "why");
    const up = keys(a, ["ArrowUp"], noted);
    expect(up.effect).toBeUndefined();
    expect(up.state).toEqual({ ...noted, selected: 0, pending: "a" });
    expect(keys(a, ["ArrowUp"], up.state).state).toEqual(up.state);
    expect(keys(a, ["ArrowDown"], up.state).state).toEqual(noted);
    expect(keys(a, ["Enter"], up.state).effect).toEqual({ kind: "answer", askId: "question:3", optionId: "a", note: "why" });
  });

  test("the text is cut at NOTE_MAX code points", () => {
    const a = freeQuestion();
    expect([...askCardNoteText(fresh(a), "é".repeat(NOTE_MAX + 5)).note]).toHaveLength(NOTE_MAX);
  });

  test("a key outside the field gives a hint, never text and never an answer", () => {
    const a = question();
    const noted = askCardOpenNote(keys(a, ["ArrowDown"]).state, a);
    const typed = keys(a, ["2"], noted);
    expect(typed.effect).toBeUndefined();
    expect(typed.state).toEqual({ ...noted, hint: ASK_NOTE_HINT });
    // No option marked yet: Enter sends nothing there, so the hint does not say it does.
    const unmarked = askCardOpenNote(fresh(a), a);
    const stray = keys(a, ["2"], unmarked);
    expect(stray.effect).toBeUndefined();
    expect(stray.state).toEqual({ ...unmarked, hint: ASK_NOTE_UNMARKED_HINT });
  });

  test("Escape goes back to the choices and keeps what was typed", () => {
    const a = question();
    const noted = askCardNoteText(askCardOpenNote(keys(a, ["ArrowDown", "ArrowDown"]).state, a), "later");
    const back = keys(a, ["Escape"], noted);
    expect(back.effect).toBeUndefined();
    expect(back.state).toEqual({ ...fresh(a), selected: 1, note: "later" });
    expect("pending" in back.state).toBe(false);
  });

  test("a free answer: Enter sends the text, an empty one says so, Escape asks", () => {
    const a = freeQuestion();
    const empty = keys(a, ["Enter"]);
    expect(empty.effect).toBeUndefined();
    expect(empty.state.hint).toBe("Type an answer first.");
    const typed = askCardNoteText(fresh(a), " 3-D local ");
    expect(keys(a, ["Enter"], typed).effect).toEqual({ kind: "answer", askId: "question:3", note: "3-D local" });
    const escaped = keys(a, ["Escape"], typed);
    expect(escaped.state.stage).toBe("confirm");
    expect(escaped.state.note).toBe(" 3-D local ");
    expect(keys(a, ["Escape"], escaped.state).state.stage).toBe("note");
  });
});

describe("askCardKey: confirm (web-next-rubric-10)", () => {
  test("Escape asks; Enter rejects; Escape goes back; letters do nothing but hint", () => {
    const a = ask();
    const asked = keys(a, ["ArrowDown", "ArrowDown", "Escape"]);
    expect(asked.effect).toBeUndefined();
    expect(asked.state.stage).toBe("confirm");
    expect(keys(a, ["Enter"], asked.state).effect).toEqual({ kind: "reject", askId: "approval:7" });
    const back = keys(a, ["Escape"], asked.state);
    expect(back.state).toEqual({ ...fresh(a), selected: 1 });
    for (const letter of ["y", "n", "1"]) {
      const result = keys(a, [letter], asked.state);
      expect(result.effect, letter).toBeUndefined();
      expect(result.state.stage, letter).toBe("confirm");
      expect(result.state.hint, letter).toBe("That key is not an answer. Enter refuses · Esc goes back");
    }
  });
});

describe("askCommand", () => {
  test("answer and reject", () => {
    const a = ask();
    expect(askCommand("s1", a, { kind: "answer", askId: a.id, optionId: "once" })).toEqual({
      kind: "ask.answer",
      sid: "s1",
      askId: "approval:7",
      askKind: "approval",
      optionId: "once",
    });
    expect(askCommand("s1", question(), { kind: "answer", askId: "question:3", optionId: "b", note: "why" })).toEqual({
      kind: "ask.answer",
      sid: "s1",
      askId: "question:3",
      askKind: "question",
      optionId: "b",
      note: "why",
    });
    expect(askCommand("s1", a, { kind: "reject", askId: a.id })).toEqual({ kind: "ask.reject", sid: "s1", askId: "approval:7", askKind: "approval" });
  });
});
