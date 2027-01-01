import type { FormEvent, ReactElement } from "react";

import { FailureNotice } from "./FailureNotice";
import type { SourceSelection } from "./review";
import type { MediaTreeEntry } from "./tree";

export interface MediaTreeProps {
  bucket: string;
  prefix: string;
  entries: MediaTreeEntry[] | null;
  loading: boolean;
  /** One sentence: what failed and what to do next on this page. */
  error: string | null;
  /** The raw detail of the failure, shown apart and closed. */
  detail?: string | null;
  onBucketChange: (value: string) => void;
  onPrefixChange: (value: string) => void;
  onBrowse: (bucket: string, prefix: string) => void;
  onSelect: (source: SourceSelection) => void;
}

function MediaTreeEntryRow({
  entry,
  onBrowse,
  onSelect,
}: {
  entry: MediaTreeEntry;
  onBrowse: (bucket: string, prefix: string) => void;
  onSelect: (source: SourceSelection) => void;
}): ReactElement {
  return (
    <li>
      {entry.is_dir ? (
        <button
          type="button"
          aria-label={`Browse folder ${entry.key}`}
          onClick={() => onBrowse(entry.bucket, entry.key)}
        >
          Browse folder <code>{entry.key}</code>
        </button>
      ) : (
        <button
          type="button"
          aria-label={`Select object ${entry.key}`}
          onClick={() => onSelect({ bucket: entry.bucket, key: entry.key })}
        >
          Select object <code>{entry.key}</code>
        </button>
      )}
    </li>
  );
}

function MediaTreeResults({
  entries,
  loading,
  error,
  detail,
  onBrowse,
  onSelect,
}: Pick<MediaTreeProps, "entries" | "loading" | "error" | "detail" | "onBrowse" | "onSelect">): ReactElement {
  if (loading) return <p role="status">Loading folders and objects…</p>;
  if (error !== null) return <FailureNotice state={{ error, detail }} />;
  if (entries === null) return <p role="status">Browse a bucket to see its folders and objects.</p>;
  if (entries.length === 0) return <p role="status">No folders or objects were returned.</p>;
  return (
    <ul aria-label="Media tree entries">
      {entries.map((entry, index) => (
        <MediaTreeEntryRow
          key={`${entry.bucket}:${entry.key}:${index}`}
          entry={entry}
          onBrowse={onBrowse}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}

/** Render one supplied media-listing level without owning requests or playback. */
export function MediaTree({
  bucket,
  prefix,
  entries,
  loading,
  error,
  detail,
  onBucketChange,
  onPrefixChange,
  onBrowse,
  onSelect,
}: MediaTreeProps): ReactElement {
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onBrowse(bucket, prefix);
  }

  return (
    <section aria-label="Media tree" aria-busy={loading}>
      <form aria-label="Browse media tree" onSubmit={submit}>
        <label htmlFor="r4-media-tree-bucket">Bucket</label>
        <input
          id="r4-media-tree-bucket"
          name="bucket"
          value={bucket}
          onChange={(event) => onBucketChange(event.target.value)}
          required
        />
        <label htmlFor="r4-media-tree-prefix">Prefix (optional)</label>
        <input
          id="r4-media-tree-prefix"
          name="prefix"
          value={prefix}
          onChange={(event) => onPrefixChange(event.target.value)}
        />
        <button type="submit" disabled={loading}>Browse</button>
      </form>
      <MediaTreeResults entries={entries} loading={loading} error={error} detail={detail} onBrowse={onBrowse} onSelect={onSelect} />
    </section>
  );
}
