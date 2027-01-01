/**
 * Browser-independent client for server-verified playback candidates.
 *
 * The lookup crosses the Gateway only. UMRS owns candidate verification and
 * storage; this module never transcodes, creates object keys, or fetches media.
 */

import { gatewayFetch } from "./gateway";

export interface PlayableVerification {
  manifest_sha256?: string | null;
  server_attested?: boolean | null;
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
  [key: string]: unknown;
}

export type MediaPlayableResult = MediaPlayable | MediaNotPlayable;

export interface MediaReviewLocation {
  bucket?: string | null;
  key?: string | null;
}

export interface MediaPlayableOptions {
  signal?: AbortSignal;
}

type JsonObject = Record<string, unknown>;
type PlayableStatus = "playable" | "not_playable";

/** Match Python's quote(value, safe="/") for a download path segment. */
function encodePathSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Match Python's urlencode query values, including '+' for spaces and encoded slashes. */
function encodeQueryValue(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/%20/g, "+");
}

/**
 * Build the same authenticated same-origin inline URL as the CLI.
 * Only a server-returned playback location should be passed here.
 */
export function buildMediaReviewUrl(derivative: MediaReviewLocation): string | null {
  if (!derivative.bucket || !derivative.key) return null;
  const key = derivative.key.split("/").map(encodePathSegment).join("/");
  const bucket = encodeQueryValue(derivative.bucket);
  return `/gw/files/download/${key}?bucket=${bucket}&disposition=inline`;
}

function malformed(detail: string): never {
  throw new Error(`Media playable lookup failed: malformed response: ${detail}`);
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateStatus(value: unknown): asserts value is PlayableStatus | undefined {
  if (value === undefined) return;
  if (value !== "playable" && value !== "not_playable") {
    malformed("status must be 'playable' or 'not_playable'.");
  }
}

function validatePlayableFlag(value: unknown): asserts value is boolean | undefined {
  if (value !== undefined && typeof value !== "boolean") {
    malformed("playable flag must be a boolean.");
  }
}

function validateOptionalText(
  value: unknown,
  field: string,
): asserts value is string | null | undefined {
  if (value !== undefined && value !== null && typeof value !== "string") {
    malformed(`${field} must be a string or null.`);
  }
}

/** Return true/false for the two wire forms, or null when status is absent. */
function readPlayableStatus(payload: JsonObject): boolean | null {
  const status = payload.status;
  const flag = payload.playable;
  validateStatus(status);
  validatePlayableFlag(flag);
  if (status === undefined && flag === undefined) return null;
  if (status !== undefined && flag !== undefined && (status === "playable") !== flag) {
    malformed("response has conflicting playable status.");
  }
  return flag ?? status === "playable";
}

function candidateOf(payload: JsonObject, name: "original" | "derivative"): PlayableDerivative {
  const candidate = payload[name] === undefined && name === "derivative" ? payload : payload[name];
  if (!isJsonObject(candidate)) malformed(`response has no ${name} key.`);
  if (typeof candidate.key !== "string" || !candidate.key) {
    malformed(`response has no ${name} key.`);
  }
  validateOptionalText(candidate.bucket, `${name}.bucket`);
  validateOptionalText(candidate.content_type, `${name}.content_type`);
  validateOptionalText(candidate.sha256, `${name}.sha256`);
  return candidate as PlayableDerivative;
}

function originalOf(payload: JsonObject): PlayableOriginal | undefined {
  return payload.original === undefined ? undefined : candidateOf(payload, "original");
}

/** Older playable responses keep the derivative's attestation at the top level. */
function derivativeWithVerification(
  candidate: PlayableDerivative,
  payload: JsonObject,
): PlayableDerivative {
  if (candidate.verification !== undefined || payload.verification === undefined) return candidate;
  return { ...candidate, verification: payload.verification as PlayableVerification | null };
}

function notPlayableResult(payload: JsonObject): MediaNotPlayable {
  validateOptionalText(payload.reason, "reason");
  validateOptionalText(payload.reason_code, "reason_code");
  const original = originalOf(payload);
  return {
    ...payload,
    playable: false,
    ...(original === undefined ? {} : { original }),
  } as MediaNotPlayable;
}

function parseResponse(payload: unknown): MediaPlayableResult {
  if (!isJsonObject(payload)) malformed("response is not a JSON object.");
  const playable = readPlayableStatus(payload);
  if (playable === null) malformed("response has no playable status.");
  if (!playable) return notPlayableResult(payload);
  const original = originalOf(payload);
  return {
    ...payload,
    playable: true,
    ...(original === undefined ? {} : { original }),
    derivative: derivativeWithVerification(candidateOf(payload, "derivative"), payload),
  } as MediaPlayable;
}

export interface MediaPlaybackSelection {
  candidate: PlayableDerivative;
  kind: "original" | "derivative";
  url: string;
}

function originalPlayback(
  result: MediaPlayableResult,
  canPlayType: (contentType: string) => string,
): MediaPlaybackSelection | null {
  const original = result.original;
  if (original?.verification?.server_attested !== true) return null;
  const url = buildMediaReviewUrl(original);
  const contentType = original.content_type;
  if (url === null || typeof contentType !== "string" || contentType.trim() === "") return null;
  const support = canPlayType(contentType);
  if (support === "" || support === "no") return null;
  return { candidate: original, kind: "original", url };
}

/** Prefer an attested original only when the browser reports support for its type. */
export function selectMediaPlayback(
  result: MediaPlayable,
  canPlayType: (contentType: string) => string,
): MediaPlaybackSelection;
export function selectMediaPlayback(
  result: MediaPlayableResult,
  canPlayType: (contentType: string) => string,
): MediaPlaybackSelection | null;
export function selectMediaPlayback(
  result: MediaPlayableResult,
  canPlayType: (contentType: string) => string,
): MediaPlaybackSelection | null {
  const original = originalPlayback(result, canPlayType);
  if (original !== null) return original;
  if (!result.playable) return null;
  const url = buildMediaReviewUrl(result.derivative);
  if (url === null) throw new Error("The verified derivative has no complete download location.");
  return { candidate: result.derivative, kind: "derivative", url };
}

function normalizedEtag(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const unquoted = trimmed.startsWith('"') && trimmed.endsWith('"')
    ? trimmed.slice(1, -1)
    : trimmed;
  return unquoted === "" ? null : unquoted;
}

function originalEtagMismatch(): Error {
  return new Error("The original media ETag changed or is missing; review aborted.");
}

/** Revalidate an original immediately before playback; derivatives need no extra request. */
export async function verifyMediaPlayback(
  selection: MediaPlaybackSelection,
  options: MediaPlayableOptions = {},
): Promise<MediaPlaybackSelection> {
  if (selection.kind !== "original") return selection;
  const init: RequestInit = {
    method: "HEAD",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  const response = await gatewayFetch(selection.url, init);
  if (!response.ok) {
    const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    throw new Error(`Original media ETag check failed: ${status}.`);
  }
  const expected = normalizedEtag(selection.candidate.etag);
  const current = normalizedEtag(response.headers.get("ETag"));
  if (expected === null || current === null || expected !== current) {
    throw originalEtagMismatch();
  }
  return selection;
}

export type PlayedMedia = Pick<MediaPlaybackSelection, "candidate" | "url">;

/**
 * Whether another object is stored now at the played location. Only a clear
 * answer counts: without an ETag to compare, or when the request fails, false.
 */
export async function mediaEtagChanged(played: PlayedMedia): Promise<boolean> {
  const expected = normalizedEtag(played.candidate.etag);
  if (expected === null) return false;
  try {
    const response = await gatewayFetch(played.url, { method: "HEAD" });
    const current = normalizedEtag(response.headers.get("ETag"));
    return response.ok && current !== null && current !== expected;
  } catch {
    return false;
  }
}

async function httpError(response: Response): Promise<Error> {
  const detail = (await response.text().catch(() => "")).trim().slice(0, 240);
  const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  return new Error(`Media playable lookup failed: ${status}${detail ? `: ${detail}` : ""}`);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    throw new Error("Media playable lookup failed: response is not valid JSON.", { cause: error });
  }
}

/** Look up verified playback candidates, preserving all server-provided metadata. */
export async function fetchMediaPlayable(
  bucket: string,
  key: string,
  options: MediaPlayableOptions = {},
): Promise<MediaPlayableResult> {
  const query = new URLSearchParams({ bucket, key });
  const path = `/gw/media/playable?${query}`;
  const response = options.signal === undefined
    ? await gatewayFetch(path)
    : await gatewayFetch(path, { signal: options.signal });
  if (!response.ok) throw await httpError(response);
  return parseResponse(await readJson(response));
}
