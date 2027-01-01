/**
 * The results viewer (lane runs, 2026-12-24; audit WJ-03, keys C35): what a
 * workflow run produced, from `workflow.results { execution_id, native:
 * true }`. The classic shell shows it as the `wf-results` card
 * (`lib/mgmt-card-format.ts` `wfResultsRows`); the next shell had only the
 * typed `/workflow results`, as text on the output page. The reply is the
 * native manifest (ADR-128 D-3: outputs with bucket, key, step, role, size,
 * checksum, verification) or, from a server without that route, the legacy
 * result (status, artifacts, step outputs). Pure: the reply in, the view
 * out; the view in, lines out. Every field off the wire is checked, and
 * `frame.ts` cleans the texts before they are drawn.
 *
 * The facts above the outputs are the classic card's own rows (the same
 * words in both shells); the outputs are read here so each is one entry
 * with its facts under it.
 */

import { type GlyphOptions, type Line, SEP, formatBytes, pad, span } from "../../../../r4-console-core/src/render/index";
import { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { wfResultsRows } from "../../lib/mgmt-card-format";
import type { JobFact } from "./types";
import { wrapLine, wrapParts } from "./wrap";

type Rec = Record<string, unknown>;

/** At most this many outputs are listed; the rest are counted. */
export const OUTPUTS_SHOWN_MAX = 50;
/** At most this many downloaded files are listed. */
export const DOWNLOADED_SHOWN_MAX = 50;
/** Characters of a checksum shown. */
export const CHECKSUM_CHARS = 12;
const INDENT = 2;

export interface OutputView {
  /** `bucket/key`, the key alone, or a name: what identifies the output. */
  name: string;
  /** The key inside the bucket: where a download puts the file under its
   * destination; "" when the output has none. */
  key: string;
  /** `step report`, `role report`, `text/markdown`, `2.1 KB`, `sha256 ab12…`, `verified`. */
  facts: readonly string[];
}

export interface ResultsView {
  executionId: string;
  /** The reply is the native manifest (its outputs are files in storage). */
  native: boolean;
  /** The run's facts as the classic card words them. */
  facts: readonly JobFact[];
  outputs: readonly OutputView[];
  /** Outputs of every page of the manifest (`outputs_total`), at least the
   * outputs listed. */
  total: number;
  /** The run's own error, when the reply carries one. */
  error: string;
  /** Files a download wrote (`downloaded_files`), absolute paths; absent
   * before a download. */
  downloaded?: readonly string[];
  /** Where the download was asked to put them. */
  destination?: string;
}

function rec(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
}

function text(row: Rec, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/** A native output names its place in storage (`mgmt-card-format.ts`,
 * `isNativeResultsPayload`). */
function nativeOutput(value: unknown): boolean {
  const row = rec(value);
  return row !== undefined && "bucket" in row && "key" in row;
}

function isNative(reply: Rec): boolean {
  if (!Array.isArray(reply.outputs)) return false;
  return (reply.schema_version !== undefined && reply.schema_version !== null) || reply.outputs.some(nativeOutput);
}

/** `sha256 ab12cd34ef56`: the algorithm and the head of the value, from a
 * `algorithm:value` string or a `{ algorithm, value }` object. */
function checksumText(value: unknown): string {
  const object = rec(value);
  const whole = typeof value === "string" ? value : object === undefined ? "" : `${text(object, "algorithm") || "sha256"}:${text(object, "value")}`;
  const at = whole.indexOf(":");
  const algorithm = at > 0 ? whole.slice(0, at) : "sha256";
  const digest = at > 0 ? whole.slice(at + 1) : whole;
  return digest === "" ? "" : `${algorithm} ${digest.slice(0, CHECKSUM_CHARS)}`;
}

function manifestChecksum(checksums: unknown, output: Rec): unknown {
  const table = rec(checksums);
  if (table === undefined) return undefined;
  return table[text(output, "key")] ?? table[`${text(output, "bucket")}/${text(output, "key")}`];
}

function verificationText(output: Rec): string {
  const value = output.verification_state ?? output.verification_status ?? output.verification;
  const object = rec(value);
  if (object !== undefined) return text(object, "status", "state");
  return typeof value === "string" ? value : text(rec(output.checksum) ?? {}, "state");
}

function sizeText(output: Rec): string {
  const size = output.size_bytes ?? output.size;
  return typeof size === "number" && Number.isFinite(size) && size >= 0 ? formatBytes(size) : "";
}

function labelled(label: string, value: string): string {
  return value === "" ? "" : `${label} ${value}`;
}

function outputName(output: Rec): string {
  const key = text(output, "key", "name", "path");
  const bucket = text(output, "bucket");
  if (bucket !== "" && key !== "") return `${bucket}/${key}`;
  return key || text(output, "id", "output_id") || "unnamed output";
}

function outputOf(value: unknown, checksums: unknown): OutputView | null {
  const output = rec(value);
  if (output === undefined) return null;
  const facts = [
    labelled("step", text(output, "step")),
    labelled("role", text(output, "role")),
    output.partial === true ? "partial" : "",
    text(output, "media_type"),
    sizeText(output),
    checksumText(output.checksum ?? manifestChecksum(checksums, output)),
    verificationText(output),
    labelled("version", text(output, "version_id", "version")),
    labelled("storage", text(output, "storage")),
  ];
  return { name: outputName(output), key: text(output, "key"), facts: facts.filter((fact) => fact !== "") };
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string" && one !== "") : undefined;
}

/** The classic card's rows that are not shown here: the run (the head row
 * has it) and the version of the manifest's format, which says nothing of
 * the run (2026-12-25). */
const HIDDEN_FACTS: ReadonlySet<string> = new Set(["execution", "manifest schema"]);
/** `partial: true` in words: the server says it of every run that has not
 * succeeded (`workflow_run_manifest.py`). */
export const PARTIAL = "no: the run has not succeeded, so files may be missing";

/** The classic card's rows of the reply without its outputs: the run, its
 * provenance and the manifest's verification, in the card's words. A native
 * reply without a `schema_version` is still read as native (`""`). */
function factRows(reply: Rec, native: boolean): JobFact[] {
  const bare = native ? { ...reply, outputs: [], schema_version: reply.schema_version ?? "", outputs_total: 0 } : reply;
  // The run is named in the head row; its row of the card would repeat it.
  return wfResultsRows(bare)
    .filter((row) => !HIDDEN_FACTS.has(row.key) && !(row.key === "partial" && row.value !== "true"))
    .map((row) => (row.key === "partial" ? { label: "complete", value: PARTIAL } : { label: row.key, value: row.value }));
}

/**
 * The results of a `workflow.results` reply; null when it is not an object.
 * `destination`: where the download that produced this reply was asked to
 * save (the reply then lists `downloaded_files`).
 */
export function resultsView(executionId: string, reply: unknown, destination?: string): ResultsView | null {
  const record = rec(reply);
  if (record === undefined) return null;
  const native = isNative(record);
  const listed = native && Array.isArray(record.outputs) ? record.outputs : [];
  const outputs = listed.map((one) => outputOf(one, record.checksums)).filter((one): one is OutputView => one !== null);
  const total = typeof record.outputs_total === "number" ? record.outputs_total : 0;
  const downloaded = strings(record.downloaded_files);
  return {
    executionId: text(record, "execution_id") || executionId,
    native,
    facts: factRows(record, native),
    outputs: outputs.slice(0, OUTPUTS_SHOWN_MAX),
    total: Math.max(total, outputs.length),
    error: text(record, "error"),
    ...(downloaded === undefined ? {} : { downloaded }),
    ...(destination === undefined ? {} : { destination }),
  };
}

/** `view` after a download answered: the files it wrote and where. The
 * outputs stay as they were read (the download's reply repeats them). */
export function withDownload(view: ResultsView, reply: unknown, destination: string): ResultsView {
  const downloaded = strings(rec(reply)?.downloaded_files) ?? [];
  return { ...view, downloaded, destination };
}

/** The toast of a download: how many files, and where. */
export function downloadedText(reply: unknown, destination: string): string {
  const files = strings(rec(reply)?.downloaded_files);
  if (files === undefined) return `the server has no files to save for this run (${destination} is unchanged)`;
  return `saved ${files.length} ${files.length === 1 ? "file" : "files"} to ${destination}`;
}

export const NO_OUTPUTS = "the run lists no output files";
export const LEGACY_NOTE = "this server lists a run's results without its files: nothing to open or save here";

function factLines(facts: readonly JobFact[], w: number): Line[] {
  const column = Math.min(18, Math.max(0, ...facts.map((fact) => displayWidth(fact.label)))) + 2;
  return facts.flatMap((fact) => {
    const gap = Math.max(1, column - displayWidth(fact.label));
    return wrapLine([pad(INDENT), span(fact.label, "dim"), pad(gap), span(fact.value)], w, INDENT + column);
  });
}

function outputLines(output: OutputView, w: number): Line[] {
  const facts = output.facts.map((fact) => [span(fact, "dim")]);
  return [
    ...wrapLine([pad(INDENT), span(output.name)], w, INDENT + 2),
    ...(facts.length === 0 ? [] : wrapParts(facts, w - INDENT - 2, span(SEP, "dim"), 0).map((line) => ({ spans: [pad(INDENT + 2), ...line.spans] }))),
  ];
}

function outputsSection(view: ResultsView, w: number): Line[] {
  if (!view.native) return [{ spans: [] }, ...wrapLine([span(LEGACY_NOTE, "dim")], w)];
  const title = { spans: [span(`outputs (${view.total})`, "bold")] };
  if (view.outputs.length === 0) return [{ spans: [] }, title, { spans: [pad(INDENT), span(NO_OUTPUTS, "dim")] }];
  const hidden = view.total - view.outputs.length;
  const more = hidden > 0 ? [{ spans: [pad(INDENT), span(`+${hidden} more, not shown`, "dim")] }] : [];
  return [{ spans: [] }, title, ...view.outputs.flatMap((output) => outputLines(output, w)), ...more];
}

function downloadSection(view: ResultsView, w: number): Line[] {
  if (view.downloaded === undefined) return [];
  const n = view.downloaded.length;
  const head = `saved to ${view.destination ?? "disk"} (${n} ${n === 1 ? "file" : "files"})`;
  const shown = view.downloaded.slice(0, DOWNLOADED_SHOWN_MAX).flatMap((path) => wrapLine([pad(INDENT), span(path)], w, INDENT + 2));
  const hidden = n - Math.min(n, DOWNLOADED_SHOWN_MAX);
  const more = hidden > 0 ? [{ spans: [pad(INDENT), span(`+${hidden} more, not shown`, "dim")] }] : [];
  return [{ spans: [] }, ...wrapLine([span(head, "bold")], w), ...shown, ...more];
}

/**
 * The results as display lines `width` columns wide: the head
 * (`results of <id>`, the output count), the run's error when it has one,
 * the facts as `label  value` rows, the outputs (each its name, then its
 * facts under it), and the files a download wrote.
 */
export function resultsLines(view: ResultsView, width: number, _options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const count = view.native ? [span(`${view.total} ${view.total === 1 ? "output" : "outputs"}`, "dim")] : [];
  const head = wrapParts([[span(`results of ${view.executionId}`, "bold")], count], w, span(SEP, "dim"));
  const error = view.error === "" ? [] : wrapLine([span(view.error.replace(/\s+/gu, " ").trim(), "failed")], w);
  return [...head, ...error, ...factLines(view.facts.filter((fact) => fact.label !== "error"), w), ...outputsSection(view, w), ...downloadSection(view, w)];
}
