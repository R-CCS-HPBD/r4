import { act } from "react";
import { type Mock, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AskCard, type AskCardProps, NOTE_UNMARKED_LABEL, NOTE_UNMARKED_SEND } from "../../src/components/AskCard";
import type { Ask } from "../../src/core";
import { ASK_GUARD_HINT, ASK_NOTE_HINT, ASK_NOTE_KEYS, ASK_NOTE_UNMARKED_HINT, ASK_NOTE_UNMARKED_KEYS, ASK_UNMARKED_HINT, type Command, CONFIRM_DISMISS, CONFIRM_REJECT } from "../../src/types";
import { type Mounted, all, cleanup, click, mount, one, press, typeInto } from "../dom";

afterEach(cleanup);

/** The card's clock. A card mounts at 0; `clock.at` is past its guard
 * unless a test sets it. */
const clock = { at: 0 };
const now = (): number => clock.at;
beforeEach(() => {
  clock.at = 0;
});

function approval(fields: Partial<Ask> = {}): Ask {
  return {
    id: "approval:7",
    sessionId: "s1",
    kind: "approval",
    prompt: "Run this command?",
    preview: "$ python fit.py --input data/picks.csv",
    reason: "asked because: shell commands ask in chat",
    options: [
      { id: "once", label: "Yes, once" },
      { id: "always", label: "Yes, always" },
      { id: "reject", label: "No" },
    ],
    allowNote: true,
    state: "open",
    openedAt: 0,
    ...fields,
  } as Ask;
}

function question(fields: Partial<Ask> = {}): Ask {
  return approval({
    id: "question:1",
    kind: "question",
    prompt: "Which velocity model?",
    preview: undefined,
    reason: undefined,
    options: [
      { id: "ak135", label: "1-D ak135" },
      { id: "local", label: "3-D local" },
    ],
    allowNote: false,
    ...fields,
  });
}

/** Mount a card at time 0, then move the clock past the guard. */
function show(props: Partial<AskCardProps> & { ask: Ask }): Mounted & { card: HTMLElement; send: Mock<(command: Command) => void> } {
  const send = vi.fn<(command: Command) => void>();
  const view = mount(<AskCard sid="s1" send={send} now={now} {...props} />);
  clock.at = 10_000;
  return { ...view, card: one(view.container, "section.r4-ask"), send };
}

/** Give `target` the focus as the browser does (the card marks a focused option). */
function focus(target: HTMLElement | undefined): void {
  act(() => target?.focus());
}

const action = (card: HTMLElement, name: string): HTMLElement => one(card, `button[data-action="${name}"]`);
const texts = (nodes: HTMLElement[]): (string | null)[] => nodes.map((node) => node.textContent);

describe("AskCard: what it draws", () => {
  test("kind, prompt, preview, reason, the numbered options, the keys line", () => {
    const { card } = show({ ask: approval() });
    expect(card.className).toBe("r4-ask r4-ask-approval");
    expect(card.getAttribute("role")).toBe("group");
    expect(card.getAttribute("aria-label")).toBe("Approval needed: Run this command?");
    expect(one(card, ".r4-ask-kind").textContent).toBe("Approval needed");
    expect(one(card, ".r4-ask-title").textContent).toBe("Run this command?");
    expect(one(card, "pre.r4-ask-preview").textContent).toBe("$ python fit.py --input data/picks.csv");
    expect(one(card, "p.r4-ask-reason").textContent).toBe("asked because: shell commands ask in chat");
    const buttons = all(card, "ol.r4-ask-options button");
    expect(texts(buttons)).toEqual(["1 Yes, once", "2 Yes, always", "3 No"]);
    expect(buttons.map((b) => b.getAttribute("data-option"))).toEqual(["once", "always", "reject"]);
    expect(card.querySelector(".r4-selected")).toBeNull();
    expect(buttons[0]?.className).toBe("r4-ask-option");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(buttons[1]?.className).toBe("r4-ask-option");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(one(card, "p.r4-ask-keys").textContent).toBe("1–3 answer · ↑ ↓ then Enter · Esc to refuse");
    const hint = one(card, "p.r4-ask-hint");
    expect(hint.getAttribute("role")).toBe("status");
    expect(hint.textContent).toBe("");
  });

  test("no preview or reason element without them; origin in the title", () => {
    const { card } = show({ ask: approval({ preview: undefined, reason: undefined }), origin: "reviewer" });
    expect(card.querySelector(".r4-ask-preview")).toBeNull();
    expect(card.querySelector(".r4-ask-reason")).toBeNull();
    expect(one(card, ".r4-ask-title").textContent).toBe("from reviewer › Run this command?");
  });

  test("an approval has its No option and no note: no actions row", () => {
    const { card } = show({ ask: approval() });
    expect(card.querySelector(".r4-ask-actions")).toBeNull();
  });

  test("a question offers a note and a way to dismiss it with the pointer", () => {
    const { card } = show({ ask: question() });
    expect(texts(all(card, ".r4-ask-actions button"))).toEqual(["Add a note", "Dismiss…"]);
    expect(card.getAttribute("aria-label")).toBe("Question: Which velocity model?");
  });
});

describe("AskCard: keys", () => {
  test("a digit answers and sends the command", () => {
    const { card, send } = show({ ask: approval() });
    expect(press(card, "3")).toBe(true);
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "reject" }]]);
  });

  test("the digit of a standing grant marks it and shows Confirm; Enter sends it (web-next-rubric-08)", () => {
    const { card, send } = show({ ask: approval() });
    press(card, "2");
    expect(send).not.toHaveBeenCalled();
    expect(all(card, "ol button")[1]?.className).toBe("r4-ask-option r4-selected");
    expect(action(card, "confirm").textContent).toBe("Confirm: Yes, always");
    expect(one(card, ".r4-ask-hint").textContent).toBe('"Yes, always" is marked, not sent. Press Enter, or Confirm, to send it.');
    press(card, "Enter");
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "always" }]]);
  });

  test("a click on a standing grant marks it and gives Confirm the focus; Confirm sends it", () => {
    const { card, send } = show({ ask: approval() });
    click(all(card, "ol button")[1] as HTMLElement);
    expect(send).not.toHaveBeenCalled();
    const confirm = action(card, "confirm");
    expect(document.activeElement).toBe(confirm);
    click(confirm);
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "always" }]]);
  });

  test("a key the card has no use for shows a hint that names the keys (web-next-rubric-08)", () => {
    const { card, send } = show({ ask: approval() });
    for (const letter of ["y", "a", "n"]) expect(press(card, letter)).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe("That key is not an answer. 1–3 answer · ↑ ↓ then Enter · Esc to refuse");
  });

  test("a key in the first moment of the card is not an answer (D1)", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} now={now} />);
    const card = one(container, "section.r4-ask");
    clock.at = 300;
    expect(press(card, "1")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe(ASK_GUARD_HINT);
    expect(card.querySelector(".r4-selected")).toBeNull();
    expect(press(card, "Enter")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    clock.at = 5000;
    press(card, "1");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("Enter on a marked option in the first moment of the card is not an answer (D1)", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} now={now} />);
    const card = one(container, "section.r4-ask");
    clock.at = 100;
    expect(press(card, "ArrowDown")).toBe(true);
    expect(card.querySelectorAll(".r4-selected")).toHaveLength(1);
    clock.at = 200;
    expect(press(card, "Enter")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe(ASK_GUARD_HINT);
    expect(card.querySelectorAll(".r4-selected")).toHaveLength(1);
    clock.at = 5000;
    press(card, "Enter");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("the guard starts again for the next Ask in the same card", () => {
    const send = vi.fn();
    const view = mount(<AskCard sid="s1" ask={approval()} send={send} now={now} />);
    clock.at = 5000;
    view.rerender(<AskCard sid="s1" ask={approval({ id: "approval:8" })} send={send} now={now} />);
    clock.at = 5100;
    press(one(view.container, "section.r4-ask"), "1");
    expect(send).not.toHaveBeenCalled();
    // A render in between (streaming) does not start the guard again.
    clock.at = 5500;
    view.rerender(<AskCard sid="s1" ask={approval({ id: "approval:8" })} send={send} now={now} />);
    clock.at = 6000;
    press(one(view.container, "section.r4-ask"), "1");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("arrows move the mark; a chord is not used", () => {
    const { card, send } = show({ ask: approval() });
    press(card, "ArrowDown");
    expect(all(card, "ol button")[0]?.className).toBe("r4-ask-option r4-selected");
    press(card, "ArrowDown");
    expect(all(card, "ol button")[1]?.className).toBe("r4-ask-option r4-selected");
    expect(press(card, "g", { ctrl: true })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("with the focus on an option, the arrows move the focus with the mark", () => {
    const { card, send } = show({ ask: approval() });
    const buttons = all(card, "ol button");
    focus(buttons[0]);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    press(buttons[0] as HTMLElement, "ArrowDown");
    press(buttons[1] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(buttons[2]);
    expect(buttons[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(send).not.toHaveBeenCalled();
  });

  test("clicking an option answers with it", () => {
    const { card, send } = show({ ask: approval() });
    click(all(card, "ol button")[2] as HTMLElement);
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "reject" }]]);
  });

  test("Tab is never the card's key, in any stage (web-next-persona-05)", () => {
    const { card } = show({ ask: question() });
    expect(press(card, "Tab")).toBe(false);
    expect(press(card, "Tab", { shift: true })).toBe(false);
    expect(all(card, "ol button")).toHaveLength(2);
    expect(card.querySelector("input")).toBeNull();
    press(card, "Escape");
    expect(press(card, "Tab")).toBe(false);
    expect(one(card, ".r4-ask-confirm").textContent).toBe(CONFIRM_DISMISS);
  });

  test("the options are one Tab stop, at the marked one: Tab cannot move the mark (web-next-persona-05)", () => {
    const { card } = show({ ask: approval() });
    const stops = (): number[] => all(card, "ol button").map((button) => button.tabIndex);
    // Nothing is marked yet (task D-25): Tab enters at the narrowest answer.
    expect(card.querySelector(".r4-selected")).toBeNull();
    expect(stops()).toEqual([0, -1, -1]);
    press(card, "ArrowDown");
    press(card, "ArrowDown");
    expect(stops()).toEqual([-1, 0, -1]);
  });

  test("while nothing is marked, Tab never enters the options at a standing grant; the option it reaches is marked", () => {
    const options = [{ id: "always", label: "Yes, always" }, { id: "once", label: "Yes, once" }, { id: "reject", label: "No" }];
    const { card, send } = show({ ask: approval({ options } as Partial<Ask>) });
    const buttons = all(card, "ol button");
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, 0, -1]);
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    focus(buttons[1]);
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(send).not.toHaveBeenCalled();
  });

  test("Enter on a fresh card answers nothing and says so (task D-25)", () => {
    const { card, send } = show({ ask: approval() });
    expect(press(card, "Enter")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe(ASK_UNMARKED_HINT);
    expect(card.querySelector(".r4-selected")).toBeNull();
  });

  test("the arrows on Confirm take the mark off the standing grant: the focus stays on the card (web-next-rubric-10)", () => {
    const { card, send } = show({ ask: approval() });
    click(all(card, "ol button")[1] as HTMLElement);
    const confirm = action(card, "confirm");
    expect(document.activeElement).toBe(confirm);
    expect(press(confirm, "ArrowUp")).toBe(true);
    // Confirm went away with the mark; the focus is not left on the page.
    expect(all(card, 'button[data-action="confirm"]')).toEqual([]);
    expect(all(card, "ol button")[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(card);
    press(document.activeElement as HTMLElement, "Enter");
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "once" }]]);
  });

  test("a card that does not have the focus does not take it when it draws again", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    try {
      const { card } = show({ ask: approval() });
      press(card, "ArrowDown");
      outside.focus();
      press(card, "ArrowUp");
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  test("Enter or Space on a focused button is left to that button", () => {
    const { card, send } = show({ ask: approval() });
    const third = all(card, "button")[2] as HTMLElement;
    expect(press(third, "Enter")).toBe(false);
    expect(press(third, " ")).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("AskCard: the note (web-next-persona-05, web-next-rubric-11)", () => {
  test("Add a note opens a labelled text field under the options, which stay", () => {
    const { card, send } = show({ ask: question() });
    press(card, "ArrowDown");
    press(card, "ArrowDown");
    click(action(card, "note"));
    expect(texts(all(card, "ol button"))).toEqual(["1 1-D ak135", "2 3-D local"]);
    expect(all(card, "ol button")[1]?.getAttribute("aria-pressed")).toBe("true");
    const field = one(card, "input.r4-ask-note-input") as HTMLInputElement;
    expect(field.type).toBe("text");
    const label = one(card, ".r4-ask-note label");
    expect(label.getAttribute("for")).toBe(field.id);
    expect(label.textContent).toBe("Note sent with: 2 3-D local");
    expect(document.activeElement).toBe(field);
    expect(texts(all(card, ".r4-ask-note button"))).toEqual(["Send “3-D local” with this note", "Back to the choices"]);
    expect(one(card, ".r4-ask-keys").textContent).toBe(ASK_NOTE_KEYS);
    expect(send).not.toHaveBeenCalled();
  });

  test("a note opened by keys goes with the option chosen by the arrows, and the arrows can still change it (web-next-persona-05)", () => {
    const { card, send } = show({ ask: question() });
    press(card, "ArrowDown");
    press(card, "ArrowUp");
    // Tab from the card reaches the marked option, then "Add a note": only those are Tab stops.
    expect(all(card, "ol button").map((button) => button.tabIndex)).toEqual([0, -1]);
    click(action(card, "note"));
    const label = one(card, ".r4-ask-note label");
    expect(label.textContent).toBe("Note sent with: 1 1-D ak135");
    const field = one(card, "input") as HTMLInputElement;
    typeInto(field, "use the newer grid");
    // Shift+Tab back to the options lands on the marked one; the arrows move the answer.
    const options = all(card, "ol button");
    expect(options.map((button) => button.tabIndex)).toEqual([0, -1]);
    focus(options[0]);
    expect(label.textContent).toBe("Note sent with: 1 1-D ak135");
    expect(press(options[0] as HTMLElement, "ArrowDown")).toBe(true);
    expect(label.textContent).toBe("Note sent with: 2 3-D local");
    expect(document.activeElement).toBe(options[1]);
    expect(press(options[1] as HTMLElement, "ArrowUp")).toBe(true);
    expect(label.textContent).toBe("Note sent with: 1 1-D ak135");
    expect(options.map((button) => button.tabIndex)).toEqual([0, -1]);
    focus(field);
    expect(label.textContent).toBe("Note sent with: 1 1-D ak135");
    press(field, "Enter");
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", optionId: "ak135", note: "use the newer grid" }],
    ]);
  });

  test("Enter on a choice sends the note with it, as the keys line says; Space there says what to do (web-next-persona-05, D8)", () => {
    const { card, send } = show({ ask: question() });
    press(card, "ArrowDown");
    click(action(card, "note"));
    typeInto(one(card, "input") as HTMLInputElement, "use the newer grid");
    const options = all(card, "ol button");
    focus(options[0]);
    press(options[0] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(options[1]);
    expect(one(card, ".r4-ask-keys").textContent).toBe(ASK_NOTE_KEYS);
    // Space is not named by the keys line: it is not swallowed without a word.
    expect(press(options[1] as HTMLElement, " ")).toBe(true);
    expect(one(card, ".r4-ask-hint").textContent).toBe(ASK_NOTE_HINT);
    expect(send).not.toHaveBeenCalled();
    expect(press(options[1] as HTMLElement, "Enter")).toBe(true);
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", optionId: "local", note: "use the newer grid" }],
    ]);
  });

  test("Enter in the field sends the option its label names, with the note", () => {
    const { card, send } = show({ ask: question() });
    press(card, "ArrowDown");
    press(card, "ArrowDown");
    click(action(card, "note"));
    const field = one(card, "input") as HTMLInputElement;
    typeInto(field, "use the newer grid");
    expect(press(field, "x")).toBe(false);
    expect(press(field, "1")).toBe(false);
    expect(press(field, "Enter")).toBe(true);
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", optionId: "local", note: "use the newer grid" }],
    ]);
  });

  test("a note opened before an answer is marked asks for the answer, and sends nothing until one is marked (task D-25)", () => {
    const { card, send } = show({ ask: question() });
    click(action(card, "note"));
    const field = one(card, "input") as HTMLInputElement;
    expect(one(card, ".r4-ask-note label").textContent).toBe(NOTE_UNMARKED_LABEL);
    // 2027-01-01 (UX review 2026-12-30): the button looked ready and only
    // answered with a hint. It says what is missing and is aria-disabled;
    // it is not `disabled`, so it keeps its Tab stop and the focus.
    expect(NOTE_UNMARKED_SEND).toBe("Send with this note (mark an answer first)");
    expect(texts(all(card, ".r4-ask-note button"))).toEqual([NOTE_UNMARKED_SEND, "Back to the choices"]);
    const unready = action(card, "send") as HTMLButtonElement;
    expect(unready.getAttribute("aria-disabled")).toBe("true");
    expect(unready.disabled).toBe(false);
    unready.focus();
    click(unready);
    expect(document.activeElement).toBe(unready);
    expect(send).not.toHaveBeenCalled();
    expect(action(card, "back").hasAttribute("aria-disabled")).toBe(false);
    expect(card.querySelector(".r4-selected")).toBeNull();
    expect(one(card, ".r4-ask-keys").textContent).toBe(ASK_NOTE_UNMARKED_KEYS);
    typeInto(field, "why");
    expect(press(field, "Enter")).toBe(true);
    click(action(card, "send"));
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe(ASK_NOTE_UNMARKED_HINT);
    click(all(card, "ol button")[0] as HTMLElement);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-note label").textContent).toBe("Note sent with: 1 1-D ak135");
    expect(action(card, "send").textContent).toBe("Send “1-D ak135” with this note");
    expect(action(card, "send").hasAttribute("aria-disabled")).toBe(false);
    press(field, "Enter");
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", optionId: "ak135", note: "why" }],
    ]);
  });

  test("the Send button sends the same; another option clicked first changes the label, not the answer sent early", () => {
    const { card, send } = show({ ask: question() });
    click(action(card, "note"));
    typeInto(one(card, "input") as HTMLInputElement, "why");
    click(all(card, "ol button")[1] as HTMLElement);
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-note label").textContent).toBe("Note sent with: 2 3-D local");
    click(action(card, "send"));
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", optionId: "local", note: "why" }],
    ]);
  });

  test("Back, or Escape in the field, returns to the choices with the focus on the card and the note kept", () => {
    const { card, send } = show({ ask: question() });
    click(action(card, "note"));
    typeInto(one(card, "input") as HTMLInputElement, "later");
    expect(press(one(card, "input"), "Escape")).toBe(true);
    expect(card.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(card);
    click(action(card, "note"));
    expect((one(card, "input") as HTMLInputElement).value).toBe("later");
    click(action(card, "back"));
    expect(card.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(card);
    expect(send).not.toHaveBeenCalled();
  });

  test("a question without options is a text field named 'Your answer'", () => {
    const { card, send } = show({ ask: question({ options: [] }) });
    const field = one(card, "input") as HTMLInputElement;
    expect(one(card, "label").textContent).toBe("Your answer");
    expect(texts(all(card, "button"))).toEqual(["Send answer", "Dismiss…"]);
    click(action(card, "send"));
    expect(send).not.toHaveBeenCalled();
    expect(one(card, ".r4-ask-hint").textContent).toBe("Type an answer first.");
    typeInto(field, "ak135");
    click(action(card, "send"));
    expect(send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s1", askId: "question:1", askKind: "question", note: "ak135" }]]);
  });

  test("Enter inside an IME composition does not answer", () => {
    const { card, send } = show({ ask: question({ options: [] }) });
    const field = one(card, "input") as HTMLInputElement;
    typeInto(field, "x");
    expect(press(field, "Enter", { composing: true })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("AskCard: refusing (web-next-rubric-10)", () => {
  test("Escape asks with two buttons and names the keys; Enter then rejects", () => {
    const { card, send } = show({ ask: approval() });
    press(card, "Escape");
    expect(one(card, ".r4-ask-confirm").textContent).toBe(CONFIRM_REJECT);
    expect(texts(all(card, "button"))).toEqual(["Refuse", "Go back"]);
    expect(one(card, ".r4-ask-keys").textContent).toBe("Enter refuses · Esc goes back");
    expect(send).not.toHaveBeenCalled();
    press(card, "Enter");
    expect(send.mock.calls).toEqual([[{ kind: "ask.reject", sid: "s1", askId: "approval:7", askKind: "approval" }]]);
  });

  test("the Refuse button rejects; Go back returns to the options", () => {
    const { card, send } = show({ ask: approval() });
    press(card, "Escape");
    click(action(card, "back"));
    expect(all(card, "ol button")).toHaveLength(3);
    expect(document.activeElement).toBe(card);
    press(card, "Escape");
    click(action(card, "reject"));
    expect(send.mock.calls).toEqual([[{ kind: "ask.reject", sid: "s1", askId: "approval:7", askKind: "approval" }]]);
  });

  test("Escape on an option button keeps the focus on the card, where Esc and Enter go on working", () => {
    const { card, send } = show({ ask: approval() });
    const first = all(card, "ol button")[0] as HTMLElement;
    focus(first);
    expect(press(first, "Escape")).toBe(true);
    expect(document.activeElement).toBe(card);
    press(card, "Escape");
    expect(all(card, "ol button")).toHaveLength(3);
    press(card, "Escape");
    press(card, "Enter");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("a question's Dismiss… button asks first", () => {
    const { card, send } = show({ ask: question() });
    click(action(card, "refuse"));
    expect(one(card, ".r4-ask-confirm").textContent).toBe(CONFIRM_DISMISS);
    expect(texts(all(card, "button"))).toEqual(["Dismiss", "Go back"]);
    expect(send).not.toHaveBeenCalled();
    click(action(card, "reject"));
    expect(send.mock.calls).toEqual([[{ kind: "ask.reject", sid: "s1", askId: "question:1", askKind: "question" }]]);
  });
});

describe("AskCard: focus and identity", () => {
  test("takes the focus only with autoFocus; a function is asked when the card appears", () => {
    const quiet = show({ ask: approval() });
    expect(document.activeElement).not.toBe(quiet.card);
    quiet.unmount();
    const loud = show({ ask: approval(), autoFocus: true });
    expect(document.activeElement).toBe(loud.card);
    loud.unmount();
    const typing = show({ ask: approval(), autoFocus: () => false });
    expect(document.activeElement).not.toBe(typing.card);
    typing.unmount();
    const idle = show({ ask: approval(), autoFocus: () => true });
    expect(document.activeElement).toBe(idle.card);
  });

  test("a free answer takes the focus in its field", () => {
    const { card } = show({ ask: question({ options: [] }), autoFocus: true });
    expect(document.activeElement).toBe(one(card, "input"));
  });

  test("a new Ask resets the card", () => {
    const view = show({ ask: approval() });
    press(view.card, "ArrowDown");
    view.rerender(<AskCard sid="s1" ask={approval({ id: "approval:8" })} send={view.send} now={now} />);
    expect(view.container.querySelector(".r4-selected")).toBeNull();
    expect(all(view.container, "ol button")[0]?.className).toBe("r4-ask-option");
  });

  test("a card of another session with the same Ask id starts fresh", () => {
    const view = show({ ask: approval() });
    press(view.card, "Escape");
    view.rerender(<AskCard sid="s2" ask={approval()} send={view.send} now={now} />);
    const card = one(view.container, "section.r4-ask");
    expect(card.querySelector(".r4-ask-confirm")).toBeNull();
    clock.at = 20_000;
    press(card, "Enter");
    expect(view.send).not.toHaveBeenCalled();
    press(card, "ArrowDown");
    press(card, "Enter");
    expect(view.send.mock.calls).toEqual([[{ kind: "ask.answer", sid: "s2", askId: "approval:7", askKind: "approval", optionId: "once" }]]);
  });
});
