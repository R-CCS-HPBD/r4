import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Composer } from "../../src/components/Composer";
import { PLACEHOLDER } from "../../src/core";
import { emptyComposer } from "../../src/model/composer";
import { COMPOSER_HINT, COMPOSER_HINT_COMMAND, COMPOSER_HINT_NO_COMMAND, COMPOSER_HINT_RUNNING, ESC_AGAIN_HINT, ESC_ESC_MS, QUEUED_TITLE } from "../../src/types";
import type { ComposerEffect, ComposerState } from "../../src/types";
import { act } from "react";

import { all, cleanup, click, mount, one, press, typeInto } from "../dom";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A mount that owns the state, as the app will. */
function Harness(props: {
  initial?: ComposerState;
  running?: boolean;
  disabled?: boolean;
  onEffect: (effect: ComposerEffect) => void;
  onState?: (state: ComposerState) => void;
  now?: () => number;
  commands?: readonly string[];
  notice?: string;
  pageEscape?: boolean;
}) {
  const [state, setState] = useState<ComposerState>(props.initial ?? emptyComposer());
  return (
    <Composer
      state={state}
      onState={(next) => {
        props.onState?.(next);
        setState(next);
      }}
      onEffect={props.onEffect}
      running={props.running ?? false}
      disabled={props.disabled}
      now={props.now}
      commands={props.commands}
      notice={props.notice}
      pageEscape={props.pageEscape}
    />
  );
}

function input(container: HTMLElement): HTMLTextAreaElement {
  return one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
}

describe("Composer", () => {
  test("the input carries the core placeholder and a label", () => {
    const { container } = mount(<Harness onEffect={vi.fn()} />);
    const box = input(container);
    expect(box.getAttribute("placeholder")).toBe(PLACEHOLDER);
    expect(box.getAttribute("aria-label")).toBe("Message");
    expect(one(container, ".r4-composer").contains(box)).toBe(true);
    expect(container.querySelector(".r4-queued")).toBeNull();
  });

  test("typing then Enter sends and clears", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} />);
    typeInto(input(container), "fit the residuals");
    expect(input(container).value).toBe("fit the residuals");
    expect(press(input(container), "Enter")).toBe(true);
    expect(onEffect.mock.calls).toEqual([[{ kind: "send", text: "fit the residuals" }]]);
    expect(input(container).value).toBe("");
  });

  test("Shift+Enter is left to the browser", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} />);
    typeInto(input(container), "one");
    expect(press(input(container), "Enter", { shift: true })).toBe(false);
    expect(onEffect).not.toHaveBeenCalled();
  });

  test("while running, Enter queues and the queue is shown dim above", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} running />);
    typeInto(input(container), "also plot the histogram\nwith bins");
    press(input(container), "Enter");
    expect(onEffect.mock.calls).toEqual([[{ kind: "queued", text: "also plot the histogram\nwith bins" }]]);
    expect(all(container, ".r4-queued .r4-queued-text").map((li) => li.textContent)).toEqual(["› also plot the histogram"]);
  });

  test("Up on an empty composer takes back the queued message", () => {
    const initial = { ...emptyComposer(), queued: ["first", "second"] };
    const { container } = mount(<Harness onEffect={vi.fn()} initial={initial} running />);
    expect(press(input(container), "ArrowUp")).toBe(true);
    expect(input(container).value).toBe("second");
    expect(all(container, ".r4-queued .r4-queued-text").map((li) => li.textContent)).toEqual(["› first"]);
  });

  test("Esc Esc within the window stops the turn; a slow pair does not", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running now={() => clock} />);
    expect(press(input(container), "Escape")).toBe(false);
    clock += ESC_ESC_MS;
    press(input(container), "Escape");
    expect(onEffect).not.toHaveBeenCalled();
    clock += 100;
    expect(press(input(container), "Escape")).toBe(true);
    expect(onEffect.mock.calls).toEqual([[{ kind: "stop" }]]);
  });

  test("an unused key changes nothing", () => {
    const onState = vi.fn();
    const { container } = mount(<Harness onEffect={vi.fn()} onState={onState} />);
    expect(press(input(container), "ArrowLeft")).toBe(false);
    expect(onState).not.toHaveBeenCalled();
  });

  test("disabled for a read-only child", () => {
    const { container } = mount(<Harness onEffect={vi.fn()} disabled />);
    expect(input(container).disabled).toBe(true);
  });

  test("Enter or Escape inside an IME composition is left to the IME", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running now={() => clock} />);
    typeInto(input(container), "kanji");
    expect(press(input(container), "Enter", { composing: true })).toBe(false);
    expect(input(container).value).toBe("kanji");
    press(input(container), "Escape", { composing: true });
    clock += 100;
    press(input(container), "Escape");
    expect(onEffect).not.toHaveBeenCalled();
  });

  test("a third quick Escape after a stop does not stop again", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running now={() => clock} />);
    for (let n = 0; n < 3; n += 1) {
      press(input(container), "Escape");
      clock += 100;
    }
    expect(onEffect.mock.calls).toEqual([[{ kind: "stop" }]]);
  });
});

function status(container: HTMLElement): string {
  return one(container, ".r4-composer-status").textContent ?? "";
}

function sendButton(container: HTMLElement): HTMLButtonElement {
  return one(container, "button.r4-composer-send") as HTMLButtonElement;
}

describe("the action that sends is visible (UX review 2026-12-30, web-next-persona-16)", () => {
  test("a Send button beside the input, disabled while there is nothing to send, and a line that names Enter", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} />);
    expect(sendButton(container).textContent).toBe("Send");
    expect(sendButton(container).disabled).toBe(true);
    expect(one(container, ".r4-composer-hint").textContent).toBe(COMPOSER_HINT);
    typeInto(input(container), "   ");
    expect(sendButton(container).disabled).toBe(true);
    typeInto(input(container), "fit the residuals");
    expect(sendButton(container).disabled).toBe(false);
    click(sendButton(container));
    expect(onEffect.mock.calls).toEqual([[{ kind: "send", text: "fit the residuals" }]]);
    expect(input(container).value).toBe("");
    // The button is disabled again: the focus is in the input, not on the page.
    expect(document.activeElement).toBe(input(container));
  });

  test("while a turn runs the button says Queue and queues", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} running />);
    expect(sendButton(container).textContent).toBe("Queue");
    expect(one(container, ".r4-composer-hint").textContent).toBe(COMPOSER_HINT_RUNNING);
    typeInto(input(container), "and the histogram");
    click(sendButton(container));
    expect(onEffect.mock.calls).toEqual([[{ kind: "queued", text: "and the histogram" }]]);
  });

  test("a disabled composer cannot send", () => {
    const initial = { ...emptyComposer(), text: "held" };
    const { container } = mount(<Harness onEffect={vi.fn()} initial={initial} disabled />);
    expect(sendButton(container).disabled).toBe(true);
    // Nothing can be sent: no line says that Enter sends.
    expect(one(container, ".r4-composer-hint").textContent).toBe("");
  });
});

describe("a waiting message is labelled queued and can be withdrawn (web-next-rubric-22)", () => {
  const initial = { ...emptyComposer(), queued: ["first\nmore", "second"] };

  test("the list has a heading and each message its Edit and Remove", () => {
    const { container } = mount(<Harness onEffect={vi.fn()} initial={initial} running />);
    const title = one(container, ".r4-queued-title");
    expect(title.textContent).toBe(QUEUED_TITLE);
    expect(title.textContent).toMatch(/Queued/);
    expect(one(container, "ul.r4-queued").getAttribute("aria-labelledby")).toBe(title.id);
    expect(all(container, ".r4-queued-edit").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit queued message: first",
      "Edit queued message: second",
    ]);
    expect(all(container, ".r4-queued-remove").map((b) => b.textContent)).toEqual(["Remove", "Remove"]);
  });

  test("Remove withdraws that message only; the focus goes to the input", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} initial={initial} running />);
    click(all(container, ".r4-queued-remove")[0] as HTMLElement);
    expect(all(container, ".r4-queued-text").map((li) => li.textContent)).toEqual(["› second"]);
    expect(onEffect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input(container));
    click(one(container, ".r4-queued-remove"));
    expect(container.querySelector(".r4-queued-block")).toBeNull();
  });

  test("Edit takes the whole message back into the input", () => {
    const { container } = mount(<Harness onEffect={vi.fn()} initial={initial} running />);
    click(all(container, ".r4-queued-edit")[0] as HTMLElement);
    expect(input(container).value).toBe("first\nmore");
    expect(all(container, ".r4-queued-text").map((li) => li.textContent)).toEqual(["› second"]);
    expect(document.activeElement).toBe(input(container));
  });
});

describe("Esc says what the next Esc does, and works from the page (web-next-persona-09)", () => {
  test("the first Escape says that one more stops, for the whole window; then the line is empty again", () => {
    vi.useFakeTimers();
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} running />);
    expect(one(container, ".r4-composer-status").getAttribute("role")).toBe("status");
    expect(status(container)).toBe("");
    press(input(container), "Escape");
    expect(status(container)).toBe(ESC_AGAIN_HINT);
    act(() => void vi.advanceTimersByTime(ESC_ESC_MS - 1));
    expect(status(container)).toBe(ESC_AGAIN_HINT);
    act(() => void vi.advanceTimersByTime(1));
    expect(status(container)).toBe("");
    expect(onEffect).not.toHaveBeenCalled();
  });

  test("Escape, 600 ms, Escape stops, and the line is cleared", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running now={() => clock} />);
    press(input(container), "Escape");
    clock += 600;
    expect(press(input(container), "Escape")).toBe(true);
    expect(onEffect.mock.calls).toEqual([[{ kind: "stop" }]]);
    expect(status(container)).toBe("");
  });

  test("an idle Escape says nothing", () => {
    const { container } = mount(<Harness onEffect={vi.fn()} />);
    press(input(container), "Escape");
    expect(status(container)).toBe("");
  });

  test("Esc Esc on the page stops when the mount asks for it, and mixes with the input's Escape", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running pageEscape now={() => clock} />);
    expect(press(document.body, "Escape")).toBe(false);
    expect(status(container)).toBe(ESC_AGAIN_HINT);
    clock += 600;
    expect(press(document.body, "Escape")).toBe(true);
    expect(onEffect.mock.calls).toEqual([[{ kind: "stop" }]]);
    press(document.body, "Escape");
    clock += 100;
    press(input(container), "Escape");
    expect(onEffect).toHaveBeenCalledTimes(2);
  });

  test("an Escape somebody else used, or one in another field, a dialog or an Ask card, is not counted", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} running pageEscape now={() => 1000} />);
    const field = document.createElement("input");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inDialog = document.createElement("button");
    dialog.append(inDialog);
    const card = document.createElement("div");
    card.className = "r4-ask";
    const used = document.createElement("button");
    used.addEventListener("keydown", (event) => event.preventDefault());
    container.append(field, dialog, card, used);
    for (const target of [field, inDialog, card, used]) {
      press(target, "Escape");
      press(target, "Escape");
    }
    expect(onEffect).not.toHaveBeenCalled();
    expect(status(container)).toBe("");
  });

  test("without pageEscape, and when idle, the page's Escape is not the composer's", () => {
    const onEffect = vi.fn();
    const off = mount(<Harness onEffect={onEffect} running now={() => 1000} />);
    press(document.body, "Escape");
    press(document.body, "Escape");
    off.unmount();
    mount(<Harness onEffect={onEffect} pageEscape now={() => 1000} />);
    press(document.body, "Escape");
    press(document.body, "Escape");
    expect(onEffect).not.toHaveBeenCalled();
  });
});

describe("commands (web-next-rubric-05)", () => {
  test("an exact command gives its effect and is not sent; the mount's notice is the status line", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} commands={["help"]} notice="No command /hel." />);
    expect(status(container)).toBe("No command /hel.");
    typeInto(input(container), "/help");
    expect(press(input(container), "Enter")).toBe(true);
    expect(onEffect.mock.calls).toEqual([[{ kind: "command", name: "help" }]]);
    expect(input(container).value).toBe("");
  });

  test("a /word that is no command stays in the input; the button cannot send it", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} commands={["help"]} />);
    typeInto(input(container), "/hel");
    press(input(container), "Enter");
    expect(sendButton(container).disabled).toBe(true);
    click(sendButton(container));
    expect(onEffect.mock.calls).toEqual([[{ kind: "no-command", typed: "/hel" }]]);
    expect(input(container).value).toBe("/hel");
  });

  test("the line under the input and the button say what Enter does with a /word (decision D2)", () => {
    const hint = (container: HTMLElement) => one(container, ".r4-composer-hint").textContent;
    for (const running of [false, true]) {
      const { container, unmount } = mount(<Harness onEffect={vi.fn()} commands={["help"]} running={running} />);
      typeInto(input(container), "/help");
      expect(hint(container)).toBe(COMPOSER_HINT_COMMAND);
      expect(sendButton(container).textContent).toBe("Run");
      expect(sendButton(container).disabled).toBe(false);
      typeInto(input(container), "/hel");
      expect(hint(container)).toBe(COMPOSER_HINT_NO_COMMAND);
      expect(sendButton(container).disabled).toBe(true);
      typeInto(input(container), "/help me");
      expect(hint(container)).toBe(running ? COMPOSER_HINT_RUNNING : COMPOSER_HINT);
      expect(sendButton(container).textContent).toBe(running ? "Queue" : "Send");
      unmount();
    }
    // A mount without commands sends a /word: the line still says so.
    const { container } = mount(<Harness onEffect={vi.fn()} />);
    typeInto(input(container), "/help");
    expect(hint(container)).toBe(COMPOSER_HINT);
    expect(sendButton(container).textContent).toBe("Send");
  });

  test("the Run button runs the command", () => {
    const onEffect = vi.fn();
    const { container } = mount(<Harness onEffect={onEffect} commands={["help"]} />);
    typeInto(input(container), "/HELP");
    click(sendButton(container));
    expect(onEffect.mock.calls).toEqual([[{ kind: "command", name: "help" }]]);
  });
});
