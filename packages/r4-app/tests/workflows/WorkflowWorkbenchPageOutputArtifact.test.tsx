import { webcrypto } from "node:crypto";

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppEnv } from "../../src/env";
import type { AuthSession } from "../../src/types";
import { WorkflowWorkbenchPage } from "../../src/workflows/WorkflowWorkbenchPage";
import type { JsonRecord } from "../../src/workflows/types";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";
import type { ExpectedCall } from "./fixtures";
import {
  BUCKET,
  bucketListCall,
  commitBody,
  declaredOutputsBody,
  describeCall,
  DIGEST,
  EXECUTION_ID,
  executionBody,
  FakeTransport,
  NAME,
  OUTPUT_BUCKET,
  planBody,
  PRINCIPAL,
  PROJECT,
  resultsBody,
  VERSION,
} from "./fixtures";

const encoder = new TextEncoder();
const TEXT = '<img src=x onerror="globalThis.pwned = true"> verified text\n第二行';
const JSON_TEXT = '{"html":"<script>not-executed</script>","ok":true}';
const OTHER_EXECUTION_ID = "wf-output-other";

interface ArtifactFixture {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

const TEXT_FIXTURE: ArtifactFixture = { name: "produced.txt", bytes: encoder.encode(TEXT), contentType: "text/plain" };
const JSON_FIXTURE: ArtifactFixture = {
  name: "consumed.json",
  bytes: encoder.encode(JSON_TEXT),
  contentType: "application/json",
};
const BINARY_FIXTURE: ArtifactFixture = {
  name: "archive.zip",
  bytes: Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]),
  contentType: "application/zip",
};

interface FetchCall {
  readonly url: string;
  readonly init?: RequestInit;
}

interface DeferredCall extends FetchCall {
  resolve(response: Response): void;
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function session(user = PRINCIPAL, project = PROJECT): AuthSession {
  return {
    user,
    email: "scientist@example.invalid",
    admin: false,
    project,
    memberships: [project],
    membershipMode: "local",
    expiresAt: null,
    local: true,
  };
}

function testEnv(outputFetch: typeof fetch): AppEnv {
  return {
    fetch: () => Promise.reject(new Error("The workbench must use its WorkflowTransport")),
    commandFetch: outputFetch as AppEnv["commandFetch"],
    eventSource: () => {
      throw new Error("Workflow SSE is not supported");
    },
    base: "/app/next/",
    pathname: () => "/app/next/workflows",
    push: () => undefined,
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
  });
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hashed = await webcrypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashed), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function trackDigests(delayMs: number) {
  let completed = 0;
  const original = webcrypto.subtle.digest.bind(webcrypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
    const hashed = await original(algorithm, data);
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    completed += 1;
    return hashed;
  });
  return {
    waitForCompleted(expected: number): Promise<void> {
      return vi.waitFor(() => expect(completed).toBe(expected));
    },
  };
}

async function declaredWithArtifacts(fixtures: Readonly<Record<string, ArtifactFixture>>): Promise<JsonRecord> {
  const body = declaredOutputsBody();
  const outputs = body.outputs as JsonRecord[];
  for (const output of outputs) {
    const fixture = fixtures[String(output.step)];
    if (!fixture) continue;
    const key = `runs/${EXECUTION_ID}/${String(output.step)}/${fixture.name}`;
    output.key = key;
    Object.assign(output.provenance as JsonRecord, {
      key,
      sha256: await digest(fixture.bytes),
      size: fixture.bytes.byteLength,
      content_type: fixture.contentType,
    });
  }
  return body;
}

async function validOutputs(): Promise<JsonRecord> {
  return declaredWithArtifacts({ produce: TEXT_FIXTURE, consume: JSON_FIXTURE });
}

function launchCalls(declared: JsonRecord): ExpectedCall[] {
  const parameters = { bucket: BUCKET, marker: "fixture" };
  const committedPlan = planBody({ signed: { parameters } });
  return [
    describeCall(),
    bucketListCall(),
    bucketListCall(),
    {
      method: "POST",
      path: `/gw/workflows/${NAME}/plan`,
      body: { parameters, version: VERSION },
      payload: committedPlan,
    },
    {
      method: "POST",
      path: `/gw/workflows/${NAME}/commit`,
      body: { signed: committedPlan.signed, digest: DIGEST, auto: false },
      payload: commitBody(),
    },
    {
      method: "GET",
      path: `/gw/workflows/executions/${EXECUTION_ID}`,
      payload: executionBody("succeeded", "succeeded"),
    },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/manifest`, status: 404, code: "not_found" },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/outputs`, payload: declared },
    { method: "GET", path: `/gw/workflows/executions/${EXECUTION_ID}/results`, payload: resultsBody() },
  ];
}

function selectValue(root: ParentNode, selector: string, value: string): void {
  const element = one(root, selector) as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function launchOutputs(declared: JsonRecord, outputFetch: typeof fetch, extraCalls: ExpectedCall[] = []) {
  const transport = new FakeTransport([...launchCalls(declared), ...extraCalls]);
  const env = testEnv(outputFetch);
  const mounted = mount(<WorkflowWorkbenchPage env={env} session={session()} transport={transport} />);
  await settle();
  typeInto(one(mounted.container, "#r4-workflow-ref") as HTMLInputElement, `${NAME}@${VERSION}`);
  click(one(mounted.container, ".r4-workflow-describe-button"));
  await settle();
  selectValue(mounted.container, "#r4-workflow-bucket", BUCKET);
  typeInto(one(mounted.container, '[data-workflow-parameter="marker"]') as HTMLInputElement, "fixture");
  click(one(mounted.container, ".r4-workflow-plan-button"));
  await settle();
  click(one(mounted.container, ".r4-workflow-commit-button"));
  await settle();
  await vi.waitFor(() => {
    expect(one(mounted.container, ".r4-workflow-results")).toBeTruthy();
  });
  return { ...mounted, env, transport };
}

function outputButton(root: ParentNode, step: string): HTMLButtonElement {
  const button = all(root, ".r4-workflow-output-select").find((candidate) =>
    candidate.getAttribute("aria-label")?.startsWith(`Verify output ${step}:`),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing ${step} output button`);
  return button;
}

async function chooseOutput(root: ParentNode, step: string): Promise<void> {
  const button = outputButton(root, step);
  button.focus();
  click(button);
  await vi.waitFor(() => {
    expect(one(root, ".r4-workflow-output-artifact").textContent).not.toContain(
      "Downloading and verifying",
    );
  });
}

function byteResponse(fixture: ArtifactFixture, status = 200): Response {
  return new Response(Uint8Array.from(fixture.bytes).buffer, {
    status,
    headers: { "Content-Type": fixture.contentType },
  });
}

function recordingFetch(respond: (url: string, callCount: number) => Response) {
  const calls: FetchCall[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, calls.length);
  }) as typeof fetch;
  return { calls, fetcher };
}

function deferredFetch() {
  const calls: DeferredCall[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((accept) => {
      resolve = accept;
    });
    calls.push({ url: String(input), init, resolve });
    return promise;
  }) as typeof fetch;
  return { calls, fetcher };
}

function referenceUrl(step: string, name: string): string {
  return `/gw/files/download/runs/${EXECUTION_ID}/${step}/${name}?bucket=${encodeURIComponent(OUTPUT_BUCKET)}`;
}

function directLinks(root: ParentNode): HTMLAnchorElement[] {
  return all(root, "a.r4-workflow-output-direct-download") as HTMLAnchorElement[];
}

describe("WorkflowWorkbenchPage verified output artifacts", () => {
  it("uses the real verifier to show literal text and JSON, with one exact re-authorized original link", async () => {
    const { calls, fetcher } = recordingFetch((url) =>
      url.includes("/produce/") ? byteResponse(TEXT_FIXTURE) : byteResponse(JSON_FIXTURE),
    );
    const { container } = await launchOutputs(await validOutputs(), fetcher);
    expect(directLinks(container)).toHaveLength(0);

    await chooseOutput(container, "produce");
    expect(calls[0]?.url).toBe(referenceUrl("produce", "produced.txt"));
    expect(calls[0]?.init).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
    });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    let artifact = one(container, ".r4-workflow-output-artifact");
    expect(one(artifact, "pre").textContent).toBe(TEXT);
    expect(artifact.querySelector("img, script, [onerror]")).toBeNull();
    expect(artifact.textContent).toContain("text/plain");
    expect(artifact.textContent).toContain(`${TEXT_FIXTURE.bytes.byteLength} bytes`);
    expect(artifact.textContent).toContain(await digest(TEXT_FIXTURE.bytes));
    expect(artifact.textContent).toContain("step_output");
    expect(artifact.textContent).toContain(EXECUTION_ID);
    expect(document.activeElement).toBe(outputButton(container, "produce"));
    expect(directLinks(container).map((link) => link.getAttribute("href"))).toEqual([
      referenceUrl("produce", "produced.txt"),
    ]);
    expect(artifact.textContent).toContain("second same-origin GET");
    expect(artifact.textContent).toContain("re-approve");
    expect(artifact.textContent).toContain("grants no access");

    await chooseOutput(container, "consume");
    artifact = one(container, ".r4-workflow-output-artifact");
    expect(one(artifact, "pre").textContent).toBe(JSON_TEXT);
    expect(artifact.textContent).not.toContain(TEXT);
    expect(artifact.querySelector("script, img")).toBeNull();
    expect(directLinks(container).map((link) => link.getAttribute("href"))).toEqual([
      referenceUrl("consume", "consumed.json"),
    ]);
    expect(directLinks(container)[0]?.getAttribute("target")).toBeNull();
  });

  it("clears the old preview and link after corrupt bytes and after an owner HTTP error", async () => {
    const corrupt = { ...JSON_FIXTURE, bytes: encoder.encode(JSON_TEXT.replace("true", "!rue")) };
    const { fetcher } = recordingFetch((url, count) => {
      if (url.includes("/consume/")) return byteResponse(corrupt);
      return byteResponse(TEXT_FIXTURE, count > 2 ? 503 : 200);
    });
    const { container } = await launchOutputs(await validOutputs(), fetcher);
    await chooseOutput(container, "produce");
    expect(directLinks(container)).toHaveLength(1);

    await chooseOutput(container, "consume");
    expect(one(container, ".r4-workflow-output-error").textContent).toContain("hash_mismatch");
    expect(all(container, ".r4-workflow-output-artifact pre")).toHaveLength(0);
    expect(directLinks(container)).toHaveLength(0);
    expect(container.textContent).not.toContain(TEXT);

    await chooseOutput(container, "produce");
    const error = one(container, ".r4-workflow-output-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toContain("http_error");
    expect(error.textContent).toContain("503");
    expect(all(container, ".r4-workflow-output-artifact pre")).toHaveLength(0);
    expect(directLinks(container)).toHaveLength(0);
  });

  it("aborts the prior selection and ignores its out-of-order verified fulfillment", async () => {
    const { calls, fetcher } = deferredFetch();
    const { container } = await launchOutputs(await validOutputs(), fetcher);
    const digests = trackDigests(0);
    outputButton(container, "produce").focus();
    click(outputButton(container, "produce"));
    click(outputButton(container, "consume"));
    expect(calls).toHaveLength(2);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(calls[1]?.init?.signal?.aborted).toBe(false);

    act(() => calls[1]?.resolve(byteResponse(JSON_FIXTURE)));
    await vi.waitFor(() => {
      expect(one(container, ".r4-workflow-output-artifact pre").textContent).toBe(JSON_TEXT);
    });
    act(() => calls[0]?.resolve(byteResponse(TEXT_FIXTURE)));
    await digests.waitForCompleted(2);
    expect(one(container, ".r4-workflow-output-artifact pre").textContent).toBe(JSON_TEXT);
    expect(container.textContent).not.toContain(TEXT);
    expect(directLinks(container).map((link) => link.getAttribute("href"))).toEqual([
      referenceUrl("consume", "consumed.json"),
    ]);
  });

  it("with a slow digest ignores the out-of-order verified fulfillment", async () => {
    const { calls, fetcher } = deferredFetch();
    const { container } = await launchOutputs(await validOutputs(), fetcher);
    const digests = trackDigests(30);
    click(outputButton(container, "produce"));
    click(outputButton(container, "consume"));
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(calls[1]?.init?.signal?.aborted).toBe(false);

    act(() => calls[1]?.resolve(byteResponse(JSON_FIXTURE)));
    await vi.waitFor(() => {
      expect(one(container, ".r4-workflow-output-artifact pre").textContent).toBe(JSON_TEXT);
    });
    act(() => calls[0]?.resolve(byteResponse(TEXT_FIXTURE)));
    await digests.waitForCompleted(2);
    expect(one(container, ".r4-workflow-output-artifact pre").textContent).toBe(JSON_TEXT);
    expect(container.textContent).not.toContain(TEXT);
    expect(directLinks(container).map((link) => link.getAttribute("href"))).toEqual([
      referenceUrl("consume", "consumed.json"),
    ]);
  });

  it("aborts on unmount and a late fulfillment causes no lingering update", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { calls, fetcher } = deferredFetch();
    const mounted = await launchOutputs(await validOutputs(), fetcher);
    const digests = trackDigests(0);
    click(outputButton(mounted.container, "produce"));
    const signal = calls[0]?.init?.signal;
    mounted.unmount();
    expect(signal?.aborted).toBe(true);
    const errorsBefore = consoleError.mock.calls.length;

    act(() => calls[0]?.resolve(byteResponse(TEXT_FIXTURE)));
    await digests.waitForCompleted(1);
    expect(consoleError.mock.calls).toHaveLength(errorsBefore);
    expect(mounted.container.textContent).toBe("");
    expect(directLinks(mounted.container)).toHaveLength(0);
  });

  it("aborts on a user/project change and never applies the old artifact", async () => {
    const { calls, fetcher } = deferredFetch();
    const mounted = await launchOutputs(await validOutputs(), fetcher);
    const digests = trackDigests(0);
    click(outputButton(mounted.container, "produce"));
    const signal = calls[0]?.init?.signal;
    mounted.rerender(
      <WorkflowWorkbenchPage env={mounted.env} session={session("other-user", "other-project")} transport={mounted.transport} />,
    );
    expect(signal?.aborted).toBe(true);

    act(() => calls[0]?.resolve(byteResponse(TEXT_FIXTURE)));
    await digests.waitForCompleted(1);
    expect(mounted.container.textContent).not.toContain(TEXT);
    expect(mounted.container.textContent).not.toContain(EXECUTION_ID);
    expect(directLinks(mounted.container)).toHaveLength(0);
  });

  it("aborts on a run change and ignores a late old-run result", async () => {
    const otherExecution = executionBody("running", "waiting_approval");
    (otherExecution.execution as JsonRecord).execution_id = OTHER_EXECUTION_ID;
    const status: ExpectedCall = {
      method: "GET",
      path: `/gw/workflows/executions/${OTHER_EXECUTION_ID}`,
      payload: otherExecution,
    };
    const { calls, fetcher } = deferredFetch();
    const mounted = await launchOutputs(await validOutputs(), fetcher, [status]);
    const digests = trackDigests(0);
    click(outputButton(mounted.container, "produce"));
    const signal = calls[0]?.init?.signal;
    mounted.rerender(
      <WorkflowWorkbenchPage
        env={mounted.env}
        session={session()}
        executionId={OTHER_EXECUTION_ID}
        transport={mounted.transport}
      />,
    );
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(mounted.container.textContent).toContain(OTHER_EXECUTION_ID);

    act(() => calls[0]?.resolve(byteResponse(TEXT_FIXTURE)));
    await digests.waitForCompleted(1);
    expect(mounted.container.textContent).not.toContain(TEXT);
    expect(all(mounted.container, ".r4-workflow-verified-output")).toHaveLength(0);
    expect(directLinks(mounted.container)).toHaveLength(0);
  });

  it("keeps unsupported binary metadata-only and never creates an active or blob URL preview", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:https://invalid.test/forbidden");
    const { fetcher } = recordingFetch(() => byteResponse(BINARY_FIXTURE));
    const declared = await declaredWithArtifacts({ produce: BINARY_FIXTURE, consume: JSON_FIXTURE });
    const { container } = await launchOutputs(declared, fetcher);
    await chooseOutput(container, "produce");

    const artifact = one(container, ".r4-workflow-output-artifact");
    expect(artifact.textContent).toContain("unsupported_preview");
    expect(artifact.textContent).toContain("unsupported_media_type");
    expect(artifact.textContent).toContain(`${BINARY_FIXTURE.bytes.byteLength} bytes`);
    expect(artifact.textContent).toContain(await digest(BINARY_FIXTURE.bytes));
    expect(artifact.querySelector("pre, img, object, iframe, embed, script")).toBeNull();
    expect(artifact.innerHTML).not.toMatch(/blob:|data:/i);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(directLinks(container).map((link) => link.getAttribute("href"))).toEqual([
      referenceUrl("produce", "archive.zip"),
    ]);
  });
});
