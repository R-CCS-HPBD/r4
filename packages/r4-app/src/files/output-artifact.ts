import type { OutputDownloadReference } from "../workflows";

export const DEFAULT_OUTPUT_ARTIFACT_MAX_BYTES = 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/;

export type OutputArtifactErrorCode =
  | "invalid_reference"
  | "invalid_max_bytes"
  | "crypto_unavailable"
  | "http_error"
  | "content_length_invalid"
  | "content_length_mismatch"
  | "size_mismatch"
  | "byte_cap_exceeded"
  | "hash_mismatch"
  | "invalid_utf8"
  | "invalid_json";

export class OutputArtifactError extends Error {
  readonly code: OutputArtifactErrorCode;

  constructor(code: OutputArtifactErrorCode, message: string) {
    super(message);
    this.name = "OutputArtifactError";
    this.code = code;
  }
}

export interface OutputArtifactCrypto {
  subtle: Pick<SubtleCrypto, "digest">;
}

export interface FetchOutputArtifactOptions {
  fetch: typeof fetch;
  signal?: AbortSignal;
  /** Applies to the entire response, including metadata-only downloads. */
  maxBytes?: number;
  /** Defaults to the browser's Web Crypto provider; injectable for hermetic tests. */
  crypto?: OutputArtifactCrypto;
}

export type UnsupportedPreviewReason =
  | "content_type_missing"
  | "content_type_mismatch"
  | "unsupported_media_type";

export type OutputArtifactPreview =
  | {
      kind: "text" | "json";
      mediaType: string;
      /** Assign with textContent; this is never markup or executable JSON. */
      text: string;
    }
  | {
      kind: "unsupported_preview";
      mediaType: string | null;
      reason: UnsupportedPreviewReason;
    };

export interface VerifiedOutputArtifact {
  /** Retained for an owner-mediated download only after the byte hash matched. */
  readonly reference: OutputDownloadReference;
  /** Actual response byte count, independently confirmed against declared sizes. */
  readonly size: number;
  /** Actual SHA-256, equal to the generated reference's expected digest. */
  readonly sha256: string;
  readonly preview: OutputArtifactPreview;
}

function invalidReference(): never {
  throw new OutputArtifactError("invalid_reference", "Output reference is not an exact generated same-origin reference");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validSize(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function checkReferenceScalars(reference: OutputDownloadReference): void {
  if (reference.method !== "GET") invalidReference();
  if (!nonEmpty(reference.executionId) || !nonEmpty(reference.step)) invalidReference();
  if (!nonEmpty(reference.bucket) || !nonEmpty(reference.key)) invalidReference();
  if (typeof reference.sha256 !== "string" || !SHA256.test(reference.sha256)) invalidReference();
  if (!validSize(reference.size)) invalidReference();
}

function encodedKey(key: string): string | null {
  const parts = key.split("/");
  const unsafe = key.startsWith("/") || key.includes("\0") || parts.some((part) => !part || part === "." || part === "..");
  if (unsafe) return null;
  return parts.map((part) => encodeURIComponent(part)).join("/");
}

function checkReferenceLocation(reference: OutputDownloadReference): void {
  const encoded = encodedKey(reference.key);
  if (encoded === null) invalidReference();
  const path = `/gw/files/download/${encoded}`;
  const url = `${path}?bucket=${encodeURIComponent(reference.bucket)}`;
  if (reference.path !== path || reference.url !== url) invalidReference();
  if (!isRecord(reference.query) || Object.keys(reference.query).length !== 1) invalidReference();
  if (reference.query.bucket !== reference.bucket) invalidReference();
}

function checkedReference(reference: OutputDownloadReference): OutputDownloadReference {
  if (!isRecord(reference)) invalidReference();
  checkReferenceScalars(reference);
  checkReferenceLocation(reference);
  return Object.freeze({
    method: "GET",
    executionId: reference.executionId,
    step: reference.step,
    bucket: reference.bucket,
    key: reference.key,
    path: reference.path,
    query: Object.freeze({ bucket: reference.bucket }),
    url: reference.url,
    sha256: reference.sha256,
    size: reference.size,
  });
}

function checkedMaxBytes(value: number | undefined): number {
  const maximum = value ?? DEFAULT_OUTPUT_ARTIFACT_MAX_BYTES;
  if (!Number.isSafeInteger(maximum) || maximum < 0) {
    throw new OutputArtifactError("invalid_max_bytes", "maxBytes must be a non-negative safe integer");
  }
  return maximum;
}

function checkedCrypto(provider: OutputArtifactCrypto | undefined): OutputArtifactCrypto {
  const selected = provider ?? globalThis.crypto;
  if (!selected?.subtle || typeof selected.subtle.digest !== "function") {
    throw new OutputArtifactError("crypto_unavailable", "Web Crypto SHA-256 is unavailable");
  }
  return selected;
}

function cancelResponse(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => undefined);
}

function responseFailure(response: Response, code: OutputArtifactErrorCode, message: string): never {
  cancelResponse(response);
  throw new OutputArtifactError(code, message);
}

function responseContentLength(response: Response, reference: OutputDownloadReference, maxBytes: number): number | null {
  const raw = response.headers?.get("content-length");
  if (raw === null || raw === undefined) return null;
  if (!/^\d+$/.test(raw)) {
    return responseFailure(response, "content_length_invalid", "Download Content-Length is not a non-negative integer");
  }
  const length = Number(raw);
  if (!Number.isSafeInteger(length)) {
    return responseFailure(response, "content_length_invalid", "Download Content-Length is too large to verify safely");
  }
  if (length > maxBytes) {
    return responseFailure(response, "byte_cap_exceeded", "Download exceeds the configured byte cap");
  }
  if (reference.size !== null && reference.size !== length) {
    return responseFailure(response, "content_length_mismatch", "Download Content-Length differs from the reference size");
  }
  return length;
}

function joinChunks(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readStream(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > maxBytes - size) {
        await reader.cancel().catch(() => undefined);
        throw new OutputArtifactError("byte_cap_exceeded", "Streamed download exceeds the configured byte cap");
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return joinChunks(chunks, size);
}

async function readBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  // A null Fetch body is the empty-body case; never fall back to an unbounded arrayBuffer() read.
  if (!response.body) return new Uint8Array();
  return readStream(response, maxBytes);
}

function checkActualSize(bytes: Uint8Array, reference: OutputDownloadReference, contentLength: number | null): void {
  if (contentLength !== null && contentLength !== bytes.byteLength) {
    throw new OutputArtifactError("content_length_mismatch", "Download byte count differs from Content-Length");
  }
  if (reference.size !== null && reference.size !== bytes.byteLength) {
    throw new OutputArtifactError("size_mismatch", "Download byte count differs from the generated reference");
  }
}

async function sha256(crypto: OutputArtifactCrypto, bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OutputArtifactError("invalid_utf8", "Text preview requires valid UTF-8 bytes");
  }
}

function checkJson(text: string): void {
  try {
    JSON.parse(text);
  } catch {
    throw new OutputArtifactError("invalid_json", "JSON preview requires a valid JSON document");
  }
}

function responseMediaType(response: Response): string | null {
  const raw = response.headers?.get("content-type");
  if (!raw) return null;
  const separator = raw.indexOf(";");
  const mediaType = (separator < 0 ? raw : raw.slice(0, separator)).trim().toLowerCase();
  return mediaType || null;
}

function expectedPreviewKind(key: string): "text" | "json" | null {
  const lower = key.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".txt")) return "text";
  return null;
}

function supportedPreviewKind(mediaType: string): "text" | "json" | null {
  if (mediaType === "text/plain") return "text";
  if (mediaType === "application/json") return "json";
  if (mediaType.startsWith("application/") && mediaType.endsWith("+json")) return "json";
  return null;
}

function unsupportedPreview(
  mediaType: string | null,
  reason: UnsupportedPreviewReason,
): OutputArtifactPreview {
  return { kind: "unsupported_preview", mediaType, reason };
}

function previewBytes(reference: OutputDownloadReference, response: Response, bytes: Uint8Array): OutputArtifactPreview {
  const mediaType = responseMediaType(response);
  if (mediaType === null) return unsupportedPreview(null, "content_type_missing");
  const expected = expectedPreviewKind(reference.key);
  const supported = supportedPreviewKind(mediaType);
  if (supported === null) {
    const reason = expected === null ? "unsupported_media_type" : "content_type_mismatch";
    return unsupportedPreview(mediaType, reason);
  }
  if (expected !== null && expected !== supported) {
    return unsupportedPreview(mediaType, "content_type_mismatch");
  }
  const text = decodeUtf8(bytes);
  if (supported === "json") checkJson(text);
  return { kind: supported, mediaType, text };
}

/**
 * Fetches and verifies one generated workflow-output reference. Access remains
 * an owner/server decision on every GET; a browser hash match neither grants
 * access nor establishes workflow execution provenance.
 */
export async function fetchOutputArtifact(
  reference: OutputDownloadReference,
  options: FetchOutputArtifactOptions,
): Promise<VerifiedOutputArtifact> {
  options.signal?.throwIfAborted();
  const checked = checkedReference(reference);
  const maxBytes = checkedMaxBytes(options.maxBytes);
  const crypto = checkedCrypto(options.crypto);
  if (checked.size !== null && checked.size > maxBytes) {
    throw new OutputArtifactError("byte_cap_exceeded", "Reference size exceeds the configured byte cap");
  }
  const response = await options.fetch(checked.url, {
    method: "GET",
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: options.signal,
  });
  if (!response.ok) {
    return responseFailure(response, "http_error", `Owner download failed with HTTP status ${response.status}`);
  }
  const contentLength = responseContentLength(response, checked, maxBytes);
  const bytes = await readBytes(response, maxBytes);
  checkActualSize(bytes, checked, contentLength);
  const digest = await sha256(crypto, bytes);
  if (digest !== checked.sha256) {
    throw new OutputArtifactError("hash_mismatch", "Downloaded bytes do not match the generated reference SHA-256");
  }
  return Object.freeze({ reference: checked, size: bytes.byteLength, sha256: digest, preview: previewBytes(checked, response, bytes) });
}
