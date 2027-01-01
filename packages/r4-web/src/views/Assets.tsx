/**
 * Assets: what is registered for the caller's projects.
 * Reads `/gw/assets` once (snapshot), then polls the caller-held
 * `/gw/assets/patch` lane every `POLL_MS` ms — never a second request for
 * full rows until the hashes spin.
 *
 * Split per the complexity gate: fetch/poll hook + pure render segments.
 */

import { useEffect, useRef, useState } from "react";
import { describeFailure, type Failure } from "../companion/format";
import { LoadError, Purpose } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { useProjectChange } from "../components/useSelectedProject";
import { Status } from "../components/Status";
import {
  fetchAssetSnapshot,
  postAssetPatch,
  mergeIntoSnapshot,
  rowShapeHash,
  type AssetRow,
  type AssetSnapshot,
} from "../companion/assets";

const POLL_MS = 12_000;

const KIND_COLOR: Record<string, string> = {
  artifact: "#38bdf8",
  endpoints: "#34d399",
  knowledge: "#fbbf24",
  job: "#f87171",
  model: "#a78bfa",
};

async function callerBaseOf(rows: AssetRow[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    rows.map(async (r) => {
      const hash = await rowShapeHash(r);
      return [`${r.kind}:${r.asset_id}`, hash] as [string, string];
    }),
  );
  return Object.fromEntries(entries);
}

function useAssetsStore(): {
  snap: AssetSnapshot | null;
  failure: Failure | null;
  retry: () => void;
  retrying: boolean;
} {
  const [snap, setSnap] = useState<AssetSnapshot | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // The assets listed are the selected project's: another project, another list.
  useProjectChange(() => setReload((count) => count + 1));

  useEffect(() => {
    let mounted = true;
    setSnap(null);
    // A retry keeps the failure, and its Retry button, until the answer is here.
    if (!retrying) setFailure(null);
    (async () => {
      try {
        const initial = await fetchAssetSnapshot();
        if (!mounted) return;
        setSnap(initial);
        setFailure(null);
        setRetrying(false);
        const base = await callerBaseOf(initial.rows);
        const pollOnce = async () => {
          try {
            const patch = await postAssetPatch(base);
            if (!mounted) return;
            setSnap((cur) => (cur ? mergeIntoSnapshot(cur, patch) : cur));
          } catch (err) {
            void err;
          }
        };
        await pollOnce();
        if (mounted) timer.current = setInterval(pollOnce, POLL_MS);
      } catch (err) {
        if (!mounted) return;
        setFailure(describeFailure("The assets could not be loaded", err));
        setRetrying(false);
      }
    })();
    return () => {
      mounted = false;
      if (timer.current) clearInterval(timer.current);
    };
  }, [reload]);

  const retry = () => {
    setRetrying(true);
    setReload((count) => count + 1);
  };
  return { snap, failure, retry, retrying };
}

function AssetTableRow({ row }: { row: AssetRow }) {
  return (
    <tr>
      <td>
        <span style={{ color: KIND_COLOR[row.kind] ?? "#d4d4d8" }}>{row.kind}</span>
      </td>
      <td className="r4-id" title={row.asset_id}>{row.asset_id}</td>
      <td><Status value={typeof row.status === "string" ? row.status : ""} /></td>
      <td>{String((row as { scope?: string }).scope ?? "")}</td>
      <td>{row.title ?? ""}</td>
    </tr>
  );
}

export function AssetsTable({ rows }: { rows: AssetRow[] }) {
  return (
    <>
      <p className="r4-muted">{rows.length === 1 ? "1 item" : `${rows.length} items`}</p>
      <div className="r4-table-wrap">
        <table className="r4-table">
          <thead>
            <tr>
              <th>Kind</th>
              <th>ID</th>
              <th>Status</th>
              <th>Scope</th>
              <th>Title</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <AssetTableRow key={`${row.kind}:${row.asset_id}`} row={row} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function AssetsBody({ store }: { store: ReturnType<typeof useAssetsStore> }) {
  if (store.failure) return <LoadError failure={store.failure} onRetry={store.retry} retrying={store.retrying} />;
  if (store.snap === null) return <p role="status">Loading assets…</p>;
  if (store.snap.rows.length === 0) {
    return <p>Nothing is registered yet. Workflows, models and data appear here once a project registers them.</p>;
  }
  return <AssetsTable rows={store.snap.rows} />;
}

export function Assets() {
  const store = useAssetsStore();
  return (
    <Shell title="Assets">
      <div className="r4-page">
        <Purpose>Workflows, models and data registered for your projects.</Purpose>
        <AssetsBody store={store} />
      </div>
    </Shell>
  );
}
