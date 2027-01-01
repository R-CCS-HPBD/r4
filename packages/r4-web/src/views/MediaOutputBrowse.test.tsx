// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ExecutionOutput, ExecutionOutputsManifest } from "../companion/media";
import type { MediaTreeLevel } from "../companion/mediaTree";
import { plainRouterLinks } from "../test-support/routerLinks";

declare const require: (id: string) => any;

type ReactRuntime = {
  react: typeof import("react");
};

function isMissingReactModule(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Cannot find (?:module|package) ['"](?:react|react-dom)(?:['"/])/.test(message);
}

function loadReact(): ReactRuntime {
  try {
    return { react: require("react") as typeof import("react") };
  } catch (error) {
    if (isMissingReactModule(error)) {
      throw new Error(
        "Media output browse tests need the r4-web dependencies. Run `bun install --frozen-lockfile` in packages/r4-web.",
        { cause: error },
      );
    }
    throw error;
  }
}

const { react } = loadReact();
const hookState: unknown[] = [];
const effectCleanups: Array<() => void> = [];
let hookCursor = 0;

function useState<T>(initial: T | (() => T)) {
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
}

function useRef<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= { current: initial };
  return hookState[index] as { current: T };
}

function useEffect(effect: () => void | (() => void), deps: unknown[]) {
  const index = hookCursor++;
  const previous = hookState[index] as { deps: unknown[] } | undefined;
  if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
  const cleanup = effect();
  hookState[index] = { deps };
  if (typeof cleanup === "function") effectCleanups.push(cleanup);
}

function resetHooks() {
  while (effectCleanups.length > 0) effectCleanups.pop()!();
  hookState.length = 0;
  hookCursor = 0;
}

mock.module("react", () => ({ ...react, useEffect, useState, useRef }));

const fetchExecutionOutputsMock = mock(async (): Promise<ExecutionOutputsManifest> => ({
  execution_id: "execution-1",
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [],
}));
const fetchRecentExecutionsMock = mock(async () => []);
mock.module("../companion/mediaOutputs", () => ({
  fetchExecutionOutputs: fetchExecutionOutputsMock,
  fetchRecentExecutions: fetchRecentExecutionsMock,
}));

let treeHandler: (bucket: string, prefix: string) => Promise<MediaTreeLevel> = async () => ({
  prefixes: [],
  objects: [],
});
const listMediaTreeMock = mock(async (bucket: string, prefix: string) => treeHandler(bucket, prefix));
const listMediaTreeRecursiveMock = mock(async () => []);
const listMediaReviewHistoryMock = mock(async () => []);
mock.module("../companion/mediaTree", () => ({
  listMediaTree: listMediaTreeMock,
  listMediaTreeRecursive: listMediaTreeRecursiveMock,
  listMediaReviewHistory: listMediaReviewHistoryMock,
}));
mock.module("../companion/workflowRuns", () => ({
  commitWorkflow: mock(async () => ({})),
  fetchWorkflowErrors: mock(async () => ({ execution: { execution_id: "execution-1" }, error_logs: [] })),
  fetchWorkflowLogs: mock(async () => ({ execution: { execution_id: "execution-1" }, logs: [] })),
  planWorkflow: mock(async () => ({ plan_id: "plan-1" })),
}));
mock.module("../companion/workflowDefinition", () => ({
  fetchWorkflowSelection: mock(async () => null),
  fetchWorkflowPackage: mock(async () => ({
    selection: null, parameterSchema: null, description: "", version: "", versions: [],
  })),
}));
mock.module("../companion/workflowCatalog", () => ({ listWorkflows: mock(async () => []) }));
mock.module("react-router-dom", () => plainRouterLinks(react.createElement));

const { Media, OutputRow, ProjectBucketContent, ProjectBucketPane, ProjectTreeResults } =
  require("./Media") as typeof import("./Media");

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: makeStorage(),
});

type TestElement = ReactElement<Record<string, any>>;

function isElement(node: ReactNode): node is TestElement {
  return typeof node === "object" && node !== null && "type" in node && "props" in node;
}

function childNodes(node: ReactNode): ReactNode[] {
  if (Array.isArray(node)) return node;
  return [node];
}

function findElements(node: ReactNode, predicate: (element: TestElement) => boolean): TestElement[] {
  const found: TestElement[] = [];
  for (const child of childNodes(node)) {
    if (!isElement(child)) continue;
    if (predicate(child)) found.push(child);
    found.push(...findElements(child.props.children as ReactNode, predicate));
  }
  return found;
}

function findElement(node: ReactNode, predicate: (element: TestElement) => boolean): TestElement | null {
  return findElements(node, predicate)[0] ?? null;
}

function requiredElement(node: ReactNode, predicate: (element: TestElement) => boolean): TestElement {
  const element = findElement(node, predicate);
  if (!element) throw new Error("Expected element was not rendered");
  return element;
}

function textContent(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (isElement(node)) return textContent(node.props.children as ReactNode);
  return "";
}

function findButton(node: ReactNode, label: string): TestElement | null {
  return findElement(node, (element) => element.type === "button" && textContent(element) === label);
}

function expand(element: TestElement): ReactNode {
  return (element.type as (props: unknown) => ReactNode)(element.props);
}

/** The tree with its function components (none here keeps state) rendered. */
function rendered(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(rendered);
  if (!isElement(node)) return node;
  if (typeof node.type === "function") return rendered(expand(node));
  return { ...node, props: { ...node.props, children: rendered(node.props.children as ReactNode) } };
}

function outputRows(media: ReactNode): Array<{ output: ExecutionOutput; tree: ReactNode }> {
  const state = requiredElement(media, (element) => (
    typeof element.type === "function" &&
    element.props.manifest !== undefined &&
    element.props.loading !== undefined &&
    element.props.error !== undefined
  ));
  const outputsPane = expand(state);
  if (!isElement(outputsPane)) throw new Error("Expected the outputs pane");
  const table = expand(outputsPane);
  return findElements(table, (element) => element.type === OutputRow).map((row) => ({
    output: row.props.output as ExecutionOutput,
    tree: rendered(OutputRow(row.props as { output: ExecutionOutput })),
  }));
}

function renderMedia() {
  hookCursor = 0;
  const media = Media();
  const paneElement = requiredElement(media, (element) => element.type === ProjectBucketPane);
  const bucket = ProjectBucketPane(paneElement.props);
  return { media, bucket };
}

function bucketResults(bucket: ReactNode): TestElement {
  const content = requiredElement(bucket, (element) => element.type === ProjectBucketContent);
  return requiredElement(expand(content), (element) => element.type === ProjectTreeResults);
}

async function flushRequests() {
  await Promise.resolve();
  await Promise.resolve();
}

function manifest(outputs: ExecutionOutput[]): ExecutionOutputsManifest {
  return {
    execution_id: "execution-1",
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs,
  };
}

beforeEach(() => {
  resetHooks();
  localStorage.clear();
  fetchExecutionOutputsMock.mockClear();
  fetchRecentExecutionsMock.mockClear();
  listMediaTreeMock.mockClear();
  listMediaTreeRecursiveMock.mockClear();
  listMediaReviewHistoryMock.mockClear();
  treeHandler = async () => ({ prefixes: [], objects: [] });
});

afterEach(resetHooks);

describe("workflow output folder browsing", () => {
  test("opens nested and root-level output folders and lists them with the existing form", async () => {
    fetchExecutionOutputsMock.mockResolvedValue(manifest([
      { step: "nested", bucket: "project-output", key: "runs/run-1/output.mov" },
      { step: "root", bucket: "project-output", key: "output.mov" },
    ]));
    const requests: Array<{ bucket: string; prefix: string }> = [];
    treeHandler = async (bucket, prefix) => {
      requests.push({ bucket, prefix });
      return {
        prefixes: [],
        objects: [{ key: `${prefix}sibling.txt`, size: 3 }],
      };
    };

    let view = renderMedia();
    await flushRequests();
    const executionForm = requiredElement(view.media, (element) => (
      typeof element.type === "function" && element.props.onExecutionIdChange !== undefined
    ));
    const executionInput = requiredElement(expand(executionForm), (element) => element.props.id === "execution-id");
    executionInput.props.onChange({ target: { value: "execution-1" } });
    view = renderMedia();
    const currentExecutionForm = requiredElement(view.media, (element) => (
      typeof element.type === "function" && element.props.onExecutionIdChange !== undefined
    ));
    const loadForm = requiredElement(expand(currentExecutionForm), (element) => element.type === "form");
    await loadForm.props.onSubmit({ preventDefault: () => {} });
    view = renderMedia();

    const nestedRow = outputRows(view.media).find(({ output }) => output.step === "nested");
    expect(nestedRow).toBeDefined();
    const nestedBrowse = findButton(nestedRow!.tree, "Browse folder");
    expect(nestedBrowse).not.toBeNull();
    nestedBrowse!.props.onClick();
    view = renderMedia();
    await flushRequests();
    view = renderMedia();

    // The tab row is one component (components/Tabs.tsx): it marks `selected`.
    const tabs = requiredElement(view.media, (element) => element.props.prefix === "media");
    expect(tabs.props.selected).toBe("run");
    expect(requiredElement(view.bucket, (element) => element.props.id === "project-bucket").props.value)
      .toBe("project-output");
    expect(requiredElement(view.bucket, (element) => element.props.id === "project-prefix").props.value)
      .toBe("runs/run-1/");
    expect(requests).toEqual([
      { bucket: "default", prefix: "" },
      { bucket: "project-output", prefix: "runs/run-1/" },
    ]);
    requests.length = 0;
    expect(listMediaTreeRecursiveMock).not.toHaveBeenCalled();
    expect(listMediaReviewHistoryMock).not.toHaveBeenCalled();

    let bucketForm = requiredElement(view.bucket, (element) => element.type === "form");
    await bucketForm.props.onSubmit({ preventDefault: () => {} });
    await flushRequests();
    view = renderMedia();
    let results = bucketResults(view.bucket);
    expect(results.props.tree).toMatchObject({ bucket: "project-output", prefix: "runs/run-1/" });
    expect(renderToStaticMarkup(results)).toContain("runs/run-1/sibling.txt");
    requests.length = 0;

    const rootRow = outputRows(view.media).find(({ output }) => output.step === "root");
    expect(rootRow).toBeDefined();
    const rootBrowse = findButton(rootRow!.tree, "Browse folder");
    expect(rootBrowse).not.toBeNull();
    rootBrowse!.props.onClick();
    view = renderMedia();
    await flushRequests();
    view = renderMedia();

    expect(requiredElement(view.bucket, (element) => element.props.id === "project-prefix").props.value).toBe("");
    expect(findElement(view.bucket, (element) => element.type === ProjectTreeResults)).toBeNull();
    expect(requests).toEqual([{ bucket: "project-output", prefix: "" }]);
    requests.length = 0;

    bucketForm = requiredElement(view.bucket, (element) => element.type === "form");
    await bucketForm.props.onSubmit({ preventDefault: () => {} });
    await flushRequests();
    view = renderMedia();
    results = bucketResults(view.bucket);
    expect(results.props.tree).toMatchObject({ bucket: "project-output", prefix: "" });
    expect(renderToStaticMarkup(results)).toContain("sibling.txt");
    expect(requests).toEqual([{ bucket: "project-output", prefix: "" }]);
    expect(listMediaTreeRecursiveMock).not.toHaveBeenCalled();
    expect(listMediaReviewHistoryMock).not.toHaveBeenCalled();
  });

  test("does not render folder navigation for malformed or missing bucket/key values", () => {
    const malformed = [
      { step: "missing" },
      { step: "empty-bucket", bucket: "", key: "output.mov" },
      { step: "blank-bucket", bucket: "   ", key: "output.mov" },
      { step: "missing-key", bucket: "project-output" },
      { step: "empty-key", bucket: "project-output", key: "" },
      { step: "blank-key", bucket: "project-output", key: "   " },
      { step: "non-string-bucket", bucket: 7, key: "output.mov" },
      { step: "non-string-key", bucket: "project-output", key: null },
    ] as unknown as ExecutionOutput[];

    for (const output of malformed) {
      const row = rendered(OutputRow({ output, onBrowseFolder: () => {} }));
      expect(findButton(row, "Browse folder")).toBeNull();
    }
  });
});
