// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, mock, test } from "bun:test";

declare const require: (id: string) => any;

/* The two hooks the module uses, as one mounted component would run them. */
const react = require("react") as typeof import("react");
const slots: unknown[] = [];
let cursor = 0;

function useState<T>(initial: T | (() => T)) {
  const index = cursor++;
  if (!(index in slots)) slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [slots[index] as T, (next: T) => { slots[index] = next; }] as const;
}

function useEffect(effect: () => void, deps?: readonly unknown[]) {
  const index = cursor++;
  if (deps && index in slots) return;
  slots[index] = true;
  effect();
}

mock.module("react", () => ({ ...react, useState, useEffect }));

const { useProjectChange } = await import("./useSelectedProject");
const { PROJECT_SELECTION_CHANGE_EVENT } = await import("../companion/project");

test("the callback of the latest render runs when the project changes, not the first render's", () => {
  const seen: string[] = [];
  const render = (value: string) => {
    cursor = 0;
    useProjectChange(() => seen.push(value));
  };
  render("first render");
  render("second render");
  globalThis.dispatchEvent(new Event(PROJECT_SELECTION_CHANGE_EVENT));
  expect(seen).toEqual(["second render"]);
});
