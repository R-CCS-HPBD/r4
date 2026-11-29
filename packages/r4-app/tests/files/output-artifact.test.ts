import { webcrypto } from "node:crypto";

import { describe, expect, it } from "vitest";

import { fetchOutputArtifact } from "../../src/files";
import type { OutputArtifactErrorCode } from "../../src/files";
import { outputDownloadReferences } from "../../src/workflows";
import type { OutputDownloadReference } from "../../src/workflows";

const EXECUTION_ID = "wf-file-helper-fixture";
const STEP = "publish";
const BUCKET = "scientist.default.fixture-output";
const encoder = new TextEncoder();

interface FetchCall {
  input: string;
  init?: RequestInit;
}

function responseFetch(response: Response): { fetcher: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input: String(input), init });
    return response;
  }) as typeof fetch;
  return { fetcher, calls };
}

function byteResponse(
  bytes: Uint8Array,
  contentType: string | null = "text/plain",
  extraHeaders: Record<string, string> = {},
): Response {
  const copy = Uint8Array.from(bytes);
  const headers = { ...extraHeaders };
  if (contentType !== null) headers["Content-Type"] = contentType;
  return new Response(copy.buffer, { status: 200, headers });
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hashed = await webcrypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashed), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function referenceFor(bytes: Uint8Array, name = "result.txt"): Promise<OutputDownloadReference> {
  const key = `runs/${EXECUTION_ID}/${STEP}/${name}`;
  const reference = outputDownloadReferences(
    {
      executionId: EXECUTION_ID,
      executionStatus: "succeeded",
      outputsSource: "run_record",
      outputs: [
        {
          step: STEP,
          bucket: BUCKET,
          key,
          provenance: {
            bucket: BUCKET,
            key,
            executionId: EXECUTION_ID,
            step: STEP,
            sourceKind: "step_output",
            sha256State: "verified",
            sha256: await digest(bytes),
            size: bytes.byteLength,
            contentType: null,
            raw: {},
          },
        },
      ],
    },
    { executionId: EXECUTION_ID, outputBucket: BUCKET },
  )[0];
  if (!reference) throw new Error("fixture must generate one checked output reference");
  return reference;
}

function withoutSize(reference: OutputDownloadReference): OutputDownloadReference {
  return { ...reference, size: null };
}

async function expectCode(promise: Promise<unknown>, code: OutputArtifactErrorCode): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "OutputArtifactError", code });
}

describe("verified output text and JSON previews", () => {
  it("fetches the exact reference without project injection and keeps XSS as textContent", async () => {
    const text = '<img src=x onerror="globalThis.pwned = true"><script>globalThis.pwned = true</script>';
    const bytes = encoder.encode(text);
    const reference = await referenceFor(bytes);
    const response = byteResponse(bytes, "text/plain; charset=utf-8", {
      "X-Internal-URL": "http://storage.internal/private",
      "X-Internal-Credential": "must-not-be-returned",
    });
    const { fetcher, calls } = responseFetch(response);
    const controller = new AbortController();

    const artifact = await fetchOutputArtifact(reference, {
      fetch: fetcher,
      signal: controller.signal,
      maxBytes: 1024,
      crypto: webcrypto,
    });

    expect(artifact).toMatchObject({ reference, size: bytes.byteLength, sha256: reference.sha256 });
    expect(artifact.preview).toEqual({ kind: "text", mediaType: "text/plain", text });
    expect(Object.isFrozen(artifact.reference)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe(reference.url);
    expect(calls[0]?.input).not.toContain("project_id");
    expect(calls[0]?.init).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    expect(calls[0]?.init).not.toHaveProperty("headers");
    expect(calls[0]?.init).not.toHaveProperty("body");
    expect(JSON.stringify(calls[0])).not.toContain("project_id");
    expect(artifact).not.toHaveProperty("headers");
    expect(JSON.stringify(artifact)).not.toContain("must-not-be-returned");
    expect(JSON.stringify(artifact)).not.toContain("storage.internal");

    const rendered = document.createElement("pre");
    if (artifact.preview.kind !== "text") throw new Error("text preview expected");
    rendered.textContent = artifact.preview.text;
    expect(rendered.textContent).toBe(text);
    expect(rendered.querySelector("img, script, [onerror]")).toBeNull();
    expect((globalThis as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it("accepts bounded structured JSON and returns source text rather than executable objects or markup", async () => {
    const text = '{"html":"<script>not-executed</script>","ok":true}';
    const bytes = encoder.encode(text);
    const reference = await referenceFor(bytes, "result.json");
    const { fetcher, calls } = responseFetch(byteResponse(bytes, "application/ld+json; charset=utf-8"));

    const artifact = await fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto });

    expect(artifact.preview).toEqual({ kind: "json", mediaType: "application/ld+json", text });
    expect(artifact.preview).not.toHaveProperty("html");
    expect(artifact.preview).not.toHaveProperty("value");
    expect(calls[0]?.input).toBe(reference.url);
  });

  it("rejects malformed JSON without exposing a preview or retained download", async () => {
    const bytes = encoder.encode("{not-json}");
    const reference = await referenceFor(bytes, "broken.json");
    const { fetcher } = responseFetch(byteResponse(bytes, "application/json"));

    await expectCode(fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto }), "invalid_json");
  });
});

describe("reference and byte verification fail closed", () => {
  it("raises typed hash_mismatch and never returns content or a download link for changed bytes", async () => {
    const expected = encoder.encode("safe");
    const actual = encoder.encode("evil");
    const reference = await referenceFor(expected);
    const { fetcher } = responseFetch(byteResponse(actual));

    await expectCode(fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto }), "hash_mismatch");
  });

  it("rejects changed bucket or key fields before any fetch", async () => {
    const reference = await referenceFor(encoder.encode("bounded"));
    const variants: OutputDownloadReference[] = [
      { ...reference, bucket: "attacker-controlled-output" },
      { ...reference, key: `runs/${EXECUTION_ID}/${STEP}/changed.txt` },
      { ...reference, query: { ...reference.query, project_id: "another-project" } } as OutputDownloadReference,
    ];

    for (const variant of variants) {
      const { fetcher, calls } = responseFetch(byteResponse(encoder.encode("bounded")));
      await expectCode(fetchOutputArtifact(variant, { fetch: fetcher, crypto: webcrypto }), "invalid_reference");
      expect(calls).toEqual([]);
    }
  });

  it("does not accept an arbitrary string URL or a substituted absolute URL", async () => {
    const bytes = encoder.encode("bounded");
    const reference = await referenceFor(bytes);
    const stringUrl = reference.url as unknown as OutputDownloadReference;
    const absolute = { ...reference, url: `https://example.invalid${reference.url}` };

    for (const candidate of [stringUrl, absolute]) {
      const { fetcher, calls } = responseFetch(byteResponse(bytes));
      await expectCode(fetchOutputArtifact(candidate, { fetch: fetcher, crypto: webcrypto }), "invalid_reference");
      expect(calls).toEqual([]);
    }
  });

  it("refuses a declared oversized body before reading and enforces Content-Length", async () => {
    const bytes = encoder.encode("12345");
    const reference = withoutSize(await referenceFor(bytes));
    const { fetcher } = responseFetch(byteResponse(bytes, "text/plain", { "Content-Length": "5" }));

    await expectCode(
      fetchOutputArtifact(reference, { fetch: fetcher, maxBytes: 4, crypto: webcrypto }),
      "byte_cap_exceeded",
    );
  });

  it("stops a chunked response as soon as streamed bytes cross the cap", async () => {
    const chunks = [encoder.encode("12"), encoder.encode("34"), encoder.encode("56")];
    let cancelled = false;
    let nextChunk = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunks[nextChunk++]);
      },
      cancel() {
        cancelled = true;
      },
    });
    const allBytes = encoder.encode("123456");
    const reference = withoutSize(await referenceFor(allBytes));
    const response = new Response(stream, { headers: { "Content-Type": "text/plain" } });
    const { fetcher } = responseFetch(response);

    await expectCode(
      fetchOutputArtifact(reference, { fetch: fetcher, maxBytes: 5, crypto: webcrypto }),
      "byte_cap_exceeded",
    );
    expect(cancelled).toBe(true);
  });

  it("rejects a body whose actual count disagrees with Content-Length", async () => {
    const bytes = encoder.encode("abc");
    const reference = withoutSize(await referenceFor(bytes));
    const { fetcher } = responseFetch(byteResponse(bytes, "text/plain", { "Content-Length": "2" }));

    await expectCode(fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto }), "content_length_mismatch");
  });

  it("rejects a body whose actual count disagrees with generated provenance size", async () => {
    const bytes = encoder.encode("abc");
    const reference = { ...(await referenceFor(bytes)), size: 4 };
    const { fetcher } = responseFetch(byteResponse(bytes));

    await expectCode(fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto }), "size_mismatch");
  });

  it("forwards cancellation and preserves AbortError without returning bytes", async () => {
    const reference = await referenceFor(encoder.encode("pending"));
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as typeof fetch;

    const pending = fetchOutputArtifact(reference, { fetch: fetcher, signal: controller.signal, crypto: webcrypto });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(seenSignal).toBe(controller.signal);
  });

  it("rejects invalid UTF-8 instead of inserting replacement characters", async () => {
    const bytes = Uint8Array.from([0xc3, 0x28]);
    const reference = await referenceFor(bytes);
    const { fetcher } = responseFetch(byteResponse(bytes));

    await expectCode(fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto }), "invalid_utf8");
  });
});

describe("unsupported content is metadata-only after verification", () => {
  it("fails closed on a content type that contradicts the generated JSON key", async () => {
    const bytes = encoder.encode('{"safe":true}');
    const reference = await referenceFor(bytes, "result.json");
    const { fetcher } = responseFetch(byteResponse(bytes, "text/plain"));

    const artifact = await fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto });

    expect(artifact.preview).toEqual({
      kind: "unsupported_preview",
      mediaType: "text/plain",
      reason: "content_type_mismatch",
    });
    expect(artifact.preview).not.toHaveProperty("text");
    expect(artifact.reference).toEqual(reference);
  });

  it("keeps binary downloads free of text, blob URLs, data URIs and inline image previews", async () => {
    const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]);
    const reference = await referenceFor(bytes, "archive.zip");
    const { fetcher } = responseFetch(byteResponse(bytes, "application/zip"));

    const artifact = await fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto });

    expect(artifact.preview).toEqual({
      kind: "unsupported_preview",
      mediaType: "application/zip",
      reason: "unsupported_media_type",
    });
    expect(artifact.preview).not.toHaveProperty("text");
    expect(artifact.preview).not.toHaveProperty("url");
    expect(artifact.preview).not.toHaveProperty("html");
    expect(JSON.stringify(artifact.preview)).not.toMatch(/blob:|data:/i);
    expect(artifact.reference.url).toBe(reference.url);
    expect(artifact.size).toBe(bytes.byteLength);
    expect(artifact.sha256).toBe(reference.sha256);
  });

  it("uses metadata-only preview when the response has no content type", async () => {
    const bytes = encoder.encode("unknown media");
    const reference = await referenceFor(bytes);
    const { fetcher } = responseFetch(byteResponse(bytes, null));

    const artifact = await fetchOutputArtifact(reference, { fetch: fetcher, crypto: webcrypto });

    expect(artifact.preview).toEqual({ kind: "unsupported_preview", mediaType: null, reason: "content_type_missing" });
    expect(artifact.preview).not.toHaveProperty("text");
  });
});
