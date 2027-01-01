/**
 * Client for the server-verified browser-playable derivative lookup.
 *
 * The app's same-origin transport carries the authenticated request to the
 * Gateway. UMRS owns verification and storage; this module never fetches
 * media bytes, creates object keys, or infers a derivative from the source.
 */

import type { ApiFetch } from "../types";

export interface PlayableVerification {
  manifest_sha256?: string | null;
  server_attested?: boolean | null;
  [key: string]: unknown;
}

export interface PlayableDerivative {
  key: string;
  bucket?: string | null;
  content_type?: string | null;
  etag?: string | null;
  size?: number | null;
  sha256?: string | null;
  verification?: PlayableVerification | null;
  [key: string]: unknown;
}

export type PlayableOriginal = PlayableDerivative;

export interface MediaPlayable {
  playable: true;
  status?: "playable";
  original?: PlayableOriginal;
  derivative: PlayableDerivative;
  verification?: PlayableVerification | null;
  [key: string]: unknown;
}

export interface MediaNotPlayable {
  playable: false;
  status?: "not_playable";
  reason?: string | null;
  reason_code?: string | null;
  original?: PlayableOriginal;
  derivative?: never;
  [key: string]: unknown;
}

export type MediaPlayableResult = MediaPlayable | MediaNotPlayable;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(detail: string): never {
  throw new Error(`Media playable lookup failed: malformed response: ${detail}`);
}

function optionalText(value: unknown, field: string): void {
  if (value !== undefined && value !== null && typeof value !== "string") {
    malformed(`${field} must be a string.`);
  }
}

function requiredKey(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    malformed(`response has no ${field} key.`);
  }
  return value;
}

function validateStatus(value: unknown): void {
  if (value !== undefined && value !== "playable" && value !== "not_playable") {
    malformed("status must be 'playable' or 'not_playable'.");
  }
}

function validatePlayableFlag(value: unknown): void {
  if (value !== undefined && typeof value !== "boolean") {
    malformed("playable flag must be a boolean.");
  }
}

function readPlayableStatus(payload: JsonRecord): boolean {
  const status = payload.status;
  const flag = payload.playable;
  validateStatus(status);
  validatePlayableFlag(flag);
  if (status === undefined && flag === undefined) malformed("response has no playable status.");
  if (status !== undefined && flag !== undefined && (status === "playable") !== flag) {
    malformed("response has conflicting playable status.");
  }
  return typeof flag === "boolean" ? flag : status === "playable";
}

function verificationOf(payload: JsonRecord): PlayableVerification | null | undefined {
  const verification = payload.verification;
  if (verification === undefined || verification === null) return verification;
  if (!isRecord(verification)) malformed("verification must be an object.");
  optionalText(verification.manifest_sha256, "verification.manifest_sha256");
  const attested = verification.server_attested;
  if (attested !== undefined && attested !== null && typeof attested !== "boolean") {
    malformed("verification.server_attested must be a boolean.");
  }
  return verification as PlayableVerification;
}

function candidateOf(payload: JsonRecord, field: "original" | "derivative"): JsonRecord {
  const candidate = payload[field] === undefined && field === "derivative" ? payload : payload[field];
  if (!isRecord(candidate)) malformed(`response has no ${field} object.`);
  requiredKey(candidate.key, field);
  for (const name of ["bucket", "content_type", "etag", "sha256"]) {
    optionalText(candidate[name], `${field}.${name}`);
  }
  if (candidate.size !== undefined && candidate.size !== null && typeof candidate.size !== "number") {
    malformed(`${field}.size must be a number.`);
  }
  return candidate;
}

function originalOf(payload: JsonRecord): PlayableOriginal | undefined {
  if (payload.original === undefined) return undefined;
  const original = candidateOf(payload, "original");
  const verification = verificationOf(original);
  return {
    ...original,
    ...(verification === undefined ? {} : { verification }),
  } as PlayableOriginal;
}

/** Older playable responses keep the derivative's attestation at the top level. */
function derivativeOf(payload: JsonRecord): PlayableDerivative {
  const derivative = candidateOf(payload, "derivative");
  const verification = derivative.verification === undefined
    ? verificationOf(payload)
    : verificationOf(derivative);
  return {
    ...derivative,
    ...(verification === undefined ? {} : { verification }),
  } as PlayableDerivative;
}

function notPlayableResult(payload: JsonRecord): MediaNotPlayable {
  optionalText(payload.reason, "reason");
  optionalText(payload.reason_code, "reason_code");
  const original = originalOf(payload);
  const result = {
    ...payload,
    playable: false,
    ...(original === undefined ? {} : { original }),
  } as MediaNotPlayable;
  // A negative answer must not expose a candidate as though it were verified.
  delete result.derivative;
  return result;
}

/** Validate and retain the server's response without deriving provenance. */
export function parseMediaPlayableResponse(payload: unknown): MediaPlayableResult {
  if (!isRecord(payload)) malformed("response is not a JSON object.");
  if (!readPlayableStatus(payload)) return notPlayableResult(payload);
  const original = originalOf(payload);
  return {
    ...payload,
    playable: true,
    ...(original === undefined ? {} : { original }),
    derivative: derivativeOf(payload),
  } as MediaPlayable;
}

function assertRequestedSource(result: MediaPlayableResult, bucket: string, key: string): void {
  if (
    result.playable &&
    result.original !== undefined &&
    (result.original.bucket !== bucket || result.original.key !== key)
  ) {
    throw new Error("Media playable lookup failed: response original does not match the requested source.");
  }
}

/** Match Python's urlencode query values, including '+' for spaces. */
function encodeQueryValue(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/%20/g, "+");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException("The media playable lookup was aborted", "AbortError");
}

/** Look up a verified playable copy through the authenticated same-origin app transport. */
export async function fetchMediaPlayable(
  fetch: ApiFetch,
  bucket: string,
  key: string,
  signal?: AbortSignal,
): Promise<MediaPlayableResult> {
  throwIfAborted(signal);
  if (typeof bucket !== "string" || bucket.length === 0 || typeof key !== "string" || key.length === 0) {
    throw new Error("Media playable lookup requires non-empty bucket and key.");
  }
  const query = `bucket=${encodeQueryValue(bucket)}&key=${encodeQueryValue(key)}`;
  const response = await fetch(`/gw/media/playable?${query}`, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`Media playable lookup failed: ${response.status}`);
  const body = await response.text();
  throwIfAborted(signal);
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error("Media playable lookup failed: malformed response: invalid JSON.", { cause: error });
  }
  const result = parseMediaPlayableResponse(payload);
  assertRequestedSource(result, bucket, key);
  return result;
}
