// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, it, mock } from "bun:test";
import { plainShell } from "../test-support/plainShell";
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
let executeEffects = false;
const renderedElements: TestElement[] = [];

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

function useEffect(effect: () => void | (() => void)) {
  if (executeEffects) effect();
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
  renderedElements.push(element);
  const attributes = Object.entries(element.props)
    .filter(([name]) => name !== "children" && name !== "key" && name !== "style")
    .map(([name, value]) => renderAttribute(name, value))
    .join("");
  const children = renderChildren(element.props.children, `${path}.${tag}`);
  return voidElements.has(tag)
    ? `<${tag}${attributes}/>`
    : `<${tag}${attributes}>${children}</${tag}>`;
}

function renderMarkup(value: unknown): string {
  renderedElements.length = 0;
  return renderChildren(value);
}

function findRenderedElement(tag: string): TestElement {
  const element = renderedElements.find((candidate) => candidate.type === tag);
  if (!element) throw new Error(`Expected a rendered ${tag} element.`);
  return element;
}

// Keep these server-rendered tests runnable in the dependency-free Bun harness.
mock.module("react", () => ({ useEffect, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));
let searchParams = new URLSearchParams();
mock.module("react-router-dom", () => ({
  useSearchParams: () => [searchParams, () => {}],
  // A link without a router: the address as written.
  Link: ({ to, ...rest }: { to: string }) => jsx("a", { href: to, ...rest }),
}));
mock.module("../components/Shell", () => plainShell(jsx));
mock.module("react-dom/server", () => ({ renderToStaticMarkup: renderMarkup }));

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
  it("keeps the original attested identity visible", () => {
    const original = {
      bucket: "source-bucket",
      key: "sources/original.mov",
      content_type: "video/quicktime",
      sha256: "original-sha256",
      verification: { manifest_sha256: "original-manifest", server_attested: true },
    };
    const derivative = {
      bucket: "derivative-bucket",
      key: "derivatives/played.mp4",
      content_type: "video/mp4",
      sha256: "derivative-sha256",
      verification: { manifest_sha256: "derivative-manifest", server_attested: false },
    };
    const markup = renderToStaticMarkup(jsx(ReviewContent, {
      state: { kind: "playable", original, derivative, url: verifiedUrl },
      requestedSource: { bucket: "requested-bucket", key: "requests/source.mov" },
    }));

    expect(markup).toContain("Original media identity");
    expect(markup).toContain("<dt>Original key</dt><dd>sources/original.mov</dd>");
    expect(markup).toContain("<dt>Original SHA-256</dt><dd>original-sha256</dd>");
    expect(markup).toContain("<dt>Original server attestation</dt><dd>Server-attested</dd>");
    expect(markup).toContain("<dt>Key</dt><dd>derivatives/played.mp4</dd>");
    expect(markup).toContain("<dt>SHA-256</dt><dd>derivative-sha256</dd>");
    expect(markup).toContain("<dt>Server attestation</dt><dd>Not server-attested</dd>");
    expect(markup.indexOf("Original media identity")).toBeLessThan(markup.indexOf("Server-verified derivative"));
  });

  it("labels an unattested original separately from the played derivative", () => {
    const markup = renderToStaticMarkup(jsx(ReviewContent, {
      state: {
        kind: "playable",
        original: {
          bucket: "source-bucket",
          key: "sources/original.mov",
          sha256: "original-sha256",
          verification: { server_attested: false },
        },
        derivative: {
          bucket: "derivative-bucket",
          key: "derivatives/played.mp4",
          content_type: "video/mp4",
          sha256: "derivative-sha256",
          verification: { server_attested: true },
        },
        url: verifiedUrl,
      },
      requestedSource: { bucket: "requested-bucket", key: "requests/source.mov" },
    }));

    expect(markup).toContain("<dt>Original server attestation</dt><dd>Not server-attested</dd>");
    expect(markup).toContain("<dt>Server attestation</dt><dd>Server-attested</dd>");
    expect(markup).not.toContain("Server-verified original");
  });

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

  it("labels verified audio derivatives for assistive review", () => {
    renderDerivative("audio/mpeg");

    const audio = findRenderedElement("audio");
    expect(audio.props["aria-label"]).toBe("Verified audio derivative");
    expect(audio.props.controls).toBe(true);
    expect(audio.props.src).toBe(verifiedUrl);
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
    expect(markup).toContain("Run id");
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

describe("media review playback recovery", () => {
  it("falls back to the verified derivative when original playback fails", async () => {
    const original = {
      bucket: "project-output",
      key: "sources/original.mov",
      content_type: "video/quicktime",
      etag: '"original-etag"',
      sha256: "original-sha256",
      verification: { manifest_sha256: "original-manifest", server_attested: true },
    };
    const derivative = {
      bucket: "project-output",
      key: "derivatives/review.mp4",
      content_type: "video/mp4",
      sha256: "derivative-sha256",
      verification: { manifest_sha256: "derivative-manifest", server_attested: true },
    };
    const originalUrl = "/gw/files/download/sources/original.mov?bucket=project-output&disposition=inline";
    const derivativeUrl = "/gw/files/download/derivatives/review.mp4?bucket=project-output&disposition=inline";
    const originalHtmlUrl = originalUrl.replaceAll("&", "&amp;");
    const derivativeHtmlUrl = derivativeUrl.replaceAll("&", "&amp;");
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    hookStates.clear();
    gatewayFetchMock.mockReset();
    gatewayFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        expect(path).toBe(originalUrl);
        return new Response(null, { status: 200, headers: { ETag: original.etag } });
      }
      return new Response(JSON.stringify({ playable: true, original, derivative }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({ canPlayType: () => "probably" }) },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    searchParams = new URLSearchParams({ bucket: "project-output", key: original.key });

    try {
      executeEffects = true;
      const loading = renderToStaticMarkup(jsx(MediaReview, {}));
      executeEffects = false;
      expect(loading).toContain("Loading the server-verified media derivative");
      await new Promise((resolve) => setTimeout(resolve, 0));

      const originalMarkup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(originalMarkup).toContain(originalHtmlUrl);
      expect(originalMarkup).not.toContain(derivativeHtmlUrl);
      expect(originalMarkup).toContain("<dt>Key</dt><dd>sources/original.mov</dd>");
      expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
      const originalResult = await fetchMediaPlayable(original.bucket, original.key);
      expect(selectMediaPlayback(originalResult, () => "")?.kind).toBe("derivative");

      const originalVideo = findRenderedElement("video");
      expect(typeof originalVideo.props.onError).toBe("function");
      await (originalVideo.props.onError as () => Promise<void>)();

      const derivativeMarkup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(derivativeMarkup).toContain(derivativeHtmlUrl);
      expect(derivativeMarkup).toContain("<dt>Key</dt><dd>derivatives/review.mp4</dd>");
      expect(derivativeMarkup).toContain("<dt>SHA-256</dt><dd>derivative-sha256</dd>");
      expect(derivativeMarkup).toContain("<dt>Server attestation</dt><dd>Server-attested</dd>");
      expect(derivativeMarkup).toContain("<dt>Manifest SHA-256</dt><dd>derivative-manifest</dd>");
      expect(derivativeMarkup).toContain("<dt>Original key</dt><dd>sources/original.mov</dd>");
      expect(derivativeMarkup).toContain("<dt>Original SHA-256</dt><dd>original-sha256</dd>");
      expect(derivativeMarkup).toContain("<dt>Original server attestation</dt><dd>Server-attested</dd>");
      expect(derivativeMarkup).not.toContain(originalHtmlUrl);

      const derivativeVideo = findRenderedElement("video");
      expect(typeof derivativeVideo.props.onError).toBe("function");
      await (derivativeVideo.props.onError as () => Promise<void>)();
      const failedMarkup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(failedMarkup).toContain("Media review unavailable:");
      expect(failedMarkup).toContain("The verified media failed to load or decode.");
      expect(failedMarkup).not.toContain("<video");
    } finally {
      executeEffects = false;
      searchParams = new URLSearchParams();
      gatewayFetchMock.mockReset();
      if (originalDocument) {
        Object.defineProperty(globalThis, "document", originalDocument);
      } else {
        Reflect.deleteProperty(globalThis, "document");
      }
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

describe("media review media-watch recovery", () => {
  it("keeps original metadata after media-watch URL replacement", async () => {
    const original = {
      bucket: "project-output",
      key: "sources/original.mov",
      content_type: "video/quicktime",
      etag: "original-etag",
      sha256: "original-sha256",
      verification: { manifest_sha256: "original-manifest", server_attested: true },
    };
    const derivative = {
      bucket: "project-output",
      key: "derivatives/review.mp4",
      content_type: "video/mp4",
      etag: "derivative-etag",
      sha256: "derivative-sha256",
      verification: { manifest_sha256: "derivative-manifest", server_attested: true },
    };
    const derivativeUrl = "/gw/files/download/derivatives/review.mp4?bucket=project-output&disposition=inline";
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    hookStates.clear();
    gatewayFetchMock.mockReset();
    gatewayFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        expect(path).toBe(derivativeUrl);
        return new Response(null, { status: 200, headers: { ETag: "replacement-etag" } });
      }
      return new Response(JSON.stringify({ playable: true, original, derivative }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        createElement: () => ({
          canPlayType: (contentType: string) => contentType === derivative.content_type ? "probably" : "",
        }),
      },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    searchParams = new URLSearchParams({ bucket: original.bucket, key: original.key });

    try {
      executeEffects = true;
      renderToStaticMarkup(jsx(MediaReview, {}));
      executeEffects = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      const beforeReplacement = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(beforeReplacement).toContain(derivativeUrl.replaceAll("&", "&amp;"));
      expect(beforeReplacement).toContain("<dt>Original key</dt><dd>sources/original.mov</dd>");
      expect(beforeReplacement).toContain("<dt>Original SHA-256</dt><dd>original-sha256</dd>");

      const video = findRenderedElement("video");
      (video.props.onSeeked as () => void)();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const afterReplacement = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(afterReplacement).toContain("This media was replaced while you reviewed it.");
      expect(afterReplacement).toContain("<dt>Original key</dt><dd>sources/original.mov</dd>");
      expect(afterReplacement).toContain("<dt>Original SHA-256</dt><dd>original-sha256</dd>");
      expect(afterReplacement).toContain("<dt>Original server attestation</dt><dd>Server-attested</dd>");
      expect(afterReplacement).not.toContain("<video");
      expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
    } finally {
      executeEffects = false;
      searchParams = new URLSearchParams();
      gatewayFetchMock.mockReset();
      if (originalDocument) {
        Object.defineProperty(globalThis, "document", originalDocument);
      } else {
        Reflect.deleteProperty(globalThis, "document");
      }
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

describe("media review original-only playback", () => {
  it("plays an attested original and has no derivative fallback on decode error", async () => {
    const original = {
      bucket: "alice-data",
      key: "videos/source.mov",
      content_type: "video/quicktime",
      etag: "etag-original",
      size: 1234,
      sha256: "a".repeat(64),
      verification: { server_attested: true, manifest_sha256: null },
    };
    const originalUrl = "/gw/files/download/videos/source.mov?bucket=alice-data&disposition=inline";
    const originalHtmlUrl = originalUrl.replaceAll("&", "&amp;");
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    hookStates.clear();
    gatewayFetchMock.mockReset();
    gatewayFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        expect(path).toBe(originalUrl);
        return new Response(null, { status: 200, headers: { ETag: original.etag } });
      }
      return new Response(JSON.stringify({
        playable: false,
        status: "not_playable",
        reason: "No verified playable copy is available.",
        reason_code: "no_playable_copy",
        original,
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({ canPlayType: () => "probably" }) },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    searchParams = new URLSearchParams({ bucket: original.bucket, key: original.key });

    try {
      executeEffects = true;
      renderToStaticMarkup(jsx(MediaReview, {}));
      executeEffects = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      const markup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(markup).toContain(originalHtmlUrl);
      expect(markup).toContain("<dt>Key</dt><dd>videos/source.mov</dd>");
      expect(markup).not.toContain("Not playable:");
      expect(gatewayFetchMock).toHaveBeenCalledTimes(2);

      const originalVideo = findRenderedElement("video");
      await (originalVideo.props.onError as () => Promise<void>)();
      const failedMarkup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(failedMarkup).toContain("Media review unavailable:");
      expect(failedMarkup).toContain("The verified media failed to load or decode.");
      expect(failedMarkup).not.toContain("<video");
      expect(failedMarkup).not.toContain(originalHtmlUrl);
      expect(failedMarkup).toContain("<dt>Original key</dt><dd>videos/source.mov</dd>");
      expect(failedMarkup).toContain(`<dt>Original SHA-256</dt><dd>${"a".repeat(64)}</dd>`);
    } finally {
      executeEffects = false;
      searchParams = new URLSearchParams();
      gatewayFetchMock.mockReset();
      if (originalDocument) {
        Object.defineProperty(globalThis, "document", originalDocument);
      } else {
        Reflect.deleteProperty(globalThis, "document");
      }
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });

  it.each([
    { support: "", attested: true, reason: "No verified playable copy is available." },
    { support: "probably", attested: false, reason: "The source object has no verified SHA-256." },
  ])("keeps an unsupported or unattested original not playable", async (testCase: {
    support: string;
    attested: boolean;
    reason: string;
  }) => {
    const original = {
      bucket: "alice-data",
      key: "videos/source.mov",
      content_type: "video/quicktime",
      etag: "etag-original",
      size: 1234,
      sha256: testCase.attested ? "a".repeat(64) : null,
      verification: { server_attested: testCase.attested, manifest_sha256: null },
    };
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    hookStates.clear();
    gatewayFetchMock.mockReset();
    gatewayFetchMock.mockResolvedValue(new Response(JSON.stringify({
      playable: false,
      status: "not_playable",
      reason: testCase.reason,
      reason_code: testCase.attested ? "no_playable_copy" : "source_unverified",
      original,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { createElement: () => ({ canPlayType: () => testCase.support }) },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    searchParams = new URLSearchParams({ bucket: original.bucket, key: original.key });

    try {
      executeEffects = true;
      renderToStaticMarkup(jsx(MediaReview, {}));
      executeEffects = false;
      await new Promise((resolve) => setTimeout(resolve, 0));

      const markup = renderToStaticMarkup(jsx(MediaReview, {}));
      expect(markup).toContain(`Not playable: ${testCase.reason}`);
      expect(markup).not.toContain("<video");
      expect(markup).not.toContain("<audio");
      expect(markup).not.toContain("<img");
      expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    } finally {
      executeEffects = false;
      searchParams = new URLSearchParams();
      gatewayFetchMock.mockReset();
      if (originalDocument) {
        Object.defineProperty(globalThis, "document", originalDocument);
      } else {
        Reflect.deleteProperty(globalThis, "document");
      }
      if (originalStorage) {
        Object.defineProperty(globalThis, "localStorage", originalStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
