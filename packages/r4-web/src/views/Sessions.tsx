/**
 * Live server-owned companion sessions (D-30).
 *
 * This view renders only the snapshots returned by the session list adapter.
 * Detail is read only after an explicit row selection; archiving cannot be
 * undone, so it is asked once, naming the session and what will happen.
 */

import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  archiveCompanionSession,
  getCompanionSession,
  listCompanionSessions,
  pauseCompanionSessionVenue,
  resumeCompanionSessionVenue,
  type CompanionSession,
} from "../companion/sessions";
import {
  sessionVenueControl,
  type SessionVenueControl,
} from "../companion/sessionVenueControls";
import { NO_VALUE, describeFailure, type Failure } from "../companion/format";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { LoadError } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { useProjectChange } from "../components/useSelectedProject";
import { Status, Time } from "../components/Status";

type LoadStatus = "loading" | "ready" | "error";
type DetailStatus = "idle" | LoadStatus;

function detailText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

/** `"Fit all stations" (s-rich)`: the name the person gave, then the id. */
export function sessionTitle(session: CompanionSession): string {
  const name = typeof session.name === "string" ? session.name.trim() : "";
  return name ? `"${name}" (${session.session_id})` : session.session_id;
}

interface SessionTableProps {
  rows: CompanionSession[];
  disabled: boolean;
  onSelect: (sessionId: string) => void;
}

function SessionTableRow({ row, disabled, onSelect }: { row: CompanionSession } & Omit<SessionTableProps, "rows">) {
  return (
    <tr>
      <td>{row.name || NO_VALUE}</td>
      <td className="r4-id">{row.session_id}</td>
      <td><Status value={row.state} /></td>
      <td>{row.venue || NO_VALUE}</td>
      <td className="r4-nowrap"><Time value={row.updated_at} /></td>
      <td>{row.revision ?? NO_VALUE}</td>
      <td className="r4-nowrap"><Time value={row.archived_at} /></td>
      <td className="r4-row-action">
        <button
          type="button"
          className="r4-action"
          aria-label={`View session ${row.session_id}`}
          disabled={disabled}
          onClick={() => onSelect(row.session_id)}
        >
          View detail
        </button>
      </td>
    </tr>
  );
}

function SessionTable({ rows, disabled, onSelect }: SessionTableProps) {
  return (
    <div className="r4-table-wrap">
      <table className="r4-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Session ID</th>
            <th>Status</th>
            <th>Site</th>
            <th>Updated</th>
            <th>Revision</th>
            <th>Archived</th>
            <th className="r4-row-action">Detail</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <SessionTableRow key={row.session_id} row={row} disabled={disabled} onSelect={onSelect} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The fields this console has words for, in the order they are shown. */
const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  session_id: "Session ID",
  state: "Status",
  venue: "Site",
  updated_at: "Updated",
  archived_at: "Archived",
  revision: "Revision",
};
const TIME_FIELDS = new Set(["updated_at", "archived_at"]);

function FieldValue({ name, value }: { name: string; value: unknown }) {
  if (TIME_FIELDS.has(name)) return <Time value={value} />;
  if (name === "state" && typeof value === "string") return <Status value={value} />;
  return <>{detailText(value) || NO_VALUE}</>;
}

function OtherFields({ detail }: { detail: CompanionSession }) {
  const others = Object.entries(detail).filter(([key]) => !(key in FIELD_LABELS));
  if (others.length === 0) return null;
  return (
    <details className="r4-details">
      <summary>Other fields</summary>
      <dl style={styles.fields}>
        {others.map(([key, value]) => (
          <div key={key} style={styles.field}>
            <dt style={styles.fieldName}>{key}</dt>
            <dd style={styles.fieldValue}>{detailText(value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

interface SessionDetailProps {
  detail: CompanionSession;
  archivePending: boolean;
  archiveFailure: Failure | null;
  venuePending: SessionVenueControl | null;
  venueFailure: Failure | null;
  onArchive: () => void;
  onVenueControl: (control: SessionVenueControl) => void;
}

function SessionDetail({
  detail,
  archivePending,
  archiveFailure,
  venuePending,
  venueFailure,
  onArchive,
  onVenueControl,
}: SessionDetailProps) {
  const shown = Object.keys(FIELD_LABELS).filter((key) => key in detail);
  const venueControl = sessionVenueControl(detail);
  const controlsDisabled = archivePending || venuePending !== null;
  return (
    <section aria-label="Session detail" style={styles.detail}>
      <div style={styles.detailHeader}>
        <h2 style={styles.detailHeading}>Session detail</h2>
        <div style={styles.detailActions}>
          {venueControl && (
            <button
              type="button"
              aria-label={`${venueControl === "pause" ? "Pause" : "Resume"} session venue`}
              disabled={controlsDisabled}
              aria-busy={venuePending === venueControl}
              onClick={() => onVenueControl(venueControl)}
              style={styles.venueButton}
            >
              {venueControl === "pause" ? "Pause venue" : "Resume venue"}
            </button>
          )}
          <button
            type="button"
            aria-label="Archive session"
            disabled={controlsDisabled}
            onClick={onArchive}
            style={styles.archiveButton}
          >
            {archivePending ? "Archiving…" : "Archive session"}
          </button>
        </div>
      </div>
      {archivePending && <p role="status">Archiving session…</p>}
      {archiveFailure && <LoadError failure={archiveFailure} />}
      {venueFailure && <LoadError failure={venueFailure} />}
      <dl style={styles.fields}>
        {shown.map((key) => (
          <div key={key} style={styles.field}>
            <dt style={styles.fieldLabel}>{FIELD_LABELS[key]}</dt>
            <dd style={styles.fieldValue}><FieldValue name={key} value={detail[key]} /></dd>
          </div>
        ))}
      </dl>
      <OtherFields detail={detail} />
    </section>
  );
}

function ArchiveQuestion({ session, onConfirm, onCancel }: {
  session: CompanionSession;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      title={`Archive session ${sessionTitle(session)}?`}
      confirmLabel="Archive session"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        The session is closed for good: it can no longer be continued, and this console cannot
        restore it. Its history is kept on the server.
      </p>
    </ConfirmDialog>
  );
}

interface SessionListProps extends SessionTableProps {
  status: LoadStatus;
  failure: Failure | null;
  onRetry: () => void;
}

function SessionList({ status, failure, rows, disabled, onSelect, onRetry }: SessionListProps) {
  if (failure) return <LoadError failure={failure} onRetry={onRetry} retrying={status === "loading"} />;
  if (status === "loading") return <p role="status">Loading sessions…</p>;
  if (rows.length === 0) {
    return <p>No sessions yet. A session appears here once you start a chat with R4.</p>;
  }
  return <SessionTable rows={rows} disabled={disabled} onSelect={onSelect} />;
}

interface DetailState {
  status: DetailStatus;
  detail: CompanionSession | null;
  failure: Failure | null;
}

const NO_DETAIL: DetailState = { status: "idle", detail: null, failure: null };

interface DetailPaneProps extends Omit<SessionDetailProps, "detail"> {
  state: DetailState;
}

function DetailPane({ state, ...controls }: DetailPaneProps) {
  if (state.status === "loading") return <p role="status">Loading session detail…</p>;
  if (state.failure) return <LoadError failure={state.failure} />;
  if (!state.detail) return <p>Select a session to view its detail.</p>;
  return <SessionDetail detail={state.detail} {...controls} />;
}

const ARCHIVED_NOTICE_ID = "session-archived-notice";

function focusArchivedNotice() {
  if (typeof document === "undefined") return;
  document.getElementById(ARCHIVED_NOTICE_ID)?.focus();
}

export function Sessions() {
  const [rows, setRows] = useState<CompanionSession[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [detailState, setDetailState] = useState<DetailState>(NO_DETAIL);
  const [confirming, setConfirming] = useState(false);
  const [archivePending, setArchivePending] = useState(false);
  const [archiveFailure, setArchiveFailure] = useState<Failure | null>(null);
  const [archivedNotice, setArchivedNotice] = useState("");
  const [venuePending, setVenuePending] = useState<SessionVenueControl | null>(null);
  const [venueFailure, setVenueFailure] = useState<Failure | null>(null);
  const detailRequest = useRef(0);
  const venueRequest = useRef(0);
  const { detail } = detailState;

  async function selectSession(sessionId: string) {
    const request = ++detailRequest.current;
    setDetailState({ ...NO_DETAIL, status: "loading" });
    setArchiveFailure(null);
    setArchivedNotice("");
    venueRequest.current += 1;
    setVenuePending(null);
    setVenueFailure(null);
    try {
      const result = await getCompanionSession(sessionId);
      if (request !== detailRequest.current) return;
      setDetailState({ status: "ready", detail: result, failure: null });
    } catch (reason: unknown) {
      if (request !== detailRequest.current) return;
      setDetailState({
        status: "error",
        detail: null,
        failure: describeFailure("The detail of this session could not be loaded", reason),
      });
    }
  }

  function askArchive() {
    if (!detail || archivePending) return;
    setConfirming(true);
  }

  function venueActionIsCurrent(request: number, action: number): boolean {
    return request === detailRequest.current && action === venueRequest.current;
  }

  async function reloadControlledVenue(sessionId: string, request: number, action: number) {
    const refreshed = await getCompanionSession(sessionId);
    if (venueActionIsCurrent(request, action)) {
      setDetailState({ status: "ready", detail: refreshed, failure: null });
    }
  }

  function reportVenueFailure(control: SessionVenueControl, reason: unknown) {
    const operation = control === "pause" ? "paused" : "resumed";
    setVenueFailure(describeFailure(`The venue could not be ${operation}`, reason));
  }

  async function requestVenueControl(control: SessionVenueControl, sessionId: string) {
    if (control === "pause") {
      await pauseCompanionSessionVenue(sessionId);
    } else {
      await resumeCompanionSessionVenue(sessionId);
    }
  }

  async function controlSelectedVenue(control: SessionVenueControl) {
    if (!detail || venuePending || archivePending || sessionVenueControl(detail) !== control) return;
    const sessionId = detail.session_id;
    const request = detailRequest.current;
    const action = ++venueRequest.current;
    setVenuePending(control);
    setVenueFailure(null);
    try {
      await requestVenueControl(control, sessionId);
      if (!venueActionIsCurrent(request, action)) return;
      await reloadControlledVenue(sessionId, request, action);
    } catch (reason: unknown) {
      if (venueActionIsCurrent(request, action)) reportVenueFailure(control, reason);
    } finally {
      if (action === venueRequest.current) setVenuePending(null);
    }
  }

  async function archiveSelected() {
    setConfirming(false);
    if (!detail || archivePending) return;
    detailRequest.current += 1;
    venueRequest.current += 1;
    setVenuePending(null);
    setVenueFailure(null);
    setArchivePending(true);
    setArchiveFailure(null);
    try {
      await archiveCompanionSession(detail.session_id);
      detailRequest.current += 1;
      setDetailState(NO_DETAIL);
      setArchivedNotice(`Session ${sessionTitle(detail)} archived.`);
      setReload((value) => value + 1);
    } catch (reason: unknown) {
      setArchiveFailure(describeFailure("The session was not archived", reason));
    } finally {
      setArchivePending(false);
    }
  }

  useEffect(() => {
    let active = true;
    setRows([]);
    setStatus("loading");
    // A retry keeps the failure, and its Retry button, until the answer is here.
    if (!retrying) setFailure(null);
    listCompanionSessions()
      .then((result) => {
        if (!active) return;
        setRows(result.snapshots);
        setFailure(null);
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setRows([]);
        setFailure(describeFailure("The sessions could not be loaded", reason));
        setStatus("error");
      })
      .finally(() => {
        if (active) setRetrying(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  useEffect(() => {
    if (archivedNotice) focusArchivedNotice();
  }, [archivedNotice]);

  // The sessions listed are the selected project's: another project, another list.
  useProjectChange(() => {
    detailRequest.current += 1;
    venueRequest.current += 1;
    setDetailState(NO_DETAIL);
    setArchivedNotice("");
    setVenuePending(null);
    setVenueFailure(null);
    setReload((value) => value + 1);
  });

  const refreshing = status === "loading" && reload > 0;
  const refresh = () => setReload((value) => value + 1);
  const retry = () => {
    setRetrying(true);
    refresh();
  };

  return (
    <Shell title="Sessions">
      <section style={styles.panel}>
        <div style={styles.toolbar}>
          <p style={styles.description}>Your chat sessions with R4.</p>
          <button
            type="button"
            className="r4-action"
            aria-label="Refresh sessions"
            onClick={refresh}
            disabled={status === "loading" || archivePending}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {archivedNotice && (
          <p id={ARCHIVED_NOTICE_ID} role="status" tabIndex={-1} style={styles.success}>
            {archivedNotice}
          </p>
        )}
        <SessionList
          status={status}
          failure={failure}
          rows={rows}
          disabled={archivePending}
          onSelect={(sessionId) => void selectSession(sessionId)}
          onRetry={retry}
        />
        <DetailPane
          state={detailState}
          archivePending={archivePending}
          archiveFailure={archiveFailure}
          venuePending={venuePending}
          venueFailure={venueFailure}
          onArchive={askArchive}
          onVenueControl={(control) => void controlSelectedVenue(control)}
        />
        {confirming && detail && (
          <ArchiveQuestion
            session={detail}
            onConfirm={() => void archiveSelected()}
            onCancel={() => setConfirming(false)}
          />
        )}
      </section>
    </Shell>
  );
}

const styles: Record<string, CSSProperties> = {
  panel: { maxWidth: "1400px" },
  toolbar: { display: "flex", alignItems: "center", gap: "1rem", marginBottom: "1rem" },
  description: { color: "#94a3b8", fontSize: "0.85rem", margin: 0, flex: 1 },
  success: { color: "#34d399" },
  detail: { marginTop: "1.5rem", paddingTop: "1rem", borderTop: "1px solid #334155" },
  detailHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" },
  detailHeading: { margin: 0, fontSize: "1.1rem" },
  detailActions: { display: "flex", gap: "0.5rem", flexWrap: "wrap" },
  venueButton: {
    padding: "0.375rem 0.75rem",
    backgroundColor: "#172554",
    border: "1px solid #3b82f6",
    borderRadius: "4px",
    color: "#bfdbfe",
    cursor: "pointer",
  },
  archiveButton: {
    padding: "0.375rem 0.75rem",
    backgroundColor: "#451a1a",
    border: "1px solid #b91c1c",
    borderRadius: "4px",
    color: "#fecaca",
    cursor: "pointer",
  },
  fields: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(16rem, 100%), 1fr))", gap: "0.75rem" },
  field: { padding: "0.625rem", backgroundColor: "#111c2e", borderRadius: "4px" },
  fieldLabel: { color: "#94a3b8", fontSize: "0.8rem" },
  fieldName: { color: "#94a3b8", fontFamily: "ui-monospace, monospace", fontSize: "0.75rem" },
  fieldValue: { margin: "0.25rem 0 0", overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
};
