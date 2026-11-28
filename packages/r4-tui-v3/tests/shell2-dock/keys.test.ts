/**
 * Keys of the card in its choose and confirm stages (lane UX-S3, task
 * s3-02): digits, arrows + Enter, the y / a / n aliases, Tab for a note,
 * and Esc, which never rejects by itself.
 */

import { describe, expect, it } from "bun:test";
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
    expect(cardKey(choose(), approval(), "2").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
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
    const result = cardKey(choose({ selected: 1 }), approval(), "enter");
    expect(result).toEqual({ state: RELEASED, used: true, effect: { kind: "answer", askId: "approval:7", optionId: "always" } });
  });

  it("y, a and n answer an approval by option id", () => {
    expect(cardKey(choose(), approval(), "y").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "once" });
    expect(cardKey(choose(), approval(), "a").effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "always" });
    const no = cardKey(choose({ selected: 1 }), approval(), "n");
    expect(no.effect).toEqual({ kind: "answer", askId: "approval:7", optionId: "reject" });
    expect(no.state).toEqual(RELEASED);
  });

  it("an alias with no such option does nothing", () => {
    const two = approval({ options: [{ id: "once", label: "Yes, once" }, { id: "reject", label: "No" }] });
    const state = focusedOn(two);
    const result = cardKey(state, two, "a");
    expect(result.used).toBe(true);
    expect(result.state).toBe(state);
    expect(result.effect).toBeUndefined();
  });

  it("the aliases are an approval's only: a question ignores y, a, n", () => {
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
    }
  });
});

describe("cardKey: confirm", () => {
  it("enter and y reject and release the focus", () => {
    for (const chord of ["enter", "y"]) {
      const result = cardKey(choose({ stage: "confirm", selected: 2 }), approval(), chord);
      expect(result).toEqual({ state: RELEASED, used: true, effect: { kind: "reject", askId: "approval:7" } });
    }
  });

  it("escape and n go back to the options and keep the selection", () => {
    for (const chord of ["escape", "n"]) {
      const result = cardKey(choose({ stage: "confirm", selected: 2 }), approval(), chord);
      expect(result).toEqual({ state: choose({ selected: 2 }), used: true });
    }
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
