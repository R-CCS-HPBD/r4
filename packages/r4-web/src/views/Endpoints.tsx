/**
 * Endpoints: the models being served, as `/gw/endpoints` lists them.
 *
 * Rows are shown as served; the backend job column carries the scheduler's
 * identity when the row has one (absent rows render blank, never made up).
 */

import { LoadError, Purpose } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { Status, Time } from "../components/Status";
import { gatewayJson, useLoad, type Load } from "../components/useLoad";

export interface EndpointRow {
  job_id: string;
  backend_job_id?: string | null;
  project_id: string;
  model: string;
  host: string;
  port: number;
  status: string;
  ready_at?: string | null;
  expires_at?: string | null;
  backend?: string;
}

function EndpointTableRow({ row }: { row: EndpointRow }) {
  return (
    <tr>
      <td className="r4-id">{row.job_id}</td>
      <td className="r4-id">{row.backend_job_id ?? ""}</td>
      <td>{row.model}</td>
      <td><Status value={row.status} /></td>
      <td className="r4-id">{row.host}:{row.port}</td>
      <td className="r4-nowrap">{row.ready_at ? <Time value={row.ready_at} /> : ""}</td>
    </tr>
  );
}

function EndpointsTable({ rows }: { rows: EndpointRow[] }) {
  return (
    <div className="r4-table-wrap">
      <table className="r4-table">
        <thead>
          <tr>
            <th>Instance</th>
            <th>Backend job</th>
            <th>Model</th>
            <th>Status</th>
            <th>Address</th>
            <th>Ready since</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <EndpointTableRow key={`${row.project_id ?? ""}/${row.job_id}`} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EndpointsBody({ load }: { load: Load<EndpointRow[]> }) {
  if (load.failure) return <LoadError failure={load.failure} onRetry={load.retry} retrying={load.retrying} />;
  if (load.data === null) return <p role="status">Loading endpoints…</p>;
  if (load.data.length === 0) {
    return (
      <p>No model is being served. Endpoints appear when a workflow or a session starts one.</p>
    );
  }
  return <EndpointsTable rows={load.data} />;
}

export function Endpoints() {
  const load = useLoad<EndpointRow[]>("The endpoints could not be loaded", async (signal) =>
    (await gatewayJson<{ endpoints: EndpointRow[] }>(
      "/gw/endpoints?include_stopped=true&limit=200", signal,
    )).endpoints ?? []);
  return (
    <Shell title="Endpoints">
      <div className="r4-page">
        <Purpose>Models being served for your projects.</Purpose>
        <EndpointsBody load={load} />
      </div>
    </Shell>
  );
}
