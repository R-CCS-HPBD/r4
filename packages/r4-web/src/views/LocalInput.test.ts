// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { collectLocalFiles, type LocalFileInventoryEntry } from "../companion/localFiles";
import type {
  LocalFilesWorkerRequest,
  LocalFilesWorkerResponse,
} from "../companion/localFiles.worker";
import * as mediaTree from "../companion/mediaTree";
import type { DurableUploadOptions } from "../companion/mediaTree";
import {
  PROJECT_SELECTION_CHANGE_EVENT,
  type ProjectSelectionChangeDetail,
} from "../companion/project";

const uploadDurableFileProtocol = mediaTree.uploadDurableFile;

type GatewayHandler = (path: string, init?: RequestInit) => Promise<Response>;
type SubmitHandler = (event: { preventDefault: () => void }) => Promise<void>;
type DurableUploadHandler = (
  bucket: string,
  file: File,
  entry: LocalFileInventoryEntry,
  options?: DurableUploadOptions,
) => Promise<Record<string, unknown>>;
interface TestElement {
  type: unknown;
  props: Record<string, unknown>;
}

const Fragment = Symbol("Fragment");
let hookState: unknown[] = [];
let hookCursor = 0;
const effectCleanups: Array<() => void> = [];

function element(type: unknown, props: Record<string, unknown> = {}): TestElement {
  return { type, props };
}

function jsx(type: unknown, props: Record<string, unknown>): TestElement {
  return element(type, props ?? {});
}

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

function useEffect(effect: () => void | (() => void), _deps: unknown[]) {
  const index = hookCursor++;
  if (hookState[index] === undefined) {
    hookState[index] = effect;
    const cleanup = effect();
    if (typeof cleanup === "function") effectCleanups.push(cleanup);
  }
}

mock.module("react", () => ({ useEffect, useRef, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));

let handler: GatewayHandler = async () => {
  throw new Error("gateway handler was not configured");
};
const gatewayFetchMock = mock((path: string, init?: RequestInit) => handler(path, init));
mock.module("../companion/gateway", () => ({ gatewayFetch: gatewayFetchMock }));
let durableUploadHandler: DurableUploadHandler = async () => {
  throw new Error("durable upload handler was not configured");
};
const uploadDurableFileMock = mock((
  bucket: string,
  file: File,
  entry: LocalFileInventoryEntry,
  options?: DurableUploadOptions,
) => durableUploadHandler(bucket, file, entry, options));
mock.module("../companion/mediaTree", () => ({
  ...mediaTree,
  uploadDurableFile: uploadDurableFileMock,
}));

type TestWorkerMessage = { data: LocalFilesWorkerResponse };
type TestWorkerError = { message: string };

/** Keep the worker boundary in the test without requiring a browser runtime. */
class TestWorker {
  static instances: TestWorker[] = [];
  static defer = false;

  onmessage: ((event: TestWorkerMessage) => void) | null = null;
  onerror: ((event: TestWorkerError) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  request: LocalFilesWorkerRequest | null = null;

  constructor(readonly url: URL, readonly options?: WorkerOptions) {
    TestWorker.instances.push(this);
  }

  postMessage(request: LocalFilesWorkerRequest): void {
    this.request = request;
    if (!TestWorker.defer && !this.terminated) void this.run(request);
  }

  terminate(): void {
    this.terminated = true;
  }

  private async run(request: LocalFilesWorkerRequest): Promise<void> {
    try {
      const files = request.files.map(({ file, path }) => {
        if (file.webkitRelativePath !== path) {
          Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
        }
        return file;
      });
      const inventory = await collectLocalFiles(files, request.selections);
      if (!this.terminated) this.onmessage?.({ data: { inventory } });
    } catch (error) {
      if (this.terminated) return;
      const message = error instanceof Error ? error.message : String(error);
      this.onmessage?.({ data: { error: message } });
    }
  }
}

const originalWorker = globalThis.Worker;
globalThis.Worker = TestWorker as unknown as typeof Worker;
afterAll(() => {
  globalThis.Worker = originalWorker;
});
afterEach(() => {
  for (const cleanup of effectCleanups.splice(0)) cleanup();
});

const {
  LocalInputPanel,
  LocalInputTable,
  lookupLocalFiles,
  rowsWithoutResults,
} = await import("./LocalInput");

function isElement(value: unknown): value is TestElement {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

function resolve(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolve);
  if (!isElement(value)) return value;
  if (typeof value.type === "function") return resolve(value.type(value.props));
  if (value.type === Fragment) return resolve(value.props.children);
  return { ...value, props: { ...value.props, children: resolve(value.props.children) } };
}

function textContent(value: unknown): string {
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (isElement(value)) return textContent(value.props.children);
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return String(value);
}

function render(value: unknown): unknown {
  hookState = [];
  hookCursor = 0;
  return resolve(value);
}

function rerender(value: unknown): unknown {
  hookCursor = 0;
  return resolve(value);
}

function findElement(
  value: unknown,
  predicate: (candidate: TestElement) => boolean,
): TestElement | null {
  if (!isElement(value)) return null;
  if (predicate(value)) return value;
  const children = value.props.children;
  if (!Array.isArray(children)) return findElement(children, predicate);
  for (const child of children) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

async function waitForRequest() {
  for (let attempt = 0; attempt < 20 && gatewayFetchMock.mock.calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(gatewayFetchMock).toHaveBeenCalled();
}

function selectedFile(selectionPath: string, contents: string): File {
  const name = selectionPath.split("/").pop() ?? selectionPath;
  const file = new File([contents], name);
  Object.defineProperty(file, "webkitRelativePath", { value: selectionPath });
  return file;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function inventoryPaths(inventory: LocalFileInventoryEntry[]): string[] {
  return inventory.map(({ path }) => path);
}

async function pushSingleFileWithStatus(status: string): Promise<string> {
  const files = [selectedFile("chosen/a.txt", "a")];
  durableUploadHandler = async () => ({
    manifest: {
      manifest_id: "upload/a.txt",
      status,
      received_parts: [1],
    },
  });
  handler = async () => jsonResponse({
    items: [{ rel_path: "a.txt", state: "absent" }],
  });

  let tree = render(element(LocalInputPanel));
  const directory = findElement(tree, (node) => node.props.type === "file");
  const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
  (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
  (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

  tree = rerender(element(LocalInputPanel));
  const lookupForm = findElement(tree, (node) => node.type === "form");
  await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

  tree = rerender(element(LocalInputPanel));
  const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
  await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

  tree = rerender(element(LocalInputPanel));
  return textContent(tree);
}

beforeEach(() => {
  gatewayFetchMock.mockClear();
  uploadDurableFileMock.mockClear();
  durableUploadHandler = async () => {
    throw new Error("durable upload handler was not configured");
  };
  TestWorker.instances = [];
  TestWorker.defer = false;
});

describe("This computer view", () => {
  test("loads durable upload status for a manifest id", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      return jsonResponse({
        manifest: {
          manifest_id: "upload/one",
          status: "uploading",
          received_parts: [1, 3],
        },
      });
    };
    let tree = render(element(LocalInputPanel));
    const input = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    expect(input).not.toBeNull();
    (input!.props.onChange as (event: unknown) => void)({
      target: { value: "upload/one" },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    expect(form).not.toBeNull();
    await (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(requests).toHaveLength(1);
    expect(requests[0]!.path).toBe("/gw/uploads/manifests/upload%2Fone");
    expect(requests[0]!.init?.method).toBe("GET");
    expect(requests[0]!.init?.body).toBeUndefined();
    const text = textContent(tree);
    expect(text).toContain("upload/one");
    expect(text).toContain("uploading");
    expect(text).toContain("1, 3");
  });

  test("shows a local error for an empty durable manifest id", async () => {
    let tree = render(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    expect(form).not.toBeNull();
    await (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("Enter an upload manifest id.");
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("shows durable status request failures without a request body", async () => {
    handler = async () => jsonResponse({ detail: "not found" }, 404);
    let tree = render(element(LocalInputPanel));
    const input = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    (input!.props.onChange as (event: unknown) => void)({
      target: { value: "missing" },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    await (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("Upload status failed: the gateway returned HTTP 404");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });

  test("ignores a stale durable status response after the manifest id changes", async () => {
    let resolveStatus!: (response: Response) => void;
    const pendingStatus = new Promise<Response>((resolve) => {
      resolveStatus = resolve;
    });
    handler = async () => pendingStatus;

    let tree = render(element(LocalInputPanel));
    const input = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    (input!.props.onChange as (event: unknown) => void)({
      target: { value: "upload/old" },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    const submission = (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await waitForRequest();

    tree = rerender(element(LocalInputPanel));
    const changedInput = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    (changedInput!.props.onChange as (event: unknown) => void)({
      target: { value: "upload/new" },
    });
    resolveStatus(jsonResponse({
      manifest: {
        manifest_id: "upload/old",
        status: "uploading",
        received_parts: [1],
      },
    }));
    await submission;

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).not.toContain("upload/old");
    expect(textContent(tree)).not.toContain("uploading");

    handler = async () => jsonResponse({
      manifest: {
        manifest_id: "upload/new",
        status: "verified",
        received_parts: [1, 2],
      },
    });
    tree = rerender(element(LocalInputPanel));
    const currentForm = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    await (currentForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("upload/new");
    expect(textContent(tree)).toContain("verified");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
    expect(gatewayFetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
    expect(gatewayFetchMock.mock.calls[1]?.[1]?.body).toBeUndefined();
  });

  test("renders the directory picker and does not request lookup automatically", () => {
    const tree = render(element(LocalInputPanel));
    const text = textContent(tree);
    const serialized = JSON.stringify(tree);

    // The title is the page's (MediaLocalInput.test.tsx); this is the content.
    expect(text).toContain("Choose a folder on this computer.");
    expect(serialized).toContain('"type":"file"');
    expect(serialized).toContain("webkitdirectory");
    expect(text).toContain("Bucket");
    expect(text).toContain("Root label");
    expect(text).toContain("Look up upload status");
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("clears project-bound state and aborts pending work when the project changes", async () => {
    const files = [selectedFile("chosen/a.txt", "a")];
    let resolveLookup!: (response: Response) => void;
    let resolveDurable!: (response: Response) => void;
    let resolvePush!: (response: Record<string, unknown>) => void;
    let lookupSignal: AbortSignal | null | undefined;
    let pushSignal: AbortSignal | undefined;
    let reportPushProgress: DurableUploadOptions["onProgress"];
    const lookupResponse = new Promise<Response>((resolve) => { resolveLookup = resolve; });
    const durableResponse = new Promise<Response>((resolve) => { resolveDurable = resolve; });
    const pushResponse = new Promise<Record<string, unknown>>((resolve) => { resolvePush = resolve; });
    handler = async (path, init) => {
      if (path === "/gw/uploads/lookup") {
        lookupSignal = init?.signal;
        return lookupResponse;
      }
      return durableResponse;
    };
    durableUploadHandler = async (_bucket, _file, _entry, options) => {
      pushSignal = options?.signal;
      reportPushProgress = options?.onProgress;
      options?.onManifest?.({ manifest_id: "upload/old", status: "uploading" });
      return pushResponse;
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    const uploadId = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    (uploadId!.props.onChange as (event: unknown) => void)({ target: { value: "upload/old" } });

    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    const pendingLookup = (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await waitForRequest();
    const durableForm = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    const pendingDurable = (durableForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);

    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "project-new" } },
    ));
    tree = rerender(element(LocalInputPanel));
    expect(lookupSignal?.aborted).toBe(true);
    expect(textContent(tree)).toContain("0 file(s) selected");
    expect(textContent(tree)).not.toContain("a.txt");
    expect(textContent(tree)).not.toContain("upload/old");
    expect(findElement(tree, (node) => node.props.placeholder === "upload manifest id")?.props.value).toBe("");

    resolveLookup(jsonResponse({ items: [{ rel_path: "a.txt", state: "present_verified" }] }));
    resolveDurable(jsonResponse({
      manifest: { manifest_id: "upload/old", status: "verified", received_parts: [1] },
    }));
    await Promise.all([pendingLookup, pendingDurable]);
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).not.toContain("present_verified");
    expect(textContent(tree)).not.toContain("verified");
    expect(textContent(tree)).not.toContain("upload/old");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);

    TestWorker.defer = true;
    const nextDirectory = findElement(tree, (node) => node.props.type === "file");
    (nextDirectory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const nextBucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (nextBucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    tree = rerender(element(LocalInputPanel));
    const workerForm = findElement(tree, (node) => node.type === "form");
    const pendingWorker = (workerForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    const worker = TestWorker.instances[0]!;
    const staleMessage = worker.onmessage;
    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "project-third" } },
    ));
    expect(worker.terminated).toBe(true);
    staleMessage?.({ data: { inventory: [{ path: "a.txt", size: 1, sha256: "stale" }] } });
    await pendingWorker;
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("0 file(s) selected");
    expect(textContent(tree)).not.toContain("a.txt");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);

    TestWorker.defer = false;
    const pushDirectory = findElement(tree, (node) => node.props.type === "file");
    (pushDirectory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const pushBucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (pushBucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    tree = rerender(element(LocalInputPanel));
    const pushLookupForm = findElement(tree, (node) => node.type === "form");
    handler = async () => jsonResponse({ items: [{ rel_path: "a.txt", state: "absent" }] });
    await (pushLookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const pendingPush = (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);
    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "project-fourth" } },
    ));
    expect(pushSignal?.aborted).toBe(true);
    reportPushProgress?.(1, 1);
    resolvePush({ manifest: { manifest_id: "upload/old", status: "verified", received_parts: [1] } });
    await pendingPush;
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("0 file(s) selected");
    expect(textContent(tree)).not.toContain("a.txt");
    expect(textContent(tree)).not.toContain("upload/old");
    expect(textContent(tree)).not.toContain("verified");
    expect(textContent(tree)).not.toContain("Uploaded:");
    expect(gatewayFetchMock).toHaveBeenCalledTimes(3);
  });

  test("subscribes once to project changes and removes its listener on cleanup", () => {
    const originalAdd = globalThis.addEventListener;
    const originalRemove = globalThis.removeEventListener;
    const listeners = new Set<EventListenerOrEventListenerObject>();
    globalThis.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === PROJECT_SELECTION_CHANGE_EVENT) listeners.add(listener);
      originalAdd.call(globalThis, type, listener);
    }) as typeof globalThis.addEventListener;
    globalThis.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === PROJECT_SELECTION_CHANGE_EVENT) listeners.delete(listener);
      originalRemove.call(globalThis, type, listener);
    }) as typeof globalThis.removeEventListener;

    try {
      render(element(LocalInputPanel));
      rerender(element(LocalInputPanel));
      rerender(element(LocalInputPanel));
      expect(listeners.size).toBe(1);

      for (const cleanup of effectCleanups.splice(0)) cleanup();
      expect(listeners.size).toBe(0);
    } finally {
      for (const cleanup of effectCleanups.splice(0)) cleanup();
      for (const listener of listeners) {
        originalRemove.call(globalThis, PROJECT_SELECTION_CHANGE_EVENT, listener);
      }
      globalThis.addEventListener = originalAdd;
      globalThis.removeEventListener = originalRemove;
    }
  });

  test("uploads selected files through the browser", async () => {
    const files = [
      selectedFile("chosen/a.txt", "a"),
      selectedFile("chosen/b.txt", "bb"),
    ];
    const uploads: Array<{
      bucket: string;
      file: File;
      entry: LocalFileInventoryEntry;
      options?: DurableUploadOptions;
    }> = [];
    const lookups: Array<{ path: string; init?: RequestInit }> = [];
    durableUploadHandler = async (bucket, file, entry, options) => {
      uploads.push({ bucket, file, entry, options });
      return {
        manifest_id: "upload/a.txt",
        status: "verified",
        received_parts: [1],
      };
    };
    handler = async (path, init) => {
      lookups.push({ path, init });
      return jsonResponse({
        items: [{
          rel_path: "a.txt",
          state: lookups.length === 1 ? "absent" : "present_verified",
        }],
      });
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    const root = findElement(tree, (node) => node.props.value === "root");
    const batch = findElement(tree, (node) => node.props.placeholder === "all batches");
    const selections = findElement(tree, (node) => node.type === "textarea");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    (root!.props.onChange as (event: unknown) => void)({ target: { value: "inputs" } });
    (batch!.props.onChange as (event: unknown) => void)({ target: { value: "batch-1" } });
    (selections!.props.onChange as (event: unknown) => void)({ target: { value: "a.txt" } });

    tree = rerender(element(LocalInputPanel));
    expect(uploadDurableFileMock).not.toHaveBeenCalled();
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(uploadDurableFileMock).not.toHaveBeenCalled();
    expect(JSON.parse(String(lookups[0]!.init?.body)).items).toHaveLength(1);
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    expect(pushForm).not.toBeNull();
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.bucket).toBe("bucket");
    expect(uploads[0]!.file).toBe(files[0]);
    expect(uploads[0]!.entry.path).toBe("a.txt");
    expect(uploads[0]!.entry.size).toBe(1);
    expect(uploads[0]!.entry.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(uploads[0]!.options?.rootLabel).toBe("inputs");
    expect(uploads[0]!.options?.batchId).toBe("batch-1");
    expect(lookups).toHaveLength(2);
    expect(lookups[1]!.path).toBe("/gw/uploads/lookup");
    const text = textContent(tree);
    expect(text).toContain("present_verified");
    expect(text).toContain("upload/a.txt");
    expect(text).toContain("verified");
    expect(text).toContain("1");
    const manifestInput = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    expect(manifestInput?.props.value).toBe("upload/a.txt");
  });

  test("skips server-verified files without creating another upload", async () => {
    const files = [
      selectedFile("chosen/a.txt", "a"),
      selectedFile("chosen/b.txt", "bb"),
    ];
    const uploadedPaths: string[] = [];
    const requests: string[] = [];
    durableUploadHandler = async (_bucket, _file, entry) => {
      uploadedPaths.push(entry.path);
      return {
        manifest_id: `upload/${entry.path}`,
        status: "verified",
        received_parts: [1],
      };
    };
    handler = async (path) => {
      requests.push(path);
      return jsonResponse({
        items: [
          { rel_path: "a.txt", state: "present_verified" },
          {
            rel_path: "b.txt",
            state: requests.length === 1 ? "absent" : "present_verified",
          },
        ],
      });
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(TestWorker.instances).toHaveLength(1);

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(uploadedPaths).toEqual(["b.txt"]);
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);
    expect(TestWorker.instances).toHaveLength(1);
    expect(requests).toEqual(["/gw/uploads/lookup", "/gw/uploads/lookup"]);
    const verifiedRow = findElement(tree, (node) => (
      node.type === "tr" && textContent(node).includes("a.txt")
    ));
    const pendingRow = findElement(tree, (node) => (
      node.type === "tr" && textContent(node).includes("b.txt")
    ));
    const verifiedCells = verifiedRow!.props.children as TestElement[];
    expect(textContent(verifiedCells[2])).toContain("present_verified");
    expect(textContent(verifiedCells[3])).toContain("present_verified");
    expect(textContent(pendingRow)).toContain("upload/b.txt");
  });

  test("shows per-file byte progress during a durable push", async () => {
    const files = [selectedFile("chosen/a.txt", "abcd"), selectedFile("chosen/b.txt", "xyz")];
    let resolveFirst!: (response: Record<string, unknown>) => void;
    let reportFirstProgress: DurableUploadOptions["onProgress"];
    const firstUpload = new Promise<Record<string, unknown>>((resolve) => { resolveFirst = resolve; });
    durableUploadHandler = async (_bucket, _file, entry, options) => {
      options?.onManifest?.({ manifest_id: `upload/${entry.path}`, status: "uploading" });
      if (entry.path === "a.txt") {
        reportFirstProgress = options?.onProgress;
        options?.onProgress?.(1, 4);
        return firstUpload;
      }
      options?.onProgress?.(2, 3);
      throw new Error("second file failed");
    };
    handler = async () => jsonResponse({
      items: [
        { rel_path: "a.txt", state: "absent" },
        { rel_path: "b.txt", state: "in_progress" },
      ],
    });

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const pendingPush = (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 0));

    tree = rerender(element(LocalInputPanel));
    const firstRow = findElement(tree, (node) => node.type === "tr" && textContent(node).includes("a.txt"));
    const secondRow = findElement(tree, (node) => node.type === "tr" && textContent(node).includes("b.txt"));
    expect(textContent(firstRow)).toContain("Uploaded: 1 / 4 bytes");
    expect(textContent(secondRow)).not.toContain("Uploaded:");

    reportFirstProgress?.(4, 4);
    resolveFirst({ manifest: { manifest_id: "upload/a.txt", status: "verified", received_parts: [1] } });
    await pendingPush;
    tree = rerender(element(LocalInputPanel));
    const completedRow = findElement(tree, (node) => node.type === "tr" && textContent(node).includes("a.txt"));
    const failedRow = findElement(tree, (node) => node.type === "tr" && textContent(node).includes("b.txt"));
    expect(textContent(completedRow)).toContain("Uploaded: 4 / 4 bytes");
    expect(textContent(completedRow)).toContain("verified");
    expect(textContent(failedRow)).toContain("Uploaded: 2 / 3 bytes");
    expect(textContent(failedRow)).toContain("failed");
    expect(textContent(failedRow)).toContain("second file failed");
  });

  test("continues a browser batch after one file fails", async () => {
    const files = [
      selectedFile("chosen/a.txt", "a"),
      selectedFile("chosen/b.txt", "bb"),
      selectedFile("chosen/c.txt", "ccc"),
    ];
    const uploadedPaths: string[] = [];
    durableUploadHandler = async (_bucket, _file, entry) => {
      uploadedPaths.push(entry.path);
      if (entry.path === "a.txt") throw new Error("first upload failed");
      return { manifest_id: `upload/${entry.path}`, status: "verified", received_parts: [1] };
    };
    handler = async (_path, init) => {
      const items = JSON.parse(String(init?.body)).items as Array<{ rel_path: string }>;
      return jsonResponse({
        items: items.map((item) => ({ rel_path: item.rel_path, state: "absent" })),
      });
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const text = textContent(tree);
    expect(uploadedPaths).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(3);
    expect(text).toContain("a.txt: first upload failed");
    expect(text).toContain("b.txt");
    expect(text).toContain("c.txt");
    expect((text.match(/verified/g) ?? []).length).toBe(2);
  });

  test("does not start later files when a browser batch is aborted", async () => {
    const files = [
      selectedFile("chosen/a.txt", "a"),
      selectedFile("chosen/b.txt", "bb"),
      selectedFile("chosen/c.txt", "ccc"),
    ];
    const uploadedPaths: string[] = [];
    let rejectFirst!: (error: unknown) => void;
    durableUploadHandler = async (_bucket, _file, entry) => {
      uploadedPaths.push(entry.path);
      if (entry.path === "a.txt") {
        return new Promise<Record<string, unknown>>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return { manifest_id: `upload/${entry.path}`, status: "verified", received_parts: [1] };
    };
    handler = async (_path, init) => {
      const items = JSON.parse(String(init?.body)).items as Array<{ rel_path: string }>;
      return jsonResponse({
        items: items.map((item) => ({ rel_path: item.rel_path, state: "absent" })),
      });
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const submission = (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    for (let attempt = 0; attempt < 20 && uploadedPaths.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(uploadedPaths).toEqual(["a.txt"]);

    globalThis.dispatchEvent(new CustomEvent<ProjectSelectionChangeDetail>(
      PROJECT_SELECTION_CHANGE_EVENT,
      { detail: { projectId: "project-after-abort" } },
    ));
    rejectFirst(new Error("aborted upload"));
    await submission;

    expect(uploadedPaths).toEqual(["a.txt"]);
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);
  });

  test("pushes only checked files", async () => {
    const files = [
      selectedFile("chosen/keep.txt", "keep"),
      selectedFile("chosen/nested/also-keep.txt", "also keep"),
      selectedFile("chosen/nested/skip.txt", "must not be read"),
    ];
    Object.defineProperty(files[2], "arrayBuffer", {
      value: async () => { throw new Error("unchecked file was hashed"); },
    });
    Object.defineProperty(files[2], "slice", {
      value: () => { throw new Error("unchecked file was sliced for hashing"); },
    });
    const lookupPaths: string[][] = [];
    const uploadedPaths: string[] = [];
    durableUploadHandler = async (_bucket, _file, entry) => {
      uploadedPaths.push(entry.path);
      return { manifest_id: `upload/${entry.path}`, status: "verified", received_parts: [1] };
    };
    handler = async (_path, init) => {
      const items = JSON.parse(String(init?.body)).items as Array<{ rel_path: string }>;
      lookupPaths.push(items.map((item) => item.rel_path));
      return jsonResponse({
        items: items.map((item) => ({ rel_path: item.rel_path, state: "absent" })),
      });
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const skip = findElement(tree, (node) => node.props["aria-label"] === "Select file nested/skip.txt");
    expect(skip?.props.type).toBe("checkbox");
    expect(findElement(tree, (node) => node.props["aria-label"] === "Select folder nested")).not.toBeNull();
    (skip!.props.onChange as (event: unknown) => void)({ target: { checked: false } });

    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(lookupPaths).toEqual([["keep.txt", "nested/also-keep.txt"]]);
    expect(TestWorker.instances.at(-1)?.request?.selections)
      .toEqual(["keep.txt", "nested/also-keep.txt"]);

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(uploadedPaths).toEqual(["keep.txt", "nested/also-keep.txt"]);
    expect(lookupPaths).toEqual([
      ["keep.txt", "nested/also-keep.txt"],
      ["keep.txt", "nested/also-keep.txt"],
    ]);
  });

  test("folder toggles update descendants and a new selection resets checks", () => {
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({
      target: { files: [
        selectedFile("chosen/nested/a.txt", "a"),
        selectedFile("chosen/nested/deeper/b.txt", "b"),
        selectedFile("chosen/other.txt", "other"),
      ] },
    });

    tree = rerender(element(LocalInputPanel));
    const folder = findElement(tree, (node) => node.props["aria-label"] === "Select folder nested");
    expect(folder?.props.checked).toBe(true);
    (folder!.props.onChange as (event: unknown) => void)({ target: { checked: false } });

    tree = rerender(element(LocalInputPanel));
    for (const path of ["nested/a.txt", "nested/deeper/b.txt"]) {
      const file = findElement(tree, (node) => node.props["aria-label"] === `Select file ${path}`);
      expect(file?.props.checked).toBe(false);
    }
    const other = findElement(tree, (node) => node.props["aria-label"] === "Select file other.txt");
    expect(other?.props.checked).toBe(true);

    const uncheckedFolder = findElement(tree, (node) => node.props["aria-label"] === "Select folder nested");
    (uncheckedFolder!.props.onChange as (event: unknown) => void)({ target: { checked: true } });
    tree = rerender(element(LocalInputPanel));
    for (const path of ["nested/a.txt", "nested/deeper/b.txt"]) {
      const file = findElement(tree, (node) => node.props["aria-label"] === `Select file ${path}`);
      expect(file?.props.checked).toBe(true);
    }

    const nextDirectory = findElement(tree, (node) => node.props.type === "file");
    (nextDirectory!.props.onChange as (event: unknown) => void)({
      target: { files: [selectedFile("chosen/fresh.txt", "fresh")] },
    });
    tree = rerender(element(LocalInputPanel));
    expect(findElement(tree, (node) => node.props["aria-label"] === "Select file nested/a.txt")).toBeNull();
    const fresh = findElement(tree, (node) => node.props["aria-label"] === "Select file fresh.txt");
    expect(fresh?.props.checked).toBe(true);
  });

  test("does not label an incomplete browser push as verified", async () => {
    const text = await pushSingleFileWithStatus("uploading");

    expect(text).toContain("Push incomplete");
    expect(text).toContain("uploading");
    expect(text).not.toContain("Push complete");
  });

  test("keeps the success message for a completed browser push", async () => {
    const text = await pushSingleFileWithStatus("completed");

    expect(text).toContain("Upload status lookup complete.");
    expect(text).not.toContain("Push incomplete");
  });

  test("shows verifying as an in-progress result after a browser push", async () => {
    const text = await pushSingleFileWithStatus("verifying");

    expect(text).toContain("Upload status lookup complete.");
    expect(text).toContain("verifying");
    expect(text).toContain("Verification in progress");
    expect(text).not.toContain("Push incomplete");
  });

  test("retains lookup results when a browser push fails", async () => {
    const files = [selectedFile("chosen/a.txt", "a")];
    durableUploadHandler = async () => {
      throw new Error("part upload failed");
    };
    handler = async () => jsonResponse({
      items: [{ rel_path: "a.txt", state: "absent" }],
    });

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({
      target: { files },
    });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({
      target: { value: "bucket" },
    });
    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("absent");

    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    const text = textContent(tree);
    expect(text).toContain("part upload failed");
    expect(text).toContain("a.txt");
    expect(text).toContain("absent");
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  test("resumes an interrupted browser push from its durable manifest", async () => {
    const files = [selectedFile("chosen/a.txt", "abcdefghij")];
    const requests: Array<{ path: string; method: string }> = [];
    const uploadOptions: Array<DurableUploadOptions | undefined> = [];
    let pushAttempt = 0;
    durableUploadHandler = async (bucket, file, entry, options) => {
      uploadOptions.push(options);
      pushAttempt += 1;
      return uploadDurableFileProtocol(bucket, file, entry, { ...options, partSize: 4 });
    };
    const responses = new Map<string, () => Response>([
      ["POST /gw/uploads/lookup", () => jsonResponse({
        items: [{
          rel_path: "a.txt",
          state: pushAttempt > 1 ? "present_verified" : "absent",
        }],
      })],
      ["POST /gw/uploads/manifests", () => jsonResponse({
        status: "uploading",
        manifest: {
          manifest_id: "upload/resume",
          bucket: "bucket",
          key: "intake/local/root/a.txt",
          size: 10,
          sha256_declared: "72399361da6a7754fec986dca5b7cbaf1c810a28ded4abaf56b2106d06cb78b0",
          part_size: 4,
        },
      })],
      ["GET /gw/uploads/manifests/upload%2Fresume", () => jsonResponse({
        received_parts: pushAttempt === 1 ? [] : [1],
      })],
      ["PUT /gw/uploads/manifests/upload%2Fresume/parts/1", () => jsonResponse({ status: "received" })],
      ["PUT /gw/uploads/manifests/upload%2Fresume/parts/2", () => (
        pushAttempt === 1
          ? new Response("interrupted", { status: 503 })
          : jsonResponse({ status: "received" })
      )],
      ["PUT /gw/uploads/manifests/upload%2Fresume/parts/3", () => jsonResponse({ status: "received" })],
      ["POST /gw/uploads/manifests/upload%2Fresume/complete", () => jsonResponse({
        status: "verified",
        manifest_id: "upload/resume",
        received_parts: [1, 2, 3],
      })],
    ]);
    handler = async (path, init) => {
      const method = init?.method ?? "GET";
      requests.push({ path, method });
      const response = responses.get(`${method} ${path}`);
      if (!response) throw new Error(`unexpected gateway request: ${method} ${path}`);
      return response();
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    let pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("upload part request failed: HTTP 503");
    expect(uploadOptions).toHaveLength(1);

    pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));

    expect(uploadOptions).toHaveLength(2);
    expect(uploadOptions[1]?.resumeManifest?.manifest_id).toBe("upload/resume");
    const uploadRequests = requests.filter(({ path }) => path !== "/gw/uploads/lookup");
    expect(uploadRequests).toEqual([
      { method: "POST", path: "/gw/uploads/manifests" },
      { method: "GET", path: "/gw/uploads/manifests/upload%2Fresume" },
      { method: "PUT", path: "/gw/uploads/manifests/upload%2Fresume/parts/1" },
      { method: "PUT", path: "/gw/uploads/manifests/upload%2Fresume/parts/2" },
      { method: "GET", path: "/gw/uploads/manifests/upload%2Fresume" },
      { method: "PUT", path: "/gw/uploads/manifests/upload%2Fresume/parts/2" },
      { method: "PUT", path: "/gw/uploads/manifests/upload%2Fresume/parts/3" },
      { method: "POST", path: "/gw/uploads/manifests/upload%2Fresume/complete" },
    ]);
    expect(requests.filter(({ path, method }) => (
      path === "/gw/uploads/manifests" && method === "POST"
    ))).toHaveLength(1);
    expect(textContent(tree)).toContain("verified");
  });

  test("resumes a browser push after reading its durable upload status", async () => {
    const files = [selectedFile("chosen/a.txt", "a")];
    const manifest = {
      manifest_id: "upload/resume",
      status: "uploading",
      received_parts: [1],
    };
    const requests: Array<{ path: string; method: string }> = [];
    const uploadOptions: Array<DurableUploadOptions | undefined> = [];
    let pushAttempt = 0;
    let reportedManifestId = "";
    durableUploadHandler = async (_bucket, _file, _entry, options) => {
      uploadOptions.push(options);
      pushAttempt += 1;
      options?.onManifest?.(manifest);
      reportedManifestId = manifest.manifest_id;
      if (pushAttempt === 2) options?.onProgress?.(1, 1);
      if (pushAttempt === 1) throw new Error("interrupted push");
      return {
        manifest: { ...manifest, status: "completed" },
        status: "completed",
      };
    };
    handler = async (path, init) => {
      const method = init?.method ?? "GET";
      requests.push({ path, method });
      if (path === "/gw/uploads/lookup") {
        return jsonResponse({
          items: [{
            rel_path: "a.txt",
            state: pushAttempt > 1 ? "present_verified" : "absent",
          }],
        });
      }
      if (path === "/gw/uploads/manifests/upload%2Fresume" && method === "GET") {
        return jsonResponse({ manifest });
      }
      throw new Error(`unexpected gateway request: ${method} ${path}`);
    };

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });
    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("interrupted push");
    expect(reportedManifestId).toBe("upload/resume");
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);

    const manifestInput = findElement(tree, (node) => node.props.placeholder === "upload manifest id");
    (manifestInput!.props.onChange as (event: unknown) => void)({
      target: { value: reportedManifestId },
    });
    tree = rerender(element(LocalInputPanel));
    const statusForm = findElement(tree, (node) => node.props["aria-label"] === "Upload status");
    await (statusForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const statusSummary = findElement(tree, (node) => node.type === "dl");
    expect(textContent(statusSummary)).toContain("upload/resume");
    expect(textContent(statusSummary)).toContain("uploading");
    expect(textContent(statusSummary)).toContain("1");
    expect(requests).toContainEqual({
      path: "/gw/uploads/manifests/upload%2Fresume",
      method: "GET",
    });
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(1);

    const resumeForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    await (resumeForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(uploadDurableFileMock).toHaveBeenCalledTimes(2);
    expect(uploadOptions[0]?.resumeManifest).toBeUndefined();
    expect(uploadOptions[1]?.resumeManifest?.manifest_id).toBe("upload/resume");
    expect(requests.filter(({ path, method }) => (
      path === "/gw/uploads/manifests" && method === "POST"
    ))).toHaveLength(0);
    expect(textContent(tree)).toContain("verified");
    expect(textContent(tree)).toContain("Uploaded: 1 / 1 bytes");
  });

  test("cancels a stale push and allows a later push after the bucket changes", async () => {
    const files = [selectedFile("chosen/a.txt", "a"), selectedFile("chosen/b.txt", "bb")];
    const uploadedPaths: string[] = [];
    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: () => void;
    const firstUpload = new Promise<void>((resolve) => { resolveFirst = resolve; });
    durableUploadHandler = async (_bucket, _file, entry, options) => {
      uploadedPaths.push(entry.path);
      if (uploadedPaths.length === 1) {
        firstSignal = options?.signal;
        await firstUpload;
      }
      return { manifest_id: `upload/${entry.path}`, status: "verified", received_parts: [1] };
    };
    handler = async () => jsonResponse({ items: [] });

    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files } });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "old-bucket" } });
    tree = rerender(element(LocalInputPanel));
    const lookupForm = findElement(tree, (node) => node.type === "form");
    await (lookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    const pushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const pendingPush = (pushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(uploadedPaths).toEqual(["a.txt"]);
    tree = rerender(element(LocalInputPanel));
    const changedBucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (changedBucket!.props.onChange as (event: unknown) => void)({ target: { value: "new-bucket" } });
    expect(firstSignal?.aborted).toBe(true);
    resolveFirst();
    await pendingPush;

    tree = rerender(element(LocalInputPanel));
    expect(uploadedPaths).toEqual(["a.txt"]);
    expect(textContent(tree)).not.toContain("Pushing…");
    const nextLookupForm = findElement(tree, (node) => node.type === "form");
    await (nextLookupForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    tree = rerender(element(LocalInputPanel));
    const nextPushForm = findElement(tree, (node) => node.props["aria-label"] === "Push selected files");
    const nextPushButton = findElement(nextPushForm, (node) => node.type === "button");
    expect(nextPushButton?.props.disabled).toBe(false);
    await (nextPushForm!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(uploadedPaths).toEqual(["a.txt", "a.txt", "b.txt"]);
  });

  test("hashes root-relative files and renders every returned state plus missing results", async () => {
    const files = [
      selectedFile("chosen/nested/beta.txt", "bb"),
      selectedFile("chosen/alpha.txt", "a"),
      selectedFile("chosen/gamma.txt", "ggg"),
      selectedFile("chosen/delta.txt", "dddd"),
      selectedFile("chosen/epsilon.txt", "eeeee"),
    ];
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      return jsonResponse({
        items: [
          { rel_path: "alpha.txt", state: "absent" },
          { rel_path: "nested/beta.txt", state: "in_progress" },
          { rel_path: "gamma.txt", state: "present_verified" },
          { rel_path: "delta.txt", state: "present_changed" },
        ],
      });
    };
    let hashed: LocalFileInventoryEntry[] = [];

    const rows = await lookupLocalFiles(files, "project.inputs", "inputs", (inventory) => {
      hashed = inventory;
      return true;
    });

    expect(inventoryPaths(hashed)).toEqual([
      "alpha.txt",
      "delta.txt",
      "epsilon.txt",
      "gamma.txt",
      "nested/beta.txt",
    ]);
    expect(hashed.every(({ sha256 }) => /^[a-f0-9]{64}$/.test(sha256))).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.path).toBe("/gw/uploads/lookup");
    const body = JSON.parse(String(requests[0]!.init?.body));
    expect(body.bucket).toBe("project.inputs");
    expect(body.root_label).toBe("inputs");
    expect(body.batch_id).toBeNull();
    expect(body.items).toEqual(hashed.map(({ path, size, sha256 }) => ({
      rel_path: path,
      size,
      sha256,
    })));
    expect(rows!.map((row) => [row.path, row.size, row.result?.state ?? "No server result"])).toEqual([
      ["alpha.txt", 1, "absent"],
      ["delta.txt", 4, "present_changed"],
      ["epsilon.txt", 5, "No server result"],
      ["gamma.txt", 3, "present_verified"],
      ["nested/beta.txt", 2, "in_progress"],
    ]);

    const text = textContent(render(element(LocalInputTable, { rows: rows! })));
    expect(text).toContain("Root-relative path");
    expect(text).toContain("nested/beta.txt");
    for (const state of ["absent", "in_progress", "present_verified", "present_changed"]) {
      expect(text).toContain(state);
    }
    expect(text).toContain("No server result");
    expect(text).toContain("5 B");
  });

  test("scopes upload lookup to the requested durable batch", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    handler = async (path, init) => {
      requests.push({ path, init });
      return jsonResponse({
        items: [{ rel_path: "a.txt", state: "present_verified" }],
      });
    };
    const file = selectedFile("chosen/a.txt", "local-only-file-contents");
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files: [file] } });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({
      target: { value: "project.inputs" },
    });

    tree = rerender(element(LocalInputPanel));
    const batch = findElement(tree, (node) => node.props.placeholder === "all batches");
    expect(batch).not.toBeNull();
    (batch!.props.onChange as (event: unknown) => void)({
      target: { value: "  batch-2026-01  " },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.type === "form");
    expect(form).not.toBeNull();
    await (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.path).toBe("/gw/uploads/lookup");
    const body = JSON.parse(String(requests[0]!.init?.body));
    expect(body.bucket).toBe("project.inputs");
    expect(body.root_label).toBe("root");
    expect(body.batch_id).toBe("batch-2026-01");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].rel_path).toBe("a.txt");
    expect(body.items[0].size).toBe(file.size);
    expect(body.items[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(body)).not.toContain("local-only-file-contents");
  });

  test("surfaces hashing failures without calling the gateway", async () => {
    const file = selectedFile("chosen/unreadable.txt", "contents");
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => { throw new Error("read denied"); },
    });

    await expect(lookupLocalFiles([file], "bucket", "root", () => true)).rejects.toThrow(
      "Hashing failed: read denied",
    );
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("surfaces worker errors through the hashing-error path", async () => {
    TestWorker.defer = true;
    const pending = lookupLocalFiles(
      [selectedFile("chosen/a.txt", "a")],
      "bucket",
      "root",
      () => true,
    );
    TestWorker.instances[0]!.onerror?.({ message: "worker crashed" });

    await expect(pending).rejects.toThrow("Hashing failed: worker crashed");
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("accepts a worker inventory with an undefined error field", async () => {
    TestWorker.defer = true;
    handler = async () => jsonResponse({ items: [] });
    const pending = lookupLocalFiles(
      [selectedFile("chosen/a.txt", "a")],
      "bucket",
      "root",
      () => true,
    );
    const worker = TestWorker.instances[0]!;
    const inventory = [{ path: "a.txt", size: 1, sha256: "digest" }];
    worker.onmessage?.({ data: { inventory, error: undefined } });

    await expect(pending).resolves.toEqual([
      { path: "a.txt", size: 1, sha256: "digest", result: null },
    ]);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  test("surfaces gateway failures and retains rows without invented statuses", async () => {
    handler = async () => new Response("unavailable", { status: 503 });
    let displayed: ReturnType<typeof rowsWithoutResults> = [];

    await expect(lookupLocalFiles(
      [selectedFile("chosen/a.txt", "a")],
      "bucket",
      "root",
      (inventory) => {
        displayed = rowsWithoutResults(inventory);
        return true;
      },
    )).rejects.toThrow("Upload lookup failed: upload lookup request failed: HTTP 503");

    expect(displayed).toHaveLength(1);
    expect(displayed[0]!.result).toBeNull();
    const text = textContent(render(element(LocalInputTable, { rows: displayed })));
    expect(text).toContain("a.txt");
    expect(text).toContain("No server result");
    expect(text).not.toContain("present_verified");
  });

  test("does not send a superseded selection to the gateway", async () => {
    const rows = await lookupLocalFiles(
      [selectedFile("chosen/a.txt", "a")],
      "bucket",
      "root",
      () => false,
    );

    expect(rows).toBeNull();
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("terminates pending hashing when the selection changes", async () => {
    TestWorker.defer = true;
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    expect(directory).not.toBeNull();
    expect(bucket).not.toBeNull();
    (directory!.props.onChange as (event: unknown) => void)({
      target: { files: [selectedFile("chosen/a.txt", "a")] },
    });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.type === "form");
    const submission = (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    expect(TestWorker.instances).toHaveLength(1);
    const worker = TestWorker.instances[0]!;
    expect(worker.options?.type).toBe("module");
    expect(String(worker.url)).toContain("localFiles.worker.ts");
    const staleMessage = worker.onmessage;

    tree = rerender(element(LocalInputPanel));
    const changedDirectory = findElement(tree, (node) => node.props.type === "file");
    (changedDirectory!.props.onChange as (event: unknown) => void)({
      target: { files: [selectedFile("chosen/b.txt", "b")] },
    });
    expect(worker.terminated).toBe(true);
    staleMessage?.({ data: { inventory: [{ path: "a.txt", size: 1, sha256: "stale" }] } });
    await submission;

    tree = rerender(element(LocalInputPanel));
    expect(gatewayFetchMock).not.toHaveBeenCalled();
    expect(textContent(tree)).not.toContain("a.txt");
  });

  test("looks up only selected files without reading excluded bytes", async () => {
    const excluded = selectedFile("chosen/excluded.txt", "do not read");
    let excludedReads = 0;
    Object.defineProperty(excluded, "arrayBuffer", {
      value: async () => {
        excludedReads += 1;
        throw new Error("an excluded file was read");
      },
    });
    const files = [
      selectedFile("chosen/nested/beta.txt", "bb"),
      excluded,
      selectedFile("chosen/alpha.txt", "a"),
    ];
    let requestBody: { items?: Array<{ rel_path: string; size: number; sha256: string }> } = {};
    handler = async (_path, init) => {
      requestBody = JSON.parse(String(init?.body));
      return jsonResponse({
        items: [
          { rel_path: "alpha.txt", state: "absent" },
          { rel_path: "nested/beta.txt", state: "present_verified" },
        ],
      });
    };
    let hashed: LocalFileInventoryEntry[] = [];

    const rows = await lookupLocalFiles(
      files,
      "bucket",
      "root",
      (inventory) => {
        hashed = inventory;
        return true;
      },
      ["nested", "alpha.txt"],
    );

    expect(inventoryPaths(hashed)).toEqual(["alpha.txt", "nested/beta.txt"]);
    expect(rows?.map(({ path }) => path)).toEqual(["alpha.txt", "nested/beta.txt"]);
    expect(requestBody.items?.map(({ rel_path }) => rel_path)).toEqual([
      "alpha.txt",
      "nested/beta.txt",
    ]);
    expect(excludedReads).toBe(0);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  test("shows an explicit zero-file result without a gateway request when selections miss", async () => {
    const file = selectedFile("chosen/a.txt", "a");
    let reads = 0;
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        reads += 1;
        throw new Error("a non-matching file was read");
      },
    });
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({ target: { files: [file] } });

    tree = rerender(element(LocalInputPanel));
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const selections = findElement(
      tree,
      (node) => node.props.placeholder === "one path inside the folder per line",
    );
    expect(selections).not.toBeNull();
    (selections!.props.onChange as (event: unknown) => void)({
      target: { value: "missing.txt" },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.type === "form");
    await (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain(
      "No files match the supplied selections; no lookup request was sent.",
    );
    expect(reads).toBe(0);
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  test("ignores a pending form result after the bucket changes", async () => {
    let resolveResponse: (response: Response) => void = () => {
      throw new Error("response resolver was not configured");
    };
    handler = () => new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    expect(directory).not.toBeNull();
    expect(bucket).not.toBeNull();
    (directory!.props.onChange as (event: unknown) => void)({
      target: { files: [selectedFile("chosen/a.txt", "a")] },
    });
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "old-bucket" } });

    tree = rerender(element(LocalInputPanel));
    expect(textContent(tree)).toContain("1 file(s) selected");
    const currentBucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    expect(currentBucket?.props.value).toBe("old-bucket");
    const form = findElement(tree, (node) => node.type === "form");
    expect(form).not.toBeNull();
    const submission = (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await waitForRequest();

    tree = rerender(element(LocalInputPanel));
    const changedBucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (changedBucket!.props.onChange as (event: unknown) => void)({
      target: { value: "new-bucket" },
    });
    resolveResponse(jsonResponse({
      items: [{ rel_path: "a.txt", state: "present_verified" }],
    }));
    await submission;

    tree = rerender(element(LocalInputPanel));
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(textContent(tree)).not.toContain("present_verified");
  });

  test("ignores a pending form result after the batch ID changes", async () => {
    let resolveResponse!: (response: Response) => void;
    handler = async () => new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    let tree = render(element(LocalInputPanel));
    const directory = findElement(tree, (node) => node.props.type === "file");
    (directory!.props.onChange as (event: unknown) => void)({
      target: { files: [selectedFile("chosen/a.txt", "a")] },
    });
    const bucket = findElement(tree, (node) => node.props.placeholder === "project bucket");
    (bucket!.props.onChange as (event: unknown) => void)({ target: { value: "bucket" } });

    tree = rerender(element(LocalInputPanel));
    const batch = findElement(tree, (node) => node.props.placeholder === "all batches");
    (batch!.props.onChange as (event: unknown) => void)({
      target: { value: "old-batch" },
    });

    tree = rerender(element(LocalInputPanel));
    const form = findElement(tree, (node) => node.type === "form");
    const submission = (form!.props.onSubmit as SubmitHandler)({ preventDefault: () => {} });
    await waitForRequest();

    tree = rerender(element(LocalInputPanel));
    const changedBatch = findElement(tree, (node) => node.props.placeholder === "all batches");
    (changedBatch!.props.onChange as (event: unknown) => void)({
      target: { value: "new-batch" },
    });
    resolveResponse(jsonResponse({
      items: [{ rel_path: "a.txt", state: "present_verified" }],
    }));
    await submission;

    tree = rerender(element(LocalInputPanel));
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(textContent(tree)).not.toContain("present_verified");
  });
});
