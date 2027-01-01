/**
 * Browser helpers for reviewing server-built workflow outputs.
 *
 * Manifest loading stays in mediaOutputs so there is one gateway client and
 * one payload contract. This module adds only same-origin review and download
 * links; it never derives storage locations or contacts object storage directly.
 */

import type { ExecutionOutput, PlaybackCandidate } from "./mediaOutputs";
import { mediaReviewDownloadUrl } from "./mediaReviewHistory";

export { fetchExecutionOutputs } from "./mediaOutputs";
export type {
  ExecutionOutput,
  ExecutionOutputsManifest,
  ExecutionRun,
  PlaybackCandidate,
} from "./mediaOutputs";

/** Build the same-origin route for a server-verified media review. */
export function playbackReviewUrl(
  candidate: Pick<PlaybackCandidate, "bucket" | "key">,
  executionId?: string | null,
): string | null {
  if (!candidate.bucket || !candidate.key) return null;
  const bucket = encodeURIComponent(candidate.bucket);
  const key = encodeURIComponent(candidate.key);
  const execution = executionId
    ? `&execution_id=${encodeURIComponent(executionId)}`
    : "";
  return `/media/review?bucket=${bucket}&key=${key}${execution}`;
}

/** Build the authenticated download route for a server-supplied output location. */
export function outputDownloadUrl(
  output: Pick<ExecutionOutput, "bucket" | "key">,
): string {
  return mediaReviewDownloadUrl(output.bucket, output.key);
}
