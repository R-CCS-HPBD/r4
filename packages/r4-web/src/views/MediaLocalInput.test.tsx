// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { LocalFileInventoryEntry } from "../companion/localFiles";
import type {
  LocalFilesWorkerRequest,
  LocalFilesWorkerResponse,
} from "../companion/localFiles.worker";
import type { UploadLookupResult } from "../companion/mediaTree";
import { plainRouterLinks } from "../test-support/routerLinks";
import { plainShell } from "../test-support/plainShell";

declare const require: {
  (id: string): any;
  resolve(id: string): string;
};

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

function hasRealRuntime(): boolean {
  try {
    require.resolve("react");
    require.resolve("react-dom/server");
    return true;
  } catch (error) {
    if (isMissingReactModule(error)) return false;
    throw error;
  }
}

function loadReact(): ReactRuntime {
  if (hasRealRuntime()) {
    return { react: require("react"), server: require("react-dom/server") };
  }
  const cache = `${bun.env.HOME}/.bun/install/cache`;
  const react = require(`${cache}/react@19.1.0@@@1`);
  const server = require(`${cache}/react-dom@19.1.0@@@1/server.bun.js`);
  return { react, server };
}

const { react } = loadReact();

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

function isElement(value: unknown): value is TestElement {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

function findElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement | null {
  if (!isElement(value)) return null;
  if (predicate(value)) return value;
  if (typeof value.type === "function") {
    return findElement((value.type as (props: unknown) => unknown)(value.props), predicate);
  }
  for (const child of react.Children.toArray(value.props.children as ReactNode)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function requiredElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement {
  const element = findElement(value, predicate);
  if (!element) throw new Error("Expected media/local-input element");
  return element;
}

function findButton(value: unknown, label: string): TestElement | null {
  return findElement(value, (element) => element.type === "button" && element.props.children === label);
}

function findField(value: unknown, placeholder: string): TestElement {
  return requiredElement(value, (element) => element.props.placeholder === placeholder);
}

let hookState: unknown[] = [];
let hookCursor = 0;

function useState<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= initial;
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

function resetHooks() {
  hookState = [];
  hookCursor = 0;
}

function renderMedia() {
  hookCursor = 0;
  const tree = Media();
  // Searching the tree renders the shell and the panes on the slots after the
  // page's own. Drop what an earlier search left there: the panes would read
  // each other's values.
  hookState.length = hookCursor;
  return tree;
}

function renderLocalInput() {
  hookCursor = 0;
  return LocalInputPanel();
}

async function click(elementToClick: TestElement) {
  await (elementToClick.props.onClick as (event: unknown) => unknown)({ preventDefault: () => {} });
}

function change(elementToChange: TestElement, value: string) {
  (elementToChange.props.onChange as (event: unknown) => void)({ target: { value } });
}

async function submit(form: TestElement) {
  await (form.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault: () => {} });
}

function selectedFile(path: string, contents: string): File {
  const file = new File([contents], path.split("/").at(-1)!, { type: "text/plain" });
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
}

class TestWorker {
  onmessage: ((event: MessageEvent<LocalFilesWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  private terminated = false;

  constructor(_url: URL, _options?: WorkerOptions) {}

  postMessage(request: LocalFilesWorkerRequest) {
    workerRequests.push(request);
    void this.run(request);
  }

  terminate() {
    this.terminated = true;
  }

  private async run(request: LocalFilesWorkerRequest) {
    try {
      const files = request.files.map(({ file, path }) => {
        if (file.webkitRelativePath !== path) {
          Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
        }
        return file;
      });
      const inventory = await collectLocalFiles(files, request.selections);
      if (this.terminated) return;
      this.onmessage?.({ data: { inventory } } as MessageEvent<LocalFilesWorkerResponse>);
    } catch (error) {
      if (this.terminated) return;
      this.onmessage?.({
        data: { error: error instanceof Error ? error.message : String(error) },
      } as MessageEvent<LocalFilesWorkerResponse>);
    }
  }
}

const originalWorker = globalThis.Worker;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const browserWindow = {} as Window & {
  showDirectoryPicker?: (options?: { id?: string; mode?: "read" | "readwrite" }) =>
    Promise<TestDirectoryHandle>;
};
Object.defineProperty(globalThis, "window", { value: browserWindow, configurable: true, writable: true });
const originalPicker = Object.getOwnPropertyDescriptor(browserWindow, "showDirectoryPicker");
let pickerCalls = 0;
let pickerDirectory: TestDirectoryHandle | null = null;
let lookupCalls = 0;
let durableCalls = 0;
let durableFiles: File[] = [];
let workerRequests: LocalFilesWorkerRequest[] = [];
let lookupResults: UploadLookupResult[] = [];
let durableManifest: Record<string, unknown> = {
  manifest_id: "upload/picker",
  status: "complete",
  received_parts: [1],
};

interface TestFileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}

interface TestDirectoryHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterableIterator<TestFileHandle | TestDirectoryHandle>;
}

function fileHandle(path: string, contents: string): TestFileHandle {
  return {
    kind: "file",
    name: path.split("/").at(-1)!,
    getFile: async () => selectedFile(path, contents),
  };
}

function directoryHandle(name: string, children: Array<TestFileHandle | TestDirectoryHandle>): TestDirectoryHandle {
  return {
    kind: "directory",
    name,
    values: async function* () {
      yield* children;
    },
  };
}

function installPicker(directory: TestDirectoryHandle | null) {
  pickerDirectory = directory;
  Object.defineProperty(window, "showDirectoryPicker", {
    configurable: true,
    value: async (_options?: { id?: string; mode?: string }) => {
      pickerCalls += 1;
      if (!pickerDirectory) throw new Error("No picker directory configured");
      return pickerDirectory;
    },
  });
}

function restorePicker() {
  if (originalPicker) {
    Object.defineProperty(window, "showDirectoryPicker", originalPicker);
  } else {
    Reflect.deleteProperty(window, "showDirectoryPicker");
  }
}

mock.module("react", () => ({ ...react, useState, useRef }));
mock.module("../companion/mediaTree", () => ({
  listMediaTree: mock(async () => ({ prefixes: [], objects: [] })),
  listMediaTreeRecursive: mock(async () => []),
  lookupUploads: mock(async (_bucket: string, inventory: LocalFileInventoryEntry[]) => {
    lookupCalls += 1;
    return lookupResults.length > 0
      ? lookupResults
      : inventory.map((entry) => ({ rel_path: entry.path, state: "absent" }));
  }),
  uploadDurableFile: mock(async (_bucket: string, file: File) => {
    durableCalls += 1;
    durableFiles.push(file);
    return { manifest: durableManifest };
  }),
}));
mock.module("../companion/gateway", () => ({
  gatewayFetch: mock(async () => new Response(JSON.stringify({ items: [] }), { status: 200 })),
}));
mock.module("../companion/workflowRuns", () => ({
  planWorkflow: mock(async () => ({ plan_id: "plan", inputs: {} })),
  commitWorkflow: mock(async () => ({ execution_id: "execution" })),
}));
mock.module("../companion/workflowDefinition", () => ({
  fetchWorkflowSelection: mock(async () => null),
  fetchWorkflowPackage: mock(async () => ({
    selection: null, parameterSchema: null, description: "", version: "", versions: [],
  })),
}));
mock.module("../companion/workflowCatalog", () => ({ listWorkflows: mock(async () => []) }));
mock.module("react-router-dom", () => plainRouterLinks(react.createElement));
mock.module("../components/Shell", () => plainShell(react.createElement));

const { collectLocalFiles } = await import("../companion/localFiles");
const { LocalInput, LocalInputPanel } = await import("./LocalInput");
const { Media, ProjectBucketPane, RunPane } = await import("./Media");

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { value: browserWindow, configurable: true, writable: true });
  resetHooks();
  pickerCalls = 0;
  pickerDirectory = null;
  lookupCalls = 0;
  durableCalls = 0;
  durableFiles = [];
  workerRequests = [];
  lookupResults = [];
  durableManifest = { manifest_id: "upload/picker", status: "completed", received_parts: [1] };
  globalThis.Worker = TestWorker as unknown as typeof Worker;
  restorePicker();
});

afterEach(() => {
  globalThis.Worker = originalWorker;
  restorePicker();
  if (originalWindow) {
    Object.defineProperty(globalThis, "window", originalWindow);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

describe("media This computer intake", () => {
  test("keeps the run/project surface by default and opens the existing local workflow in a tab", async () => {
    let tree = renderMedia();
    expect(findButton(tree, "Run and project bucket")?.props["aria-selected"]).toBe(true);
    expect(findButton(tree, "This computer")?.props["aria-selected"]).toBe(false);
    const runPanel = requiredElement(tree, (node) => node.props.id === "media-run-panel");
    expect(runPanel.props.hidden).toBe(false);
    expect(react.Children.toArray(runPanel.props.children as ReactNode).some(
      (child) => isElement(child) && child.type === RunPane,
    )).toBe(true);
    expect(react.Children.toArray(runPanel.props.children as ReactNode).some(
      (child) => isElement(child) && child.type === ProjectBucketPane,
    )).toBe(true);
    expect(findElement(tree, (node) => node.props.id === "media-local-panel")?.props.hidden).toBe(true);

    await click(findButton(tree, "This computer")!);
    tree = renderMedia();
    expect(findButton(tree, "This computer")?.props["aria-selected"]).toBe(true);
    expect(findElement(tree, (node) => node.props.id === "media-run-panel")?.props.hidden).toBe(true);
    const localPanel = requiredElement(tree, (node) => node.props.id === "media-local-panel");
    expect(localPanel.props.hidden).toBe(false);
    expect(react.Children.toArray(localPanel.props.children as ReactNode).some(
      (child) => isElement(child) && child.type === LocalInputPanel,
    )).toBe(true);
  });

  test("the page of its own puts one title bar around the same content", () => {
    const page = LocalInput() as unknown as TestElement;
    expect(page.props.title).toBe("This computer");
    expect((page.props.children as TestElement).type).toBe(LocalInputPanel);
  });

  test("opens the external sources in their own tab", async () => {
    const panel = () => requiredElement(renderMedia(), (node) => node.props.id === "media-sources-panel");
    expect(panel().props.hidden).toBe(true);
    await click(findButton(renderMedia(), "Sources")!);
    expect(panel().props.hidden).toBe(false);
    expect(findElement(renderMedia(), (node) => node.props.id === "media-local-panel")?.props.hidden)
      .toBe(true);
  });

  test("uses showDirectoryPicker recursively and feeds the existing lookup and durable push", async () => {
    installPicker(directoryHandle("chosen", [
      fileHandle("chosen/readme.txt", "readme"),
      directoryHandle("nested", [
        fileHandle("chosen/nested/data.txt", "data"),
        directoryHandle("deeper", [fileHandle("chosen/nested/deeper/result.txt", "result")]),
      ]),
    ]));
    let tree = renderLocalInput();
    const picker = findButton(tree, "Choose folder with browser picker");
    expect(picker).not.toBeNull();
    await (picker!.props.onClick as (event: unknown) => Promise<void>)({ preventDefault: () => {} });
    expect(pickerCalls).toBe(1);

    tree = renderLocalInput();
    const fileInput = requiredElement(tree, (node) => node.props.type === "file");
    expect(fileInput.props.webkitdirectory).toBe("");

    // Nothing looked up yet: the push is disabled and says what to do first.
    const idleForm = requiredElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const idlePush = requiredElement(idleForm, (node) => node.type === "button");
    expect(idlePush.props.disabled).toBe(true);
    const reason = requiredElement(idleForm, (node) => node.props.id === idlePush.props["aria-describedby"]);
    expect(reason.props.children).toBe("Look up upload status first, then tick the files to push.");

    change(findField(tree, "project bucket"), "bucket");
    tree = renderLocalInput();
    const form = requiredElement(tree, (node) => node.type === "form");
    await submit(form);
    expect(lookupCalls).toBe(1);
    expect(workerRequests).toHaveLength(1);
    expect(workerRequests[0].files.map(({ path }) => path)).toEqual([
      "readme.txt",
      "nested/data.txt",
      "nested/deeper/result.txt",
    ]);
    expect(durableCalls).toBe(0);

    tree = renderLocalInput();
    const pushForm = requiredElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const push = requiredElement(pushForm, (node) => node.type === "button");
    expect(push.props.disabled).toBe(false);
    expect(push.props["aria-describedby"]).toBeUndefined();
    expect(findElement(pushForm, (node) => node.props.id === "local-push-reason")).toBeNull();
    await (pushForm.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault: () => {} });
    expect(durableCalls).toBe(3);
    expect(durableFiles.map((file) => file.name).sort()).toEqual([
      "data.txt",
      "readme.txt",
      "result.txt",
    ]);
    expect(durableFiles.map((file) => file.webkitRelativePath).sort()).toEqual([
      "nested/data.txt",
      "nested/deeper/result.txt",
      "readme.txt",
    ]);
  });

  test("retains the webkitdirectory fallback when showDirectoryPicker is unavailable", () => {
    restorePicker();
    const tree = renderLocalInput();
    expect(findButton(tree, "Choose folder with browser picker")).toBeNull();
    const input = requiredElement(tree, (node) => node.props.type === "file");
    expect(input.props.webkitdirectory).toBe("");
    expect(input.props.multiple).toBe(true);
    expect(pickerCalls).toBe(0);
  });
});
