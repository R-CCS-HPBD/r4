import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Composer } from "../../src/components/Composer";
import { PLACEHOLDER } from "../../src/core";
import { emptyComposer } from "../../src/model/composer";
import type { ComposerEffect, ComposerState } from "../../src/types";
import { all, cleanup, mount, one, press, typeInto } from "../dom";

afterEach(cleanup);

/** A mount that owns the state, as the app will. */
function Harness(props: {
  initial?: ComposerState;
  running?: boolean;
  disabled?: boolean;
  onEffect: (effect: ComposerEffect) => void;
  onState?: (state: ComposerState) => void;
  now?: () => number;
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
    expect(all(container, ".r4-queued li").map((li) => li.textContent)).toEqual(["› also plot the histogram"]);
  });

  test("Up on an empty composer takes back the queued message", () => {
    const initial = { ...emptyComposer(), queued: ["first", "second"] };
    const { container } = mount(<Harness onEffect={vi.fn()} initial={initial} running />);
    expect(press(input(container), "ArrowUp")).toBe(true);
    expect(input(container).value).toBe("second");
    expect(all(container, ".r4-queued li").map((li) => li.textContent)).toEqual(["› first"]);
  });

  test("Esc Esc within the window stops the turn; a slow pair does not", () => {
    const onEffect = vi.fn();
    let clock = 1000;
    const { container } = mount(<Harness onEffect={onEffect} running now={() => clock} />);
    expect(press(input(container), "Escape")).toBe(false);
    clock += 2000;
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
