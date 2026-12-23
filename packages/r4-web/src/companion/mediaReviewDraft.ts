/**
 * Browser-local review drafts, keyed by the exact requested source and run.
 *
 * Drafts never leave browser storage and are independent of media playback.
 * Storage access is fallible (privacy settings and quotas), so every operation
 * returns a status instead of throwing into the review surface.
 */

export interface MediaReviewSource {
  bucket: string;
  key: string;
}

export interface MediaReviewDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type MediaReviewDraftLoadResult =
  | { status: "ready"; note: string; executionId: string | null }
  | { status: "unavailable"; note: ""; executionId: null };

export type MediaReviewDraftSaveResult =
  | { status: "saved" }
  | { status: "unavailable" };

const STORAGE_KEY_PREFIX = "r4.media-review-draft:";
const EXECUTION_INDEX_PREFIX = "r4.media-review-draft-executions:";

interface DraftContents {
  note: string;
  executionId: string | null;
}

type ExecutionIdOrStorage = string | null | MediaReviewDraftStorage;

interface DraftStorageArguments {
  executionId: string | null;
  storage: MediaReviewDraftStorage | undefined;
}

function storageKey(source: MediaReviewSource, executionId: string | null = null): string {
  const identity = executionId
    ? [source.bucket, source.key, executionId]
    : [source.bucket, source.key];
  return STORAGE_KEY_PREFIX + JSON.stringify(identity);
}

function executionIndexKey(source: MediaReviewSource): string {
  return EXECUTION_INDEX_PREFIX + JSON.stringify([source.bucket, source.key]);
}

function browserStorage(): MediaReviewDraftStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function draftExecutionId(parsed: object): string | null {
  if (!("executionId" in parsed) || typeof parsed.executionId !== "string") return null;
  return parsed.executionId || null;
}

function parseDraft(value: string): DraftContents | undefined {
  if (!value.trimStart().startsWith("{")) return { note: value, executionId: null };
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed === "object" && parsed !== null &&
      "note" in parsed && typeof parsed.note === "string"
    ) {
      return { note: parsed.note, executionId: draftExecutionId(parsed) };
    }
  } catch {
    // Raw notes predate the JSON payload and may begin with a brace.
    return { note: value, executionId: null };
  }
  return undefined;
}

function readyDraft(draft: DraftContents): MediaReviewDraftLoadResult {
  return { status: "ready", ...draft };
}

function emptyDraft(): MediaReviewDraftLoadResult {
  return { status: "ready", note: "", executionId: null };
}

function unavailableDraft(): MediaReviewDraftLoadResult {
  return { status: "unavailable", note: "", executionId: null };
}

function readDraft(
  storage: MediaReviewDraftStorage,
  key: string,
): DraftContents | null | undefined {
  const value = storage.getItem(key);
  return value === null ? null : parseDraft(value);
}

function readExecutionIds(
  source: MediaReviewSource,
  storage: MediaReviewDraftStorage,
): string[] {
  const value = storage.getItem(executionIndexKey(source));
  if (value === null) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

function loadIndexedDraft(
  source: MediaReviewSource,
  storage: MediaReviewDraftStorage,
): MediaReviewDraftLoadResult {
  for (const executionId of readExecutionIds(source, storage)) {
    const draft = readDraft(storage, storageKey(source, executionId));
    if (draft) return readyDraft({ ...draft, executionId });
  }
  return emptyDraft();
}

function loadLegacyExecutionDraft(
  source: MediaReviewSource,
  executionId: string,
  storage: MediaReviewDraftStorage,
): MediaReviewDraftLoadResult {
  const legacy = readDraft(storage, storageKey(source));
  if (legacy === undefined) return unavailableDraft();
  if (legacy?.executionId === executionId) return readyDraft({ ...legacy, executionId });
  return emptyDraft();
}

function loadExecutionDraft(
  source: MediaReviewSource,
  executionId: string,
  storage: MediaReviewDraftStorage,
): MediaReviewDraftLoadResult {
  const draft = readDraft(storage, storageKey(source, executionId));
  if (draft === undefined) return unavailableDraft();
  return draft
    ? readyDraft({ ...draft, executionId })
    : loadLegacyExecutionDraft(source, executionId, storage);
}

function loadSourceDraft(
  source: MediaReviewSource,
  executionId: string | null,
  storage: MediaReviewDraftStorage,
): MediaReviewDraftLoadResult {
  const draft = readDraft(storage, storageKey(source));
  if (draft === undefined) return unavailableDraft();
  if (draft) return readyDraft(draft);
  return executionId === "" ? emptyDraft() : loadIndexedDraft(source, storage);
}

function draftStorageArguments(
  executionIdOrStorage: ExecutionIdOrStorage,
  storage: MediaReviewDraftStorage | undefined,
): DraftStorageArguments {
  const legacyStorage = typeof executionIdOrStorage === "object" && executionIdOrStorage !== null;
  return {
    executionId: legacyStorage ? null : executionIdOrStorage,
    storage: legacyStorage ? executionIdOrStorage : storage,
  };
}

export function loadMediaReviewDraft(
  source: MediaReviewSource,
  executionIdOrStorage: ExecutionIdOrStorage = null,
  storage: MediaReviewDraftStorage | undefined = browserStorage(),
): MediaReviewDraftLoadResult {
  const args = draftStorageArguments(executionIdOrStorage, storage);
  if (!args.storage) return unavailableDraft();
  try {
    return args.executionId
      ? loadExecutionDraft(source, args.executionId, args.storage)
      : loadSourceDraft(source, args.executionId, args.storage);
  } catch {
    return unavailableDraft();
  }
}

function updateExecutionIndex(
  source: MediaReviewSource,
  executionId: string,
  storage: MediaReviewDraftStorage,
): void {
  const executionIds = readExecutionIds(source, storage).filter((id) => id !== executionId);
  storage.setItem(executionIndexKey(source), JSON.stringify([executionId, ...executionIds]));
}

export function saveMediaReviewDraft(
  source: MediaReviewSource,
  note: string,
  executionIdOrStorage: ExecutionIdOrStorage = null,
  storage: MediaReviewDraftStorage | undefined = browserStorage(),
): MediaReviewDraftSaveResult {
  const args = draftStorageArguments(executionIdOrStorage, storage);
  if (!args.storage) return { status: "unavailable" };
  try {
    args.storage.setItem(
      storageKey(source, args.executionId),
      JSON.stringify({ note, ...(args.executionId ? { executionId: args.executionId } : {}) }),
    );
    if (args.executionId) updateExecutionIndex(source, args.executionId, args.storage);
    return { status: "saved" };
  } catch {
    return { status: "unavailable" };
  }
}
