/**
 * The media page's Sources tab: external data sources (ADR-131 D-7).
 *
 * UMRS reads a server-lane source and imports from it as jobs. A client-lane
 * source is only shown: a browser cannot reach it, the CLI relay can (D-6).
 */

import * as React from "react";
import { useRef, useState, type FormEvent } from "react";
import { PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";
import {
  createSource,
  importFromSource,
  listSources,
  listSourceTree,
  pullCommand,
  removeSource,
  type NewSource,
  type QueuedImport,
  type Source,
  type SourceCredential,
  type SourceEntry,
} from "../companion/sources";

type Auth = "none" | "password" | "token";

interface Draft {
  name: string;
  url: string;
  root: string;
  scope: "user" | "project";
  lane: "server" | "client";
  auth: Auth;
  username: string;
  secret: string;
}

interface Folder {
  source: Source;
  path: string;
  entries: SourceEntry[];
}

const EMPTY_DRAFT: Draft = {
  name: "", url: "", root: "/", scope: "user", lane: "server", auth: "none", username: "", secret: "",
};

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function draftCredential(draft: Draft): SourceCredential | undefined {
  if (draft.auth === "none") return undefined;
  if (draft.auth === "token") return { token: draft.secret };
  return { username: draft.username, password: draft.secret };
}

function draftSource(draft: Draft): NewSource {
  const credential = draft.lane === "server" ? draftCredential(draft) : undefined;
  return {
    name: draft.name.trim(),
    kind: "webdav",
    base_url: draft.url.trim(),
    root_path: draft.root.trim() || "/",
    scope: draft.scope,
    lane: draft.lane,
    // Only the server lane holds a credential; a site that refuses it says why.
    ...(credential ? { credential } : {}),
  };
}

function parentFolder(path: string): string {
  return path.replace(/\/+$/, "").split("/").slice(0, -1).join("/");
}

/** Clear the pane when the project changes: its sources are another set. */
function useProjectChange(clear: () => void): void {
  if (typeof document === "undefined") return; // the hook-only test renderers
  // The guard above is constant for a mounted page, so the hook order is too.
  React.useEffect(() => {
    window.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, clear);
    return () => window.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, clear);
  });
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  required?: boolean;
  placeholder?: string;
}

function Field({ label, value, onChange, type = "text", required, placeholder }: FieldProps) {
  return (
    <label style={styles.label}>
      {label}
      <input
        aria-label={label}
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        autoComplete={type === "password" ? "new-password" : "off"}
        onChange={(event) => onChange(event.target.value)}
        style={styles.input}
      />
    </label>
  );
}

function CredentialFields({ draft, edit }: { draft: Draft; edit: (part: Partial<Draft>) => void }) {
  if (draft.lane === "client" || draft.auth === "none") return null;
  const secretLabel = draft.auth === "token" ? "Source token" : "Source password";
  return (
    <>
      {draft.auth === "password" && (
        <Field label="Source user name" value={draft.username} required
          onChange={(username) => edit({ username })} />
      )}
      <Field label={secretLabel} type="password" value={draft.secret} required
        onChange={(secret) => edit({ secret })} />
      <p style={styles.muted}>Sent once and sealed by the server; this page does not keep it.</p>
    </>
  );
}

interface ConnectProps {
  draft: Draft;
  busy: boolean;
  edit: (part: Partial<Draft>) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function ConnectForm({ draft, busy, edit, onSubmit }: ConnectProps) {
  return (
    <form aria-label="Connect a source" onSubmit={onSubmit} autoComplete="off" style={styles.form}>
      <Field label="Source name" value={draft.name} required onChange={(name) => edit({ name })} />
      <Field label="WebDAV address" value={draft.url} required
        placeholder="https://files.site-a.example/dav" onChange={(url) => edit({ url })} />
      <Field label="Root folder" value={draft.root} onChange={(root) => edit({ root })} />
      <label style={styles.label}>
        Who may use it
        <select aria-label="Who may use it" value={draft.scope} style={styles.input}
          onChange={(event) => edit({ scope: event.target.value as Draft["scope"] })}>
          <option value="user">Only me</option>
          <option value="project">This project</option>
        </select>
      </label>
      <label style={styles.label}>
        Where the data is read from
        <select aria-label="Where the data is read from" value={draft.lane} style={styles.input}
          onChange={(event) => edit({ lane: event.target.value as Draft["lane"] })}>
          <option value="server">From the server</option>
          <option value="client">From my computer (r4 command line)</option>
        </select>
      </label>
      {draft.lane === "server" ? (
        <>
          <label style={styles.label}>
            Sign-in
            <select aria-label="Sign-in" value={draft.auth} style={styles.input}
              onChange={(event) => edit({ auth: event.target.value as Auth, secret: "" })}>
              <option value="none">None</option>
              <option value="password">User name and password</option>
              <option value="token">Token</option>
            </select>
          </label>
          <CredentialFields draft={draft} edit={edit} />
        </>
      ) : (
        <p style={styles.muted}>
          No sign-in is asked for here: the r4 command line on your computer reads this source.
        </p>
      )}
      <button type="submit" disabled={busy} style={styles.button}>Connect source</button>
    </form>
  );
}

interface RowProps {
  source: Source;
  busy: boolean;
  onOpen: (source: Source) => void;
  onRemove: (source: Source) => void;
}

function SourceRow({ source, busy, onOpen, onRemove }: RowProps) {
  return (
    <li style={styles.row}>
      <strong>{source.name}</strong> <span style={styles.muted}>{source.base_url}</span>{" "}
      {source.lane === "server" ? (
        <button type="button" disabled={busy} aria-label={`Browse ${source.name}`}
          onClick={() => onOpen(source)} style={styles.button}>Browse</button>
      ) : (
        <span>Read it with the r4 command line on your computer: <code>{pullCommand(source)}</code></span>
      )}{" "}
      <button type="button" disabled={busy} aria-label={`Disconnect ${source.name}`}
        onClick={() => onRemove(source)} style={styles.button}>Disconnect</button>
    </li>
  );
}

interface FolderProps {
  folder: Folder;
  chosen: string[];
  busy: boolean;
  onOpen: (path: string) => void;
  onToggle: (path: string) => void;
}

function FolderView({ folder, chosen, busy, onOpen, onToggle }: FolderProps) {
  return (
    <section aria-label={`Files of ${folder.source.name}`}>
      <h3 style={styles.heading}>{folder.source.name}: {folder.path || "/"}</h3>
      {folder.path && (
        <button type="button" disabled={busy} style={styles.button}
          onClick={() => onOpen(parentFolder(folder.path))}>Up one folder</button>
      )}
      {folder.entries.length === 0 && <p style={styles.muted}>This folder is empty.</p>}
      <ul style={styles.list}>
        {folder.entries.map((entry) => (
          <li key={entry.path}>
            {entry.is_dir ? (
              <button type="button" disabled={busy} onClick={() => onOpen(entry.path)}
                aria-label={`Open ${entry.path}`} style={styles.link}>{entry.name}/</button>
            ) : (
              <label>
                <input type="checkbox" aria-label={`Choose ${entry.path}`}
                  checked={chosen.includes(entry.path)} onChange={() => onToggle(entry.path)} />{" "}
                {entry.name} <span style={styles.muted}>{entry.size ?? ""}</span>
              </label>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function QueuedNote({ queued }: { queued: QueuedImport }) {
  return (
    <p role="status">
      Queued {queued.files} file(s) as job <code>{queued.job_id}</code>. The import goes on
      without this page; follow it in <a href="/app/jobs" style={styles.link}>Jobs</a>.
    </p>
  );
}

export function Sources() {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [folder, setFolder] = useState<Folder | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [target, setTarget] = useState({ bucket: "", prefix: "", batchId: "" });
  const [queued, setQueued] = useState<QueuedImport | null>(null);
  const [status, setStatus] = useState({ busy: false, error: "" });
  const generation = useRef(0);

  function clear() {
    generation.current += 1;
    setSources(null);
    setDraft(EMPTY_DRAFT);
    setFolder(null);
    setChosen([]);
    setQueued(null);
    setStatus({ busy: false, error: "" });
  }
  useProjectChange(clear);

  /** One request at a time; an answer for a project that was left is dropped. */
  async function run<T>(work: () => Promise<T>, done: (value: T) => void | Promise<void>) {
    const mine = (generation.current += 1);
    setStatus({ busy: true, error: "" });
    let error = "";
    try {
      const value = await work();
      if (generation.current === mine) await done(value);
    } catch (cause) {
      error = errorText(cause);
    }
    if (generation.current === mine) setStatus({ busy: false, error });
  }

  const load = () => run(listSources, setSources);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wanted = draftSource(draft);
    setDraft((current) => ({ ...current, secret: "" })); // whatever the answer is
    await run(() => createSource(wanted), (source) => {
      setDraft(EMPTY_DRAFT);
      if (sources === null) return load(); // the others were never read
      setSources([...sources, source]);
    });
  }

  async function remove(source: Source) {
    if (!window.confirm(`Disconnect ${source.name}? Its credential is erased.`)) return;
    await run(() => removeSource(source.id), () => {
      setSources((current) => (current ?? []).filter((row) => row.id !== source.id));
      setFolder((current) => (current?.source.id === source.id ? null : current));
      setChosen([]);
    });
  }

  function open(source: Source, path: string) {
    return run(() => listSourceTree(source.id, path), (entries) => {
      setFolder({ source, path, entries });
      setChosen([]);
      setQueued(null);
    });
  }

  function toggle(path: string) {
    setChosen((current) => (
      current.includes(path) ? current.filter((item) => item !== path) : [...current, path]
    ));
  }

  async function submitImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!folder || chosen.length === 0) return;
    const batchId = target.batchId.trim();
    const wanted = {
      paths: chosen,
      bucket: target.bucket.trim(),
      prefix: target.prefix.trim(),
      ...(batchId ? { batch_id: batchId } : {}),
    };
    setQueued(null);
    await run(() => importFromSource(folder.source.id, wanted), (answer) => {
      setQueued(answer);
      setChosen([]);
    });
  }

  return (
    <section aria-labelledby="media-sources-heading" style={styles.panel}>
      <h2 id="media-sources-heading" style={styles.heading}>External data sources</h2>
      <p style={styles.muted}>
        The server reads a connected source and copies the files you choose into your bucket.
      </p>
      <button type="button" disabled={status.busy} onClick={load} style={styles.button}>
        Show sources
      </button>
      {status.error && <p role="alert" style={styles.error}>{status.error}</p>}
      {sources?.length === 0 && <p style={styles.muted}>No sources are connected.</p>}
      <ul style={styles.list}>
        {(sources ?? []).map((source) => (
          <SourceRow key={source.id} source={source} busy={status.busy}
            onOpen={(row) => open(row, "")} onRemove={remove} />
        ))}
      </ul>
      {folder && (
        <>
          <FolderView folder={folder} chosen={chosen} busy={status.busy}
            onOpen={(path) => open(folder.source, path)} onToggle={toggle} />
          <form aria-label="Import files" onSubmit={submitImport} style={styles.form}>
            <Field label="Destination bucket" value={target.bucket} required
              onChange={(bucket) => setTarget((current) => ({ ...current, bucket }))} />
            <Field label="Key prefix (optional)" value={target.prefix}
              onChange={(prefix) => setTarget((current) => ({ ...current, prefix }))} />
            <Field label="Durable input batch id (optional)" value={target.batchId}
              onChange={(batchId) => setTarget((current) => ({ ...current, batchId }))} />
            <button type="submit" disabled={status.busy || chosen.length === 0}
              style={styles.button}>Import chosen files</button>
          </form>
        </>
      )}
      {queued && <QueuedNote queued={queued} />}
      <h3 style={styles.heading}>Connect a source</h3>
      <ConnectForm draft={draft} busy={status.busy} onSubmit={connect}
        edit={(part) => setDraft((current) => ({ ...current, ...part }))} />
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: { maxWidth: "1400px" },
  heading: { marginTop: "1rem", marginBottom: "0.5rem", fontSize: "1.1rem" },
  form: { display: "grid", gap: "0.5rem", maxWidth: "48rem" },
  label: { display: "grid", gap: "0.25rem" },
  input: {
    padding: "0.5rem 0.625rem", backgroundColor: "#0f172a", border: "1px solid #475569",
    borderRadius: "4px", color: "#e2e8f0",
  },
  button: {
    padding: "0.375rem 0.75rem", backgroundColor: "#0369a1", border: "1px solid #38bdf8",
    borderRadius: "4px", color: "#f8fafc", cursor: "pointer", justifySelf: "start",
  },
  link: { padding: 0, background: "none", border: 0, color: "#38bdf8", cursor: "pointer" },
  list: { paddingLeft: "1.25rem" },
  row: { marginBottom: "0.5rem", overflowWrap: "anywhere" },
  muted: { color: "#94a3b8" },
  error: { color: "#fca5a5" },
};
