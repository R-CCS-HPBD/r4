// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import {
  PROJECT_SELECTION_CHANGE_EVENT,
  PROJECT_STORAGE_KEY,
  type ProjectSelectionChangeDetail,
} from "../companion/project";

declare const require: (id: string) => typeof import("react");

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

const react = require("react");
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const hookState: unknown[] = [];
let hookCursor = 0;
let storage: Storage;

mock.module("react", () => ({
  ...react,
  useState: <T,>(initial: T | (() => T)) => {
    const index = hookCursor++;
    if (!(index in hookState)) {
      hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
    }
    const setState = (next: T | ((previous: T) => T)) => {
      hookState[index] = typeof next === "function"
        ? (next as (previous: T) => T)(hookState[index] as T)
        : next;
    };
    return [hookState[index] as T, setState] as const;
  },
}));

const { Shell } = await import("./Shell");

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

function findElement(
  value: unknown,
  predicate: (element: TestElement) => boolean,
): TestElement | null {
  if (!react.isValidElement(value)) return null;
  const element = value as unknown as TestElement;
  if (predicate(element)) return element;
  for (const child of react.Children.toArray(element.props.children as ReactNode)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function renderShell() {
  hookCursor = 0;
  return Shell({ title: "Console", children: <p>Project content</p> });
}

const selectionEvents: CustomEvent<ProjectSelectionChangeDetail>[] = [];
const recordSelection = (event: Event) => {
  selectionEvents.push(event as CustomEvent<ProjectSelectionChangeDetail>);
};

beforeEach(() => {
  storage = makeStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  hookState.length = 0;
  selectionEvents.length = 0;
  globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, recordSelection);
});

afterEach(() => {
  globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, recordSelection);
  if (originalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("Shell project switcher", () => {
  test("initializes the saved selection, persists changes, and notifies console surfaces", () => {
    storage.setItem(PROJECT_STORAGE_KEY, "project-alpha");
    let tree = renderShell();
    let input = findElement(tree, (element) => element.props.id === "project-selector");
    const label = findElement(tree, (element) => element.type === "label");

    expect(input?.props.value).toBe("project-alpha");
    expect(label?.props.htmlFor).toBe("project-selector");
    expect(label?.props.children).toBe("Project");

    input?.props.onChange({ target: { value: "project-beta" } });
    tree = renderShell();
    input = findElement(tree, (element) => element.props.id === "project-selector");

    expect(input?.props.value).toBe("project-beta");
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBe("project-beta");
    expect(selectionEvents).toHaveLength(1);
    expect(selectionEvents[0].detail).toEqual({ projectId: "project-beta" });
  });
});
