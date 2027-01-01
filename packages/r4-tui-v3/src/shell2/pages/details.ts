/**
 * The page of one row (next-shell parity wave, 2026-12-24): what Enter on a
 * row opens when the row has more to say than one line. A document
 * (`doc.ts`): it scrolls, F5 asks again, Esc goes back, `.` offers the
 * row's verbs. Pure: each builder takes a bridge reply as `unknown` and
 * never throws. The endpoint's page is `./endpoint.ts`.
 *
 * | Page | Opened by | Reads | Audit row |
 * |---|---|---|---|
 * | a probe problem | Enter on a source that failed its probe | the row | IC-04 |
 * | what each mode runs | Settings › Mode | the settings snapshot | IC-15 |
 * | the local sandbox | Settings › Local sandbox | `session.sandbox_get` | IC-16 |
 * | a project's status | Projects › `.` › status | `project_status` | IC-28, slash A16 |
 *
 * The classic `/settings matrix` printed `current:` from a store the next
 * shell never fills; `/project status` read a data source it never has
 * ("Snapshot unavailable"). These pages read the bridge.
 */

import { safeText, span } from "../../../../r4-console-core/src/render/index";
import { MODE_MATRIX_LINES, modeBadge } from "../../lib/mode-badge";
import { mapSandbox } from "../../lib/sandbox";
import { heading, knownRow, note, row } from "./doc-kit";
import type { DocLine, PickerItem, SettingsSnapshot } from "./types";

/** One page of a row, as the controller holds it. */
export interface RowDetail {
  /** The header crumb (`Endpoint ep-1`). */
  crumb: string;
  /** The document now, at the page's width (the controller wraps what is
   * wider). Never throws: a read that finds nothing fails in `load`. */
  lines: (width: number) => DocLine[];
  /** Ask again (the open, F5, the poll); absent: the page reads nothing. */
  load?: () => Promise<void>;
  /** Text that does not change by itself: the page poll leaves it alone,
   * F5 reads it again (2026-12-25). */
  still?: boolean;
  /** The row `.` acts on, with its verbs; absent or null: no verb. */
  verbs?: () => PickerItem | null;
}

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A line of words; two spans, so its wrap hangs under the words. */
function plain(text: string): DocLine {
  return [span("   "), span(safeText(text).trim())];
}

// ── a source whose probe failed (IC-04) ────────────────────────────────────

export function problemLines(source: string, error: string): DocLine[] {
  return [heading(`Probe of ${source}`), row("source", source), row("error", error, "failed"), [], note("its models are not offered until the probe works: check the key and the address with /source, then f5 on the model list")];
}

// ── what each mode runs (IC-15) ────────────────────────────────────────────

/** `  chat   read-only tools run; …`: a mode and its words; a line that
 * starts deeper continues the mode above it; any other line is a note. */
const MODE_ROW = /^ {2}(\S+) {2,}(\S.*)$/u;

interface ModeTable {
  rows: { mode: string; words: string[] }[];
  notes: string[];
}

function addMatrixLine(table: ModeTable, line: string): ModeTable {
  const match = MODE_ROW.exec(line);
  if (match !== null) table.rows.push({ mode: match[1] ?? "", words: [match[2] ?? ""] });
  else if (/^ {3,}\S/u.test(line)) table.rows.at(-1)?.words.push(line.trim());
  else if (table.rows.length > 0) table.notes.push(line.trim());
  return table;
}

/** The classic matrix (`lib/mode-badge.ts`, one source for both shells) as
 * a mode per block: its lines are a table 110 columns wide, which a page
 * beside the chat cannot show. */
function matrixLines(current: string): DocLine[] {
  const table = MODE_MATRIX_LINES.reduce(addMatrixLine, { rows: [], notes: [] });
  const blocks = table.rows.flatMap((one) => [[], heading(one.mode === current ? `${one.mode} (this session)` : one.mode), ...one.words.map(plain)]);
  return [...blocks, ...(table.notes.length === 0 ? [] : [[], ...table.notes.map((one) => note(one))])];
}

/** The classic `/settings matrix`, with the mode this session is in. */
export function modeLines(snap: SettingsSnapshot | null): DocLine[] {
  const mode = snap?.mode ?? "";
  const current = mode === "" ? "unknown" : modeBadge(mode, snap?.trustSource ?? "").replace(/^mode:/u, "");
  const rule = snap?.writeNeedsPlan === true ? [row("writes", "refused outside a plan")] : [];
  return [heading("What each mode runs without asking"), row("this session", current, "bold"), ...rule, ...matrixLines(mode)];
}

// ── the local sandbox (IC-16) ──────────────────────────────────────────────

/** The sandbox of a `session.sandbox_get` reply (`{ sandbox }`), or of a
 * bare sandbox block; null when there is none. */
function sandboxOf(reply: unknown): ReturnType<typeof mapSandbox> {
  return mapSandbox(isRec(reply) && isRec(reply.sandbox) ? reply.sandbox : reply);
}

/** What `.` offers on the sandbox page: the other mode, for this session
 * and as the default; nothing for a remote session or without a backend. */
export function sandboxVerbs(reply: unknown): string[] {
  const state = sandboxOf(reply);
  if (state === null || state.mode === "remote" || !state.available) return [];
  return state.mode === "on" ? ["off", "default-off"] : ["on", "default-on"];
}

function sandboxBody(state: NonNullable<ReturnType<typeof mapSandbox>>): DocLine[] {
  const backend = state.available ? state.backend || "no backend" : `unavailable: ${state.reason || "no sandbox backend on this system"}`;
  return [
    row("mode", state.source === "" ? state.mode : `${state.mode} (${state.source})`, state.mode === "on" ? "done" : undefined),
    row("backend", backend, state.available ? undefined : "failed"),
    ...knownRow("writes", state.writeRoots.join(", ")),
    ...knownRow("network", state.network),
    ...knownRow("temp dir", state.tmpDir),
    ...(state.notice === "" ? [] : [[], note(state.notice)]),
    ...knownRow("mcp servers", state.mcpError, "failed"),
    ...(state.detail.length === 0 ? [] : [[], heading("What the sandbox confines"), ...state.detail.map(plain)]),
  ];
}

/** The sandbox page. `reply` undefined: the read has not answered. */
export function sandboxLines(reply: unknown): DocLine[] {
  const state = sandboxOf(reply);
  if (state === null) return [heading("Local sandbox"), note("this bridge reports no sandbox")];
  if (state.mode === "remote") return [heading("Local sandbox"), note("this session runs on the server, in the server's own sandbox: there is nothing to switch here")];
  return [heading("Local sandbox"), ...sandboxBody(state)];
}

// ── a project's status (IC-28, slash A16) ──────────────────────────────────

const LIST_SHOWN = 6;

function scalar(value: unknown): string | null {
  if (typeof value === "string") return safeText(value).trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === null ? "none" : null;
}

function listWords(values: readonly unknown[]): string {
  if (values.length === 0) return "none";
  const words = values.map(scalar);
  if (words.some((one) => one === null)) return `${values.length} entries`;
  const shown = words.slice(0, LIST_SHOWN).join(", ");
  return values.length > LIST_SHOWN ? `${shown}, and ${values.length - LIST_SHOWN} more` : shown;
}

/** The label of a key: `files_processed` reads `files processed`. */
function label(key: string): string {
  return safeText(key).replace(/_/gu, " ");
}

function fieldRow(key: string, value: unknown): DocLine {
  const words = scalar(value);
  if (words !== null) return row(label(key), words === "" ? "none" : words);
  if (Array.isArray(value)) return row(label(key), listWords(value));
  return row(label(key), `${Object.keys(isRec(value) ? value : {}).length} fields`, "dim");
}

/** The scalars and lists of a record as rows, then one block per nested record. */
function recordLines(record: Rec): DocLine[] {
  const entries = Object.entries(record);
  const flat = entries.filter(([, value]) => !isRec(value)).map(([key, value]) => fieldRow(key, value));
  const nested = entries.filter((entry): entry is [string, Rec] => isRec(entry[1]));
  return [...flat, ...nested.flatMap(([key, value]) => [[], heading(label(key)), ...Object.entries(value).map(([inner, one]) => fieldRow(inner, one))])];
}

/** A project's status page from `project_status` → `{ status: {...} }`: the
 * server's summary, field by field (its shape is the server's). */
export function projectStatusLines(project: string, reply: unknown, current: string): DocLine[] {
  const head = [heading(`Project ${project}`), row("current", project === current ? "yes" : "no")];
  const status = isRec(reply) && isRec(reply.status) ? reply.status : null;
  if (status === null || Object.keys(status).length === 0) return [...head, note("the server has no summary of this project yet")];
  return [...head, ...recordLines(status)];
}
