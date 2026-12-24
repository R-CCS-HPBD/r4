// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { ExecutionOutput, ExecutionOutputsManifest } from "../companion/media";
import type { MediaTreeEntry, MediaTreeLevel } from "../companion/mediaTree";
import type { WorkflowSelection } from "../companion/workflowDefinition";
import {
  PROJECT_SELECTION_CHANGE_EVENT,
  PROJECT_STORAGE_KEY,
  type ProjectSelectionChangeDetail,
} from "../companion/project";
import type { WorkflowCommitResult, WorkflowInput, WorkflowPlan } from "../companion/workflowRuns";
import type { ProjectTree } from "./Media";

declare const require: (id: string) => any;

type BunRuntime = { env: Record<string, string | undefined> };
const bun = (globalThis as typeof globalThis & { Bun: BunRuntime }).Bun;

type ReactRuntime = {
  react: typeof import("react");
  server: typeof import("react-dom/server");
};

function isMissingReactModule(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Cannot find (?:module|package) ['"](?:react|react-dom|scheduler)(?:\/|['"])/.test(message);
}

function hasRealRuntime(
  react: typeof import("react"),
  jsxRuntime: typeof import("react/jsx-runtime"),
  jsxDevRuntime: typeof import("react/jsx-dev-runtime"),
  server: typeof import("react-dom/server"),
): boolean {
  return typeof react.createElement === "function" &&
    typeof react.isValidElement === "function" &&
    typeof server.renderToStaticMarkup === "function" &&
    react.isValidElement(jsxRuntime.jsx("div", {})) &&
    react.isValidElement(jsxDevRuntime.jsxDEV("div", {}, undefined, false));
}

// Load synchronously so another test file cannot replace the JSX runtime between imports.
function loadReact(): ReactRuntime {
  try {
    const react = require("react");
    const jsxRuntime = require("react/jsx-runtime");
    const jsxDevRuntime = require("react/jsx-dev-runtime");
    const server = require("react-dom/server");
    if (hasRealRuntime(react, jsxRuntime, jsxDevRuntime, server)) return { react, server };
  } catch (error) {
    if (!isMissingReactModule(error)) throw error;
  }

  // Bun's test runner does not auto-install packages. Use its cache when this
  // checkout has no node_modules; normal installed imports above take priority.
  const cache = `${bun.env.HOME}/.bun/install/cache`;
  const reactRoot = `${cache}/react@19.1.0@@@1`;
  const react = require(`${reactRoot}/index.js`);
  mock.module("react", () => react);
  const jsxRuntime = require(`${reactRoot}/jsx-runtime.js`);
  const jsxDevRuntime = require(`${reactRoot}/jsx-dev-runtime.js`);
  const scheduler = require(`${cache}/scheduler@0.26.0@@@1/index.js`);
  mock.module("react/jsx-runtime", () => jsxRuntime);
  mock.module("react/jsx-dev-runtime", () => jsxDevRuntime);
  mock.module("scheduler", () => scheduler);
  const server = require(`${cache}/react-dom@19.1.0@@@1/server.bun.js`);
  return { react, server };
}

const { react, server } = loadReact();
const { createElement } = react;
const { renderToStaticMarkup } = server;

// A small hook harness exercises the real submit/click handlers without adding
// a DOM or testing-library dependency to this package.
let hookState: unknown[] = [];
let hookCursor = 0;
let effectCleanups: Array<() => void> = [];
let storage: Storage;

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
  storage = makeStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  for (const cleanup of effectCleanups) cleanup();
  effectCleanups = [];
  hookState = [];
  hookCursor = 0;
  treeHandler = async () => ({ prefixes: [], objects: [] });
  recursiveTreeHandler = async () => [];
  listMediaTreeMock.mockClear();
  listMediaTreeRecursiveMock.mockClear();
}

mock.module("react", () => ({ ...react, useEffect, useState, useRef }));

let treeHandler: (bucket: string, prefix: string) => Promise<MediaTreeLevel> =
  async () => ({ prefixes: [], objects: [] });
const listMediaTreeMock = mock((bucket: string, prefix: string) => treeHandler(bucket, prefix));
let recursiveTreeHandler: (bucket: string, prefix: string) => Promise<MediaTreeEntry[]> =
  async () => [];
const listMediaTreeRecursiveMock = mock((bucket: string, prefix: string) =>
  recursiveTreeHandler(bucket, prefix),
);
mock.module("../companion/mediaTree", () => ({
  listMediaTree: listMediaTreeMock,
  listMediaTreeRecursive: listMediaTreeRecursiveMock,
}));

const fetchExecutionOutputsMock = mock(async (executionId: string): Promise<ExecutionOutputsManifest> => ({
  execution_id: executionId,
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [],
}));
mock.module("../companion/mediaOutputs", () => ({
  fetchExecutionOutputs: fetchExecutionOutputsMock,
}));

const planWorkflowMock = mock(async (_name: string, _input: WorkflowInput): Promise<WorkflowPlan> => ({
  plan_id: "plan-1",
}));
const commitWorkflowMock = mock(async (_name: string, _plan: WorkflowPlan): Promise<WorkflowCommitResult> => ({}));
mock.module("../companion/workflowRuns", () => ({
  commitWorkflow: commitWorkflowMock,
  planWorkflow: planWorkflowMock,
}));
const fetchWorkflowSelectionMock = mock(async (): Promise<WorkflowSelection | null> => null);
mock.module("../companion/workflowDefinition", () => ({
  fetchWorkflowSelection: fetchWorkflowSelectionMock,
}));

const { Media, OutputRow, OutputsPane, ProjectBucketContent, ProjectBucketPane, ProjectTreeResults, RunPane } =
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

beforeEach(() => {
  storage = makeStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
});

function renderOutput(overrides: Partial<ExecutionOutput>): string {
  const output: ExecutionOutput = {
    step: "encode",
    label: "Movie",
    bucket: "project-output",
    key: "runs/source.mov",
    size: 42,
    provenance: { codec: "h264" },
    ...overrides,
  };
  return renderToStaticMarkup(createElement(OutputRow, { output }));
}

function reviewHrefs(markup: string): string[] {
  return [...markup.matchAll(/<a href="([^"]+)">/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&"),
  );
}

const projectTree: ProjectTree = {
  bucket: "project-output",
  prefix: "runs/",
  prefixes: ["runs/child/"],
  objects: [{ key: "runs/child//raw file #1.mov", size: 0 }],
};

function renderProjectTree(
  overrides: Partial<ProjectTree> = {},
  onOpenPrefix: (prefix: string) => void = () => {},
): string {
  const tree: ProjectTree = { ...projectTree, ...overrides };
  return renderToStaticMarkup(createElement(ProjectTreeResults, { tree, onOpenPrefix }));
}

function renderProjectContent(overrides: {
  tree?: ProjectTree | null;
  loading?: boolean;
  error?: string;
} = {}): string {
  return renderToStaticMarkup(createElement(ProjectBucketContent, {
    tree: null,
    loading: false,
    error: "",
    onOpenPrefix: () => {},
    ...overrides,
  }));
}

interface TestElement {
  type: unknown;
  props: { children?: unknown; [key: string]: any };
}

function findElement(
  value: unknown,
  predicate: (element: TestElement) => boolean,
): TestElement | null {
  if (!react.isValidElement(value)) return null;
  const element = value as unknown as TestElement;
  if (predicate(element)) return element;
  if (typeof element.type === "function") {
    return findElement((element.type as (props: unknown) => unknown)(element.props), predicate);
  }
  for (const child of react.Children.toArray(element.props.children as ReactNode)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function findButton(value: unknown): TestElement | null {
  return findElement(value, (element) => element.type === "button");
}

function renderPane() {
  hookCursor = 0;
  return ProjectBucketPane();
}

function renderRunPane() {
  hookCursor = 0;
  return RunPane();
}

function renderMediaPane() {
  hookCursor = 0;
  return Media();
}

async function flushRequests() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function requiredElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement {
  const element = findElement(value, predicate);
  if (!element) throw new Error("Expected Run pane element");
  return element;
}

function changeRunField(tree: TestElement, id: string, value: string) {
  requiredElement(tree, (element) => element.props.id === id).props.onChange({ target: { value } });
}

function changeProjectField(tree: TestElement, id: string, value: string) {
  requiredElement(tree, (element) => element.props.id === id).props.onChange({ target: { value } });
}

function changeExecutionId(tree: TestElement, value: string) {
  requiredElement(tree, (element) => element.props.id === "execution-id").props.onChange({
    target: { value },
  });
}

function submitExecutionOutputs(tree: TestElement): Promise<void> {
  const form = requiredElement(tree, (element) => element.type === "form" &&
    react.Children.toArray(element.props.children as ReactNode).some((child) =>
      react.isValidElement(child) && (child as unknown as TestElement).props.id === "execution-id",
    ));
  return form.props.onSubmit({ preventDefault() {} });
}

function submitProjectTree(tree: TestElement): Promise<void> {
  return requiredElement(tree, (element) => element.type === "form").props.onSubmit({
    preventDefault() {},
  });
}

function submitRunPlan(tree: TestElement): Promise<void> {
  return requiredElement(tree, (element) => element.type === "form").props.onSubmit({
    preventDefault() {},
  });
}

function loadRunSelection(tree: TestElement): Promise<void> {
  return requiredElement(
    tree,
    (element) => element.type === "button" && element.props.children === "Load declaration",
  ).props.onClick();
}

function clickRunCommit(tree: TestElement): Promise<void> {
  return requiredElement(
    tree,
    (element) => element.type === "button" && element.props.type === "button",
  ).props.onClick();
}

describe("project bucket navigation", () => {
  test("renders bucket and prefix inputs alongside the existing outputs pane", () => {
    resetHooks();
    const markup = renderToStaticMarkup(createElement(Media));

    expect(markup).toContain('id="project-bucket"');
    expect(markup).toContain('id="project-prefix"');
    expect(markup).toContain(">List level</button>");
    expect(markup).toContain("Enter a project bucket to browse its media.");
    expect(markup).toContain("Workflow output review");
  });

  test("shows returned raw keys, sizes, and clickable child prefixes", () => {
    const markup = renderProjectTree();

    expect(markup).toContain("runs/child//raw file #1.mov");
    expect(markup).toContain(">0</td>");
    expect(markup).toContain("runs/child/");
    expect(markup).toContain('aria-label="Open prefix runs/child/"');
    expect(markup).toContain('type="button"');
  });

  test("offers verified review links for current-level objects", () => {
    const markup = renderProjectTree();

    expect(markup).toContain("runs/child//raw file #1.mov");
    expect(markup).toContain(">0</td>");
    expect(reviewHrefs(markup)).toContain(
      "/media/review?bucket=project-output&key=runs%2Fchild%2F%2Fraw%20file%20%231.mov",
    );
    expect(markup).toContain(">Review</a>");
  });

  test("passes the returned prefix to one-level navigation without rewriting it", () => {
    let openedPrefix = "";
    const tree = ProjectTreeResults({
      tree: projectTree,
      onOpenPrefix: (prefix) => { openedPrefix = prefix; },
    });
    const button = findButton(tree);

    expect(button).not.toBeNull();
    button?.props.onClick?.();
    expect(openedPrefix).toBe("runs/child/");
  });

  test("renders loading, request error, and empty-level states", () => {
    expect(renderProjectContent({ loading: true })).toContain("Loading project bucket");
    expect(renderProjectContent({ error: "listing failed" })).toContain(
      "Request error: listing failed",
    );

    const empty = renderProjectTree({ prefixes: [], objects: [] });
    expect(empty).toContain("No child prefixes at this level.");
    expect(empty).toContain("No objects at this level.");
  });

  test("project switcher selects a project bucket", async () => {
    resetHooks();
    storage.setItem(PROJECT_STORAGE_KEY, "project-alpha");
    const requests: Array<{ bucket: string; prefix: string }> = [];
    let resolveAlpha!: (level: MediaTreeLevel) => void;
    let resolveBeta!: (level: MediaTreeLevel) => void;
    recursiveTreeHandler = async (bucket) => [
      { bucket, key: "old-prefix/nested.mov", is_dir: false, size: 1 },
    ];
    treeHandler = (bucket, prefix) => {
      requests.push({ bucket, prefix });
      if (bucket === "project-alpha") {
        return new Promise((resolve) => { resolveAlpha = resolve; });
      }
      return new Promise((resolve) => { resolveBeta = resolve; });
    };

    let pane = renderPane();
    expect(listMediaTreeMock).toHaveBeenCalledWith("project-alpha", "");
    expect(renderToStaticMarkup(pane)).toContain('value="project-alpha"');
    changeProjectField(pane, "project-prefix", "old-prefix/");
    pane = renderPane();
    const loadDescendants = findElement(pane, (element) =>
      element.type === "button" && element.props.children === "Load descendants");
    await loadDescendants!.props.onClick();
    pane = renderPane();
    expect(renderToStaticMarkup(pane)).toContain("old-prefix/nested.mov");

    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "project-beta" } },
    ));
    pane = renderPane();
    expect(listMediaTreeMock).toHaveBeenLastCalledWith("project-beta", "");
    expect(renderToStaticMarkup(pane)).toContain('value="project-beta"');
    expect(renderToStaticMarkup(pane)).toContain('value=""');
    expect(renderToStaticMarkup(pane)).not.toContain("old-prefix/nested.mov");
    expect(renderToStaticMarkup(pane)).not.toContain("alpha/raw.mov");

    resolveAlpha({ prefixes: ["alpha/"], objects: [{ key: "alpha/raw.mov", size: 1 }] });
    await flushRequests();
    pane = renderPane();
    expect(renderToStaticMarkup(pane)).not.toContain("alpha/raw.mov");

    resolveBeta({ prefixes: ["beta/"], objects: [{ key: "beta/raw.mov", size: 2 }] });
    await flushRequests();
    pane = renderPane();
    const markup = renderToStaticMarkup(pane);
    expect(markup).toContain("beta/raw.mov");
    expect(markup).not.toContain("alpha/raw.mov");
    expect(requests).toEqual([
      { bucket: "project-alpha", prefix: "" },
      { bucket: "project-beta", prefix: "" },
    ]);

    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "   " } },
    ));
    pane = renderPane();
    const clearedMarkup = renderToStaticMarkup(pane);
    expect(clearedMarkup).not.toContain("beta/raw.mov");
    expect(clearedMarkup).toContain("Enter a project bucket");
    expect(requests).toEqual([
      { bucket: "project-alpha", prefix: "" },
      { bucket: "project-beta", prefix: "" },
    ]);
  });

  test("submits and opens exactly one raw prefix level per request", async () => {
    resetHooks();
    let pane = renderPane();
    await flushRequests();
    const requests: Array<{ bucket: string; prefix: string }> = [];
    let resolveFirst!: (level: MediaTreeLevel) => void;
    treeHandler = (bucket, prefix) => {
      requests.push({ bucket, prefix });
      if (requests.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ prefixes: [], objects: [{ key: "runs/child/raw.mov", size: 7 }] });
    };

    pane = renderPane();
    const bucketInput = findElement(pane, (element) => element.props.id === "project-bucket");
    expect(bucketInput).not.toBeNull();
    bucketInput!.props.onChange({ target: { value: "project-output" } });
    pane = renderPane();
    const form = findElement(pane, (element) => element.type === "form");
    expect(form).not.toBeNull();
    const submission = form!.props.onSubmit({ preventDefault: () => {} });

    expect(renderToStaticMarkup(renderPane())).toContain("Loading project bucket");
    resolveFirst({ prefixes: ["runs/child/"], objects: [] });
    await submission;
    pane = renderPane();
    expect(requests).toEqual([{ bucket: "project-output", prefix: "" }]);

    const child = findElement(
      pane,
      (element) => element.type === "button" && element.props.children === "runs/child/",
    );
    expect(child).not.toBeNull();
    await child!.props.onClick();
    pane = renderPane();

    expect(requests).toEqual([
      { bucket: "project-output", prefix: "" },
      { bucket: "project-output", prefix: "runs/child/" },
    ]);
    expect(findElement(pane, (element) => element.props.id === "project-prefix")?.props.value)
      .toBe("runs/child/");
    expect(renderToStaticMarkup(pane)).toContain("runs/child/raw.mov");
    expect(renderToStaticMarkup(pane)).toContain(">7</td>");
  });

  test("loads every descendant and offers review links", async () => {
    resetHooks();
    let pane = renderPane();
    await flushRequests();
    const requests: Array<{ bucket: string; prefix: string }> = [];
    recursiveTreeHandler = async (bucket, prefix) => {
      requests.push({ bucket, prefix });
      return [
        { bucket, key: "runs/child/", is_dir: true },
        { bucket, key: "runs/child/nested/raw file #1.mov", is_dir: false, size: 7 },
      ];
    };

    pane = renderPane();
    expect(listMediaTreeRecursiveMock).not.toHaveBeenCalled();
    const bucketInput = findElement(pane, (element) => element.props.id === "project-bucket");
    bucketInput!.props.onChange({ target: { value: "project-output" } });
    pane = renderPane();
    const prefixInput = findElement(pane, (element) => element.props.id === "project-prefix");
    prefixInput!.props.onChange({ target: { value: "runs/" } });
    pane = renderPane();
    const action = findElement(
      pane,
      (element) => element.type === "button" && element.props.children === "Load descendants",
    );
    expect(action).not.toBeNull();
    await action!.props.onClick();
    pane = renderPane();

    const markup = renderToStaticMarkup(pane);
    expect(requests).toEqual([{ bucket: "project-output", prefix: "runs/" }]);
    expect(markup).toContain("runs/child/nested/raw file #1.mov");
    expect(markup).toContain("runs/child/");
    expect(markup).toContain("Directory");
    expect(reviewHrefs(markup)).toEqual([
      "/media/review?bucket=project-output&key=runs%2Fchild%2Fnested%2Fraw%20file%20%231.mov",
    ]);
    expect(listMediaTreeMock).toHaveBeenCalledTimes(1);
  });

  test("clears stale project tree results when bucket or prefix changes", async () => {
    resetHooks();
    treeHandler = async () => projectTree;
    let tree = renderPane();
    changeProjectField(tree, "project-bucket", "project-output");
    tree = renderPane();
    changeProjectField(tree, "project-prefix", "runs/");
    tree = renderPane();
    await submitProjectTree(tree);
    tree = renderPane();
    expect(renderToStaticMarkup(tree)).toContain("runs/child//raw file #1.mov");

    changeProjectField(tree, "project-bucket", "edited-bucket");
    tree = renderPane();
    let markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("runs/child//raw file #1.mov");
    expect(markup).not.toContain("runs/child/");
    expect(markup).toContain('value="edited-bucket"');

    treeHandler = async () => ({ ...projectTree, bucket: "edited-bucket" });
    await submitProjectTree(tree);
    tree = renderPane();
    changeProjectField(tree, "project-prefix", "edited-prefix/");
    tree = renderPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("runs/child//raw file #1.mov");
    expect(markup).not.toContain("runs/child/");
    expect(markup).toContain('value="edited-prefix/"');

    let resolveOld!: (level: MediaTreeLevel) => void;
    treeHandler = () => new Promise((resolve) => { resolveOld = resolve; });
    const oldRequest = submitProjectTree(tree);
    tree = renderPane();
    changeProjectField(tree, "project-bucket", "current-bucket");
    tree = renderPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("Loading project bucket");
    resolveOld({
      prefixes: ["stale-prefix/"],
      objects: [{ key: "stale/raw.mov", size: 1 }],
    });
    await oldRequest;
    tree = renderPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("stale/raw.mov");
    expect(markup).not.toContain("stale-prefix/");
    expect(markup).not.toContain("Request error:");
    expect(markup).not.toContain("Loading project bucket");

    let rejectOld!: (error: Error) => void;
    treeHandler = () => new Promise((_, reject) => { rejectOld = reject; });
    const rejectedOldRequest = submitProjectTree(tree);
    tree = renderPane();
    changeProjectField(tree, "project-prefix", "current-prefix/");
    rejectOld(new Error("stale request failed"));
    await rejectedOldRequest;
    tree = renderPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("stale request failed");
    expect(markup).not.toContain("Loading project bucket");

    treeHandler = async () => ({
      bucket: "current-bucket",
      prefix: "current-prefix/",
      prefixes: ["current-prefix/child/"],
      objects: [{ key: "current-prefix/raw.mov", size: 2 }],
    });
    await submitProjectTree(tree);
    tree = renderPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("current-prefix/raw.mov");
    expect(markup).toContain("current-prefix/child/");
    expect(markup).not.toContain("stale/raw.mov");
    expect(listMediaTreeMock).toHaveBeenLastCalledWith("current-bucket", "current-prefix/");
  });
});

describe("execution output review", () => {
  beforeEach(() => {
    resetHooks();
    fetchExecutionOutputsMock.mockClear();
    fetchExecutionOutputsMock.mockImplementation(async (executionId: string) => {
      if (executionId === "execution-4") throw new Error("Workflow outputs request failed");
      return {
        execution_id: executionId,
        execution_status: "succeeded",
        outputs_source: "run_record",
        outputs: [{
          step: "encode",
          bucket: "project-output",
          key: "runs/old-output.mov",
        }],
      };
    });
  });

  test("clears stale outputs when the execution id changes", async () => {
    let tree = renderMediaPane();
    changeExecutionId(tree, "execution-1");
    tree = renderMediaPane();
    await submitExecutionOutputs(tree);
    tree = renderMediaPane();
    let markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/old-output.mov");
    expect(markup).toContain("execution-1");

    changeExecutionId(tree, "execution-2");
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("runs/old-output.mov");
    expect(markup).not.toContain("execution-1");
    expect(markup).toContain('value="execution-2"');

    changeExecutionId(tree, "execution-3");
    tree = renderMediaPane();
    await submitExecutionOutputs(tree);
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/old-output.mov");

    changeExecutionId(tree, "execution-4");
    tree = renderMediaPane();
    await submitExecutionOutputs(tree);
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("Workflow outputs request failed");

    changeExecutionId(tree, "execution-5");
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("Workflow outputs request failed");
    expect(markup).toContain('value="execution-5"');
  });

  test("ignores an older outputs response after the execution changes", async () => {
    const pending = new Map<string, {
      resolve: (manifest: ExecutionOutputsManifest) => void;
      reject: (error: Error) => void;
    }>();
    fetchExecutionOutputsMock.mockImplementation((executionId: string) =>
      new Promise<ExecutionOutputsManifest>((resolve, reject) => {
        pending.set(executionId, { resolve, reject });
      }));
    const manifest = (executionId: string): ExecutionOutputsManifest => ({
      execution_id: executionId,
      execution_status: "succeeded",
      outputs_source: "run_record",
      outputs: [{
        step: "encode",
        bucket: "project-output",
        key: `runs/${executionId}/output.mov`,
      }],
    });

    let tree = renderMediaPane();
    changeExecutionId(tree, "execution-a");
    tree = renderMediaPane();
    const firstRequest = submitExecutionOutputs(tree);
    tree = renderMediaPane();
    expect(renderToStaticMarkup(tree)).toContain("Loading workflow outputs");

    changeExecutionId(tree, "execution-b");
    tree = renderMediaPane();
    let markup = renderToStaticMarkup(tree);
    expect(markup).not.toContain("Loading workflow outputs");
    expect(markup).toContain("Enter an execution ID to review its outputs.");
    const secondRequest = submitExecutionOutputs(tree);
    tree = renderMediaPane();
    expect(renderToStaticMarkup(tree)).toContain("Loading workflow outputs");

    pending.get("execution-b")?.resolve(manifest("execution-b"));
    await secondRequest;
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/execution-b/output.mov");
    expect(markup).not.toContain("Loading workflow outputs");

    pending.get("execution-a")?.resolve(manifest("execution-a"));
    await firstRequest;
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/execution-b/output.mov");
    expect(markup).not.toContain("runs/execution-a/output.mov");
    expect(markup).toContain('value="execution-b"');

    changeExecutionId(tree, "execution-c");
    tree = renderMediaPane();
    const thirdRequest = submitExecutionOutputs(tree);
    tree = renderMediaPane();
    changeExecutionId(tree, "execution-d");
    tree = renderMediaPane();
    const fourthRequest = submitExecutionOutputs(tree);
    tree = renderMediaPane();
    pending.get("execution-d")?.resolve(manifest("execution-d"));
    await fourthRequest;
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/execution-d/output.mov");
    expect(markup).not.toContain("Loading workflow outputs");

    pending.get("execution-c")?.reject(new Error("stale outputs failed"));
    await thirdRequest;
    tree = renderMediaPane();
    markup = renderToStaticMarkup(tree);
    expect(markup).toContain("runs/execution-d/output.mov");
    expect(markup).not.toContain("stale outputs failed");
    expect(markup).not.toContain("Loading workflow outputs");
  });
});

describe("execution output review links", () => {
  test("outputs pane shows execution status", () => {
    const manifest: ExecutionOutputsManifest = {
      execution_id: "execution-1",
      execution_status: "succeeded",
      outputs_source: "run_record",
      outputs: [{ step: "encode", bucket: "project-output", key: "runs/source.mov" }],
    };
    const markup = renderToStaticMarkup(createElement(OutputsPane, { manifest }));

    expect(markup).toContain("<dt>Execution status</dt><dd>succeeded</dd>");
    expect(markup).toContain("runs/source.mov");

    for (const executionStatus of [null, ""]) {
      const unavailable = renderToStaticMarkup(createElement(OutputsPane, {
        manifest: { ...manifest, execution_status: executionStatus },
      }));
      expect(unavailable).toContain("<dt>Execution status</dt><dd>Unavailable</dd>");
      expect(unavailable).not.toContain("<dd>succeeded</dd>");
    }
  });

  test("outputs pane exposes evidence keys for run review", () => {
    const evidenceKey = "runs/wf-1/detect/metrics.json";
    const output: ExecutionOutput = {
      step: "detect",
      bucket: "project-output",
      key: "runs/wf-1/detect/clip.mp4",
      size: 42,
    };
    const manifest: ExecutionOutputsManifest = {
      execution_id: "wf-1",
      execution_status: "succeeded",
      outputs_source: "run_record",
      outputs: [{ ...output, evidence_keys: [evidenceKey] }],
    };
    const withEvidence = renderToStaticMarkup(createElement(OutputsPane, { manifest }));

    expect(withEvidence).toContain("<th>Evidence</th>");
    expect(withEvidence).toContain(`<td>${evidenceKey}</td>`);

    const withoutEvidence = renderToStaticMarkup(createElement(OutputsPane, {
      manifest: { ...manifest, outputs: [output] },
    }));
    expect(withoutEvidence).toContain("runs/wf-1/detect/clip.mp4");
    expect(withoutEvidence).toContain("<td></td>");
    expect(withoutEvidence).not.toContain(evidenceKey);
  });

  test("server-renders an encoded output link when playback candidates are absent or empty", () => {
    for (const playbackCandidates of [undefined, []]) {
      const markup = renderOutput({
        bucket: "project output/?",
        key: "runs/wf 1/source #1.mov",
        playback_candidates: playbackCandidates,
      });

      expect(reviewHrefs(markup)).toEqual([
        "/media/review?bucket=project%20output%2F%3F&key=runs%2Fwf%201%2Fsource%20%231.mov",
      ]);
      expect(markup).toContain(">Review output</a>");
    }
  });

  test("displays output provenance", () => {
    const markup = renderOutput({ provenance: { codec: "h264" } });
    expect(markup).toContain("codec");
    expect(markup).toContain("h264");
    expect(markup).toContain("Review output");

    const withoutProvenance = renderOutput({ provenance: null });
    expect(withoutProvenance).not.toContain("codec");
    expect(withoutProvenance).not.toContain("h264");
    expect(withoutProvenance).toContain("Review output");
  });

  test("keeps candidate review links alongside the output review link", () => {
    const markup = renderOutput({
      playback_candidates: [{ bucket: "project-output", key: "runs/clip.mp4" }],
    });

    expect(reviewHrefs(markup)).toEqual([
      "/media/review?bucket=project-output&key=runs%2Fsource.mov",
      "/media/review?bucket=project-output&key=runs%2Fclip.mp4",
    ]);
    expect(markup).toContain(">Review output</a>");
    expect(markup).toContain(">Review</a>");
  });

  test("does not fabricate a review link for an incomplete output location", () => {
    for (const location of [{ bucket: "", key: "runs/source.mov" }, { bucket: "project-output", key: "" }]) {
      const markup = renderOutput(location);
      expect(reviewHrefs(markup)).toEqual([]);
      expect(markup).not.toContain("Review output");
    }
  });
});

describe("workflow selection review", () => {
  test("shows the chunked run count in selection review", async () => {
    const refs = ["one", "two", "three", "four", "five"].map(
      (name) => `s3://project-media/${name}.mp4`,
    );
    const cases = [
      { selected: refs.slice(0, 4), runs: 2, finalChunkSize: 2 },
      { selected: refs, runs: 3, finalChunkSize: 1 },
      { selected: [], runs: 0, finalChunkSize: 0 },
    ];
    fetchWorkflowSelectionMock.mockImplementation(async () => ({
      param: "videos",
      mode: "chunked",
      chunk_items: 2,
    }));

    for (const { selected, runs, finalChunkSize } of cases) {
      resetHooks();
      let tree = renderRunPane();
      changeRunField(tree, "workflow-name", "media-review");
      changeRunField(tree, "workflow-selected-refs", selected.join("\n"));
      tree = renderRunPane();
      await loadRunSelection(tree);

      const markup = renderToStaticMarkup(renderRunPane());
      expect(markup).toContain(`Chunked runs: ${runs}`);
      expect(markup).toContain(`Final chunk size: ${finalChunkSize}`);
    }
  });

  test("rejects an incomplete chunked declaration before planning", async () => {
    for (const chunkItems of [undefined, 0, -1, 1.5, "2", true]) {
      resetHooks();
      planWorkflowMock.mockClear();
      fetchWorkflowSelectionMock.mockImplementation(async () => ({
        param: "videos",
        mode: "chunked",
        chunk_items: chunkItems,
      }));
      let tree = renderRunPane();
      changeRunField(tree, "workflow-name", "media-review");
      changeRunField(tree, "workflow-selected-refs", "s3://project-media/one.mp4");
      tree = renderRunPane();
      await loadRunSelection(tree);
      tree = renderRunPane();

      const markup = renderToStaticMarkup(tree);
      expect(markup).toContain("Selection error:");
      expect(markup).toContain("selection.chunk_items must be a positive integer");
      expect(markup).not.toContain("Chunked runs:");
      expect(requiredElement(
        tree,
        (element) => element.type === "button" && element.props.children === "Plan",
      ).props.disabled).toBe(true);

      await submitRunPlan(tree);
      expect(planWorkflowMock).not.toHaveBeenCalled();
    }
  });
});

describe("durable workflow input batches", () => {
  beforeEach(() => {
    resetHooks();
    planWorkflowMock.mockClear();
    commitWorkflowMock.mockClear();
    planWorkflowMock.mockImplementation(async () => ({ plan_id: "plan-1" }));
    commitWorkflowMock.mockImplementation(async () => ({}));
  });

  test("submits a durable input batch through planning and commit", async () => {
    const expectedInput = {
      parameters: {
        threads: 4,
        videos: { input_batch: "batch-123" },
      },
      version: "1.2.3",
    };
    planWorkflowMock.mockImplementation(async () => ({ plan_id: "plan-1", ...expectedInput }));
    fetchWorkflowSelectionMock.mockImplementation(async () => ({
      param: "videos",
      form: "refs",
      selection_digest: "sha256:declared",
    }));
    let tree = renderRunPane();
    changeRunField(tree, "workflow-name", "seismic-review");
    changeRunField(tree, "workflow-version", "1.2.3");
    changeRunField(tree, "workflow-parameters", '{"threads":4}');
    changeRunField(tree, "workflow-input-batch", "  batch-123  ");
    tree = renderRunPane();
    await loadRunSelection(tree);
    tree = renderRunPane();
    await submitRunPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledWith("seismic-review", expectedInput);
    tree = renderRunPane();
    await clickRunCommit(tree);
    expect(commitWorkflowMock).toHaveBeenCalledWith("seismic-review", {
      plan_id: "plan-1",
      ...expectedInput,
    });
  });

  test("rejects selected refs together with a durable input batch locally", async () => {
    fetchWorkflowSelectionMock.mockImplementation(async () => ({ param: "videos", form: "refs" }));
    let tree = renderRunPane();
    changeRunField(tree, "workflow-name", "seismic-review");
    changeRunField(tree, "workflow-selected-refs", "s3://project-media/camera/intro.mp4");
    changeRunField(tree, "workflow-input-batch", "batch-123");
    tree = renderRunPane();
    await loadRunSelection(tree);
    tree = renderRunPane();
    await submitRunPlan(tree);

    expect(renderToStaticMarkup(renderRunPane())).toContain(
      "Use only one of selected refs and input batch.",
    );
    expect(planWorkflowMock).not.toHaveBeenCalled();
    expect(commitWorkflowMock).not.toHaveBeenCalled();
  });
});

describe("workflow commit results", () => {
  beforeEach(() => {
    resetHooks();
    planWorkflowMock.mockClear();
    commitWorkflowMock.mockClear();
    planWorkflowMock.mockImplementation(async () => ({ plan_id: "plan-1" }));
    commitWorkflowMock.mockImplementation(async () => ({}));
  });

  test("ignores a commit result after the workflow name changes", async () => {
    let resolveCommit!: (result: WorkflowCommitResult) => void;
    commitWorkflowMock.mockImplementation(() => new Promise<WorkflowCommitResult>((resolve) => {
      resolveCommit = resolve;
    }));
    let tree = renderRunPane();
    changeRunField(tree, "workflow-name", "seismic-review");
    tree = renderRunPane();
    await submitRunPlan(tree);
    tree = renderRunPane();
    const pendingCommit = clickRunCommit(tree);
    changeRunField(tree, "workflow-name", "edited-workflow");
    resolveCommit({ execution_id: "stale-execution", status: "stale" });
    await pendingCommit;

    const markup = renderToStaticMarkup(renderRunPane());
    expect(markup).not.toContain("stale-execution");
    expect(markup).not.toContain("workflow-commit-result");
    expect(markup).toContain('value="edited-workflow"');
  });

  test("shows a commit result when the workflow identity is unchanged", async () => {
    commitWorkflowMock.mockImplementation(async () => ({
      execution_id: "execution-1",
      status: "queued",
    }));
    let tree = renderRunPane();
    changeRunField(tree, "workflow-name", "seismic-review");
    changeRunField(tree, "workflow-version", "1.2.3");
    changeRunField(tree, "workflow-parameters", '{"threads":4}');
    tree = renderRunPane();
    await submitRunPlan(tree);
    tree = renderRunPane();
    await clickRunCommit(tree);

    const markup = renderToStaticMarkup(renderRunPane());
    expect(markup).toContain("execution-1");
    expect(markup).toContain("queued");
    expect(commitWorkflowMock).toHaveBeenCalledWith("seismic-review", { plan_id: "plan-1" });
  });
});
