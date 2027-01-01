/**
 * Pure projections for the next app's per-run media review.
 *
 * Every location comes from the caller or a server response. Review links
 * name the classic console's route under its deployed base (never the site
 * root) and exist only where that console is served beside this app; this
 * module never derives a run prefix, a derivative key, or an object-storage
 * URL.
 */

import {
  OutputsRequestError,
  type ExecutionOutput,
  type ExecutionOutputsManifest,
  type PlaybackCandidate,
} from "./outputs";
import type { MediaPlayableResult, PlayableDerivative } from "./playable";

export interface MediaLocation {
  bucket?: string | null;
  key?: string | null;
}

export interface SourceSelection {
  bucket: string;
  key: string;
}

export interface PlaybackCandidateReview {
  candidate: PlaybackCandidate;
  metadata: string;
  /** The server returned both a bucket and a key for this candidate. */
  complete: boolean;
  /** The classic console's review page, where one is beside this app. */
  reviewUrl: string | null;
}

export interface ExecutionOutputReview {
  output: ExecutionOutput;
  metadata: string;
  source: SourceSelection | null;
  candidates: PlaybackCandidateReview[];
}

export interface ExecutionReview {
  executionId: string;
  executionStatus: string | null;
  outputsSource: string;
  outputs: ExecutionOutputReview[];
}

export type PlayableReview =
  | {
      kind: "playable";
      derivative: PlayableDerivative;
      derivativeMetadata: string;
      verificationMetadata: string | null;
      reviewUrl: string | null;
    }
  | {
      kind: "not-playable";
      reason: string;
      reasonCode: string | null;
    };

/** Match Python's quote(value, safe="/") for a download path segment. */
function encodeDownloadPathSegment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Match the authenticated files route's query encoding, including '+' for spaces. */
function encodeDownloadQueryValue(value: string): string {
  return encodeDownloadPathSegment(value).replace(/%20/g, "+");
}

/** Build an inline URL only from a complete, server-verified derivative location. */
export function playbackMediaUrl(location: MediaLocation): string | null {
  if (!location.bucket || !location.key) return null;
  const key = location.key.split("/").map(encodeDownloadPathSegment).join("/");
  const bucket = encodeDownloadQueryValue(location.bucket);
  return `/gw/files/download/${key}?bucket=${bucket}&disposition=inline`;
}

/** Render response metadata as text; React escapes the resulting string. */
export function mediaMetadata(value: unknown): string {
  const rendered = JSON.stringify(value, null, 2);
  return rendered === undefined ? String(value) : rendered;
}

/**
 * Where the classic console is served, for an app served at `appBase`
 * (`AppEnv.base`), or null when no classic console is beside this app.
 *
 * On the gateway this app is at `<classic>/next/` and the classic console
 * owns `<classic>` (`/app/`). Under `r4 web` (and after the flip) this app is
 * at `/app/` itself: there is no classic console, so no link to one.
 */
export function classicConsoleBase(appBase: string | null | undefined): string | null {
  const suffix = "/next/";
  if (typeof appBase !== "string" || !appBase.endsWith(suffix)) return null;
  return appBase.slice(0, -suffix.length + 1);
}

/**
 * The classic console's review page for one location, under `classicBase`
 * (`classicConsoleBase`), never a media URL. Null when the location is
 * incomplete or there is no classic console: this app has no such page, and
 * the site root has none either, so a link is offered only where it works.
 */
export function playbackReviewUrl(
  location: MediaLocation,
  executionId?: string | null,
  classicBase?: string | null,
): string | null {
  if (!classicBase || !location.bucket || !location.key) return null;
  const bucket = encodeURIComponent(location.bucket);
  const key = encodeURIComponent(location.key);
  const execution = executionId
    ? `&execution_id=${encodeURIComponent(executionId)}`
    : "";
  return `${classicBase}media/review?bucket=${bucket}&key=${key}${execution}`;
}

function candidateReview(
  candidate: PlaybackCandidate,
  executionId: string,
  classicBase: string | null,
): PlaybackCandidateReview {
  return {
    candidate,
    metadata: mediaMetadata(candidate),
    complete: Boolean(candidate.bucket && candidate.key),
    reviewUrl: playbackReviewUrl(candidate, executionId, classicBase),
  };
}

/** Select only a complete, non-blank server-returned source location. */
export function projectOutputSource(output: MediaLocation): SourceSelection | null {
  if (typeof output.bucket !== "string" || !output.bucket.trim()) return null;
  if (typeof output.key !== "string" || !output.key.trim()) return null;
  return { bucket: output.bucket, key: output.key };
}

function outputReview(
  output: ExecutionOutput,
  executionId: string,
  classicBase: string | null,
): ExecutionOutputReview {
  const returnedCandidates = output.playback_candidates ?? [];
  return {
    output,
    metadata: mediaMetadata(output),
    source: projectOutputSource(output),
    candidates: returnedCandidates.map((candidate) => candidateReview(candidate, executionId, classicBase)),
  };
}

/** Preserve exactly the returned outputs and playback candidates. */
export function projectExecutionOutputs(
  manifest: ExecutionOutputsManifest,
  classicBase: string | null = null,
): ExecutionReview {
  return {
    executionId: manifest.execution_id,
    executionStatus: manifest.execution_status,
    outputsSource: manifest.outputs_source,
    outputs: manifest.outputs.map((output) => outputReview(output, manifest.execution_id, classicBase)),
  };
}

/** Only the verified derivative can produce a review link; never fall back to its source. */
export function projectPlayableReview(
  result: MediaPlayableResult,
  _source: MediaLocation,
  executionId?: string | null,
  classicBase: string | null = null,
): PlayableReview {
  if (!result.playable) {
    return {
      kind: "not-playable",
      reason: result.reason || result.reason_code || "No server-verified playable derivative is available.",
      reasonCode: result.reason_code || null,
    };
  }
  return {
    kind: "playable",
    derivative: result.derivative,
    derivativeMetadata: mediaMetadata(result.derivative),
    verificationMetadata: result.verification ? mediaMetadata(result.verification) : null,
    reviewUrl: playbackReviewUrl(result.derivative, executionId, classicBase),
  };
}

/** Keep request failures actionable without assuming every thrown value is an Error. */
export function mediaErrorMessage(thrown: unknown, fallback: string): string {
  if (thrown instanceof Error && thrown.message) return thrown.message;
  return fallback;
}

/** A failed request as the page says it: one sentence with a next step that
 * exists on the page, and the raw detail kept apart (secondary). */
export interface MediaFailure {
  message: string;
  detail: string | null;
}

function failureDetail(thrown: unknown): string | null {
  return thrown instanceof Error && thrown.message ? thrown.message : null;
}

/** Why a run's outputs were not loaded. A 404 is "no such run in this
 * project", not a number; anything else can be tried again. */
export function outputsFailure(thrown: unknown, project: string): MediaFailure {
  const detail = failureDetail(thrown);
  if (thrown instanceof OutputsRequestError && thrown.status === 404) {
    return { message: `No run with this ID was found in project ${project}. Check the ID, or open the run from Workflows.`, detail };
  }
  return { message: "The outputs of this run could not be loaded. Press “Load outputs” to try again.", detail };
}

/** Why a bucket's folders and objects were not listed. The next step is
 * the form above the tree. */
export function treeFailure(thrown: unknown): MediaFailure {
  return {
    message: "The folders and objects could not be listed. Check the bucket and the prefix, then press “Browse” to try again.",
    detail: failureDetail(thrown),
  };
}

/** Why the lookup of a playable derivative did not finish. */
export function playableFailure(thrown: unknown): MediaFailure {
  return {
    message: "The lookup of a playable derivative did not finish. Press “Look up playable derivative” to try again.",
    detail: failureDetail(thrown),
  };
}
