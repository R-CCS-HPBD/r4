/**
 * Project-bucket listings for the media browser.
 *
 * The server returns raw bucket keys and child prefixes. The one-level client
 * follows continuation tokens and concatenates those pages without flattening,
 * renaming, or recursively walking the tree; the recursive read below reuses it.
 */

import { HttpFailure } from "./format";
import { gatewayFetch } from "./gateway";
import { IncrementalSha256 } from "./sha256";

export interface MediaTreeObject {
  key: string;
  size?: number | null;
  last_modified?: string | null;
  etag?: string | null;
  provenance?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface MediaTreeEntry extends MediaTreeObject {
  bucket: string;
  is_dir: boolean;
}

export interface MediaTreeLevel {
  prefixes: string[];
  objects: MediaTreeObject[];
}

export interface MediaTreeOptions {
  provenance?: boolean;
  signal?: AbortSignal;
}

export interface UploadLookupEntry {
  /** Path relative to the selected local input root. */
  path: string;
  size: number;
  sha256: string;
}

export type UploadLookupState =
  | "absent"
  | "in_progress"
  | "present_verified"
  | "present_changed";

export interface UploadLookupResult {
  rel_path: string;
  state: UploadLookupState;
  size?: number | null;
  sha256?: string | null;
  [key: string]: unknown;
}

export interface UploadLookupOptions {
  rootLabel?: string;
  /** Durable intake batch to inspect; blank or omitted searches all batches. */
  batchId?: string | null;
  signal?: AbortSignal;
}

export interface DurableUploadOptions extends UploadLookupOptions {
  /** An existing server manifest (or a response containing one) to resume. */
  resumeManifest?: Record<string, unknown> | null;
  /** Receive the server manifest before any part or completion request. */
  onManifest?: (manifest: Record<string, unknown>) => void;
  /** Receive acknowledged bytes after the initial state and each uploaded part. */
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  /** Part size in bytes; the protocol maximum is 64 MiB. */
  partSize?: number;
}

const MAX_UPLOAD_PART_BYTES = 64 * 1024 * 1024;

interface MediaTreePage {
  prefixes: string[];
  objects: MediaTreeObject[];
  nextToken: string | null;
}

function malformed(detail: string): Error {
  return new Error(`malformed file listing: ${detail}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const UPLOAD_LOOKUP_STATES = new Set<string>([
  "absent",
  "in_progress",
  "present_verified",
  "present_changed",
]);

function malformedUploadLookup(detail: string): Error {
  return new Error(`malformed upload lookup: ${detail}`);
}

function parseUploadLookupResult(value: unknown, index: number): UploadLookupResult {
  if (!isRecord(value)) {
    throw malformedUploadLookup(`items[${index}] must be an object`);
  }
  if (typeof value.rel_path !== "string") {
    throw malformedUploadLookup(`items[${index}].rel_path must be a string`);
  }
  if (typeof value.state !== "string" || !UPLOAD_LOOKUP_STATES.has(value.state)) {
    throw malformedUploadLookup(`items[${index}].state is invalid`);
  }
  return value as UploadLookupResult;
}

async function readUploadLookup(response: Response): Promise<UploadLookupResult[]> {
  if (!response.ok) {
    throw new Error(`upload lookup request failed: HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw malformedUploadLookup("response must be valid JSON");
  }
  if (!isRecord(body) || !Array.isArray(body.items)) {
    throw malformedUploadLookup("items must be an array");
  }
  return body.items.map(parseUploadLookupResult);
}

function parseObject(value: unknown, index: number): MediaTreeObject {
  if (!isRecord(value)) {
    throw malformed(`objects[${index}] must be an object`);
  }
  if (typeof value.key !== "string") {
    throw malformed(`objects[${index}].key must be a string`);
  }
  const provenance = value.provenance;
  if (provenance !== undefined && provenance !== null && !isRecord(provenance)) {
    throw malformed(`objects[${index}].provenance must be an object or null`);
  }
  return value as MediaTreeObject;
}

function parsePrefixes(value: unknown): string[] {
  const entries = value ?? [];
  if (!Array.isArray(entries)) {
    throw malformed("prefixes must be an array");
  }
  return entries.map((prefix, index) => {
    if (typeof prefix !== "string") {
      throw malformed(`prefixes[${index}] must be a string`);
    }
    return prefix;
  });
}

function parseObjects(value: unknown): MediaTreeObject[] {
  const entries = value ?? [];
  if (!Array.isArray(entries)) {
    throw malformed("objects must be an array");
  }
  return entries.map(parseObject);
}

function parseNextToken(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    throw malformed("next_token must be a string or null");
  }
  return value;
}

function parsePage(value: unknown): MediaTreePage {
  if (!isRecord(value)) {
    throw malformed("level must be an object");
  }
  return {
    prefixes: parsePrefixes(value.prefixes),
    objects: parseObjects(value.objects),
    nextToken: parseNextToken(value.next_token),
  };
}

async function readPage(response: Response): Promise<MediaTreePage> {
  if (!response.ok) {
    throw new HttpFailure(`file listing request failed: HTTP ${response.status}`, response.status);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw malformed("response must be valid JSON");
  }
  return parsePage(body);
}

/**
 * List one folder level, following every server continuation page.
 *
 * `prefix` is sent exactly as supplied. Provenance is opt-in; object keys,
 * child prefixes, and provenance payloads are returned without transformation.
 */
export async function listMediaTree(
  bucket: string,
  prefix = "",
  options: MediaTreeOptions | boolean = {},
): Promise<MediaTreeLevel> {
  const provenance = typeof options === "boolean" ? options : options.provenance === true;
  const signal = typeof options === "boolean" ? undefined : options.signal;
  const params = new URLSearchParams({ bucket, prefix, delimiter: "/" });
  if (provenance) {
    params.set("fields", "provenance");
  }
  const level: MediaTreeLevel = { prefixes: [], objects: [] };
  const seenContinuationTokens = new Set<string>();
  while (true) {
    const response = await gatewayFetch(`/gw/files/list?${params.toString()}`, { signal });
    const page = await readPage(response);
    level.prefixes.push(...page.prefixes);
    level.objects.push(...page.objects);
    if (!page.nextToken) {
      return level;
    }
    if (seenContinuationTokens.has(page.nextToken)) {
      throw malformed("repeated continuation token");
    }
    seenContinuationTokens.add(page.nextToken);
    params.set("token", page.nextToken);
  }
}

/** Fetch-named alias for callers that use the other companion clients' style. */
export const fetchMediaTree = listMediaTree;

/**
 * Read a complete project-bucket subtree through the authenticated gateway.
 *
 * Objects retain their raw keys and metadata. Every child prefix is retained as
 * a directory entry and visited at most once, including when pages repeat a
 * prefix or a server response contains a cycle. Child prefixes must remain in
 * the requested subtree; an outside prefix makes the listing malformed.
 */
export async function listMediaTreeRecursive(
  bucket: string,
  prefix = "",
  options: MediaTreeOptions | boolean = {},
): Promise<MediaTreeEntry[]> {
  const entries: MediaTreeEntry[] = [];
  const visited = new Set<string>();

  const walk = async (currentPrefix: string): Promise<void> => {
    if (visited.has(currentPrefix)) {
      return;
    }
    visited.add(currentPrefix);
    const level = await listMediaTree(bucket, currentPrefix, options);
    for (const object of level.objects) {
      entries.push({ ...object, bucket, is_dir: false });
    }
    for (const childPrefix of level.prefixes) {
      if (!childPrefix.startsWith(prefix)) {
        throw malformed("child prefix outside requested subtree");
      }
      if (visited.has(childPrefix)) {
        continue;
      }
      entries.push({ bucket, key: childPrefix, is_dir: true });
      await walk(childPrefix);
    }
  };

  await walk(prefix);
  return entries;
}

/** Fetch-named alias for the recursive project-bucket read. */
export const fetchMediaTreeRecursive = listMediaTreeRecursive;

/**
 * Build object-identity references for selected files, retaining selection
 * order and duplicate basenames. Directory entries are not selectable files.
 */
export function buildMediaSelectionRefs(entries: readonly MediaTreeEntry[]): string[] {
  return entries
    .filter((entry) => !entry.is_dir)
    .map((entry) => `s3://${entry.bucket}/${entry.key}`);
}

/**
 * Look up server-side upload badges without sending file bytes or creating a
 * local job. The response entries retain all metadata supplied by the server.
 */
export async function lookupUploads(
  bucket: string,
  entries: UploadLookupEntry[],
  options: UploadLookupOptions | string = {},
): Promise<UploadLookupResult[]> {
  const rootLabel = typeof options === "string" ? options : (options.rootLabel ?? "root");
  const batchId = typeof options === "string" ? null : options.batchId?.trim() || null;
  const signal = typeof options === "string" ? undefined : options.signal;
  const results: UploadLookupResult[] = [];
  for (let offset = 0; offset < entries.length; offset += 1000) {
    signal?.throwIfAborted();
    const chunk = entries.slice(offset, offset + 1000);
    const response = await gatewayFetch("/gw/uploads/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        bucket,
        root_label: rootLabel,
        batch_id: batchId,
        items: chunk.map(({ path, size, sha256 }) => ({ rel_path: path, size, sha256 })),
      }),
    });
    results.push(...await readUploadLookup(response));
  }
  return results;
}

function uploadManifest(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error("malformed durable upload response: manifest must be an object");
  }
  const manifest = value.manifest;
  if (manifest !== undefined) {
    if (!isRecord(manifest)) {
      throw new Error("malformed durable upload response: manifest must be an object");
    }
    return manifest;
  }
  return value;
}

function uploadId(manifest: Record<string, unknown>): string {
  const id = manifest.manifest_id ?? manifest.upload_id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("upload manifest does not contain a manifest_id");
  }
  return id;
}

function alreadyPresent(response: Record<string, unknown>): boolean {
  if (response.status === "already_present" || response.already_present === true) {
    return true;
  }
  const manifest = response.manifest;
  return isRecord(manifest) && (
    manifest.status === "already_present" || manifest.already_present === true
  );
}

function verifiedUploadResponse(
  response: Record<string, unknown>,
): Record<string, unknown> | null {
  const manifest = isRecord(response.manifest) ? response.manifest : response;
  if (response.status !== "verified" && manifest.status !== "verified") return null;
  return { ...response, ...manifest, status: "verified", manifest };
}

async function readUploadResponse(
  response: Response,
  operation: string,
): Promise<Record<string, unknown>> {
  if (!response.ok) {
    throw new Error(`${operation} failed: HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`malformed durable upload response: ${operation} must be valid JSON`);
  }
  if (!isRecord(body)) {
    throw new Error(`malformed durable upload response: ${operation} must be an object`);
  }
  return body;
}

function receivedPartNumbers(body: Record<string, unknown>): Set<number> {
  const manifest = isRecord(body.manifest) ? body.manifest : body;
  const parts = manifest.received_parts ?? [];
  if (!Array.isArray(parts)) {
    throw new Error("malformed durable upload response: received_parts must be an array");
  }
  const received = new Set<number>();
  for (const part of parts) {
    if (!Number.isInteger(part) || (part as number) < 1) {
      throw new Error("malformed durable upload response: received part numbers must be positive integers");
    }
    received.add(part as number);
  }
  return received;
}

function receivedByteCount(
  received: Set<number>,
  size: number,
  partSize: number,
): number {
  let bytes = 0;
  for (const partNumber of received) {
    const offset = (partNumber - 1) * partSize;
    bytes += Math.max(0, Math.min(partSize, size - offset));
  }
  return bytes;
}

function validateResumeManifest(
  manifest: Record<string, unknown>,
  entry: UploadLookupEntry,
  bucket: string,
  key: string,
  batchId: string | null,
): void {
  if ((manifest.batch_id ?? null) !== batchId) {
    throw new Error("resume manifest batch_id does not match the requested batch");
  }
  const expected: Record<string, unknown> = {
    bucket,
    key,
    size: entry.size,
    sha256_declared: entry.sha256,
  };
  if (batchId !== null) expected.batch_id = batchId;
  for (const [field, value] of Object.entries(expected)) {
    if (manifest[field] !== value) {
      throw new Error(`resume manifest ${field} does not match the local entry`);
    }
  }
}

function uploadPartSize(manifest: Record<string, unknown>, requested: number): number {
  const partSize = manifest.part_size ?? requested;
  if (!Number.isInteger(partSize) || (partSize as number) <= 0 ||
      (partSize as number) > MAX_UPLOAD_PART_BYTES) {
    throw new Error(`partSize must be between 1 and ${MAX_UPLOAD_PART_BYTES} bytes`);
  }
  return partSize as number;
}

async function sha256Hex(blob: Blob): Promise<string> {
  const hash = new IncrementalSha256();
  hash.update(new Uint8Array(await blob.arrayBuffer()));
  return hash.digestHex();
}

async function uploadMissingParts(
  file: File,
  id: string,
  size: number,
  partSize: number,
  received: Set<number>,
  signal: AbortSignal | undefined,
  onProgress: DurableUploadOptions["onProgress"],
): Promise<void> {
  const expectedParts = Math.max(1, Math.ceil(size / partSize));
  let uploadedBytes = receivedByteCount(received, size, partSize);
  onProgress?.(uploadedBytes, size);
  for (let partNumber = 1; partNumber <= expectedParts; partNumber += 1) {
    signal?.throwIfAborted();
    if (received.has(partNumber)) continue;
    const offset = (partNumber - 1) * partSize;
    const part = file.slice(offset, Math.min(offset + partSize, size));
    const digest = await sha256Hex(part);
    signal?.throwIfAborted();
    const response = await gatewayFetch(
      `/gw/uploads/manifests/${encodeURIComponent(id)}/parts/${partNumber}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Part-SHA256": digest,
        },
        signal,
        body: part,
      },
    );
    if (!response.ok) {
      throw new Error(`upload part request failed: HTTP ${response.status}`);
    }
    uploadedBytes += part.size;
    onProgress?.(uploadedBytes, size);
  }
}

function reportUploadManifest(
  options: DurableUploadOptions,
  manifest: Record<string, unknown>,
): void {
  options.onManifest?.(manifest);
}

function requestedUploadPartSize(requested: number | undefined): number {
  const partSize = requested ?? MAX_UPLOAD_PART_BYTES;
  if (!Number.isInteger(partSize) || partSize <= 0 || partSize > MAX_UPLOAD_PART_BYTES) {
    throw new Error(`partSize must be between 1 and ${MAX_UPLOAD_PART_BYTES} bytes`);
  }
  return partSize;
}

async function createUploadManifest(
  bucket: string,
  file: File,
  entry: UploadLookupEntry,
  rootLabel: string,
  batchId: string | null,
  key: string,
  signal: AbortSignal | undefined,
): Promise<Record<string, unknown>> {
  const metadata: Record<string, unknown> = {
    bucket,
    key,
    size: entry.size,
    sha256_declared: entry.sha256,
    client_relpath: entry.path,
    root_label: rootLabel,
    client_mtime: file.lastModified / 1000,
  };
  if (batchId !== null) metadata.batch_id = batchId;
  return readUploadResponse(await gatewayFetch("/gw/uploads/manifests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify(metadata),
  }), "create upload manifest request");
}

/**
 * Create or resume one durable intake upload, sending only parts the server
 * has not acknowledged. The helper keeps no upload job or manifest state;
 * callers may retain a server manifest and pass it back to resume after a failure.
 */
export async function uploadDurableFile(
  bucket: string,
  file: File,
  entry: UploadLookupEntry,
  options: DurableUploadOptions = {},
): Promise<Record<string, unknown>> {
  const signal = options.signal;
  signal?.throwIfAborted();
  if (file.size !== entry.size) {
    throw new Error(`local file size changed since inventory: ${entry.path}`);
  }
  const rootLabel = options.rootLabel ?? "root";
  const batchId = options.batchId?.trim() || null;
  const key = `intake/local/${rootLabel}/${entry.path}`;
  const requestedPartSize = requestedUploadPartSize(options.partSize);

  let response: Record<string, unknown>;
  let manifest: Record<string, unknown>;
  if (options.resumeManifest) {
    manifest = uploadManifest(options.resumeManifest);
    response = { manifest };
    validateResumeManifest(manifest, entry, bucket, key, batchId);
    const verified = verifiedUploadResponse(response);
    if (verified) return verified;
  } else {
    response = await createUploadManifest(
      bucket, file, entry, rootLabel, batchId, key, signal,
    );
    if (alreadyPresent(response)) return response;
    manifest = uploadManifest(response);
  }

  reportUploadManifest(options, manifest);
  const id = uploadId(manifest);
  const partSize = uploadPartSize(manifest, requestedPartSize);
  signal?.throwIfAborted();
  const state = await readUploadResponse(await gatewayFetch(
    `/gw/uploads/manifests/${encodeURIComponent(id)}`,
    { method: "GET", signal },
  ), "received-parts request");
  const verified = verifiedUploadResponse(state);
  if (verified) return verified;
  const received = receivedPartNumbers(state);
  await uploadMissingParts(
    file, id, entry.size, partSize, received, signal, options.onProgress,
  );
  signal?.throwIfAborted();
  return readUploadResponse(await gatewayFetch(
    `/gw/uploads/manifests/${encodeURIComponent(id)}/complete`,
    { method: "POST", signal },
  ), "complete upload manifest request");
}
