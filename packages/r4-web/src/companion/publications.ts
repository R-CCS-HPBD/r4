/**
 * Project-scoped publication records stored by the research loop.
 *
 * The artifact registry is the read boundary: this client asks for the
 * bounded result-artifact slice and filters its metadata locally. It never
 * downloads the referenced JSON or Markdown object, and it never invents a
 * publication service or a verification state.
 */

import { httpFailure } from "./format";
import { gatewayFetch } from "./gateway";
import { mediaReviewDownloadUrl } from "./mediaReviewHistory";

export const PUBLICATION_RECORD_NAME_PREFIX = "publication record";
export const PUBLICATION_LIST_LIMIT = 100;

export interface PublicationMetadata {
  publication_id?: unknown;
  kind?: unknown;
  title?: unknown;
  content_uri?: unknown;
  claims?: unknown;
  evidence?: unknown;
  [key: string]: unknown;
}

/** The Artifact.to_dict wire shape, with metadata left intentionally open. */
export interface PublicationArtifact {
  id?: string | null;
  artifact_type?: string | null;
  name?: string | null;
  uri?: string | null;
  metadata?: PublicationMetadata | null;
  [key: string]: unknown;
}

export interface PublicationListOptions {
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export interface PublicationDetails {
  publicationId: string;
  title: string | null;
  contentUri: string | null;
  claimCount: number | null;
  evidenceCount: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only the registry's typed record marker is a publication row. */
export function isPublicationRecord(value: unknown): value is PublicationArtifact {
  if (!isRecord(value)) return false;
  if (value.artifact_type !== undefined && value.artifact_type !== "result") return false;
  const metadata = value.metadata;
  return isRecord(metadata)
    && metadata.kind === "record"
    && typeof metadata.publication_id === "string"
    && metadata.publication_id.trim().length > 0;
}

function rowsFromPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.artifacts)) return payload.artifacts;
  if (isRecord(payload) && Array.isArray(payload.rows)) return payload.rows;
  throw new Error("Malformed publications response: expected an artifact list");
}

/** Fetch one raw bounded artifact page for the caller's project. */
async function fetchPublicationPage(
  options: PublicationListOptions = {},
): Promise<unknown[]> {
  const params = new URLSearchParams({
    artifact_type: "result",
    name_prefix: PUBLICATION_RECORD_NAME_PREFIX,
    limit: String(options.limit ?? PUBLICATION_LIST_LIMIT),
    offset: String(options.offset ?? 0),
  });
  const response = await gatewayFetch(`/gw/artifacts?${params.toString()}`, {
    signal: options.signal,
  });
  if (!response.ok) throw await httpFailure(response);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("Malformed publications response: invalid JSON", { cause: error });
  }
  return rowsFromPayload(payload);
}

/** Fetch one bounded slice of publication-record artifacts for the caller's project. */
export async function fetchPublications(
  options: PublicationListOptions = {},
): Promise<PublicationArtifact[]> {
  const rows = await fetchPublicationPage(options);
  return rows.filter(isPublicationRecord);
}

/** Fetch every bounded publication page in registry order. */
export async function listPublications(
  options: PublicationListOptions = {},
): Promise<PublicationArtifact[]> {
  const limit = options.limit ?? PUBLICATION_LIST_LIMIT;
  const publications: PublicationArtifact[] = [];
  let offset = options.offset ?? 0;

  while (true) {
    const rows = await fetchPublicationPage({ ...options, limit, offset });
    publications.push(...rows.filter(isPublicationRecord));
    if (rows.length < limit) return publications;
    offset += limit;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Project display fields without reading the publication object. The writer
 * stores numeric claims/evidence counts and the draft URI in metadata. Older
 * records have none of these fields; in particular, the artifact URI is the
 * JSON record and must never be presented as the draft content URI.
 */
export function publicationDetails(row: PublicationArtifact): PublicationDetails {
  const metadata = isRecord(row.metadata) ? row.metadata : {};
  return {
    publicationId: String(metadata.publication_id),
    title: text(metadata.title),
    contentUri: text(metadata.content_uri),
    claimCount: count(metadata.claims),
    evidenceCount: count(metadata.evidence),
  };
}

/** Build an explicit gateway download for a stored draft, never its JSON record. */
export function publicationDraftDownloadUrl(contentUri: string | null): string | null {
  if (contentUri === null || !contentUri.startsWith("s3://")) return null;
  const separator = contentUri.indexOf("/", 5);
  if (separator <= 5 || separator === contentUri.length - 1) return null;
  return mediaReviewDownloadUrl(contentUri.slice(5, separator), contentUri.slice(separator + 1));
}
