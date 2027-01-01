/** Per-run outputs and server-verified playable derivative review (D-73). */

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";

import type { AppEnv } from "../env";
import type { ApiFetch, AuthSession } from "../types";
import "../workflows/workflows.css";
import { FailureNotice } from "./FailureNotice";
import { MediaTree } from "./MediaTree";
import { fetchExecutionOutputs } from "./outputs";
import { fetchMediaPlayable, type PlayableDerivative } from "./playable";
import {
  saveMediaReview,
  type MediaReviewSaveResult,
  type MediaReviewUpload,
} from "./review-save";
import { fetchMediaTreeRecursive, type MediaTreeEntry } from "./tree";
import {
  classicConsoleBase,
  treeFailure,
  outputsFailure,
  playableFailure,
  playbackMediaUrl,
  projectExecutionOutputs,
  projectPlayableReview,
  type ExecutionReview,
  type PlayableReview,
  type SourceSelection,
} from "./review";

export interface MediaPageProps {
  env: AppEnv;
  session: AuthSession;
  /** The run whose outputs are loaded on arrival (the `media/run/<id>` deep
   * link, reached from a finished run): the id is never typed again. */
  executionId?: string;
  /** Test/integration transport override; production uses the scoped env fetch. */
  fetch?: ApiFetch;
}

interface RequestState<T> {
  loading: boolean;
  value: T | null;
  /** One sentence: what failed and what to do next on this page. */
  error: string | null;
  /** The raw detail of the failure, shown apart and closed. */
  detail?: string | null;
}

interface ReviewSaveState {
  status: "idle" | "saving" | MediaReviewSaveResult["status"];
  key: string | null;
  message: string | null;
}

const IDLE_REVIEW_SAVE: ReviewSaveState = { status: "idle", key: null, message: null };

function idleState<T>(): RequestState<T> {
  return { loading: false, value: null, error: null };
}

/** A link that leaves this app for the classic console: it says so, and
 * opens a new tab so that what is loaded on this page stays. */
function ClassicReviewLink({ href, label }: { href: string; label: string }): ReactElement {
  return (
    <a className="r4-media-classic-link" href={href} target="_blank" rel="noopener noreferrer">
      {label} in the classic console (opens a new tab)
    </a>
  );
}

function CandidateReview({ candidate }: { candidate: ExecutionReview["outputs"][number]["candidates"][number] }): ReactElement | null {
  if (candidate.reviewUrl) return <ClassicReviewLink href={candidate.reviewUrl} label="Review playback candidate" />;
  if (candidate.complete) return null;
  return <span>Review unavailable: the server returned no complete candidate location.</span>;
}

function OutputCandidates({ review }: { review: ExecutionReview["outputs"][number] }): ReactElement {
  if (review.candidates.length === 0) {
    return <p role="status">No playback candidates were returned for this output.</p>;
  }
  return (
    <section aria-label="Playback candidates">
      <h4>Playback candidates</h4>
      <ul className="r4-media-candidates">
        {review.candidates.map((candidate, index) => (
          <li key={`${candidate.candidate.key ?? "candidate"}-${index}`}>
            <pre>{candidate.metadata}</pre>
            <CandidateReview candidate={candidate} />
          </li>
        ))}
      </ul>
    </section>
  );
}

interface OutputRowsProps {
  review: ExecutionReview;
  onReviewSource: (source: SourceSelection) => void;
}

function OutputRows({ review, onReviewSource }: OutputRowsProps): ReactElement {
  if (review.outputs.length === 0) {
    return <p role="status">No outputs were returned for this execution.</p>;
  }
  return (
    <div className="r4-media-outputs">
      {review.outputs.map((outputReview, index) => {
        const output = outputReview.output;
        const source = outputReview.source;
        return (
          <article key={`${output.bucket}/${output.key}-${index}`}>
            <h4>{output.step}</h4>
            <p>Bucket: <code>{output.bucket}</code></p>
            <p>Key: <code>{output.key}</code></p>
            <p>Size (bytes): {output.size ?? "not returned"}</p>
            <details>
              <summary>Server-provided output metadata</summary>
              <pre>{outputReview.metadata}</pre>
            </details>
            {source ? (
              <button type="button" onClick={() => onReviewSource(source)}>Review source</button>
            ) : null}
            <OutputCandidates review={outputReview} />
          </article>
        );
      })}
    </div>
  );
}

interface OutputsResultProps {
  state: RequestState<ExecutionReview>;
  onReviewSource: (source: SourceSelection) => void;
}

function OutputsResult({ state, onReviewSource }: OutputsResultProps): ReactElement {
  const review = state.value;
  return (
    <section aria-label="Execution outputs" aria-busy={state.loading}>
      <h2>Execution outputs</h2>
      {state.loading ? <p role="status">Loading workflow outputs…</p> : null}
      <FailureNotice state={state} />
      {!state.loading && !state.error && !review ? (
        <p role="status">Enter an execution ID to review its server-provided outputs.</p>
      ) : null}
      {review ? (
        <>
          <h3>Execution <code>{review.executionId}</code></h3>
          <p>Execution status: {review.executionStatus ?? "not returned"}</p>
          <p>Outputs source: {review.outputsSource}</p>
          <OutputRows review={review} onReviewSource={onReviewSource} />
        </>
      ) : null}
    </section>
  );
}

function InlineDerivativeMedia({ derivative }: { derivative: PlayableDerivative }): ReactElement | null {
  const mediaUrl = playbackMediaUrl(derivative);
  const contentType = derivative.content_type?.toLowerCase() ?? "";
  if (!mediaUrl) return null;
  if (contentType.startsWith("video/")) {
    return <video controls preload="metadata" aria-label="Verified video derivative" src={mediaUrl} />;
  }
  if (contentType.startsWith("audio/")) {
    return <audio controls preload="metadata" aria-label="Verified audio derivative" src={mediaUrl} />;
  }
  if (contentType.startsWith("image/")) {
    return <img alt={`Verified derivative: ${derivative.key}`} src={mediaUrl} />;
  }
  return null;
}

function DerivativeReview({ review }: { review: Extract<PlayableReview, { kind: "playable" }> }): ReactElement | null {
  if (review.reviewUrl) return <ClassicReviewLink href={review.reviewUrl} label="Review derivative" />;
  if (review.derivative.bucket && review.derivative.key) return null;
  return <p role="alert">Review unavailable: the derivative location is incomplete.</p>;
}

function PlayableResult({ review }: { review: PlayableReview }): ReactElement {
  if (review.kind === "not-playable") {
    return (
      <div role="status" aria-label="Not playable">
        <p>Not playable: {review.reason}</p>
        {review.reasonCode ? <p>Reason code: <code>{review.reasonCode}</code></p> : null}
      </div>
    );
  }
  const derivative = review.derivative;
  return (
    <div aria-label="Verified playable derivative">
      <h3>Verified playable derivative</h3>
      <p>Bucket: {derivative.bucket ?? "not returned"}</p>
      <p>Key: <code>{derivative.key}</code></p>
      <p>Content type: {derivative.content_type ?? "not returned"}</p>
      <pre>{review.derivativeMetadata}</pre>
      {review.verificationMetadata ? (
        <details open>
          <summary>Server verification</summary>
          <pre>{review.verificationMetadata}</pre>
        </details>
      ) : null}
      <InlineDerivativeMedia derivative={derivative} />
      <DerivativeReview review={review} />
    </div>
  );
}

interface ReviewNoteFormProps {
  note: string;
  saveState: ReviewSaveState;
  onNoteChange(note: string): void;
  onSave(event: FormEvent<HTMLFormElement>): void;
}

function ReviewNoteForm({ note, saveState, onNoteChange, onSave }: ReviewNoteFormProps): ReactElement {
  const saving = saveState.status === "saving";
  return (
    <form aria-label="Review note" onSubmit={onSave}>
      <label htmlFor="r4-media-review-note">Review note</label>
      <textarea
        id="r4-media-review-note"
        name="note"
        value={note}
        onChange={(event) => onNoteChange(event.target.value)}
        placeholder="Record a review of this verified derivative"
        required
      />
      <button type="submit" disabled={saving || !note.trim()}>
        {saving ? "Saving review…" : "Save review note"}
      </button>
      {saveState.status === "saved" ? (
        <p role="status">Review note saved to <code>{saveState.key}</code>.</p>
      ) : null}
      {saveState.status === "conflict" ? (
        <p role="status">Review note conflict: <code>{saveState.key}</code> already exists. It was not overwritten.</p>
      ) : null}
      {saveState.status === "error" ? (
        <p role="alert">{saveState.message ?? "Review note could not be saved."}</p>
      ) : null}
    </form>
  );
}

function PlayableLookupResult({ state }: { state: RequestState<PlayableReview> }): ReactElement {
  return (
    <section aria-label="Playable lookup result" aria-busy={state.loading}>
      <h2>Playable lookup result</h2>
      {state.loading ? <p role="status">Looking up a verified playable derivative…</p> : null}
      <FailureNotice state={state} />
      {!state.loading && !state.error && !state.value ? (
        <p role="status">Enter a source bucket and key to look up a playable derivative.</p>
      ) : null}
      {state.value ? <PlayableResult review={state.value} /> : null}
    </section>
  );
}

function MediaPageSession({ env, session, executionId: arrivalId, fetch: fetchOverride }: MediaPageProps): ReactElement {
  const transport = fetchOverride ?? env.fetch;
  const upload = env.commandFetch as unknown as MediaReviewUpload;
  const project = session.project;
  const classicBase = classicConsoleBase(env.base);
  const [executionInput, setExecutionInput] = useState(arrivalId ?? "");
  const [sourceBucket, setSourceBucket] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [outputs, setOutputs] = useState<RequestState<ExecutionReview>>(idleState);
  const [playable, setPlayable] = useState<RequestState<PlayableReview>>(idleState);
  const [treeBucket, setTreeBucket] = useState("");
  const [treePrefix, setTreePrefix] = useState("");
  const [tree, setTree] = useState<RequestState<MediaTreeEntry[]>>(idleState);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewSave, setReviewSave] = useState<ReviewSaveState>(IDLE_REVIEW_SAVE);
  const outputsRequest = useRef(0);
  const playableRequest = useRef(0);
  const treeRequest = useRef(0);
  const reviewSaveRequest = useRef(0);
  const outputsController = useRef<AbortController | null>(null);
  const playableController = useRef<AbortController | null>(null);
  const verifiedSource = useRef<{ bucket: string; key: string } | null>(null);
  const verifiedExecutionId = useRef<string | null>(null);
  const treeController = useRef<AbortController | null>(null);

  useEffect(() => () => {
    outputsRequest.current += 1;
    playableRequest.current += 1;
    treeRequest.current += 1;
    reviewSaveRequest.current += 1;
    outputsController.current?.abort();
    playableController.current?.abort();
    treeController.current?.abort();
  }, []);

  async function loadTree(bucket: string, prefix: string): Promise<void> {
    const request = ++treeRequest.current;
    treeController.current?.abort();
    const controller = new AbortController();
    treeController.current = controller;
    setTree({ loading: true, value: null, error: null });
    try {
      const entries = await fetchMediaTreeRecursive(transport, bucket, prefix, controller.signal);
      if (request !== treeRequest.current) return;
      setTree({ loading: false, value: entries, error: null });
    } catch (thrown) {
      if (request !== treeRequest.current || controller.signal.aborted) return;
      const failure = treeFailure(thrown);
      setTree({ loading: false, value: null, error: failure.message, detail: failure.detail });
    }
  }

  // Arriving from a finished run: its outputs are loaded without retyping the id.
  useEffect(() => {
    if (arrivalId) void loadOutputs(arrivalId);
    // Once per run: the page is keyed by it (MediaPage), so a new id is a new mount.
  }, [arrivalId]);

  async function loadOutputs(input: string): Promise<void> {
    const request = ++outputsRequest.current;
    outputsController.current?.abort();
    const executionId = input.trim();
    if (!executionId) {
      setOutputs({ loading: false, value: null, error: "Enter an execution ID." });
      return;
    }
    const controller = new AbortController();
    outputsController.current = controller;
    setOutputs({ loading: true, value: null, error: null });
    try {
      const manifest = await fetchExecutionOutputs(transport, executionId, controller.signal);
      if (request !== outputsRequest.current) return;
      setOutputs({ loading: false, value: projectExecutionOutputs(manifest, classicBase), error: null });
    } catch (thrown) {
      if (request !== outputsRequest.current || controller.signal.aborted) return;
      const failure = outputsFailure(thrown, project);
      setOutputs({ loading: false, value: null, error: failure.message, detail: failure.detail });
    }
  }

  async function loadPlayable(
    sourceBucket: string,
    sourceKey: string,
    executionId?: string | null,
  ): Promise<void> {
    const request = ++playableRequest.current;
    playableController.current?.abort();
    if (!sourceBucket.trim() || !sourceKey.trim()) {
      setPlayable({ loading: false, value: null, error: "Enter both a source bucket and key." });
      return;
    }
    const controller = new AbortController();
    playableController.current = controller;
    reviewSaveRequest.current += 1;
    verifiedSource.current = null;
    verifiedExecutionId.current = null;
    setReviewNote("");
    setReviewSave(IDLE_REVIEW_SAVE);
    setPlayable({ loading: true, value: null, error: null });
    try {
      const result = await fetchMediaPlayable(transport, sourceBucket, sourceKey, controller.signal);
      if (request !== playableRequest.current) return;
      const source = { bucket: sourceBucket, key: sourceKey };
      verifiedSource.current = source;
      verifiedExecutionId.current = executionId ?? null;
      setPlayable({ loading: false, value: projectPlayableReview(result, source, executionId, classicBase), error: null });
    } catch (thrown) {
      if (request !== playableRequest.current || controller.signal.aborted) return;
      const failure = playableFailure(thrown);
      setPlayable({ loading: false, value: null, error: failure.message, detail: failure.detail });
    }
  }

  function submitOutputs(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void loadOutputs(executionInput);
  }

  function submitPlayable(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void loadPlayable(sourceBucket, sourceKey);
  }

  function reviewOutputSource(source: SourceSelection): void {
    setSourceBucket(source.bucket);
    setSourceKey(source.key);
    void loadPlayable(source.bucket, source.key, outputs.value?.executionId);
  }

  function reviewTreeSource(source: SourceSelection): void {
    setSourceBucket(source.bucket);
    setSourceKey(source.key);
    void loadPlayable(source.bucket, source.key);
  }

  async function submitReviewNote(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const review = playable.value;
    const note = reviewNote.trim();
    if (reviewSave.status === "saving" || review?.kind !== "playable" || !verifiedSource.current || !note) return;
    const request = ++reviewSaveRequest.current;
    setReviewSave({ status: "saving", key: null, message: null });
    const result = await saveMediaReview({
      source: verifiedSource.current,
      note: reviewNote,
      executionId: verifiedExecutionId.current,
      reviewer: session.user,
      etag: review.derivative.etag,
      serverAttested: review.derivative.verification?.server_attested,
      candidate: review.derivative,
    }, { fetch: upload });
    if (request !== reviewSaveRequest.current) return;
    setReviewSave({ status: result.status, key: result.key, message: result.status === "error" ? result.message : null });
  }

  return (
    <div className="r4-workflow-workbench r4-media-review">
      <h1>Media review</h1>
      <p>Review execution outputs and only the playback candidates and verified derivatives returned by the server.</p>
      <MediaTree
        bucket={treeBucket}
        prefix={treePrefix}
        entries={tree.value}
        loading={tree.loading}
        error={tree.error}
        detail={tree.detail ?? null}
        onBucketChange={setTreeBucket}
        onPrefixChange={setTreePrefix}
        onBrowse={loadTree}
        onSelect={reviewTreeSource}
      />
      <form aria-label="Execution outputs lookup" onSubmit={submitOutputs}>
        <label htmlFor="r4-media-execution-id">Execution ID</label>
        <input
          id="r4-media-execution-id"
          name="execution_id"
          value={executionInput}
          onChange={(event) => setExecutionInput(event.target.value)}
          required
        />
        <button type="submit" disabled={outputs.loading}>
          {outputs.loading ? "Loading outputs…" : "Load outputs"}
        </button>
      </form>
      <OutputsResult state={outputs} onReviewSource={reviewOutputSource} />
      <form aria-label="Playable derivative lookup" onSubmit={submitPlayable}>
        <h2>Source playable lookup</h2>
        <label htmlFor="r4-media-source-bucket">Source bucket</label>
        <input
          id="r4-media-source-bucket"
          name="bucket"
          value={sourceBucket}
          onChange={(event) => setSourceBucket(event.target.value)}
          required
        />
        <label htmlFor="r4-media-source-key">Source key</label>
        <input
          id="r4-media-source-key"
          name="key"
          value={sourceKey}
          onChange={(event) => setSourceKey(event.target.value)}
          required
        />
        <button type="submit" disabled={playable.loading}>
          {playable.loading ? "Looking up…" : "Look up playable derivative"}
        </button>
      </form>
      <PlayableLookupResult state={playable} />
      {playable.value?.kind === "playable" ? (
        <ReviewNoteForm
          note={reviewNote}
          saveState={reviewSave}
          onNoteChange={setReviewNote}
          onSave={submitReviewNote}
        />
      ) : null}
    </div>
  );
}

/** Logout unmounts the page; the key also clears principal/project-local state. */
export function MediaPage(props: MediaPageProps): ReactElement {
  if (!props.session.project) {
    return (
      <section className="r4-workflow-workbench r4-media-review" aria-label="Media review">
        <h1>Media review</h1>
        <p role="status">Select a project before reviewing execution outputs or media.</p>
      </section>
    );
  }
  const binding = `${props.session.user}\u0000${props.session.project}\u0000${props.executionId ?? ""}`;
  return <MediaPageSession key={binding} {...props} />;
}
