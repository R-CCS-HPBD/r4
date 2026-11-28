import { afterEach, describe, expect, test, vi } from "vitest";

import { AskCard } from "../../src/components/AskCard";
import type { Ask } from "../../src/core";
import { CONFIRM_DISMISS, CONFIRM_REJECT } from "../../src/types";
import { all, cleanup, click, mount, one, press } from "../dom";

afterEach(cleanup);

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

describe("AskCard", () => {
  test("draws prompt, preview, reason and the numbered options", () => {
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={vi.fn()} />);
    const card = one(container, "section.r4-ask");
    expect(card.className).toBe("r4-ask r4-ask-approval");
    expect(card.getAttribute("role")).toBe("group");
    expect(card.getAttribute("aria-label")).toBe("Run this command?");
    expect(one(card, ".r4-ask-title").textContent).toBe("Run this command?");
    expect(one(card, "pre.r4-ask-preview").textContent).toBe("$ python fit.py --input data/picks.csv");
    expect(one(card, "p.r4-ask-reason").textContent).toBe("asked because: shell commands ask in chat");
    const buttons = all(card, "ol.r4-ask-options button");
    expect(buttons.map((b) => b.textContent)).toEqual(["1 Yes, once", "2 Yes, always", "3 No"]);
    expect(buttons.map((b) => b.getAttribute("data-option"))).toEqual(["once", "always", "reject"]);
    expect(buttons[0]?.className).toBe("r4-ask-option r4-selected");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.className).toBe("r4-ask-option");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
  });

  test("no preview or reason element without them; origin in the title", () => {
    const ask = approval({ preview: undefined, reason: undefined });
    const { container } = mount(<AskCard sid="s1" ask={ask} origin="reviewer" send={vi.fn()} />);
    expect(container.querySelector(".r4-ask-preview")).toBeNull();
    expect(container.querySelector(".r4-ask-reason")).toBeNull();
    expect(one(container, ".r4-ask-title").textContent).toBe("from reviewer › Run this command?");
  });

  test("a digit answers and sends the command", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    const card = one(container, "section.r4-ask");
    expect(press(card, "2")).toBe(true);
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "always" }],
    ]);
  });

  test("arrows move the selection; a chord is not used", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    const card = one(container, "section.r4-ask");
    press(card, "ArrowDown");
    const buttons = all(card, "button");
    expect(buttons[1]?.className).toBe("r4-ask-option r4-selected");
    expect(press(card, "g", { ctrl: true })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("clicking an option answers with it", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    click(all(container, "button")[2] as HTMLElement);
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "reject" }],
    ]);
  });

  test("Tab, a note, Enter: the note goes with the option", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    const card = one(container, "section.r4-ask");
    press(card, "Tab");
    press(card, "o");
    press(card, "k");
    expect(one(card, ".r4-ask-note").textContent).toBe("note › ok");
    expect(card.querySelector("ol.r4-ask-options")).toBeNull();
    press(card, "Enter");
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s1", askId: "approval:7", askKind: "approval", optionId: "once", note: "ok" }],
    ]);
  });

  test("Escape asks before rejecting; Enter then rejects", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    const card = one(container, "section.r4-ask");
    press(card, "Escape");
    expect(one(card, ".r4-ask-confirm").textContent).toBe(CONFIRM_REJECT);
    expect(send).not.toHaveBeenCalled();
    press(card, "Enter");
    expect(send.mock.calls).toEqual([[{ kind: "ask.reject", sid: "s1", askId: "approval:7", askKind: "approval" }]]);
  });

  test("a question confirms a dismissal; a free question opens on its text", () => {
    const question = approval({ id: "question:1", kind: "question", options: [] });
    const { container } = mount(<AskCard sid="s1" ask={question} send={vi.fn()} />);
    const card = one(container, "section.r4-ask");
    expect(one(card, ".r4-ask-note").textContent).toBe("answer › ");
    press(card, "Escape");
    expect(one(card, ".r4-ask-confirm").textContent).toBe(CONFIRM_DISMISS);
  });

  test("a new Ask resets the card", () => {
    const send = vi.fn();
    const view = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    press(one(view.container, "section.r4-ask"), "ArrowDown");
    view.rerender(<AskCard sid="s1" ask={approval({ id: "approval:8" })} send={send} />);
    const buttons = all(view.container, "button");
    expect(buttons[0]?.className).toBe("r4-ask-option r4-selected");
  });

  test("takes the focus only with autoFocus", () => {
    const quiet = mount(<AskCard sid="s1" ask={approval()} send={vi.fn()} />);
    expect(document.activeElement).not.toBe(one(quiet.container, "section.r4-ask"));
    quiet.unmount();
    const loud = mount(<AskCard sid="s1" ask={approval()} send={vi.fn()} autoFocus />);
    expect(document.activeElement).toBe(one(loud.container, "section.r4-ask"));
  });

  test("a card of another session with the same Ask id starts fresh", () => {
    const send = vi.fn();
    const view = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    press(one(view.container, "section.r4-ask"), "Escape");
    view.rerender(<AskCard sid="s2" ask={approval()} send={send} />);
    const card = one(view.container, "section.r4-ask");
    expect(card.querySelector(".r4-ask-confirm")).toBeNull();
    press(card, "Enter");
    expect(send.mock.calls).toEqual([
      [{ kind: "ask.answer", sid: "s2", askId: "approval:7", askKind: "approval", optionId: "once" }],
    ]);
  });

  test("Enter or Space on a focused option button is left to that button", () => {
    const send = vi.fn();
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={send} />);
    const third = all(container, "button")[2] as HTMLElement;
    expect(press(third, "Enter")).toBe(false);
    expect(press(third, " ")).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("Tab that opens no note does not trap the focus", () => {
    const { container } = mount(<AskCard sid="s1" ask={approval()} send={vi.fn()} />);
    const card = one(container, "section.r4-ask");
    expect(press(card, "Tab", { shift: true })).toBe(false);
    press(card, "Escape");
    expect(press(card, "Tab")).toBe(false);
  });

  test("Enter inside an IME composition does not answer", () => {
    const send = vi.fn();
    const question = approval({ id: "question:2", kind: "question", options: [] });
    const { container } = mount(<AskCard sid="s1" ask={question} send={send} />);
    const card = one(container, "section.r4-ask");
    press(card, "x");
    expect(press(card, "Enter", { composing: true })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});
