/**
 * Keys of the card in its choose and confirm stages (lane UX-S3, task
 * s3-02): digits, arrows + Enter, Tab for a note, and Esc, which never
 * rejects by itself. Ordinary letters never answer a card.
 *
 * 2026-12-30 (UX review, findings rubric-01, rubric-02, persona-02): the
 * letters y, a, n answer nothing (typing `abc` approved a shell command);
 * a key that answers nothing gets a hint; a standing grant (`always`) is
 * asked for once more; the confirm stage takes Enter and Esc only.
 */

import { describe, expect, it } from "bun:test";
import { BURST_MS } from "../../src/shell2/dock/guard";
import { CONFIRM_HINT, STANDING_NOTE_HINT, chooseHint, refusedHint } from "../../src/shell2/dock/hint";
import { REFUSED_MS, refusedAfter, refusedKey } from "../../src/shell2/dock/refused";
import { cardKey } from "../../src/shell2/dock/keys";
import type { DockState } from "../../src/shell2/dock/types";
import { approval, ask, focusedOn, freeQuestion, frozen, question } from "./helpers";

const RELEASED: DockState = { stage: "choose", selected: 0, note: "", seen: ["approval:7"] };

function choose(fields: Partial<DockState> = {}): DockState {
  return focusedOn(approval(), fields);
}

describe("cardKey: not the card's key", () => {
  it("another Ask has the focus, or none", () => {
    const state = focusedOn(question());
    expect(cardKey(state, approval(), "1")).toEqual({ state, used: false });
    const none: DockState = { stage: "choose", selected: 0, note: "", seen: [] };
    const result = cardKey(none, approval(), "enter");
    expect(result.used).toBe(false);
    expect(result.state).toBe(none);
    expect(result.effect).toBeUndefined();
  });

  it("the note stage is not handled here", () => {
    const state = choose({ stage: "note", pending: "once" });
    for (const chord of ["a", "enter", "escape", "1"]) {
      const result = cardKey(state, approval(), chord);
      expect(result).toEqual({ state, used: false });
      expect(result.state).toBe(state);
    }
  });

  it("shell chords pass through in both stages", () => {
    for (const stage of ["choose", "confirm"] as const) {
      const state = choose({ stage });
      for (const chord of ["ctrl+g", "ctrl+o", "ctrl+c", "ctrl+t", "alt+enter", "pageup", "pagedown", "f1"]) {
        const result = cardKey(state, approval(), chord);
        expect(result.used).toBe(false);
        expect(result.state).toBe(state);
        expect(result.effect).toBeUndefined();
      }
    }
  });
});

describe("cardKey: choose", () => {
  it("a digit answers with that option and releases the focus", () => {
    expect(cardKey(choose(), approval(), "1")).toEqual({ state: RELEASED, used: true, effect: { kind: "answer", askId: "approval:7", optionId: "once" } });
    expect(cardKey(choose(), approval(), "3").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "reject" });
  });

  it("an answer effect of a digit has no note key", () => {
    const effect = cardKey(choose(), approval(), "1").effect;
    expect(effect && Object.hasOwn(effect, "note")).toBe(false);
  });

  it("a digit with no option does nothing, and is used", () => {
    const state = choose();
    for (const chord of ["4", "9", "0"]) {
      const result = cardKey(state, approval(), chord);
      expect(result.used).toBe(true);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
    }
  });

  it("down and up move the selection and stop at the ends", () => {
    const one = cardKey(choose(), approval(), "down");
    expect(one).toEqual({ state: choose({ selected: 1 }), used: true });
    const two = cardKey(one.state, approval(), "down");
    expect(two.state.selected).toBe(2);
    expect(cardKey(two.state, approval(), "down").state.selected).toBe(2);
    expect(cardKey(two.state, approval(), "up").state.selected).toBe(1);
    expect(cardKey(choose(), approval(), "up").state.selected).toBe(0);
  });

  it("enter answers with the selected option", () => {
    const result = cardKey(choose({ selected: 2 }), approval(), "enter");
    expect(result).toEqual({ state: RELEASED, used: true, effect: { kind: "answer", askId: "approval:7", optionId: "reject" } });
  });

  // main's test (D-25, task 5495), adapted 2026-12-31 for the UX review's
  // decision D1: a letter still answers nothing, in both stages, but it is
  // no longer swallowed in silence: the result carries the stage's hint.
  it("ordinary letters never answer a focused card", () => {
    for (const stage of ["choose", "confirm"] as const) {
      const state = choose({ stage, selected: 1 });
      const hint = stage === "confirm" ? CONFIRM_HINT : chooseHint(approval());
      for (const chord of ["y", "a", "n", "b", "c", "x"]) {
        const result = cardKey(state, approval(), chord);
        expect(result).toEqual({ state, used: true, hint });
        expect(result.state).toBe(state);
        expect(result.effect).toBeUndefined();
      }
    }
  });

  // Finding rubric-01: `a`, `y` approved and `n` rejected a shell command
  // while the card and its footer named only digits, arrows, Enter and Esc.
  it("y, a and n answer nothing: the card says which keys do", () => {
    const state = choose({ selected: 1 });
    for (const chord of ["y", "a", "n", "Y", "A", "N"]) {
      const result = cardKey(state, approval(), chord);
      expect(result.effect).toBeUndefined();
      expect(result.state).toBe(state);
      expect(result.used).toBe(true);
      expect(result.hint).toBe("answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card");
    }
  });

  it("typing `abc` on the card sends nothing", () => {
    let state = choose();
    for (const chord of ["a", "b", "c"]) {
      const result = cardKey(state, approval(), chord);
      expect(result.effect).toBeUndefined();
      state = result.state;
    }
    expect(state).toEqual(choose());
  });

  // Decision D1: a standing grant is never taken by one key.
  it("always is asked for once more, by its digit and by Enter; nothing is sent yet", () => {
    for (const result of [cardKey(choose(), approval(), "2"), cardKey(choose({ selected: 1 }), approval(), "enter")]) {
      expect(result.effect).toBeUndefined();
      expect(result.state).toEqual(choose({ stage: "confirm", selected: 1, pending: "always" }));
    }
  });

  it("execute_auto of a plan is asked for once more; the other plan answers go out", () => {
    const options = ["execute_ask", "keep_planning", "execute_auto"].map((id) => ({ id, label: id }));
    const plan = ask({ id: "plan:s1", kind: "plan", options });
    expect(cardKey(focusedOn(plan), plan, "3")).toEqual({ state: focusedOn(plan, { stage: "confirm", selected: 2, pending: "execute_auto" }), used: true });
    expect(cardKey(focusedOn(plan), plan, "enter").effect).toEqual({ kind: "answer", askId: "plan:s1", optionId: "execute_ask" });
    expect(cardKey(focusedOn(plan), plan, "x").hint).toBe("answer with 1-3 or ↑↓ enter · esc revise · ^G leaves the card");
  });

  it("a question ignores y, a, n", () => {
    const options = [{ id: "once", label: "once" }, { id: "always", label: "always" }, { id: "reject", label: "reject" }];
    const asked = question({ options });
    const state = focusedOn(asked);
    for (const chord of ["y", "a", "n"]) {
      const result = cardKey(state, asked, chord);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
      expect(result.used).toBe(true);
    }
  });

  it("a question is answered with digits and Enter", () => {
    const asked = question();
    expect(cardKey(focusedOn(asked), asked, "2").effect).toEqual({ kind: "answer", askId: "question:3", optionId: "3-D local" });
    expect(cardKey(focusedOn(asked), asked, "enter").effect).toEqual({ kind: "answer", askId: "question:3", optionId: "1-D ak135" });
  });

  it("tab opens the note stage for the selected option", () => {
    const result = cardKey(choose({ selected: 2, note: "old" }), approval(), "tab");
    expect(result).toEqual({ state: choose({ stage: "note", selected: 2, pending: "reject", note: "" }), used: true });
    const asked = question();
    expect(cardKey(focusedOn(asked), asked, "tab").state).toEqual(focusedOn(asked, { stage: "note", pending: "1-D ak135" }));
  });

  it("tab on always is refused: a note goes with a single answer", () => {
    const state = choose({ selected: 1 });
    const result = cardKey(state, approval(), "tab");
    expect(result).toEqual({ state, used: true, hint: STANDING_NOTE_HINT });
  });

  it("tab does nothing on an Ask that takes no note", () => {
    const gate = ask({ id: "plan:1", kind: "plan", options: [{ id: "approve", label: "Approve the plan" }], allowNote: false });
    const state = focusedOn(gate);
    const result = cardKey(state, gate, "tab");
    expect(result.used).toBe(true);
    expect(result.state).toBe(state);
    const noted = { ...gate, allowNote: true };
    expect(cardKey(focusedOn(noted), noted, "tab").state.stage).toBe("note");
  });

  it("escape asks first: the confirm stage, nothing is sent", () => {
    const result = cardKey(choose({ selected: 1 }), approval(), "escape");
    expect(result).toEqual({ state: choose({ stage: "confirm", selected: 1 }), used: true });
    expect(result.effect).toBeUndefined();
  });

  it("any other key is used and does nothing: typing never reaches the composer", () => {
    const state = choose();
    for (const chord of ["x", "space", "backspace", "left", "right", "?", "shift+tab", "Y"]) {
      const result = cardKey(state, approval(), chord);
      expect(result.used).toBe(true);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
      // … and never in silence (decision D1).
      expect(result.hint).toBe(chooseHint(approval()));
    }
  });
});

describe("cardKey: confirm", () => {
  it("enter rejects and releases the focus", () => {
    const result = cardKey(choose({ stage: "confirm", selected: 2 }), approval(), "enter");
    expect(result).toEqual({ state: RELEASED, used: true, effect: { kind: "reject", askId: "approval:7" } });
  });

  it("escape goes back to the options and keeps the selection", () => {
    const result = cardKey(choose({ stage: "confirm", selected: 2 }), approval(), "escape");
    expect(result).toEqual({ state: choose({ selected: 2 }), used: true });
  });

  // Finding persona-02: `n` left the stage in silence, and the Enter after
  // it accepted the plan; `y` confirmed.
  it("y and n are not Enter and Esc: the stage stays and says its keys", () => {
    const state = choose({ stage: "confirm", selected: 2 });
    for (const chord of ["y", "n", "f", "space"]) {
      expect(cardKey(state, approval(), chord)).toEqual({ state, used: true, hint: CONFIRM_HINT });
    }
  });

  it("a standing grant: Enter sends it, Esc goes back and forgets it", () => {
    const state = choose({ stage: "confirm", selected: 1, pending: "always" });
    expect(cardKey(state, approval(), "enter")).toEqual({ state: RELEASED, used: true, effect: { kind: "answer", askId: "approval:7", optionId: "always" } });
    const back = cardKey(state, approval(), "escape");
    expect(back).toEqual({ state: choose({ selected: 1 }), used: true });
    expect(Object.hasOwn(back.state, "pending")).toBe(false);
    // Esc from the choices never inherits a grant.
    expect(Object.hasOwn(cardKey(back.state, approval(), "escape").state, "pending")).toBe(false);
  });

  it("an Ask with no option goes back to its note, which is kept", () => {
    const asked = freeQuestion();
    const state = focusedOn(asked, { stage: "confirm", note: "KMI" });
    expect(cardKey(state, asked, "escape")).toEqual({ state: focusedOn(asked, { stage: "note", note: "KMI" }), used: true });
  });

  it("digits, arrows and tab do nothing while the card asks", () => {
    const state = choose({ stage: "confirm" });
    for (const chord of ["1", "2", "down", "up", "tab", "a", "x"]) {
      const result = cardKey(state, approval(), chord);
      expect(result.used).toBe(true);
      expect(result.state).toBe(state);
      expect(result.effect).toBeUndefined();
    }
  });

  it("Esc Esc on a card rejects nothing: confirm, then back", () => {
    const first = cardKey(choose(), approval(), "escape");
    const second = cardKey(first.state, approval(), "escape");
    expect(first.effect).toBeUndefined();
    expect(second.effect).toBeUndefined();
    expect(second.state).toEqual(choose());
  });
});

describe("cardKey: purity", () => {
  it("does not change its arguments", () => {
    const target = frozen(approval());
    for (const stage of ["choose", "confirm"] as const) {
      for (const chord of ["1", "down", "up", "enter", "tab", "escape", "y", "n", "x"]) {
        expect(() => cardKey(frozen(choose({ stage, selected: 1 })), target, chord)).not.toThrow();
      }
    }
  });
});

describe("keys after a refused letter (verifier, 2027-01-01)", () => {
  // On b1eb606fa `please wait` + Enter approved once: each letter got the
  // hint, and the Enter that ended the sentence answered `1 Yes, once`.
  const T = 1_000_000;

  it("a typed character that got the hint starts the wait, and a choice ends it", () => {
    const hinted = (typed: string) => ({ typed, hinted: true, used: true });
    const chose = (typed: string) => ({ typed, hinted: false, used: true });
    expect(refusedAfter(undefined, hinted("p"), T)).toBe(T);
    expect(refusedAfter(undefined, hinted(" "), T)).toBe(T);
    expect(refusedAfter(undefined, hinted("9"), T)).toBe(T); // a digit with no option
    expect(refusedAfter(T, chose("1"), T + 1)).toBeUndefined(); // it answered
    expect(refusedAfter(T, chose(""), T + 1)).toBeUndefined(); // an arrow
  });

  it("a key that types nothing and chooses nothing starts no wait, but never ends one", () => {
    const backspace = { typed: "", hinted: true, used: true };
    const pageUp = { typed: "", hinted: false, used: false };
    for (const key of [backspace, pageUp]) {
      expect(refusedAfter(undefined, key, T)).toBeUndefined();
      expect(refusedAfter(T, key, T + 500)).toBe(T + 500);
    }
  });

  it("Enter answers nothing for REFUSED_MS after the last refused key, then answers again", () => {
    expect(REFUSED_MS).toBe(3000);
    expect(refusedKey(undefined, "enter", T)).toBe(false);
    expect(refusedKey(T, "enter", T)).toBe(true);
    expect(refusedKey(T, "enter", T + 300)).toBe(true);
    expect(refusedKey(T, "enter", T + REFUSED_MS - 1)).toBe(true);
    expect(refusedKey(T, "enter", T + REFUSED_MS)).toBe(false);
  });

  it("a digit at typing speed is part of the sentence; a deliberate one, and an arrow, are not held", () => {
    expect(refusedKey(T, "1", T + 120)).toBe(true);
    expect(refusedKey(T, "1", T + BURST_MS - 1)).toBe(true);
    expect(refusedKey(T, "1", T + BURST_MS)).toBe(false);
    expect(refusedKey(undefined, "1", T)).toBe(false);
    for (const chord of ["up", "down", "tab", "escape", "x"]) expect(refusedKey(T, chord, T + 1)).toBe(false);
  });

  it("the hint names what answers instead and says the text was not kept, in fewer words on a narrow screen", () => {
    expect(refusedHint(approval(), false)).toBe("that was not an answer (the text was not kept): 1-3 or ↑↓ then enter");
    expect(refusedHint(approval(), false, 80)).toBe("that was not an answer (the text was not kept): 1-3 or ↑↓ then enter");
    expect(refusedHint(approval(), false, 60)).toBe("that was not an answer: 1-3 or ↑↓ then enter");
    expect(refusedHint(approval(), false, 40)).toBe("not an answer: 1-3 or ↑↓ then enter");
    expect(refusedHint(approval(), false, 24)).toBe("1-3 or ↑↓ then enter");
    expect(refusedHint(approval(), true)).toContain("esc goes back");
    expect(refusedHint(approval(), true, 40)).toBe("not an answer: esc goes back");
  });
});
