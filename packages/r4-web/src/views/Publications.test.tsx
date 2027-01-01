// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { plainShell } from "../test-support/plainShell";
import type { PublicationArtifact } from "../companion/publications";
import { PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";

declare const require: (id: string) => any;

const react = require("react") as typeof import("react");
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => "project-alpha", setItem: () => undefined },
});

interface HookEffect {
  deps?: readonly unknown[];
  cleanup?: void | (() => void);
}

const hookState: unknown[] = [];
let hookCursor = 0;
let effects: Array<() => void> = [];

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

function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  const index = hookCursor++;
  const previous = hookState[index] as HookEffect | undefined;
  const changed = !previous || !deps || !previous.deps ||
    deps.length !== previous.deps.length || deps.some((value, i) => !Object.is(value, previous.deps?.[i]));
  if (changed) {
    previous?.cleanup?.();
    const pending: HookEffect = { deps };
    hookState[index] = pending;
    effects.push(() => {
      pending.cleanup = effect();
    });
  }
}

mock.module("react", () => ({ ...react, useState, useEffect }));
mock.module("../components/Shell", () => plainShell(react.createElement));

const listPublicationsMock = mock(async (): Promise<PublicationArtifact[]> => []);
const objectContentFetchMock = mock(async (_input: RequestInfo | URL, _init?: RequestInit) =>
  new Response(null, { status: 500 }));
Object.defineProperty(globalThis, "fetch", {
  configurable: true,
  value: objectContentFetchMock,
});
const publicationDetails = (row: PublicationArtifact) => {
  const metadata = row.metadata ?? {};
  return {
    publicationId: String(metadata.publication_id),
    title: typeof metadata.title === "string" ? metadata.title : null,
    contentUri: typeof metadata.content_uri === "string" ? metadata.content_uri : null,
    claimCount: typeof metadata.claims === "number" ? metadata.claims : null,
    evidenceCount: typeof metadata.evidence === "number" ? metadata.evidence : null,
  };
};
mock.module("../companion/publications", () => ({
  listPublications: listPublicationsMock,
  publicationDraftDownloadUrl: (contentUri: string | null) => {
    if (contentUri === null || !contentUri.startsWith("s3://")) return null;
    const separator = contentUri.indexOf("/", 5);
    if (separator <= 5 || separator === contentUri.length - 1) return null;
    const bucket = contentUri.slice(5, separator);
    const key = contentUri.slice(separator + 1);
    return `/gw/files/download/${encodeURIComponent(key)}?bucket=${encodeURIComponent(bucket)}`;
  },
  publicationDetails,
}));

const { Publications } = await import("./Publications");

function record(publicationId: string, title: string): PublicationArtifact {
  return {
    id: `artifact-${publicationId}`,
    artifact_type: "result",
    name: `publication record ${publicationId}`,
    uri: `s3://research/publications/${publicationId}.json`,
    metadata: {
      publication_id: publicationId,
      kind: "record",
      title,
      content_uri: `s3://research/publications/${publicationId}.md`,
      claims: 2,
      evidence: 3,
    },
  };
}

function renderPublications(): string {
  hookCursor = 0;
  const markup = renderToStaticMarkup(<Publications />);
  const pending = effects;
  effects = [];
  for (const effect of pending) effect();
  return markup;
}

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

function findButton(value: unknown, label: string): TestElement | null {
  if (!react.isValidElement(value)) return null;
  const element = value as unknown as TestElement;
  if (element.type === "button" && element.props.children === label) return element;
  if (typeof element.type === "function") {
    return findButton((element.type as (props: unknown) => unknown)(element.props), label);
  }
  for (const child of react.Children.toArray(element.props.children)) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

/** The Retry control of the page as rendered now, with its handler. */
function retryButton(): TestElement {
  hookCursor = 0;
  const button = findButton(<Publications />, "Retry");
  if (!button) throw new Error("no Retry button");
  return button;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  hookState.length = 0;
  hookCursor = 0;
  listPublicationsMock.mockClear();
  listPublicationsMock.mockImplementation(async () => []);
  objectContentFetchMock.mockClear();
});

describe("Publications view", () => {
  test("renders stored ids, titles, content URIs and claim/evidence counts", async () => {
    listPublicationsMock.mockImplementation(async () => [record("pub-round-7", "Round seven")]);

    expect(renderPublications()).toContain("Loading publications");
    await flush();
    const markup = renderPublications();

    expect(markup).toContain("pub-round-7");
    expect(markup).toContain("Round seven");
    expect(markup).toContain("s3://research/publications/pub-round-7.md");
    expect(markup).toContain(">2</td>");
    expect(markup).toContain(">3</td>");
    expect(markup).toContain(">Download draft</a>");
    expect(markup).toContain(
      'href="/gw/files/download/publications%2Fpub-round-7.md?bucket=research"',
    );
    expect(markup).toContain("download=\"\"");
    expect(markup).not.toContain("Verified");
    expect(listPublicationsMock).toHaveBeenCalledTimes(1);
    expect(objectContentFetchMock).not.toHaveBeenCalled();
  });

  test("marks legacy records without showing their JSON record URI", async () => {
    listPublicationsMock.mockImplementation(async () => [{
      id: "artifact-legacy",
      artifact_type: "result",
      name: "publication record pub-legacy",
      uri: "s3://research/publications/pub-legacy.json",
      metadata: { publication_id: "pub-legacy", kind: "record" },
    }]);
    renderPublications();
    await flush();
    const markup = renderPublications();
    expect(markup).toContain("pub-legacy");
    expect(markup).toContain("Details not recorded for this publication.");
    expect(markup).not.toContain("s3://research/publications/pub-legacy.json");
    expect(markup).not.toContain("Download draft");
  });

  test("keeps non-S3 draft values as text without a download action", async () => {
    const row = record("pub-external", "External draft");
    row.metadata = { ...row.metadata, content_uri: "https://example.invalid/draft.md" };
    listPublicationsMock.mockResolvedValueOnce([row]);

    renderPublications();
    await flush();
    const markup = renderPublications();

    expect(markup).toContain("https://example.invalid/draft.md");
    expect(markup).not.toContain("Download draft");
    expect(objectContentFetchMock).not.toHaveBeenCalled();
  });

  test("shows honest empty and error states", async () => {
    renderPublications();
    await flush();
    expect(renderPublications()).toContain("No publications found for this project.");

    hookState.length = 0;
    listPublicationsMock.mockImplementation(async () => {
      throw new Error("registry unavailable");
    });
    renderPublications();
    await flush();
    const markup = renderPublications();
    expect(markup).toContain("<p>The publications could not be loaded.</p>");
    expect(markup).toContain("registry unavailable");
    expect(markup).not.toContain("No publications found");
  });

  test("a failed load says why in one sentence and Retry asks again", async () => {
    const { HttpFailure } = require("../companion/format") as typeof import("../companion/format");
    listPublicationsMock.mockImplementationOnce(async () => {
      throw new HttpFailure("Publications request failed: 502 Bad Gateway", 502);
    });
    renderPublications();
    await flush();
    const failed = renderPublications();
    expect(failed).toContain("The publications could not be loaded: the server is unreachable (502).");
    expect(failed).toMatch(/<button[^>]*>Retry<\/button>/);
    expect(failed).not.toContain("Publications unavailable");

    listPublicationsMock.mockImplementation(async () => [record("pub-round-7", "Round seven")]);
    retryButton().props.onClick();
    renderPublications();
    await flush();
    const markup = renderPublications();
    expect(listPublicationsMock).toHaveBeenCalledTimes(2);
    expect(markup).toContain("pub-round-7");
    expect(markup).not.toContain("could not be loaded");
  });

  test("Retry that fails again keeps the alert and its button busy, not a Loading line", async () => {
    const { HttpFailure } = require("../companion/format") as typeof import("../companion/format");
    listPublicationsMock.mockImplementation(async () => {
      throw new HttpFailure("HTTP 502", 502);
    });
    renderPublications();
    await flush();
    retryButton().props.onClick();
    renderPublications();
    const busy = renderPublications();
    expect(busy).toContain("The publications could not be loaded: the server is unreachable (502).");
    expect(busy).toContain('aria-disabled="true">Retrying…</button>');
    expect(busy).not.toContain("Loading publications");

    await flush();
    const failedAgain = renderPublications();
    expect(listPublicationsMock).toHaveBeenCalledTimes(2);
    expect(failedAgain).toContain("The publications could not be loaded: the server is unreachable (502).");
    expect(failedAgain).toMatch(/<button type="button" class="r4-action">Retry<\/button>/);
  });

  test("the table scrolls in its own box and Download draft is one whole control", async () => {
    listPublicationsMock.mockImplementation(async () => [record("pub-round-7", "Round seven")]);
    renderPublications();
    await flush();
    const markup = renderPublications();
    expect(markup).toContain('<div class="r4-table-wrap"><table class="r4-table">');
    expect(markup).toMatch(/<a class="r4-action"[^>]*>Download draft<\/a>/);
  });

  test("refreshes on project selection changes and ignores the old project's response", async () => {
    let resolveFirst!: (rows: PublicationArtifact[]) => void;
    let resolveSecond!: (rows: PublicationArtifact[]) => void;
    listPublicationsMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    renderPublications();
    expect(listPublicationsMock).toHaveBeenCalledTimes(1);
    globalThis.dispatchEvent(new Event(PROJECT_SELECTION_CHANGE_EVENT));
    expect(renderPublications()).toContain("Loading publications");
    expect(listPublicationsMock).toHaveBeenCalledTimes(2);

    resolveSecond([record("pub-beta", "Beta round")]);
    await flush();
    expect(renderPublications()).toContain("pub-beta");

    resolveFirst([record("pub-alpha", "Alpha round")]);
    await flush();
    const markup = renderPublications();
    expect(markup).toContain("pub-beta");
    expect(markup).not.toContain("pub-alpha");
  });
});
