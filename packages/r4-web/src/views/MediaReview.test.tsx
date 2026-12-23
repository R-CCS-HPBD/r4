// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, it, mock } from "bun:test";
import {
  saveMediaReviewDraft,
  type MediaReviewDraftStorage,
} from "../companion/mediaReviewDraft";
import type { PlayableVerification } from "../companion/mediaPlayable";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) =>
  new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
mock.module("../companion/gateway", () => ({ gatewayFetch: gatewayFetchMock }));

interface TestElement {
  type: unknown;
  props: Record<string, unknown>;
}

const Fragment = Symbol("Fragment");
const voidElements = new Set(["img"]);

function jsx(type: unknown, props: Record<string, unknown>, key?: unknown): TestElement {
  return { type, props: { ...(props ?? {}), ...(key === undefined ? {} : { key }) } };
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
  if (value === null || value === undefined || value === false) return "";
  if (value === true) return ` ${name}=""`;
  return ` ${name}="${escapeHtml(value)}"`;
}

const hookStates = new Map<string, unknown[]>();
let activeHooks: unknown[] | undefined;
let activeHookCursor = 0;

function useState<T>(initial: T | (() => T)) {
  const hooks = activeHooks ?? [];
  const index = activeHookCursor++;
  if (!(index in hooks)) {
    hooks[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  }
  const setState = (next: T | ((previous: T) => T)) => {
    hooks[index] = typeof next === "function"
      ? (next as (previous: T) => T)(hooks[index] as T)
      : next;
  };
  return [hooks[index] as T, setState] as const;
}

function renderChildren(value: unknown, path = "root"): string {
  if (Array.isArray(value)) {
    return value.map((child, index) => renderChildren(child, `${path}.${index}`)).join("");
  }
  if (isElement(value)) return renderElement(value, path);
  if (value === null || value === undefined || typeof value === "boolean") return "";
  return escapeHtml(value);
}

function renderElement(element: TestElement, path: string): string {
  if (typeof element.type === "function") {
    const identity = `${path}:${element.type.name}:${String(element.props.key ?? "")}`;
    const previousHooks = activeHooks;
    const previousCursor = activeHookCursor;
    activeHooks = hookStates.get(identity) ?? [];
    hookStates.set(identity, activeHooks);
    activeHookCursor = 0;
    const rendered = element.type(element.props);
    activeHooks = previousHooks;
    activeHookCursor = previousCursor;
    return renderChildren(rendered, `${identity}.children`);
  }
  if (element.type === Fragment) return renderChildren(element.props.children, `${path}.fragment`);
  const tag = String(element.type);
  const attributes = Object.entries(element.props)
    .filter(([name]) => name !== "children" && name !== "key" && name !== "style")
    .map(([name, value]) => renderAttribute(name, value))
    .join("");
  const children = renderChildren(element.props.children, `${path}.${tag}`);
  return voidElements.has(tag)
    ? `<${tag}${attributes}/>`
    : `<${tag}${attributes}>${children}</${tag}>`;
}

// Keep these server-rendered tests runnable in the dependency-free Bun harness.
mock.module("react", () => ({ useEffect: () => {}, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));
let searchParams = new URLSearchParams();
mock.module("react-router-dom", () => ({ useSearchParams: () => [searchParams, () => {}] }));
mock.module("react-dom/server", () => ({ renderToStaticMarkup: renderChildren }));

const { renderToStaticMarkup } = await import("react-dom/server") as unknown as {
  renderToStaticMarkup: (value: unknown) => string;
};
const {
  MediaReview,
  MediaReviewDraftEditor,
  ReviewContent,
  isAbortError,
  resolveMediaReviewExecutionId,
} = await import("./MediaReview");
const { fetchMediaPlayable, selectMediaPlayback } = await import("../companion/mediaPlayable");

const verifiedUrl = "/gw/files/download/runs/run-1/verified-derivative?bucket=project-output&disposition=inline";
const htmlUrl = verifiedUrl.replaceAll("&", "&amp;");

function renderDerivative(
  contentType: string,
  requestedSource = { bucket: "requested-source-bucket", key: "requested/raw-source" },
  verification?: PlayableVerification,
): string {
  return renderToStaticMarkup(jsx(ReviewContent, {
    requestedSource,
    state: {
      kind: "playable",
      derivative: {
        bucket: "project-output",
        key: "runs/run-1/verified-derivative",
        content_type: contentType,
        sha256: "abc123",
        ...(verification === undefined ? {} : { verification }),
      },
      url: verifiedUrl,
    },
  }));
}

const openLink = `<a href="${htmlUrl}">Download or review the verified derivative</a>`;

function memoryStorage(): MediaReviewDraftStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

function findButton(value: unknown): TestElement | null {
  if (!isElement(value)) return null;
  if (value.type === "button") return value;
  const children = value.props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findButton(child);
      if (found) return found;
    }
  }
  return isElement(children) ? findButton(children) : null;
}

describe("Media review cancellation", () => {
  it("media review ignores abort errors after cancellation", () => {
    const controller = new AbortController();
    const abortError = new DOMException("The request was aborted.", "AbortError");

    expect(isAbortError(abortError, controller.signal)).toBe(false);
    controller.abort();
    expect(isAbortError(abortError, controller.signal)).toBe(true);
    expect(isAbortError(new Error("network failure"), controller.signal)).toBe(false);
    expect(isAbortError(new Error("malformed response"), controller.signal)).toBe(false);
  });
});

describe("ReviewContent playable derivatives", () => {
  it("shows the source identity alongside the verified derivative", () => {
    const requestedSource = { bucket: "requested-input", key: "requests/raw-original.mp4" };
    const markup = renderDerivative("video/mp4", requestedSource);

    expect(markup).toContain("Requested source");
    expect(markup).toContain(requestedSource.bucket);
    expect(markup).toContain(requestedSource.key);
    expect(markup).toContain("project-output");
    expect(markup).toContain("runs/run-1/verified-derivative");
    expect(markup).toContain("video/mp4");

    const mediaUrls = Array.from(
      markup.matchAll(/<(?:audio|img|video)\b[^>]*\ssrc="([^"]*)"/g),
      (match) => match[1],
    );
    expect(mediaUrls).toEqual([htmlUrl]);
  });

  it("shows the verified derivative digest", () => {
    const markup = renderDerivative("video/mp4");

    expect(markup).toContain("<dt>SHA-256</dt>");
    expect(markup).toContain("<dd>abc123</dd>");
  });

  it("shows the verified derivative key alongside playback metadata", () => {
    const markup = renderDerivative("video/mp4");

    expect(markup).toContain("<dt>Key</dt><dd>runs/run-1/verified-derivative</dd>");
    expect(markup).toContain("<dt>Content type</dt><dd>video/mp4</dd>");
    expect(markup).toContain("<dt>SHA-256</dt><dd>abc123</dd>");
  });

  it("shows the server attestation for the verified derivative", async () => {
    const verification = {
      manifest_sha256: "def456",
      server_attested: true,
    };
    gatewayFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      status: "playable",
      derivative: {
        bucket: "project-output",
        key: "runs/run-1/verified-derivative",
        content_type: "video/mp4",
        sha256: "abc123",
      },
      verification,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const result = await fetchMediaPlayable("project-output", "runs/run-1/source.mov");
    if (!result.playable) throw new Error("Expected a playable response.");
    const playback = selectMediaPlayback(result, () => "");
    const markup = renderToStaticMarkup(jsx(ReviewContent, {
      requestedSource: { bucket: "project-output", key: "runs/run-1/source.mov" },
      state: { kind: "playable", derivative: playback.candidate, url: playback.url },
    }));

    expect(markup).toContain("<dt>Server attestation</dt><dd>Server-attested</dd>");
    expect(markup).toContain("<dt>Manifest SHA-256</dt><dd>def456</dd>");
  });

  it("labels a candidate without server attestation as not server-attested", () => {
    const markup = renderDerivative("video/mp4");

    expect(markup).toContain("<dt>Server attestation</dt><dd>Not server-attested</dd>");
    expect(markup).toContain("<dt>Manifest SHA-256</dt><dd>Not supplied</dd>");
  });

  it("renders verified audio inline with controls and an open link", () => {
    const markup = renderDerivative("audio/mpeg");

    expect(markup).toContain(`<audio controls="" src="${htmlUrl}"`);
    expect(markup).toContain(openLink);
  });

  it("renders a verified image with useful alternative text and an open link", () => {
    const markup = renderDerivative("image/png");

    expect(markup).toContain(`<img src="${htmlUrl}"`);
    expect(markup).toContain('alt="Verified derivative: runs/run-1/verified-derivative"');
    expect(markup).toContain(openLink);
  });

  it("keeps other derivatives as metadata with a same-origin open link", () => {
    const markup = renderDerivative("application/pdf");

    expect(markup).toContain("application/pdf");
    expect(markup).toContain(openLink);
    expect(markup).not.toContain("<audio");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<video");
    expect(markup).not.toContain("<iframe");
    expect(markup).not.toContain("<object");
  });

  it("retains inline video playback", () => {
    const markup = renderDerivative("video/mp4");

    expect(markup).toContain(
      `<video aria-label="Verified media derivative" controls="" preload="metadata" src="${htmlUrl}"`,
    );
  });

  it("renders parameterized video derivatives inline", () => {
    const contentType = "video/mp4; codecs=avc1";
    const markup = renderDerivative(contentType);

    expect(markup).toContain(
      `<video aria-label="Verified media derivative" controls="" preload="metadata" src="${htmlUrl}"`,
    );
    expect(markup).toContain(`<dt>Content type</dt><dd>${contentType}</dd>`);
  });

  it("renders verified video with controls and an open link", () => {
    const markup = renderDerivative("video/mp4");

    expect(markup).toContain(
      `<video aria-label="Verified media derivative" controls="" preload="metadata" src="${htmlUrl}"`,
    );
    expect(markup).toContain(openLink);
  });
});

describe("media review draft execution provenance", () => {
  const source = { bucket: "project-output", key: "runs/run-1/clip.mp4" };

  it("restores draft provenance when the URL has no execution_id", () => {
    const storage = memoryStorage();
    saveMediaReviewDraft(source, "Review this output", "draft-execution", storage);

    const executionId = resolveMediaReviewExecutionId(source, null, storage);
    const markup = renderToStaticMarkup(jsx(ReviewContent, {
      state: {
        kind: "playable",
        derivative: { bucket: "project-output", key: "runs/run-1/verified-derivative" },
        url: verifiedUrl,
      },
      requestedSource: { ...source, executionId },
    }));

    expect(executionId).toBe("draft-execution");
    expect(markup).toContain("Execution ID");
    expect(markup).toContain("draft-execution");
  });

  it("keeps an explicitly supplied URL execution_id authoritative", () => {
    const storage = memoryStorage();
    saveMediaReviewDraft(source, "Review this output", "draft-execution", storage);

    const executionId = resolveMediaReviewExecutionId(source, "url-execution", storage);
    const markup = renderToStaticMarkup(jsx(ReviewContent, {
      state: {
        kind: "playable",
        derivative: { bucket: "project-output", key: "runs/run-1/verified-derivative" },
        url: verifiedUrl,
      },
      requestedSource: { ...source, executionId },
    }));

    expect(executionId).toBe("url-execution");
    expect(markup).toContain("url-execution");
    expect(markup).not.toContain("draft-execution");
    expect(resolveMediaReviewExecutionId(source, "", storage)).toBe("");
  });
});

describe("media review played identity", () => {
  it("passes the selected candidate to the create-only review save", async () => {
    let requestInit: RequestInit | undefined;
    gatewayFetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
      requestInit = init;
      return new Response("{}", { status: 201 });
    });
    const editor = MediaReviewDraftEditor({
      source: { bucket: "requested-output", key: "requests/source.mp4" },
      executionId: "execution-1",
      etag: '"requested-etag"',
      serverAttested: true,
      candidate: {
        bucket: "played-output",
        key: "derivatives/played.mp4",
        etag: '"played-etag"',
        size: 8192,
        sha256: "played-sha256",
        verification: { manifest_sha256: "played-manifest", server_attested: false },
      },
    }) as unknown as TestElement;
    const saveButton = findButton(editor);
    expect(saveButton).not.toBeNull();
    const onClick = saveButton?.props.onClick;
    expect(typeof onClick).toBe("function");

    (onClick as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const form = requestInit?.body as FormData;
    const record = JSON.parse((await (form.get("file") as Blob).text()).trim());
    expect(record).toMatchObject({
      source: { bucket: "requested-output", key: "requests/source.mp4" },
      bucket: "played-output",
      key: "derivatives/played.mp4",
      etag: '"played-etag"',
      size: 8192,
      sha256: "played-sha256",
      manifest_sha256: "played-manifest",
      media_source: "umrs_stream",
      content_hash_checked: false,
      server_attested: false,
      verification_status: "reviewed_unverified_media",
    });
    expect(form.get("create_only")).toBe("true");
  });
});

describe("media review draft execution identity", () => {
  it("resets the editor to the selected execution's saved note when execution_id changes", () => {
    const source = { bucket: "project-output", key: "runs/shared/clip.mp4" };
    const storage = memoryStorage();
    saveMediaReviewDraft(source, "First run note", "execution-1", storage);
    saveMediaReviewDraft(source, "Second run note", "execution-2", storage);
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });

    try {
      searchParams = new URLSearchParams({ ...source, execution_id: "execution-1" });
      const first = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(first).toContain("First run note");
      expect(first).not.toContain("Second run note");

      searchParams = new URLSearchParams({ ...source, execution_id: "execution-2" });
      const second = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(second).toContain("Second run note");
      expect(second).not.toContain("First run note");

      searchParams = new URLSearchParams({ ...source, execution_id: "execution-1" });
      expect(renderToStaticMarkup(jsx(MediaReview, {}))).toContain("First run note");
    } finally {
      searchParams = new URLSearchParams();
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
