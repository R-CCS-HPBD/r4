/**
 * This computer upload-status lookup and explicit durable push (D-76).
 *
 * Directory contents are hashed locally. Lookup sends only the path/size/digest
 * inventory; bytes are sent only after the user explicitly pushes selected files.
 */

import * as React from "react";
import { useRef, useState, type ChangeEvent, type FormEvent, type MouseEvent } from "react";
import type { LocalFileInventoryEntry } from "../companion/localFiles";
import type {
  LocalFilesWorkerRequest,
  LocalFilesWorkerResponse,
} from "../companion/localFiles.worker";
import * as mediaTree from "../companion/mediaTree";
import type { UploadLookupResult, UploadLookupState } from "../companion/mediaTree";
import { gatewayFetch } from "../companion/gateway";
import { PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";
import { Shell } from "../components/Shell";

export interface LocalInputRow extends LocalFileInventoryEntry {
  result: UploadLookupResult | null;
  transfer?: LocalInputTransfer;
}

interface LocalInputTransfer {
  status: string;
  manifestId?: string;
  manifest?: Record<string, unknown> | null;
  error?: string;
  durableStatus?: DurableUploadStatus;
  uploadedBytes?: number | null;
  totalBytes?: number | null;
}

interface DurableUploadStatus {
  manifestId: string;
  status: string;
  receivedParts: string;
}

interface PickerFileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}

interface PickerDirectoryHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterableIterator<PickerFileHandle | PickerDirectoryHandle>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: { id?: string; mode?: "read" | "readwrite" }) =>
    Promise<PickerDirectoryHandle>;
}

function directoryPicker(): DirectoryPickerWindow["showDirectoryPicker"] | undefined {
  if (typeof window === "undefined") return undefined;
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  return typeof picker === "function" ? picker.bind(window) : undefined;
}

/** Direct hook-only test renderers have no mounted component or React dispatcher. */
function useProjectSelectionEffect(effect: () => void | (() => void), deps: []): void {
  if (typeof React.useEffect !== "function") return;
  try {
    React.useEffect(effect, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const noDispatcher = message.includes("Invalid hook call")
      || message.includes("dispatcher.useEffect");
    const shallowRenderer = typeof document === "undefined";
    if (!noDispatcher || !shallowRenderer) throw error;
  }
}

async function filesFromDirectoryHandle(
  directory: PickerDirectoryHandle,
  parentPath = "",
): Promise<File[]> {
  const files: File[] = [];
  for await (const handle of directory.values()) {
    const path = `${parentPath}${handle.name}`;
    if (handle.kind === "file") {
      const file = await handle.getFile();
      Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
      files.push(file);
    } else {
      files.push(...await filesFromDirectoryHandle(handle, `${path}/`));
    }
  }
  return files;
}

interface LocalFileSelection {
  file: File;
  path: string;
}

/** Resolve the same root-relative paths used by the local-files worker. */
function localFileSelections(files: File[]): LocalFileSelection[] {
  const selected = files.map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
  const firstPath = selected[0]?.path;
  const separator = firstPath?.indexOf("/") ?? -1;
  const root = separator > 0 ? firstPath!.slice(0, separator) : null;
  const commonRoot = root && selected.every(({ path }) => path.startsWith(`${root}/`))
    ? root
    : null;
  return selected.map(({ file, path }) => ({
    file,
    path: commonRoot ? path.slice(commonRoot.length + 1) : path,
  }));
}

function checkedLocalPaths(
  files: File[],
  checkedPaths: Set<string>,
  selectionText: string,
): string[] {
  const patterns = parseSelections(selectionText).map(normalizeLocalSelection);
  return localFileSelections(files)
    .filter(({ path }) => checkedPaths.has(path))
    .map(({ path }) => path)
    .filter((path) => patterns.length === 0 || patterns.some(
      (pattern) => pattern === "" || path === pattern || path.startsWith(`${pattern}/`),
    ));
}

interface PushAttempt {
  durableStatus: DurableUploadStatus | null;
}

const successfulDurableStatuses = new Set([
  "already_present", "completed", "verified", "verifying",
]);

function requireSuccessfulDurableStatus(status: DurableUploadStatus | null): DurableUploadStatus {
  if (!status || !successfulDurableStatuses.has(status.status)) {
    throw new Error(`Push incomplete: durable manifest status is ${status?.status ?? "unknown"}`);
  }
  return status;
}

interface PushFilesOptions {
  files: File[];
  rows: LocalInputRow[];
  bucket: string;
  rootLabel: string;
  batchId: string;
  signal: AbortSignal;
  onTransfer: (path: string, transfer: LocalInputTransfer) => void;
}

type LookupPhase = "idle" | "hashing" | "requesting" | "complete" | "error";
type InventoryReady = (inventory: LocalFileInventoryEntry[]) => boolean;

function workerErrorMessage(event: ErrorEvent): string {
  return event.message || "The local file worker failed.";
}

function collectLocalFilesInWorker(
  files: ArrayLike<File> | Iterable<File>,
  selections: Iterable<string>,
  signal?: AbortSignal,
): Promise<LocalFileInventoryEntry[] | null> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    const worker = new Worker(new URL("../companion/localFiles.worker.ts", import.meta.url), {
      type: "module",
    });
    let settled = false;
    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      signal?.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const cancel = () => finish(() => resolve(null));
    worker.onmessage = (event: MessageEvent<LocalFilesWorkerResponse>) => {
      const response = event.data;
      if (response.error !== undefined) {
        const message = response.error;
        finish(() => reject(new Error(message)));
      } else {
        const inventory = response.inventory;
        finish(() => resolve(inventory));
      }
    };
    worker.onerror = (event) => finish(() => reject(new Error(workerErrorMessage(event))));
    worker.onmessageerror = () => finish(() => reject(new Error("The local file worker returned an invalid response.")));
    signal?.addEventListener("abort", cancel, { once: true });
    const request: LocalFilesWorkerRequest = {
      files: Array.from(files, (file) => ({
        file,
        path: file.webkitRelativePath || file.name,
      })),
      selections: Array.from(selections),
    };
    try {
      worker.postMessage(request);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

const STATE_COLORS: Record<UploadLookupState, string> = {
  absent: "#94a3b8",
  in_progress: "#fbbf24",
  present_verified: "#34d399",
  present_changed: "#fb923c",
};

function stageError(stage: string, error: unknown, fallback: string): Error {
  const detail = error instanceof Error ? error.message : fallback;
  return new Error(`${stage}: ${detail}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function transferError(path: string, error: unknown): string {
  return `${path}: ${errorMessage(error)}`;
}

async function hashSelectedFiles(
  files: ArrayLike<File> | Iterable<File>,
  selections: Iterable<string>,
  signal?: AbortSignal,
): Promise<LocalFileInventoryEntry[] | null> {
  try {
    return await collectLocalFilesInWorker(files, selections, signal);
  } catch (error: unknown) {
    if (signal?.aborted) return null;
    throw stageError("Hashing failed", error, "the selected files could not be read");
  }
}

async function requestUploadStatuses(
  bucket: string,
  rootLabel: string,
  inventory: LocalFileInventoryEntry[],
  signal?: AbortSignal,
  batchId?: string | null,
): Promise<UploadLookupResult[]> {
  try {
    return await mediaTree.lookupUploads(bucket, inventory, { rootLabel, batchId, signal });
  } catch (error: unknown) {
    throw stageError("Upload lookup failed", error, "the gateway request failed");
  }
}

export function rowsWithoutResults(inventory: LocalFileInventoryEntry[]): LocalInputRow[] {
  return inventory.map((entry) => ({ ...entry, result: null }));
}

export function mergeUploadResults(
  inventory: LocalFileInventoryEntry[],
  results: UploadLookupResult[],
): LocalInputRow[] {
  const resultsByPath = new Map(results.map((result) => [result.rel_path, result]));
  return inventory.map((entry) => ({
    ...entry,
    result: resultsByPath.get(entry.path) ?? null,
  }));
}

function refreshRowResults(
  rows: LocalInputRow[],
  results: UploadLookupResult[],
): LocalInputRow[] {
  const resultsByPath = new Map(results.map((result) => [result.rel_path, result]));
  return rows.map((row) => ({
    ...row,
    result: resultsByPath.get(row.path) ?? null,
  }));
}

/**
 * Hash and look up one selection. Returning false from onHashed abandons a
 * superseded request before it reaches the gateway; null means superseded.
 */
export async function lookupLocalFiles(
  files: ArrayLike<File> | Iterable<File>,
  bucket: string,
  rootLabel: string,
  onHashed: InventoryReady,
  selections: Iterable<string> = [],
  signal?: AbortSignal,
  batchId?: string | null,
): Promise<LocalInputRow[] | null> {
  const requestedSelections = Array.from(selections);
  const inventory = await hashSelectedFiles(files, requestedSelections, signal);
  if (!inventory || signal?.aborted) return null;
  if (!onHashed(inventory)) return null;
  if (requestedSelections.length > 0 && inventory.length === 0) return [];
  const results = await requestUploadStatuses(bucket, rootLabel, inventory, signal, batchId);
  return mergeUploadResults(inventory, results);
}

interface CheckedLookupOptions {
  files: File[];
  checkedPaths: Set<string>;
  selectionText: string;
  bucket: string;
  rootLabel: string;
  onHashed: InventoryReady;
  signal: AbortSignal;
  batchId: string;
}

async function lookupCheckedLocalFiles(options: CheckedLookupOptions): Promise<LocalInputRow[] | null> {
  const {
    files, checkedPaths, selectionText, bucket, rootLabel, onHashed, signal, batchId,
  } = options;
  const selections = checkedLocalPaths(files, checkedPaths, selectionText);
  if (selections.length === 0) return [];
  return lookupLocalFiles(files, bucket, rootLabel, onHashed, selections, signal, batchId);
}

function validationMessage(files: File[], bucket: string, rootLabel: string): string | null {
  if (files.length === 0) return "Choose a directory before requesting upload status.";
  if (!bucket.trim()) return "Enter a bucket before requesting upload status.";
  if (!rootLabel.trim()) return "Enter a root label before requesting upload status.";
  return null;
}

function LookupProgress({ phase }: { phase: LookupPhase }) {
  if (phase === "hashing") return <p role="status">Hashing selected files locally…</p>;
  if (phase === "requesting") return <p role="status">Requesting upload status…</p>;
  if (phase === "complete") return <p role="status">Upload status lookup complete.</p>;
  return null;
}

function ServerBadge({ result }: { result: UploadLookupResult | null }) {
  const label = result?.state ?? "No server result";
  const color = result ? STATE_COLORS[result.state] : "#94a3b8";
  return <span style={{ ...styles.badge, color, borderColor: color }}>{label}</span>;
}

function parseSelections(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function normalizeLocalSelection(selection: string): string {
  if (selection.startsWith("/")) {
    throw new Error(`selection must be root-relative, not absolute: ${selection}`);
  }
  const parts = selection.split("/");
  if (parts.includes("..")) {
    throw new Error(`selection must not contain parent traversal: ${selection}`);
  }
  return parts.filter((part) => part && part !== ".").join("/");
}

interface LocalTreeNode {
  path: string;
  name: string;
  children: LocalTreeNode[];
  file: boolean;
}

function localFileTree(paths: string[]): LocalTreeNode[] {
  const root: LocalTreeNode = { path: "", name: "", children: [], file: false };
  for (const path of paths) {
    let parent = root;
    const parts = path.split("/");
    for (const [index, name] of parts.entries()) {
      const nodePath = parts.slice(0, index + 1).join("/");
      let child = parent.children.find((node) => node.name === name);
      if (!child) {
        child = { path: nodePath, name, children: [], file: index === parts.length - 1 };
        parent.children.push(child);
      }
      parent = child;
    }
  }
  return root.children;
}

function descendantPaths(node: LocalTreeNode): string[] {
  if (node.file) return [node.path];
  return node.children.flatMap(descendantPaths);
}

interface LocalFileTreeProps {
  nodes: LocalTreeNode[];
  checkedPaths: Set<string>;
  disabled: boolean;
  onToggle: (paths: string[], checked: boolean) => void;
}

function LocalFileTree({ nodes, checkedPaths, disabled, onToggle }: LocalFileTreeProps) {
  return (
    <ul role="group" style={styles.treeGroup}>
      {nodes.map((node) => {
        const descendants = descendantPaths(node);
        const checked = descendants.length > 0
          && descendants.every((path) => checkedPaths.has(path));
        const partial = !checked && descendants.some((path) => checkedPaths.has(path));
        const label = `Select ${node.file ? "file" : "folder"} ${node.path}`;
        return (
          <li
            key={node.path}
            role="treeitem"
            aria-checked={partial ? "mixed" : checked}
            style={styles.treeItem}
          >
            <label>
              <input
                type="checkbox"
                aria-label={label}
                aria-checked={partial ? "mixed" : checked}
                checked={checked}
                disabled={disabled}
                onChange={(event) => onToggle(descendants, event.target.checked)}
              />
              {node.name}
            </label>
            {!node.file && (
              <LocalFileTree
                nodes={node.children}
                checkedPaths={checkedPaths}
                disabled={disabled}
                onToggle={onToggle}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function LocalFileSelectionTree({
  files,
  checkedPaths,
  busy,
  pushBusy,
  onToggle,
}: {
  files: File[];
  checkedPaths: Set<string>;
  busy: boolean;
  pushBusy: boolean;
  onToggle: (paths: string[], checked: boolean) => void;
}) {
  const nodes = localFileTree(localFileSelections(files).map(({ path }) => path));
  if (nodes.length === 0) return null;
  const disabled = busy || pushBusy;
  return (
    <div role="tree" aria-label="Local file selection" style={styles.tree}>
      <strong>Files to include</strong>
      <LocalFileTree
        nodes={nodes}
        checkedPaths={checkedPaths}
        disabled={disabled}
        onToggle={onToggle}
      />
    </div>
  );
}

function cancelPendingCheckChange(busy: boolean, pushBusy: boolean, cancel: () => void): void {
  if (busy || pushBusy) cancel();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatReceivedParts(parts: unknown): string {
  if (Array.isArray(parts)) return parts.length > 0 ? parts.join(", ") : "none";
  if (parts === null || parts === undefined) return "none";
  return JSON.stringify(parts) ?? String(parts);
}

function durableUploadStatus(payload: Record<string, unknown>): DurableUploadStatus {
  const manifest = isRecord(payload.manifest) ? payload.manifest : payload;
  if (typeof manifest.manifest_id !== "string" || typeof manifest.status !== "string") {
    throw new Error("the gateway response did not include a manifest id and status");
  }
  return {
    manifestId: manifest.manifest_id,
    status: manifest.status,
    receivedParts: formatReceivedParts(manifest.received_parts),
  };
}

async function readDurableUploadStatus(
  uploadId: string,
  signal?: AbortSignal,
): Promise<DurableUploadStatus> {
  try {
    const response = await gatewayFetch(
      `/gw/uploads/manifests/${encodeURIComponent(uploadId)}`,
      { method: "GET", signal },
    );
    if (!response.ok) throw new Error(`the gateway returned HTTP ${response.status}`);
    const payload: unknown = await response.json();
    if (!isRecord(payload)) throw new Error("the gateway returned an invalid manifest");
    return durableUploadStatus(payload);
  } catch (error: unknown) {
    throw stageError("Upload status failed", error, "the server request failed");
  }
}

function transferFromResponse(response: Record<string, unknown>): LocalInputTransfer {
  const manifest = isRecord(response.manifest) ? response.manifest : null;
  const payload = manifest
    ? {
        ...manifest,
        manifest_id: manifest.manifest_id ?? response.manifest_id,
        status: manifest.status ?? response.status,
        received_parts: manifest.received_parts ?? response.received_parts,
      }
    : response;
  const durableStatus = durableUploadStatus(payload);
  return {
    status: durableStatus.status,
    manifestId: durableStatus.manifestId,
    manifest: null,
    durableStatus,
  };
}

function withTransfer(row: LocalInputRow, transfer: LocalInputTransfer): LocalInputRow {
  const manifest = transfer.manifest === undefined
    ? row.transfer?.manifest
    : transfer.manifest;
  const uploadedBytes = transfer.uploadedBytes === undefined
    ? row.transfer?.uploadedBytes
    : transfer.uploadedBytes;
  const totalBytes = transfer.totalBytes === undefined
    ? row.transfer?.totalBytes
    : transfer.totalBytes;
  return { ...row, transfer: { ...transfer, manifest, uploadedBytes, totalBytes } };
}

function selectedFileMap(files: File[]): Map<string, File> {
  const paths = files.map((file) => file.webkitRelativePath || file.name);
  const firstPath = paths[0] ?? "";
  const separator = firstPath.indexOf("/");
  const root = separator > 0 ? firstPath.slice(0, separator) : null;
  const commonRoot = root && paths.every((path) => path.startsWith(`${root}/`)) ? root : null;
  const byPath = new Map<string, File>();
  files.forEach((file, index) => {
    const path = paths[index]!;
    byPath.set(commonRoot ? path.slice(commonRoot.length + 1) : path, file);
  });
  return byPath;
}

interface PushFileResult {
  durableStatus: DurableUploadStatus | null;
  failure: { path: string; error: unknown } | null;
}

async function pushSelectedFile(
  options: PushFilesOptions,
  row: LocalInputRow,
  file: File,
): Promise<PushFileResult> {
  const { bucket, rootLabel, batchId, signal, onTransfer } = options;
  let manifest = row.transfer?.manifest ?? undefined;
  onTransfer(row.path, { status: "uploading", manifest, uploadedBytes: null, totalBytes: null });
  try {
    const response = await mediaTree.uploadDurableFile(bucket, file, row, {
      rootLabel,
      batchId: batchId.trim() || null,
      signal,
      resumeManifest: manifest,
      onManifest: (nextManifest) => {
        manifest = nextManifest;
        onTransfer(row.path, {
          status: "uploading",
          manifest: nextManifest,
          manifestId: typeof nextManifest.manifest_id === "string"
            ? nextManifest.manifest_id
            : undefined,
        });
      },
      onProgress: (uploadedBytes, totalBytes) => {
        onTransfer(row.path, {
          status: "uploading",
          manifest,
          manifestId: typeof manifest?.manifest_id === "string" ? manifest.manifest_id : undefined,
          uploadedBytes,
          totalBytes,
        });
      },
    });
    const transfer = transferFromResponse(response);
    onTransfer(row.path, transfer);
    return {
      durableStatus: requireSuccessfulDurableStatus(transfer.durableStatus ?? null),
      failure: null,
    };
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    onTransfer(row.path, {
      status: "failed",
      manifest,
      error: transferError(row.path, error),
    });
    return { durableStatus: null, failure: { path: row.path, error } };
  }
}

function throwPushFailures(
  failures: Array<{ path: string; error: unknown }>,
  rowCount: number,
): void {
  if (failures.length === 0) return;
  if (failures.length === 1 && rowCount === 1) throw failures[0]!.error;
  throw new Error(failures.map(({ path, error }) => transferError(path, error)).join("; "));
}

async function pushSelectedFiles(options: PushFilesOptions): Promise<PushAttempt> {
  const { files, rows, signal } = options;
  const byPath = selectedFileMap(files);
  let durableStatus: DurableUploadStatus | null = null;
  const failures: Array<{ path: string; error: unknown }> = [];
  for (const row of rows) {
    signal.throwIfAborted();
    if (row.result?.state === "present_verified") {
      options.onTransfer(row.path, { status: "present_verified" });
      continue;
    }
    const file = byPath.get(row.path);
    if (!file) throw new Error(`Selected file is no longer available: ${row.path}`);
    const result = await pushSelectedFile(options, row, file);
    if (result.durableStatus) durableStatus = result.durableStatus;
    if (result.failure) failures.push(result.failure);
    signal.throwIfAborted();
  }
  throwPushFailures(failures, rows.length);
  return { durableStatus };
}

export function LocalInputTable({ rows }: { rows: LocalInputRow[] }) {
  return (
    <table style={styles.table}>
      <thead>
        <tr style={styles.headerRow}>
          <th>Root-relative path</th>
          <th>Size</th>
          <th>Server status</th>
          <th>Push status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.path} style={styles.row}>
            <td style={styles.path}>{row.path}</td>
            <td>{row.size.toLocaleString()} B</td>
            <td><ServerBadge result={row.result} /></td>
            <td>
              {row.transfer?.status ?? "Not pushed"}
              {row.transfer?.manifestId && <div>{row.transfer.manifestId}</div>}
              {typeof row.transfer?.uploadedBytes === "number" &&
                typeof row.transfer.totalBytes === "number" && (
                  <div>Uploaded: {row.transfer.uploadedBytes} / {row.transfer.totalBytes} bytes</div>
                )}
              {row.transfer?.error && <div style={styles.error}>{row.transfer.error}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface PushControlsProps {
  busy: boolean;
  pushBusy: boolean;
  hasRows: boolean;
  error: string | null;
  onSubmit: (event?: { preventDefault: () => void }) => void;
}

const PUSH_REASON_ID = "local-push-reason";

function PushControls(props: PushControlsProps) {
  return (
    <div>
      <form
        onSubmit={props.onSubmit}
        noValidate
        aria-label="Push selected files"
        style={styles.form}
      >
        <h3>Push selected files</h3>
        <p style={styles.selection}>
          Send only the selected, hashed files through the durable upload protocol.
        </p>
        <button
          type="button"
          onClick={props.onSubmit}
          disabled={props.busy || props.pushBusy || !props.hasRows}
          aria-describedby={props.hasRows ? undefined : PUSH_REASON_ID}
          style={styles.button}
        >
          {props.pushBusy ? "Pushing…" : "Push selected files"}
        </button>
        {props.hasRows ? null : (
          <p id={PUSH_REASON_ID} style={styles.selection}>Look up upload status first, then tick the files to push.</p>
        )}
      </form>
      {props.error && <p role="alert" style={styles.error}>{props.error}</p>}
    </div>
  );
}

function DurableStatusSummary({ status }: { status: DurableUploadStatus | null }) {
  if (!status) return null;
  const inProgress = status.status === "uploading" || status.status === "verifying";
  return (
    <dl style={styles.durableStatus}>
      <dt>Manifest ID</dt><dd>{status.manifestId}</dd>
      <dt>Status</dt><dd>{status.status}</dd>
      {inProgress && <><dt>Progress</dt><dd>Verification in progress</dd></>}
      <dt>Received parts</dt><dd>{status.receivedParts}</dd>
    </dl>
  );
}

function LookupRows({ rows }: { rows: LocalInputRow[] }) {
  if (rows.length === 0) return null;
  return <div style={styles.results}><LocalInputTable rows={rows} /></div>;
}

/** The page's content: also the 'This computer' tab of Workflows and outputs. */
export function LocalInputPanel() {
  const [files, setFiles] = useState<File[]>([]);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [selectionText, setSelectionText] = useState("");
  const [bucket, setBucket] = useState("");
  const [rootLabel, setRootLabel] = useState("root");
  const [batchId, setBatchId] = useState("");
  const [rows, setRows] = useState<LocalInputRow[]>([]);
  const [phase, setPhase] = useState<LookupPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [uploadId, setUploadId] = useState("");
  const [durableStatus, setDurableStatus] = useState<DurableUploadStatus | null>(null);
  const [durableError, setDurableError] = useState<string | null>(null);
  const [durableBusy, setDurableBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const requestSequence = useRef(0);
  const pushSequence = useRef(0);
  const durableStatusSequence = useRef(0);
  const activeHashRef = useRef<AbortController | null>(null);
  const activePushRef = useRef<AbortController | null>(null);
  const activeDurableStatusRef = useRef<AbortController | null>(null);
  const projectGeneration = useRef(0);
  const busy = phase === "hashing" || phase === "requesting";
  const hasSelections = parseSelections(selectionText).length > 0;
  const showDirectoryPicker = directoryPicker();

  function invalidatePendingRequest() {
    requestSequence.current += 1;
    pushSequence.current += 1;
    activeHashRef.current?.abort();
    activeHashRef.current = null;
    activePushRef.current?.abort();
    activePushRef.current = null;
    setRows([]);
    setPhase("idle");
    setError(null);
    setPushBusy(false);
    setPushError(null);
  }

  useProjectSelectionEffect(() => {
    const resetForProject = () => {
      projectGeneration.current += 1;
      durableStatusSequence.current += 1;
      activeDurableStatusRef.current?.abort();
      activeDurableStatusRef.current = null;
      invalidatePendingRequest();
      setFiles([]);
      setCheckedPaths(new Set());
      setSelectionText("");
      setBucket("");
      setRootLabel("root");
      setBatchId("");
      setUploadId("");
      setDurableStatus(null);
      setDurableError(null);
      setDurableBusy(false);
      setPickerBusy(false);
      setPickerError(null);
    };
    globalThis.addEventListener(PROJECT_SELECTION_CHANGE_EVENT, resetForProject);
    return () => {
      projectGeneration.current += 1;
      durableStatusSequence.current += 1;
      activeDurableStatusRef.current?.abort();
      activeDurableStatusRef.current = null;
      invalidatePendingRequest();
      globalThis.removeEventListener(PROJECT_SELECTION_CHANGE_EVENT, resetForProject);
    };
  }, []);

  function selectFiles(selected: File[]) {
    invalidatePendingRequest();
    setFiles(selected);
    setCheckedPaths(new Set(localFileSelections(selected).map(({ path }) => path)));
    setDurableError(null);
  }

  function toggleCheckedPaths(paths: string[], checked: boolean) {
    cancelPendingCheckChange(busy, pushBusy, invalidatePendingRequest);
    setCheckedPaths((previous) => {
      const next = new Set(previous);
      for (const path of paths) {
        if (checked) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  }

  function handleDirectoryChange(event: ChangeEvent<HTMLInputElement>) {
    setPickerError(null);
    selectFiles(Array.from(event.target.files ?? []));
  }

  async function handleDirectoryPicker(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!showDirectoryPicker || pickerBusy) return;
    const generation = projectGeneration.current;
    setPickerBusy(true);
    setPickerError(null);
    try {
      const directory = await showDirectoryPicker({ id: "r4-local-input", mode: "read" });
      const selected = await filesFromDirectoryHandle(directory);
      if (projectGeneration.current === generation) selectFiles(selected);
    } catch (error: unknown) {
      if (projectGeneration.current !== generation) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      setPickerError(error instanceof Error ? error.message : String(error));
    } finally {
      if (projectGeneration.current === generation) setPickerBusy(false);
    }
  }

  function handleSelectionsChange(event: ChangeEvent<HTMLTextAreaElement>) {
    invalidatePendingRequest();
    setSelectionText(event.target.value);
  }

  function handleBucketChange(event: ChangeEvent<HTMLInputElement>) {
    invalidatePendingRequest();
    setBucket(event.target.value);
  }

  function handleRootLabelChange(event: ChangeEvent<HTMLInputElement>) {
    invalidatePendingRequest();
    setRootLabel(event.target.value);
  }

  function handleBatchIdChange(event: ChangeEvent<HTMLInputElement>) {
    invalidatePendingRequest();
    setBatchId(event.target.value);
  }

  function handleUploadIdChange(event: ChangeEvent<HTMLInputElement>) {
    durableStatusSequence.current += 1;
    setDurableBusy(false);
    setUploadId(event.target.value);
    setDurableStatus(null);
    setDurableError(null);
  }

  async function handleDurableStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const requestId = ++durableStatusSequence.current;
    const generation = projectGeneration.current;
    const id = uploadId.trim();
    activeDurableStatusRef.current?.abort();
    const controller = new AbortController();
    activeDurableStatusRef.current = controller;
    setDurableStatus(null);
    if (!id) {
      setDurableError("Enter an upload manifest id.");
      activeDurableStatusRef.current = null;
      return;
    }
    setDurableError(null);
    setDurableBusy(true);
    try {
      const status = await readDurableUploadStatus(id, controller.signal);
      if (durableStatusSequence.current !== requestId
        || projectGeneration.current !== generation) return;
      setDurableStatus(status);
    } catch (error: unknown) {
      if (durableStatusSequence.current === requestId
        && projectGeneration.current === generation) {
        setDurableError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (durableStatusSequence.current === requestId
        && projectGeneration.current === generation) {
        activeDurableStatusRef.current = null;
        setDurableBusy(false);
      }
    }
  }

  function showDurablePushStatus(attempt: PushAttempt) {
    if (!attempt.durableStatus) return;
    setUploadId(attempt.durableStatus.manifestId);
    setDurableStatus(attempt.durableStatus);
    setDurableError(null);
  }

  function canStartPush(): boolean {
    const checkedRows = rows.filter((row) => checkedPaths.has(row.path));
    return activePushRef.current === null && !busy && checkedRows.length > 0;
  }

  async function handlePush(event?: { preventDefault: () => void }) {
    event?.preventDefault();
    if (!canStartPush()) return;
    const pushId = ++pushSequence.current;
    const requestId = requestSequence.current;
    const generation = projectGeneration.current;
    const controller = new AbortController();
    activePushRef.current = controller;
    const currentRows = rows;
    const currentCheckedPaths = new Set(checkedPaths);
    const checkedRows = currentRows.filter((row) => currentCheckedPaths.has(row.path));
    const currentFiles = files;
    const currentBucket = bucket.trim();
    const currentRootLabel = rootLabel.trim();
    const currentBatchId = batchId.trim();
    setPushError(null);
    setPushBusy(true);
    const isCurrent = () => requestSequence.current === requestId
      && pushSequence.current === pushId
      && projectGeneration.current === generation;
    const updateTransfer = (path: string, transfer: LocalInputTransfer) => {
      if (!isCurrent()) return;
      setRows((previous) => previous.map((row) => (
        row.path === path ? withTransfer(row, transfer) : row
      )));
    };

    try {
      const attempt = await pushSelectedFiles({
        files: currentFiles,
        rows: checkedRows,
        bucket: currentBucket,
        rootLabel: currentRootLabel,
        batchId: currentBatchId,
        signal: controller.signal,
        onTransfer: updateTransfer,
      });
      if (!isCurrent()) return;
      showDurablePushStatus(attempt);
      const results = await requestUploadStatuses(
        currentBucket, currentRootLabel, checkedRows, controller.signal, currentBatchId,
      );
      if (!isCurrent()) return;
      setRows((previous) => refreshRowResults(previous, results));
      setError(null);
      setPhase("complete");
    } catch (pushFailure: unknown) {
      if (isCurrent() && !controller.signal.aborted) setPushError(errorMessage(pushFailure));
    } finally {
      if (pushSequence.current === pushId) {
        activePushRef.current = null;
        setPushBusy(false);
      }
    }
  }

  async function handleLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    pushSequence.current += 1;
    activePushRef.current?.abort();
    activePushRef.current = null;
    setPushBusy(false);
    setPushError(null);
    const requestId = ++requestSequence.current;
    const generation = projectGeneration.current;
    activeHashRef.current?.abort();
    const controller = new AbortController();
    activeHashRef.current = controller;
    const invalidMessage = validationMessage(files, bucket, rootLabel);
    setRows([]);
    setError(invalidMessage);
    if (invalidMessage) {
      setPhase("error");
      return;
    }

    setPhase("hashing");
    try {
      const nextRows = await lookupCheckedLocalFiles({
        files,
        checkedPaths,
        selectionText,
        bucket: bucket.trim(),
        rootLabel: rootLabel.trim(),
        onHashed: (inventory) => {
          if (requestSequence.current !== requestId
            || projectGeneration.current !== generation) return false;
          setRows(rowsWithoutResults(inventory));
          setPhase("requesting");
          return true;
        },
        signal: controller.signal,
        batchId,
      });
      if (!nextRows || requestSequence.current !== requestId
        || projectGeneration.current !== generation) return;
      setRows(nextRows);
      setPhase("complete");
    } catch (requestError: unknown) {
      if (requestSequence.current !== requestId
        || projectGeneration.current !== generation) return;
      setError(requestError instanceof Error ? requestError.message : "Upload lookup failed.");
      setPhase("error");
    } finally {
      if (activeHashRef.current === controller) activeHashRef.current = null;
    }
  }

  return (
      <div style={styles.container}>
        <p style={styles.intro}>
          Choose a folder on this computer. Only file names, sizes and checksums are sent until
          you press Push selected files; that sends the files themselves. To use only part of
          the folder, list files or folders below, one per line, as paths inside it.
        </p>
        <form onSubmit={handleLookup} style={styles.form}>
          <label style={styles.field}>
            Directory
            <input
              type="file"
              multiple
              {...{ webkitdirectory: "" }}
              onChange={handleDirectoryChange}
              style={styles.fileInput}
            />
          </label>
          {showDirectoryPicker && (
            <button
              type="button"
              onClick={handleDirectoryPicker}
              disabled={pickerBusy}
              style={styles.button}
            >
              {pickerBusy ? "Reading folder…" : "Choose folder with browser picker"}
            </button>
          )}
          {pickerError && <p role="alert" style={styles.error}>Folder selection failed: {pickerError}</p>}
          <label style={styles.field}>
            File/directory selections (optional)
            <textarea
              value={selectionText}
              onChange={handleSelectionsChange}
              placeholder="one path inside the folder per line"
              rows={3}
              style={styles.input}
            />
          </label>
          <LocalFileSelectionTree
            files={files}
            checkedPaths={checkedPaths}
            onToggle={toggleCheckedPaths}
            busy={busy}
            pushBusy={pushBusy}
          />
          <label style={styles.field}>
            Bucket
            <input
              value={bucket}
              onChange={handleBucketChange}
              placeholder="project bucket"
              style={styles.input}
            />
          </label>
          <label style={styles.field}>
            Root label
            <input value={rootLabel} onChange={handleRootLabelChange} style={styles.input} />
          </label>
          <label style={styles.field}>
            Batch ID (optional)
            <input
              value={batchId}
              onChange={handleBatchIdChange}
              placeholder="all batches"
              autoComplete="off"
              style={styles.input}
            />
          </label>
          <button type="submit" disabled={busy} style={styles.button}>
            {busy ? "Working…" : "Look up upload status"}
          </button>
        </form>
        <PushControls
          busy={busy}
          pushBusy={pushBusy}
          hasRows={rows.some((row) => checkedPaths.has(row.path))}
          error={pushError}
          onSubmit={handlePush}
        />
        <form
          onSubmit={handleDurableStatus}
          noValidate
          aria-label="Upload status"
          style={styles.form}
        >
          <h3>Upload status</h3>
          <p style={styles.selection}>
            Read a server-side upload manifest. This does not send file contents.
          </p>
          <label style={styles.field}>
            Upload manifest ID
            <input
              value={uploadId}
              onChange={handleUploadIdChange}
              placeholder="upload manifest id"
              autoComplete="off"
              style={styles.input}
            />
          </label>
          <button type="submit" disabled={durableBusy} style={styles.button}>
            {durableBusy ? "Reading…" : "Read durable status"}
          </button>
        </form>
        {durableError && <p role="alert" style={styles.error}>{durableError}</p>}
        <DurableStatusSummary status={durableStatus} />
        <p style={styles.selection}>{files.length} file(s) selected</p>
        <LookupProgress phase={phase} />
        {phase === "complete" && hasSelections && rows.length === 0 && (
          <p role="status" style={styles.selection}>
            No files match the supplied selections; no lookup request was sent.
          </p>
        )}
        {error && <p role="alert" style={styles.error}>{error}</p>}
        <LookupRows rows={rows} />
      </div>
  );
}

/** The page of its own (/local-input): one title bar around the same content. */
export function LocalInput() {
  return (
    <Shell title="This computer">
      <LocalInputPanel />
    </Shell>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { maxWidth: "72rem" },
  intro: { color: "#cbd5e1", lineHeight: 1.6 },
  form: { display: "flex", flexDirection: "column", gap: "1rem", maxWidth: "36rem" },
  field: { display: "flex", flexDirection: "column", gap: "0.375rem", fontSize: "0.875rem" },
  tree: { display: "grid", gap: "0.5rem", fontSize: "0.875rem" },
  treeGroup: { listStyle: "none", margin: 0, paddingLeft: "1.25rem" },
  treeItem: { margin: "0.25rem 0" },
  fileInput: { color: "#cbd5e1" },
  input: {
    padding: "0.5rem", backgroundColor: "#0f172a", border: "1px solid #475569",
    borderRadius: "4px", color: "#e2e8f0",
  },
  button: {
    alignSelf: "flex-start", padding: "0.5rem 0.875rem", backgroundColor: "#0369a1",
    border: "1px solid #38bdf8", borderRadius: "4px", color: "#f8fafc", cursor: "pointer",
  },
  selection: { color: "#94a3b8", fontSize: "0.875rem" },
  error: { color: "#fca5a5", overflowWrap: "anywhere" },
  durableStatus: { display: "grid", gridTemplateColumns: "max-content 1fr", gap: "0.375rem 1rem" },
  results: { marginTop: "1.5rem", overflowX: "auto" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" },
  headerRow: { textAlign: "left", color: "#94a3b8" },
  row: { borderTop: "1px solid #334155" },
  path: { fontFamily: "ui-monospace, monospace", overflowWrap: "anywhere" },
  badge: { border: "1px solid", borderRadius: "999px", padding: "0.125rem 0.5rem" },
};
