/**
 * Read-only access to the schema-v1 media review bundles saved by the console.
 *
 * Listing and downloading stay behind the authenticated gateway. A bad object
 * is returned as a row error so one malformed review cannot hide the others;
 * this module never writes, repairs, or synthesizes a saved review.
 */

import { gatewayFetch } from "./gateway";
import type { MediaReviewSource } from "./mediaReviewDraft";

export const MEDIA_REVIEW_PREFIX = "reviews/";

export interface MediaReviewRecord {
  schema_version: 1;
  note: string;
  execution_id: string | null;
  source: MediaReviewSource;
  bucket: string | null;
  key: string | null;
  etag: string | null;
  size: number | null;
  sha256: string | null;
  manifest_sha256: string | null;
  media_source: string;
  content_hash_checked: "server_attested" | false;
  server_attested: boolean | null;
  verification_status: string;
  reviewer: string;
  reviewed_at: string;
  [field: string]: unknown;
}

export interface MediaReviewHistoryOptions {
  fetch?: typeof gatewayFetch;
  signal?: AbortSignal;
  /** Return only records belonging to this execution; omit for bucket history. */
  executionId?: string | null;
}

export type MediaReviewHistoryEntry =
  | { key: string; record: MediaReviewRecord; error?: never }
  | { key: string; error: string; record?: never };

interface ReviewListPage {
  keys: string[];
  nextToken: string | null;
}

type JsonObject = Record<string, unknown>;

function malformed(detail: string): never {
  throw new Error(`Malformed media review record: ${detail}`);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(object: JsonObject, field: string): void {
  if (typeof object[field] !== "string") malformed(`${field} must be a string`);
}

function nullableString(object: JsonObject, field: string): void {
  const value = object[field];
  if (value !== null && typeof value !== "string") {
    malformed(`${field} must be a string or null`);
  }
}

function validateSource(value: unknown): void {
  if (!isObject(value)) malformed("source must be an object");
  requireString(value, "bucket");
  requireString(value, "key");
}

function validateStrings(object: JsonObject, fields: string[], nullable: boolean): void {
  for (const field of fields) {
    if (nullable) nullableString(object, field);
    else requireString(object, field);
  }
}

function validatePlayedFields(object: JsonObject): void {
  validateStrings(object, ["bucket", "key", "etag", "sha256", "manifest_sha256"], true);
  const size = object.size;
  if (size !== null && (typeof size !== "number" || !Number.isFinite(size))) {
    malformed("size must be a finite number or null");
  }
}

function validateReviewedAt(value: unknown): void {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    malformed("reviewed_at must be a valid date-time string");
  }
}

function validateVerificationFields(object: JsonObject): void {
  if (object.content_hash_checked !== false && object.content_hash_checked !== "server_attested") {
    malformed("content_hash_checked must be false or 'server_attested'");
  }
  const attested = object.server_attested;
  if (attested !== null && typeof attested !== "boolean") {
    malformed("server_attested must be a boolean or null");
  }
  requireString(object, "verification_status");
}

/** Validate and return one saved schema-v1 object without changing its fields. */
export function parseMediaReviewRecord(value: unknown): MediaReviewRecord {
  if (!isObject(value)) malformed("record must be an object");
  if (value.schema_version !== 1) malformed("schema_version must be 1");
  validateStrings(value, ["note", "media_source", "reviewer"], false);
  validateStrings(value, ["execution_id"], true);
  validateSource(value.source);
  validatePlayedFields(value);
  validateVerificationFields(value);
  validateReviewedAt(value.reviewed_at);
  return value as MediaReviewRecord;
}

/** Parse exactly one JSONL object; blank lines around it are harmless. */
export function parseMediaReviewJsonl(text: string): MediaReviewRecord {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length !== 1) malformed("JSONL must contain exactly one object");
  let value: unknown;
  try {
    value = JSON.parse(lines[0]);
  } catch {
    malformed("JSONL is not valid JSON");
  }
  return parseMediaReviewRecord(value);
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/%20/g, "+");
}

function encodeKey(key: string): string {
  return key.split("/").map(encodePathSegment).join("/");
}

/** Build a same-origin download link for the immutable JSONL record. */
export function mediaReviewDownloadUrl(bucket: string, key: string): string {
  return `/gw/files/download/${encodeKey(key)}?bucket=${encodeQueryValue(bucket)}`;
}

function parseListedKey(value: unknown, index: number): string {
  if (!isObject(value) || typeof value.key !== "string") {
    throw new Error(`Review history listing failed: objects[${index}].key must be a string`);
  }
  if (!value.key.startsWith(MEDIA_REVIEW_PREFIX)) {
    throw new Error(`Review history listing failed: key outside reviews/: ${value.key}`);
  }
  return value.key;
}

function parseNextToken(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new Error("Review history listing failed: next_token must be a string or null");
  }
  return value;
}

function parseListPage(value: unknown): ReviewListPage {
  if (!isObject(value) || !Array.isArray(value.objects)) {
    throw new Error("Review history listing failed: objects must be an array");
  }
  const keys = value.objects.map(parseListedKey)
    .filter((key) => key.endsWith(".jsonl"));
  return { keys, nextToken: parseNextToken(value.next_token) };
}

function reviewListingPrefix(options: MediaReviewHistoryOptions): string {
  const executionId = options.executionId?.trim();
  return executionId
    ? `${MEDIA_REVIEW_PREFIX}${encodeURIComponent(executionId)}/`
    : MEDIA_REVIEW_PREFIX;
}

async function readListPage(
  bucket: string,
  token: string | null,
  options: MediaReviewHistoryOptions,
): Promise<ReviewListPage> {
  const params = new URLSearchParams({ bucket, prefix: reviewListingPrefix(options) });
  if (token) params.set("token", token);
  const fetchImpl = options.fetch ?? gatewayFetch;
  const response = await fetchImpl(`/gw/files/list?${params.toString()}`, { signal: options.signal });
  if (!response.ok) {
    throw new Error(`Review history listing failed: HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Review history listing failed: response must be valid JSON");
  }
  return parseListPage(body);
}

async function listReviewKeys(
  bucket: string,
  options: MediaReviewHistoryOptions,
): Promise<string[]> {
  const keys: string[] = [];
  const seenTokens = new Set<string>();
  let token: string | null = null;
  do {
    const page = await readListPage(bucket, token, options);
    keys.push(...page.keys);
    token = page.nextToken;
    if (token && seenTokens.has(token)) {
      throw new Error("Review history listing failed: repeated continuation token");
    }
    if (token) seenTokens.add(token);
  } while (token);
  return keys;
}

function rowError(key: string, error: unknown): MediaReviewHistoryEntry {
  const detail = error instanceof Error ? error.message : String(error);
  return { key, error: detail };
}

async function readReview(
  bucket: string,
  key: string,
  options: MediaReviewHistoryOptions,
): Promise<MediaReviewHistoryEntry> {
  const fetchImpl = options.fetch ?? gatewayFetch;
  try {
    const response = await fetchImpl(mediaReviewDownloadUrl(bucket, key), { signal: options.signal });
    if (!response.ok) return rowError(key, `Review download failed: HTTP ${response.status}`);
    return { key, record: parseMediaReviewJsonl(await response.text()) };
  } catch (error) {
    return rowError(key, error);
  }
}

/** List saved JSONL reviews, optionally scoped to one execution, and read each selected record once. */
export async function listMediaReviewHistory(
  bucket: string,
  options: MediaReviewHistoryOptions = {},
): Promise<MediaReviewHistoryEntry[]> {
  const selectedBucket = bucket.trim();
  if (!selectedBucket) throw new Error("A non-empty project bucket is required for review history.");
  const executionId = options.executionId?.trim();
  const keys = await listReviewKeys(selectedBucket, options);
  const scopedKeys = executionId
    ? keys.filter((key) => key.startsWith(reviewListingPrefix(options)))
    : keys;
  const entries: MediaReviewHistoryEntry[] = [];
  for (const key of scopedKeys) entries.push(await readReview(selectedBucket, key, options));
  return executionId
    ? entries.filter((entry) => entry.record?.execution_id === executionId)
    : entries;
}

/** Fetch-named alias matching the other companion clients. */
export const fetchMediaReviewHistory = listMediaReviewHistory;
