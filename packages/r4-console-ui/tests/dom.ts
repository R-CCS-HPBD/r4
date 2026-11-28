/** Mount a React element in jsdom for a test; no testing library. */

import { act, type ReactElement } from "react";
import { type Root, createRoot } from "react-dom/client";

export interface Mounted {
  container: HTMLElement;
  rerender(element: ReactElement): void;
  unmount(): void;
}

const mounted: Mounted[] = [];

export function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | undefined;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  const handle: Mounted = {
    container,
    rerender(next) {
      act(() => root?.render(next));
    },
    unmount() {
      act(() => root?.unmount());
      container.remove();
    },
  };
  mounted.push(handle);
  return handle;
}

/** Unmount everything `mount` made (call in afterEach). */
export function cleanup(): void {
  for (const handle of mounted.splice(0)) handle.unmount();
}

export interface KeyInit {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
  /** The key belongs to an IME composition (`isComposing`). */
  composing?: boolean;
}

/** Dispatch one keydown on `target`; returns true when the default was
 * prevented. */
export function press(target: Element, key: string, init: KeyInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: init.shift === true,
    ctrlKey: init.ctrl === true,
    altKey: init.alt === true,
    metaKey: init.meta === true,
    isComposing: init.composing === true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

export function click(target: Element): void {
  act(() => {
    (target as HTMLElement).click();
  });
}

/** Set a textarea's value the way React notices, then fire `input`. */
export function typeInto(target: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(target) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function all(root: ParentNode, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector));
}

export function one(root: ParentNode, selector: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`no element matches ${selector}`);
  return found;
}
