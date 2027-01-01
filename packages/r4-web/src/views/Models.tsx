/**
 * Models catalog view — LIVE rows only (web honesty contract; P10-C3 UI leg).
 *
 * Renders `/gw/models` (`ModelListResponse`) exactly as served. The
 * `visibility_source` chip is the WP-06 round-2 grant badge: a `grant`
 * value means the row is visible because a VERIFIED live grant pins it —
 * rendered as `[shared]` (same console language as the TUI v3 picker);
 * every other value marks its ownership lane. Rows without a computed
 * reason render no chip (never a fabricated badge).
 */

import { NO_VALUE } from "../companion/format";
import { LoadError, Purpose } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { Status } from "../components/Status";
import { gatewayJson, useLoad, type Load } from "../components/useLoad";

export interface ModelRow {
  model_id: string;
  name: string;
  scope: string;
  model_type: string;
  status: string;
  project_id: string | null;
  visibility_source: string | null;
}

interface ModelListResponse {
  models: ModelRow[];
  total: number;
}

function VisibilityChip({ source }: { source: string | null }) {
  if (!source || source === "none") return null;
  const shared = source === "grant";
  return (
    <span
      style={{
        ...styles.chip,
        ...(shared ? styles.chipShared : styles.chipLane),
      }}
      title={
        shared
          ? "Shared with this project by a grant"
          : `Owned by: ${source}`
      }
    >
      {shared ? "[shared]" : source}
    </span>
  );
}

function ModelsTable({ rows }: { rows: ModelRow[] }) {
  return (
    <div className="r4-table-wrap">
      <table className="r4-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Scope</th>
            <th>Type</th>
            <th>Status</th>
            <th>Project</th>
            <th>Access</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.model_id}>
              <td>{row.name}</td>
              <td>{row.scope}</td>
              <td>{row.model_type}</td>
              <td><Status value={row.status} /></td>
              <td className="r4-muted">{row.project_id ?? NO_VALUE}</td>
              <td><VisibilityChip source={row.visibility_source} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ModelsBody({ load }: { load: Load<ModelRow[]> }) {
  if (load.failure) return <LoadError failure={load.failure} onRetry={load.retry} retrying={load.retrying} />;
  if (load.data === null) return <p role="status">Loading models…</p>;
  if (load.data.length === 0) {
    return (
      <p>
        No models are available to this project. Ask your project administrator to register one.
      </p>
    );
  }
  return <ModelsTable rows={load.data} />;
}

export function Models() {
  const load = useLoad<ModelRow[]>("The models could not be loaded", async (signal) =>
    (await gatewayJson<ModelListResponse>("/gw/models?limit=200", signal)).models ?? []);
  return (
    <Shell title="Models">
      <div className="r4-page">
        <Purpose>Models your projects can use, and how each one reached you.</Purpose>
        <ModelsBody load={load} />
      </div>
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  chip: {
    padding: "0.05rem 0.4rem",
    borderRadius: 4,
    fontSize: "0.72rem",
    whiteSpace: "nowrap" as const,
  },
  chipShared: {
    backgroundColor: "#134e4a",
    color: "#5eead4",
    border: "1px solid #2dd4bf",
  },
  chipLane: {
    backgroundColor: "#1e293b",
    color: "#94a3b8",
    border: "1px solid #334155",
  },
};
