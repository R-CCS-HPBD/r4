// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  mediaReviewDownloadUrl,
  type MediaReviewHistoryEntry,
} from "../companion/mediaReviewHistory";
import { plainRouterLinks } from "../test-support/routerLinks";
import { plainShell } from "../test-support/plainShell";

interface TestElement {
  type: unknown;
  props: Record<string, any>;
  key?: unknown;
}

const Fragment = Symbol("Fragment");
const voidElements = new Set(["input", "img", "br", "hr", "meta", "link"]);

function jsx(type: unknown, props: Record<string, any>, key?: unknown): TestElement {
  return { type, props: props ?? {}, key };
}

function isElement(value: unknown): value is TestElement {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderAttribute(name: string, value: unknown): string {
  if (name === "children" || name === "key" || typeof value === "function" || value === false || value == null) {
    return "";
  }
  const attribute = name === "className" ? "class" : name;
  return ` ${attribute}="${escapeHtml(value === true ? "" : value)}"`;
}

function renderChildren(value: unknown): string {
  if (Array.isArray(value)) return value.map(renderChildren).join("");
  if (value == null || typeof value === "boolean") return "";
  if (isElement(value)) return renderElement(value);
  return escapeHtml(value);
}

function renderElement(element: TestElement): string {
  if (element.type === Fragment) return renderChildren(element.props.children);
  if (typeof element.type === "function") {
    return renderChildren(element.type(element.props));
  }
  const attributes = Object.entries(element.props)
    .map(([name, value]) => renderAttribute(name, value))
    .join("");
  const tag = String(element.type);
  if (voidElements.has(tag)) return `<${tag}${attributes}/>`;
  return `<${tag}${attributes}>${renderChildren(element.props.children)}</${tag}>`;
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

const listMediaReviewHistoryMock = mock(async (_bucket: string): Promise<MediaReviewHistoryEntry[]> => []);
mock.module("../companion/mediaReviewHistory", () => ({
  listMediaReviewHistory: listMediaReviewHistoryMock,
  mediaReviewDownloadUrl,
}));
mock.module("react", () => ({ useState, useRef }));
mock.module("react-router-dom", () => plainRouterLinks(jsx));
mock.module("../components/Shell", () => plainShell(jsx));
mock.module("react/jsx-runtime", () => ({ jsx, jsxs: jsx, Fragment }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: jsx, Fragment }));

const { Media, MediaReviewHistoryPane, ProjectBucketPane } = await import("./Media");

function resetHooks() {
  hookState = [];
  hookCursor = 0;
}

function renderHistory(executionId: string | null = null): TestElement {
  hookCursor = 0;
  return MediaReviewHistoryPane({ bucket: "project-output", executionId });
}

function findElement(
  value: unknown,
  predicate: (element: TestElement) => boolean,
): TestElement | null {
  if (!isElement(value)) return null;
  if (predicate(value)) return value;
  if (typeof value.type === "function") {
    return findElement(value.type(value.props), predicate);
  }
  const children = value.props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  return findElement(children, predicate);
}

function requiredElement(
  value: unknown,
  predicate: (element: TestElement) => boolean,
): TestElement {
  const element = findElement(value, predicate);
  if (!element) throw new Error("Expected review history element");
  return element;
}

async function submitHistory(tree: TestElement): Promise<void> {
  const form = requiredElement(tree, (element) => element.props["aria-label"] === "Load review history");
  await form.props.onSubmit({ preventDefault() {} });
}

beforeEach(() => {
  resetHooks();
  listMediaReviewHistoryMock.mockClear();
  listMediaReviewHistoryMock.mockImplementation(async () => []);
});

describe("media review history panel", () => {
  test("keeps the read-only history in the existing project-bucket panel", () => {
    const markup = renderElement(jsx(Media, {}));

    expect(markup).toContain(">Review history</h3>");
    expect(markup).toContain("Read-only saved reviews under");
    expect(markup).toContain(">Load review history</button>");
    expect(listMediaReviewHistoryMock).not.toHaveBeenCalled();
  });

  test("shows an explicit empty history for the selected bucket", async () => {
    let tree = renderHistory();
    await submitHistory(tree);
    tree = renderHistory();

    expect(listMediaReviewHistoryMock).toHaveBeenCalledWith("project-output");
    expect(renderElement(tree)).toContain("No saved reviews in this bucket.");
  });

  test("passes the selected execution id and keeps no-run history unfiltered", async () => {
    let tree = renderHistory("execution-1");
    await submitHistory(tree);
    tree = renderHistory("execution-1");

    expect(listMediaReviewHistoryMock).toHaveBeenCalledWith(
      "project-output",
      { executionId: "execution-1" },
    );

    listMediaReviewHistoryMock.mockClear();
    resetHooks();
    tree = renderHistory();
    await submitHistory(tree);

    expect(listMediaReviewHistoryMock).toHaveBeenCalledWith("project-output");
  });

  test("threads the selected execution through the project bucket history pane", () => {
    resetHooks();
    const noRunTree = Media();
    const noRunBucket = requiredElement(noRunTree, (element) => element.type === ProjectBucketPane);
    expect(noRunBucket.props.executionId).toBeNull();

    hookState[1] = { execution_id: "execution-1" };
    hookCursor = 0;
    const mediaTree = Media();
    const projectBucket = requiredElement(mediaTree, (element) => element.type === ProjectBucketPane);
    expect(projectBucket.props.executionId).toBe("execution-1");

    resetHooks();
    const tree = ProjectBucketPane({ executionId: "execution-1" });
    const history = requiredElement(tree, (element) => element.type === MediaReviewHistoryPane);
    expect(history.props.executionId).toBe("execution-1");
    expect(history.key).toBe(`${history.props.bucket}:execution-1`);

    resetHooks();
    const nextTree = ProjectBucketPane({ executionId: "execution-2" });
    const nextHistory = requiredElement(nextTree, (element) => element.type === MediaReviewHistoryPane);
    expect(nextHistory.key).not.toBe(history.key);
  });

  test("shows saved time, execution, reviewer, note, played key and record download", async () => {
    const key = "reviews/execution-1/web/2026-01-02T03:04:05.678Z.jsonl";
    listMediaReviewHistoryMock.mockResolvedValue([{
      key,
      record: {
        schema_version: 1,
        note: "Check the second frame.",
        execution_id: "execution-1",
        source: { bucket: "project-output", key: "runs/source.mp4" },
        bucket: "project-derivatives",
        key: "runs/played.mp4",
        etag: "played-etag",
        size: 42,
        sha256: "played-sha256",
        manifest_sha256: "manifest-sha256",
        media_source: "umrs_stream",
        content_hash_checked: "server_attested",
        server_attested: true,
        verification_status: "reviewed_server_attested",
        reviewer: "web",
        reviewed_at: "2026-01-02T03:04:05.678Z",
      },
    }]);

    let tree = renderHistory();
    await submitHistory(tree);
    tree = renderHistory();
    const markup = renderElement(tree);
    for (const text of [
      "Saved time", "Run", "Reviewer", "Note", "Played media",
      "2026-01-02T03:04:05.678Z", "execution-1", "web", "Check the second frame.",
      "runs/played.mp4", "project-derivatives", "reviewed_server_attested", "played-sha256",
    ]) expect(markup).toContain(text);
    const link = requiredElement(tree, (element) => element.type === "a");
    expect(link.props.href).toBe(
      "/gw/files/download/reviews/execution-1/web/2026-01-02T03%3A04%3A05.678Z.jsonl?bucket=project-output",
    );
    expect(link.props.href.startsWith("/gw/files/download/")).toBe(true);
    expect(link.props.download).toBe(true);
  });

  test("renders malformed records as row errors with their original key", async () => {
    const key = "reviews/execution-1/web/broken.jsonl";
    listMediaReviewHistoryMock.mockResolvedValue([{ key, error: "Malformed media review: invalid JSON" }]);

    let tree = renderHistory();
    await submitHistory(tree);
    tree = renderHistory();
    const markup = renderElement(tree);

    expect(markup).toContain(key);
    expect(markup).toContain("Review record error: Malformed media review: invalid JSON");
    expect(markup).toContain("Download record");
    expect(markup).not.toContain(">Unavailable</td>");
  });

  test("does not issue a request for a blank bucket", async () => {
    hookCursor = 0;
    let tree = MediaReviewHistoryPane({ bucket: "   " });
    await submitHistory(tree);
    hookCursor = 0;
    tree = MediaReviewHistoryPane({ bucket: "   " });

    expect(listMediaReviewHistoryMock).not.toHaveBeenCalled();
    expect(renderElement(tree)).toContain("Enter a project bucket to load review history.");
  });
});
