/**
 * Stored research-round publications (D-45).
 *
 * Rows come from the authenticated artifact registry reader. The view shows
 * only fields present in artifact metadata; a URI is not a verification badge
 * and no publication object bytes are downloaded.
 */

import { useEffect, useState } from "react";
import {
  listPublications,
  publicationDraftDownloadUrl,
  publicationDetails,
  type PublicationArtifact,
} from "../companion/publications";
import { PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";
import { describeFailure, type Failure } from "../companion/format";
import { LoadError } from "../components/LoadError";
import { Shell } from "../components/Shell";

function countText(value: number | null): string {
  return value === null ? "—" : String(value);
}

function PublicationRow({ row }: { row: PublicationArtifact }) {
  const publication = publicationDetails(row);
  const draftDownloadUrl = publicationDraftDownloadUrl(publication.contentUri);
  const hasDetails = publication.title !== null || publication.contentUri !== null ||
    publication.claimCount !== null || publication.evidenceCount !== null;
  if (!hasDetails) {
    return (
      <tr style={styles.row}>
        <td className="r4-id">{publication.publicationId}</td>
        <td colSpan={4}>Details not recorded for this publication.</td>
      </tr>
    );
  }
  return (
    <tr style={styles.row}>
      <td className="r4-id">{publication.publicationId}</td>
      <td>{publication.title ?? "—"}</td>
      <td className="r4-wrap" style={styles.uri}>
        {publication.contentUri ?? "—"}
        {draftDownloadUrl !== null && (
          <div className="r4-actions" style={styles.download}>
            <a className="r4-action" href={draftDownloadUrl} download>Download draft</a>
          </div>
        )}
      </td>
      <td>{countText(publication.claimCount)}</td>
      <td>{countText(publication.evidenceCount)}</td>
    </tr>
  );
}

function PublicationTable({ rows }: { rows: PublicationArtifact[] }) {
  return (
    <div className="r4-table-wrap">
      <table className="r4-table">
        <thead>
          <tr>
            <th>Publication ID</th>
            <th>Title</th>
            <th>Content address</th>
            <th>Claims</th>
            <th>Evidence</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <PublicationRow key={String(row.id ?? row.metadata?.publication_id)} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Publications() {
  const [rows, setRows] = useState<PublicationArtifact[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reload, setReload] = useState(0);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let active = true;
    setStatus("loading");
    // A retry keeps the failure, and its Retry button, until the answer is here.
    if (!retrying) setFailure(null);
    listPublications()
      .then((nextRows) => {
        if (!active) return;
        setRows(nextRows);
        setFailure(null);
        setStatus("ready");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setFailure(describeFailure("The publications could not be loaded", reason));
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
    const refresh = (_event: Event) => {
      setReload((value) => value + 1);
    };
    globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, refresh);
    return () => {
      globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, refresh);
    };
  }, []);

  const retry = () => {
    setRetrying(true);
    setReload((value) => value + 1);
  };

  return (
    <Shell title="Publications">
      <section aria-live="polite">
        <p style={styles.description}>
          Published research-round records in the selected project. Counts are shown only when
          stored with the record; a content address alone does not verify a publication.
        </p>
        {status === "loading" && !failure && <p role="status">Loading publications…</p>}
        {failure && <LoadError failure={failure} onRetry={retry} retrying={status === "loading"} />}
        {status === "ready" && rows.length === 0 && (
          <p>No publications found for this project.</p>
        )}
        {status === "ready" && rows.length > 0 && <PublicationTable rows={rows} />}
      </section>
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  description: { color: "#94a3b8", fontSize: "0.85rem", maxWidth: "70rem" },
  row: { borderTop: "1px solid #1e293b" },
  uri: { fontFamily: "ui-monospace, monospace", fontSize: "0.8rem" },
  download: { marginTop: "0.35rem", fontFamily: "var(--r4-font-sans)" },
};
