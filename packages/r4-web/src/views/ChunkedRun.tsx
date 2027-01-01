/** A chunked selection in the media Run pane: its planned split, then the
 * parent run and its chunks (ADR-115 D-7, slice S8). */

import { useRef, useState, type CSSProperties } from "react";
import {
  cancelChunkedRun,
  fetchChunkedRun,
  plannedChunks,
  type ChunkedRunState,
  type WorkflowChunk,
} from "../companion/workflowBatch";

const SHOWN_SIZES = 5;
const INITIAL_CHUNK_ROWS = 50;
const TERMINAL_PARENT_STATUSES = new Set([
  "succeeded",
  "completed",
  "all_complete",
  "failed",
  "cancelled",
  "lost",
]);

/** How the server's plan splits the selection; nothing for one run. */
export function PlannedChunks({ plan }: { plan: unknown }) {
  const sizes = plannedChunks(plan);
  if (!sizes) return null;
  const objects = sizes.reduce((sum, size) => sum + size, 0);
  const shown = sizes.slice(0, SHOWN_SIZES).join(", ");
  const more = sizes.length > SHOWN_SIZES ? ", …" : "";
  const runs = sizes.length === 1 ? "run" : "runs";
  return <p>{`This plan starts ${sizes.length} ${runs} for ${objects} objects (${shown}${more}).`}</p>;
}

interface ChunkRowProps {
  chunk: WorkflowChunk;
  onOpenRun?: (executionId: string) => void;
}

function ChunkRow({ chunk, onOpenRun }: ChunkRowProps) {
  return (
    <tr>
      <td>{chunk.index}</td>
      <td>{chunk.items}</td>
      <td>{chunk.status}</td>
      <td>
        <a href="#media-review-heading" onClick={() => onOpenRun?.(chunk.execution_id)} style={styles.link}>
          {chunk.execution_id}
        </a>
      </td>
    </tr>
  );
}

interface ChunkedRunProps {
  started: ChunkedRunState;
  /** Loads one run into the output review below the Run pane. */
  onOpenRun?: (executionId: string) => void;
}

interface RunActionsProps {
  status: string | null;
  loading: boolean;
  cancelling: boolean;
  onRefresh: () => void;
  onCancel: () => void;
}

function RunActions({ status, loading, cancelling, onRefresh, onCancel }: RunActionsProps) {
  const busy = loading || cancelling;
  return (
    <>
      <button type="button" className="r4-action" onClick={onRefresh} disabled={busy}>
        {loading ? "Refreshing runs…" : "Refresh runs"}
      </button>
      {!TERMINAL_PARENT_STATUSES.has(status ?? "") ? (
        <button type="button" className="r4-action r4-action-danger" onClick={onCancel} disabled={busy} aria-busy={cancelling}>
          {cancelling ? "Cancelling whole selection…" : "Cancel whole selection"}
        </button>
      ) : null}
    </>
  );
}

export function ChunkedRun({ started, onOpenRun }: ChunkedRunProps) {
  const [run, setRun] = useState<ChunkedRunState>(started);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const cancelPending = useRef(false);
  const [error, setError] = useState("");
  const [showAllChunks, setShowAllChunks] = useState(false);
  const hiddenChunks = showAllChunks ? 0 : Math.max(0, run.chunks.length - INITIAL_CHUNK_ROWS);
  const visibleChunks = run.chunks.slice(0, run.chunks.length - hiddenChunks);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setRun(await fetchChunkedRun(started.execution_id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Workflow status request failed.");
    } finally {
      setLoading(false);
    }
  }

  async function cancel() {
    if (cancelPending.current) return;
    cancelPending.current = true;
    setCancelling(true);
    setError("");
    try {
      await cancelChunkedRun(run.execution_id);
      setRun(await fetchChunkedRun(run.execution_id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      cancelPending.current = false;
      setCancelling(false);
    }
  }

  return (
    <section aria-label="Chunked run">
      <h3>Runs of this selection</h3>
      <p>
        {"Parent run: "}<code>{run.execution_id}</code>
        {run.status ? ` (${run.status})` : ""}
      </p>
      <RunActions
        status={run.status}
        loading={loading}
        cancelling={cancelling}
        onRefresh={refresh}
        onCancel={cancel}
      />
      {error ? <p role="alert" style={styles.error}>Request error: {error}</p> : null}
      <table style={styles.table}>
        <thead>
          <tr><th>Chunk</th><th>Objects</th><th>Status</th><th>Run</th></tr>
        </thead>
        <tbody>
          {visibleChunks.map((chunk) => (
            <ChunkRow key={chunk.execution_id} chunk={chunk} onOpenRun={onOpenRun} />
          ))}
        </tbody>
      </table>
      {hiddenChunks > 0 ? (
        <button type="button" className="r4-action" onClick={() => setShowAllChunks(true)}>
          {`Show ${hiddenChunks} hidden chunk rows`}
        </button>
      ) : null}
    </section>
  );
}

const styles: Record<string, CSSProperties> = {
  table: { borderCollapse: "collapse", textAlign: "left", marginTop: "0.5rem", minWidth: "32rem" },
  link: { color: "#38bdf8", fontFamily: "ui-monospace, monospace" },
  error: { color: "#fca5a5" },
};
