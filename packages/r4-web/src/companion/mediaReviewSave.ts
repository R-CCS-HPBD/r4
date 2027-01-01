/**
 * Create-only server saves for media review records (ADR-115 D-10/D-11).
 *
 * The browser sends one JSONL object through the authenticated gateway upload
 * route. The server owns the reviews/ namespace and arbitrates duplicate keys;
 * this module never turns a conflict into an overwrite or a second key.
 */

import { gatewayFetch } from "./gateway";
import type { MediaReviewSource } from "./mediaReviewDraft";
import type { PlayableDerivative } from "./mediaPlayable";

export interface MediaReviewSaveInput {
  source: MediaReviewSource;
  note: string;
  executionId?: string | null;
  reviewer?: string;
  etag?: string | null;
  serverAttested?: boolean | null;
  /** The original or derivative selected by playback, not the requested source. */
  candidate?: PlayableDerivative | null;
}

export interface MediaReviewSaveOptions {
  fetch?: typeof gatewayFetch;
  now?: () => Date;
}

export type MediaReviewSaveResult =
  | { status: "saved"; key: string }
  | { status: "conflict"; key: string }
  | { status: "error"; key: string; message: string };

function pathPart(value: string): string {
  return encodeURIComponent(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function playedSize(played: PlayableDerivative): number | null {
  const size = played.size ?? played.bytes;
  return typeof size === "number" && Number.isFinite(size) ? size : null;
}

function candidateIdentity(
  candidate: PlayableDerivative | null | undefined,
  fallbackEtag: string | null | undefined,
): Record<string, unknown> {
  if (!candidate) {
    return {
      bucket: null,
      key: null,
      etag: fallbackEtag ?? null,
      size: null,
      sha256: null,
      manifest_sha256: null,
    };
  }
  return {
    bucket: candidate.bucket ?? null,
    key: candidate.key,
    etag: textOrNull(candidate.etag),
    size: playedSize(candidate),
    sha256: candidate.sha256 ?? null,
    manifest_sha256: candidate.verification?.manifest_sha256 ?? null,
  };
}

function candidateServerAttested(
  candidate: PlayableDerivative | null | undefined,
  fallback: boolean | null | undefined,
): boolean | null {
  if (candidate) return candidate.verification?.server_attested === true;
  return fallback ?? null;
}

function verificationRecord(serverAttested: boolean | null): Record<string, unknown> {
  const checked = serverAttested === true;
  return {
    content_hash_checked: checked ? "server_attested" : false,
    server_attested: serverAttested,
    verification_status: checked ? "reviewed_server_attested" : "reviewed_unverified_media",
  };
}

/** Build the stable ADR-115 reviews/<execution>/<reviewer>/<utc>.jsonl key. */
export function buildMediaReviewKey(input: MediaReviewSaveInput, savedAt: Date): string {
  const execution = input.executionId?.trim() || "no-execution";
  const reviewer = input.reviewer?.trim() || "web";
  return `reviews/${pathPart(execution)}/${pathPart(reviewer)}/${savedAt.toISOString()}.jsonl`;
}

function reviewRecord(input: MediaReviewSaveInput, savedAt: Date): Record<string, unknown> {
  const candidate = input.candidate;
  const serverAttested = candidateServerAttested(candidate, input.serverAttested);
  return {
    schema_version: 1,
    note: input.note,
    execution_id: input.executionId?.trim() ?? null,
    source: { bucket: input.source.bucket, key: input.source.key },
    ...candidateIdentity(candidate, input.etag),
    media_source: "umrs_stream",
    ...verificationRecord(serverAttested),
    reviewer: input.reviewer?.trim() || "web",
    reviewed_at: savedAt.toISOString(),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Save exactly once; 201 is saved, 409 is an existing record, all else fails. */
export async function saveMediaReview(
  input: MediaReviewSaveInput,
  options: MediaReviewSaveOptions = {},
): Promise<MediaReviewSaveResult> {
  const savedAt = options.now?.() ?? new Date();
  const key = buildMediaReviewKey(input, savedAt);
  const form = new FormData();
  const record = `${JSON.stringify(reviewRecord(input, savedAt))}\n`;
  const filename = `${savedAt.toISOString()}.jsonl`;
  form.append("file", new Blob([record], { type: "application/x-ndjson" }), filename);
  form.append("key", key);
  form.append("bucket", input.source.bucket);
  form.append("purpose", "reviews");
  form.append("create_only", "true");

  try {
    const fetchImpl = options.fetch ?? gatewayFetch;
    const response = await fetchImpl("/gw/files/upload", { method: "POST", body: form });
    if (response.status === 201) return { status: "saved", key };
    if (response.status === 409) return { status: "conflict", key };
    return {
      status: "error",
      key,
      message: `Review save failed with HTTP ${response.status}.`,
    };
  } catch (error) {
    return { status: "error", key, message: `Review save failed: ${errorMessage(error)}` };
  }
}
