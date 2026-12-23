/**
 * Server-verified media review (ADR-115 D-10).
 *
 * The query identifies a source for one playable lookup. Playback always uses
 * a candidate returned by that lookup, never the unverified source key. The
 * verified original is preferred when the browser supports its content type.
 */

import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import {
  loadMediaReviewDraft,
  saveMediaReviewDraft,
  type MediaReviewDraftStorage,
  type MediaReviewSource,
} from "../companion/mediaReviewDraft";
import {
  fetchMediaPlayable,
  selectMediaPlayback,
  verifyMediaPlayback,
  type MediaNotPlayable,
  type PlayableDerivative,
} from "../companion/mediaPlayable";
import {
  saveMediaReview,
  type MediaReviewSaveResult,
} from "../companion/mediaReviewSave";

type ReviewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "not-playable"; reason: string }
  | { kind: "playable"; derivative: PlayableDerivative; url: string };

type RequestedSource = {
  bucket: string | null;
  key: string | null;
  executionId?: string | null;
};

function requestError(error: unknown): string {
  return error instanceof Error ? error.message : "Media playable lookup failed.";
}

export function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted || typeof error !== "object" || error === null) return false;
  return "name" in error && error.name === "AbortError";
}

function notPlayableReason(result: MediaNotPlayable): string {
  return result.reason || result.reason_code || "No server-verified playable derivative is available.";
}

type DraftEditorState = {
  note: string;
  status: string;
};

type ServerSaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; key: string }
  | { kind: "conflict"; key: string }
  | { kind: "error"; message: string };

function initialDraft(source: MediaReviewSource, executionId?: string | null): DraftEditorState {
  const saved = loadMediaReviewDraft(source, executionId);
  if (saved.status === "unavailable") {
    return {
      note: saved.note,
      status: "Browser storage is unavailable. Notes cannot be restored after you leave.",
    };
  }
  return {
    note: saved.note,
    status: saved.note
      ? "Draft restored from this browser."
      : "Notes are saved only in this browser.",
  };
}

export function MediaReviewDraftEditor({ source, executionId, reviewer = "web", etag, serverAttested, candidate }: {
  source: MediaReviewSource;
  executionId?: string | null;
  reviewer?: string;
  etag?: string | null;
  serverAttested?: boolean | null;
  candidate?: PlayableDerivative | null;
}) {
  const [draft, setDraft] = React.useState<DraftEditorState>(() => initialDraft(source, executionId));
  const [serverSave, setServerSave] = React.useState<ServerSaveState>({ kind: "idle" });

  function updateNote(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const note = event.currentTarget.value;
    const saved = saveMediaReviewDraft(source, note, executionId);
    setDraft({
      note,
      status: saved.status === "saved"
        ? "Draft saved in this browser."
        : "Could not save this draft. Your note remains on screen.",
    });
  }

  async function saveToServer() {
    if (serverSave.kind === "saving" || serverSave.kind === "saved" || serverSave.kind === "conflict") {
      return;
    }
    setServerSave({ kind: "saving" });
    const result = await saveMediaReview({
      source,
      note: draft.note,
      executionId,
      reviewer,
      etag,
      serverAttested,
      candidate,
    });
    setServerSave(serverSaveState(result));
  }

  return (
    <section aria-labelledby="media-review-draft-heading" style={styles.draft}>
      <h2 id="media-review-draft-heading">Review draft</h2>
      <label htmlFor="media-review-draft-notes" style={styles.draftLabel}>
        Review notes
      </label>
      <textarea
        id="media-review-draft-notes"
        aria-describedby="media-review-draft-status"
        rows={5}
        value={draft.note}
        onChange={updateNote}
        style={styles.draftInput}
      />
      <p id="media-review-draft-status" role="status">{draft.status}</p>
      <button
        type="button"
        onClick={() => { void saveToServer(); }}
        disabled={serverSave.kind === "saving" || serverSave.kind === "saved" || serverSave.kind === "conflict"}
      >
        {serverSave.kind === "saving" ? "Saving review…" : "Save review to server"}
      </button>
      <ServerSaveStatus state={serverSave} />
    </section>
  );
}

function serverSaveState(result: MediaReviewSaveResult): ServerSaveState {
  if (result.status === "saved") return { kind: "saved", key: result.key };
  if (result.status === "conflict") return { kind: "conflict", key: result.key };
  return { kind: "error", message: result.message };
}

function ServerSaveStatus({ state }: { state: ServerSaveState }) {
  if (state.kind === "idle") return null;
  if (state.kind === "saving") return <p role="status">Saving review on the server…</p>;
  if (state.kind === "saved") {
    return <p role="status">Review saved on the server. <code>{state.key}</code></p>;
  }
  if (state.kind === "conflict") {
    return <p role="status">Review already saved on the server; no second upload was made. <code>{state.key}</code></p>;
  }
  return <p role="alert">{state.message} Your browser-local draft is unchanged.</p>;
}

/** Resolve URL provenance first; an explicitly supplied value is authoritative. */
export function resolveMediaReviewExecutionId(
  source: MediaReviewSource,
  urlExecutionId: string | null,
  storage?: MediaReviewDraftStorage,
): string | null {
  if (urlExecutionId !== null) return urlExecutionId;
  return loadMediaReviewDraft(source, storage).executionId;
}

function isVideo(derivative: PlayableDerivative): boolean {
  return derivative.content_type?.toLowerCase().startsWith("video/") ?? false;
}

function isAudio(derivative: PlayableDerivative): boolean {
  return derivative.content_type?.toLowerCase().startsWith("audio/") ?? false;
}

function isImage(derivative: PlayableDerivative): boolean {
  return derivative.content_type?.toLowerCase().startsWith("image/") ?? false;
}

function DerivativeReview({ derivative, url }: { derivative: PlayableDerivative; url: string }) {
  return (
    <section aria-label="Server-verified derivative" style={styles.derivative}>
      <dl style={styles.metadata}>
        <div><dt>Bucket</dt><dd style={styles.mono}>{derivative.bucket ?? "Not supplied"}</dd></div>
        <div><dt>Key</dt><dd style={styles.mono}>{derivative.key}</dd></div>
        <div><dt>Content type</dt><dd>{derivative.content_type ?? "Not supplied"}</dd></div>
        <div><dt>SHA-256</dt><dd style={styles.mono}>{derivative.sha256 ?? "Not supplied"}</dd></div>
        <div>
          <dt>Server attestation</dt>
          <dd>{derivative.verification?.server_attested === true ? "Server-attested" : "Not server-attested"}</dd>
        </div>
        <div>
          <dt>Manifest SHA-256</dt>
          <dd style={styles.mono}>{derivative.verification?.manifest_sha256 ?? "Not supplied"}</dd>
        </div>
      </dl>
      {isVideo(derivative) ? (
        <>
          <video
            aria-label="Verified media derivative"
            controls
            preload="metadata"
            src={url}
            style={styles.video}
          />
          <p>
            <a href={url}>Download or review the verified derivative</a>
          </p>
        </>
      ) : isAudio(derivative) ? (
        <>
          <audio controls src={url} style={styles.audio} />
          <p>
            <a href={url}>Download or review the verified derivative</a>
          </p>
        </>
      ) : isImage(derivative) ? (
        <>
          <img src={url} alt={`Verified derivative: ${derivative.key}`} style={styles.image} />
          <p>
            <a href={url}>Download or review the verified derivative</a>
          </p>
        </>
      ) : (
        <p>
          <a href={url}>Download or review the verified derivative</a>
        </p>
      )}
    </section>
  );
}

export function ReviewContent({ state, requestedSource }: {
  state: ReviewState;
  requestedSource: RequestedSource;
}) {
  if (state.kind === "loading") {
    return <p role="status">Loading the server-verified media derivative…</p>;
  }
  if (state.kind === "error") {
    return <p role="alert">Media review unavailable: {state.message}</p>;
  }
  if (state.kind === "not-playable") {
    return <p role="status">Not playable: {state.reason}</p>;
  }
  return (
    <>
      <section aria-label="Requested source" style={styles.derivative}>
        <h2>Requested source</h2>
        <dl style={styles.metadata}>
          <div><dt>Bucket</dt><dd style={styles.mono}>{requestedSource.bucket}</dd></div>
          <div><dt>Raw key</dt><dd style={styles.mono}>{requestedSource.key}</dd></div>
          {requestedSource.executionId ? (
            <div><dt>Execution ID</dt><dd style={styles.mono}>{requestedSource.executionId}</dd></div>
          ) : null}
        </dl>
      </section>
      <DerivativeReview derivative={state.derivative} url={state.url} />
    </>
  );
}

export function MediaReview() {
  const [searchParams] = useSearchParams();
  const bucket = searchParams.get("bucket");
  const key = searchParams.get("key");
  const urlExecutionId = searchParams.get("execution_id");
  const executionId = bucket && key
    ? resolveMediaReviewExecutionId({ bucket, key }, urlExecutionId)
    : urlExecutionId;
  const [state, setState] = React.useState<ReviewState>({ kind: "loading" });

  React.useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (!bucket || !key) {
      setState({ kind: "error", message: "Missing bucket or key query parameter." });
      return () => {
        active = false;
        controller.abort();
      };
    }

    setState({ kind: "loading" });
    void fetchMediaPlayable(bucket, key, { signal: controller.signal })
      .then(async (result) => {
        if (!active) return;
        if (!result.playable) {
          setState({ kind: "not-playable", reason: notPlayableReason(result) });
          return;
        }
        const playback = selectMediaPlayback(result, (contentType) =>
          document.createElement("video").canPlayType(contentType));
        const verifiedPlayback = await verifyMediaPlayback(playback, { signal: controller.signal });
        if (!active) return;
        setState({
          kind: "playable",
          derivative: verifiedPlayback.candidate,
          url: verifiedPlayback.url,
        });
      })
      .catch((error: unknown) => {
        if (active && !isAbortError(error, controller.signal)) {
          setState({ kind: "error", message: requestError(error) });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [bucket, key]);

  return (
    <Shell title="Media review">
      <ReviewContent state={state} requestedSource={{ bucket, key, executionId }} />
      {bucket && key ? (
        <MediaReviewDraftEditor
          key={JSON.stringify([bucket, key, executionId])}
          source={{ bucket, key }}
          executionId={executionId}
          etag={state.kind === "playable" && typeof state.derivative.etag === "string"
            ? state.derivative.etag
            : null}
          serverAttested={state.kind === "playable"
            ? state.derivative.verification?.server_attested === true
            : null}
          candidate={state.kind === "playable" ? state.derivative : null}
        />
      ) : null}
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  derivative: { maxWidth: "72rem" },
  draft: { maxWidth: "72rem", marginTop: "1.5rem" },
  draftLabel: { display: "block", marginBottom: "0.5rem" },
  draftInput: { boxSizing: "border-box", display: "block", width: "100%" },
  metadata: { display: "flex", gap: "2rem", flexWrap: "wrap", margin: "0 0 1.5rem" },
  mono: { fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere" },
  audio: { width: "100%" },
  image: { display: "block", maxWidth: "100%", maxHeight: "70vh" },
  video: { display: "block", width: "100%", maxHeight: "70vh", backgroundColor: "#020617" },
};
