/**
 * Validated, same-origin reads of server file-listing pages.
 *
 * The gateway is the only storage boundary used here. Listing responses supply
 * every key and folder prefix; this module never constructs a storage location
 * or retrieves object bytes. Recursive reads are all-or-nothing and guard both
 * folder prefixes and continuation tokens against cycles.
 */

import type { ApiFetch } from "../types";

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

export interface MediaTreePage extends MediaTreeLevel {
  nextToken: string | null;
}

export interface MediaTreeLimits {
  maxPages: number;
  maxEntries: number;
  maxQueuedPrefixes: number;
}

interface MediaTreeReadState {
  pages: number;
  maxPages: number;
  entries: number;
  maxEntries: number;
  maxQueuedPrefixes: number;
}

const DEFAULT_MEDIA_TREE_MAX_PAGES = 256;
const DEFAULT_MEDIA_TREE_MAX_ENTRIES = 10_000;
const DEFAULT_MEDIA_TREE_MAX_QUEUED_PREFIXES = 1_000;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(detail: string): never {
  throw new Error(`Malformed media tree response: ${detail}`);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException("The media tree request was aborted", "AbortError");
}

function accountForMediaTreeEntries(state: MediaTreeReadState, count: number): void {
  if (state.entries + count > state.maxEntries) {
    throw new Error(
      `Media tree entry limit exceeded (${state.maxEntries}); narrow the prefix or request a smaller tree.`,
    );
  }
  state.entries += count;
}

function enqueueMediaTreePrefixes(
  pending: Array<{ prefix: string; folder: boolean }>,
  prefixes: string[],
  visited: Set<string>,
  maxQueuedPrefixes: number,
): void {
  for (const childPrefix of [...prefixes].reverse()) {
    if (visited.has(childPrefix)) continue;
    if (pending.length >= maxQueuedPrefixes) {
      throw new Error(
        `Media tree queued-prefix limit exceeded (${maxQueuedPrefixes}); narrow the prefix or request a smaller tree.`,
      );
    }
    pending.push({ prefix: childPrefix, folder: true });
  }
}

function parsePrefixes(value: unknown): string[] {
  if (!Array.isArray(value)) malformed("prefixes must be an array");
  return value.map((entry, index) => {
    if (typeof entry !== "string") malformed(`prefixes[${index}] must be a string`);
    return entry;
  });
}

function parseObject(value: unknown, index: number): MediaTreeObject {
  if (!isRecord(value)) malformed(`objects[${index}] must be an object`);
  if (typeof value.key !== "string") malformed(`objects[${index}].key must be a string`);
  if (value.provenance !== undefined && value.provenance !== null && !isRecord(value.provenance)) {
    malformed(`objects[${index}].provenance must be an object or null`);
  }
  return value as MediaTreeObject;
}

function parseObjects(value: unknown): MediaTreeObject[] {
  if (!Array.isArray(value)) malformed("objects must be an array");
  return value.map(parseObject);
}

function parseNextToken(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") malformed("next_token must be a string or null");
  return value;
}

function parseMediaTreePage(value: unknown): MediaTreePage {
  if (!isRecord(value)) malformed("response must be a JSON object");
  return {
    prefixes: parsePrefixes(value.prefixes),
    objects: parseObjects(value.objects),
    nextToken: parseNextToken(value.next_token),
  };
}

/** Fetch and validate one level page through the authenticated app gateway. */
export async function fetchMediaTreeLevel(
  fetch: ApiFetch,
  bucket: string,
  prefix: string,
  token: string | null = null,
  signal?: AbortSignal,
): Promise<MediaTreePage> {
  throwIfAborted(signal);
  const params = new URLSearchParams({ bucket, prefix, delimiter: "/" });
  if (token !== null) params.set("token", token);
  const response = await fetch(`/gw/files/list?${params.toString()}`, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
    ...(signal === undefined ? {} : { signal }),
  });
  throwIfAborted(signal);
  if (!response.ok) throw new Error(`Media tree request failed: ${response.status}`);
  const body = await response.text();
  throwIfAborted(signal);
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error("Malformed media tree response: invalid JSON", { cause: error });
  }
  return parseMediaTreePage(payload);
}

/** Read every page of one level within the shared recursive page budget. */
async function fetchMediaTreeLevelPages(
  fetch: ApiFetch,
  bucket: string,
  prefix: string,
  signal: AbortSignal | undefined,
  state: MediaTreeReadState,
): Promise<MediaTreeLevel> {
  const level: MediaTreeLevel = { prefixes: [], objects: [] };
  const seenTokens = new Set<string>();
  let token: string | null = null;

  while (true) {
    throwIfAborted(signal);
    if (state.pages >= state.maxPages) {
      throw new Error(
        `Media tree page limit exceeded (${state.maxPages}); narrow the prefix or request a smaller tree.`,
      );
    }
    state.pages += 1;
    const page = await fetchMediaTreeLevel(fetch, bucket, prefix, token, signal);
    throwIfAborted(signal);
    accountForMediaTreeEntries(state, page.objects.length);
    level.prefixes.push(...page.prefixes);
    level.objects.push(...page.objects);
    if (page.nextToken === null) return level;
    if (seenTokens.has(page.nextToken)) malformed("repeated pagination token");
    seenTokens.add(page.nextToken);
    token = page.nextToken;
  }
}

/**
 * Return a flat, depth-first listing of the requested root and its folders.
 * Prefixes are opaque server values: only returned prefixes are visited, and
 * each one is visited at most once. No accumulated entries escape on failure.
 * The root and every folder share budgets of 256 pages, 10,000 returned
 * object and folder entries, and 1,000 pending folder prefixes by default.
 */
export async function fetchMediaTreeRecursive(
  fetch: ApiFetch,
  bucket: string,
  prefix = "",
  signal?: AbortSignal,
  limits?: Partial<MediaTreeLimits>,
): Promise<MediaTreeEntry[]> {
  const entries: MediaTreeEntry[] = [];
  const visited = new Set<string>();
  const pending: Array<{ prefix: string; folder: boolean }> = [{ prefix, folder: false }];
  const state: MediaTreeReadState = {
    pages: 0,
    maxPages: limits?.maxPages ?? DEFAULT_MEDIA_TREE_MAX_PAGES,
    entries: 0,
    maxEntries: limits?.maxEntries ?? DEFAULT_MEDIA_TREE_MAX_ENTRIES,
    maxQueuedPrefixes: limits?.maxQueuedPrefixes ?? DEFAULT_MEDIA_TREE_MAX_QUEUED_PREFIXES,
  };

  while (pending.length > 0) {
    throwIfAborted(signal);
    const current = pending.pop() as { prefix: string; folder: boolean };
    const currentPrefix = current.prefix;
    if (visited.has(currentPrefix)) continue;
    visited.add(currentPrefix);
    if (current.folder) {
      accountForMediaTreeEntries(state, 1);
      entries.push({ bucket, key: currentPrefix, is_dir: true });
    }
    const level = await fetchMediaTreeLevelPages(fetch, bucket, currentPrefix, signal, state);

    for (const object of level.objects) {
      entries.push({ ...object, bucket, is_dir: false });
    }
    enqueueMediaTreePrefixes(pending, level.prefixes, visited, state.maxQueuedPrefixes);
  }

  throwIfAborted(signal);
  return entries;
}
