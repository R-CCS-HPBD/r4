/**
 * The wording of a workflow run's serving block (slice 5b).
 *
 * UMRS puts `execution.serving` (v1) on the workflow status GET: which
 * endpoint each serving step uses, in what state, for how long. The server
 * computes every fact, remaining times included; this module only formats
 * them. It is pure (no I/O, no clock) and the twin of
 * `r4/src/r4/workflow_serving.py`: both are held to
 * `contracts/workflow-serving/v1/cases.json` byte for byte.
 *
 * Three signals stay apart: no `serving` key (an older server: `servingView`
 * gives null), `{v: 1, unavailable}` (a view with `unavailable` set), and an
 * empty block (`isEmpty(view)`: print nothing). Every payload string passes
 * `clean` when it is parsed.
 */
import { STATE_GLYPHS, STATE_GLYPHS_ASCII, type StateKey } from "../../../r4-console-core/src/render/glyphs";

export const SERVING_VERSION = 1;

/** The states a serving row can take (never the `running` spinner). */
export type ServingState = Exclude<StateKey, "running" | "needsYou"> | "runningStatic";

/** States of a row that still holds, or is about to hold, its GPUs. */
export const LIVE_STATES: ReadonlySet<ServingState> = new Set<ServingState>(["waiting", "runningStatic", "blocked"]);

export const SEP = " · ";
const ELLIPSIS = "…";
// C0, DEL, C1, then the zero-width marks (U+200B-200F) and the bidi
// embeddings, overrides and isolates (U+202A-202E, U+2066-2069): they can
// reorder or hide what a printed job id, error or hint reads as.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

type StateWord = readonly [ServingState, string];

const STATUS: Readonly<Record<string, StateWord>> = {
  pending: ["waiting", "PENDING"],
  provisioning: ["waiting", "PROVISIONING"],
  starting: ["waiting", "STARTING"],
  queued: ["waiting", "QUEUED"],
  ready: ["runningStatic", "READY"],
  degraded: ["blocked", "DEGRADED"],
  draining: ["stopped", "DRAINING"],
  expired: ["stopped", "EXPIRED"],
  terminated: ["stopped", "STOPPED"],
  stopped: ["stopped", "STOPPED"],
  gone: ["stopped", "GONE"],
  failed: ["failed", "FAILED"],
  refused: ["failed", "REFUSED"],
};

const ORIGIN: Readonly<Record<string, StateWord>> = {
  external: ["done", "HOSTED"],
  refused: ["failed", "REFUSED"],
  gone: ["stopped", "GONE"],
  unknown: ["waiting", "UNKNOWN"],
};

const PHASE: Readonly<Record<string, StateWord>> = {
  waiting: ["waiting", "WAITING"],
  deferred: ["waiting", "DEFERRED"],
  planned: ["waiting", "PLANNED"],
  routing_error: ["failed", "NO ROUTE"],
  gave_up: ["failed", "GAVE UP"],
  not_run: ["stopped", "NOT RUN"],
};

const KEEP_NOTE: Readonly<Record<string, string>> = { default: " (default)", kept: " (kept)" };
const RELEASE: Readonly<Record<string, string>> = { pending: "release pending", releasing: "releasing" };
const UNAVAILABLE: Readonly<Record<string, string>> = {
  record_not_in_memory: "run record not in memory",
  error: "server error",
};

/** The `unavailable` reason a view gets for a block newer than v1. */
export const NEWER_FORMAT = "newer_format";

function lookup<T>(table: Readonly<Record<string, T>>, key: string | null | undefined): T | undefined {
  return key != null && Object.hasOwn(table, key) ? table[key] : undefined;
}

// ── the parsed view ─────────────────────────────────────────────────────

/** One `serving.endpoints` row. Any key may be missing on the wire. */
export interface EndpointRow {
  readonly key: string;
  readonly model: string | null;
  readonly variant: string | null;
  readonly origin: string;
  readonly visibility: string;
  readonly status: string | null;
  readonly steps: readonly string[];
  readonly jobId: string | null;
  readonly hardDeadline: boolean;
  readonly serveRemainingSec: number | null;
  readonly serveCeilingAt: string | null;
  readonly expiresInSec: number | null;
  readonly error: string | null;
  readonly keep: string | null;
  readonly keepSource: string | null;
  readonly release: string | null;
  readonly start: string | null;
  readonly leadSec: number | null;
}

/** One `serving.steps` entry: the step's endpoint key and phase. */
export interface StepServe {
  readonly name: string;
  readonly endpoint: string | null;
  readonly phase: string;
  readonly model: string | null;
  readonly requires: readonly string[];
  readonly waitStatus: string | null;
  readonly since: number | null;
  readonly givesUpInSec: number | null;
  readonly start: string | null;
  readonly waitsFor: readonly string[];
}

/** A parsed `serving` block (or its `unavailable` form). */
export interface ServingView {
  readonly v: number;
  readonly runTerminal: boolean;
  readonly endpoints: readonly EndpointRow[];
  readonly steps: Readonly<Record<string, StepServe>>;
  readonly unavailable: string | null;
}

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `text` with control characters (C0, C1, ESC, DEL), zero-width marks and
 * bidi controls dropped. */
export function clean(text: unknown): string {
  if (text == null) return "";
  return String(text).replace(CONTROL_RE, "");
}

function str(value: unknown): string | null {
  return typeof value === "string" ? clean(value) || null : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map(clean);
}

/** What a `shared` row may not carry (UMRS sends it on `full` rows only);
 * the client drops it too, so a server bug cannot show another owner's
 * identifiers. */
const FULL_ONLY: Partial<EndpointRow> = {
  jobId: null,
  serveCeilingAt: null,
  expiresInSec: null,
  error: null,
  keepSource: null,
  release: null,
  start: null,
  leadSec: null,
};

/** A `hidden` row keeps key, model, origin, visibility and steps only. */
const NOT_HIDDEN: Partial<EndpointRow> = {
  ...FULL_ONLY,
  variant: null,
  status: null,
  hardDeadline: false,
  serveRemainingSec: null,
  keep: null,
};

/** `row` without what its visibility does not allow: everything on a `full`
 * row, no identifiers on any other, the bare row when hidden. */
function scoped(row: EndpointRow): EndpointRow {
  if (row.visibility === "full") return row;
  return { ...row, ...(row.visibility === "hidden" ? NOT_HIDDEN : FULL_ONLY) };
}

/** One wire row -> `EndpointRow` (strings cleaned, bad types dropped, and
 * the keys its visibility does not allow dropped). */
export function parseEndpoint(raw: Raw): EndpointRow {
  return scoped(endpointRow(raw));
}

function endpointRow(raw: Raw): EndpointRow {
  return {
    key: str(raw.key) ?? "",
    model: str(raw.model),
    variant: str(raw.variant),
    origin: str(raw.origin) ?? "",
    visibility: str(raw.visibility) ?? "",
    status: str(raw.status),
    steps: strs(raw.steps),
    jobId: str(raw.job_id),
    hardDeadline: raw.hard_deadline === true,
    serveRemainingSec: int(raw.serve_remaining_sec),
    serveCeilingAt: str(raw.serve_ceiling_at),
    expiresInSec: int(raw.expires_in_sec),
    error: str(raw.error),
    keep: str(raw.keep),
    keepSource: str(raw.keep_source),
    release: str(raw.release),
    start: str(raw.start),
    leadSec: int(raw.lead_sec),
  };
}

/** One wire step entry -> `StepServe`. */
export function parseStep(name: string, raw: Raw): StepServe {
  const wait = isObject(raw.wait) ? raw.wait : {};
  return {
    name: clean(name),
    endpoint: str(raw.endpoint),
    phase: str(raw.phase) ?? "",
    model: str(raw.model),
    requires: strs(raw.requires),
    waitStatus: str(wait.status),
    since: num(wait.since),
    givesUpInSec: int(wait.gives_up_in_sec),
    start: str(raw.start),
    waitsFor: strs(raw.waits_for),
  };
}

function parseSteps(raw: unknown): Record<string, StepServe> {
  const out: Record<string, StepServe> = {};
  if (!isObject(raw)) return out;
  for (const [name, entry] of Object.entries(raw)) {
    if (isObject(entry)) out[clean(name)] = parseStep(name, entry);
  }
  return out;
}

/** The `serving` block itself -> a view (null when it is not an object). */
export function parseServing(block: unknown): ServingView | null {
  if (!isObject(block)) return null;
  const v = int(block.v) || SERVING_VERSION;
  if (v > SERVING_VERSION) {
    return { v, runTerminal: false, endpoints: [], steps: {}, unavailable: NEWER_FORMAT };
  }
  const reason = str(block.unavailable);
  if (reason) {
    return { v, runTerminal: false, endpoints: [], steps: {}, unavailable: reason };
  }
  const rows = Array.isArray(block.endpoints) ? block.endpoints : [];
  return {
    v,
    runTerminal: block.run_terminal === true,
    endpoints: rows.filter(isObject).map(parseEndpoint),
    steps: parseSteps(block.steps),
    unavailable: null,
  };
}

/** The view of an execution record's `serving` key: null when the key is
 * absent (an older server), else the parsed block. */
export function servingView(detail: unknown): ServingView | null {
  if (!isObject(detail) || !Object.hasOwn(detail, "serving")) return null;
  return parseServing(detail.serving);
}

/** Nothing to show: clients print nothing (today's bytes). */
export function isEmpty(view: ServingView): boolean {
  return view.endpoints.length === 0 && Object.keys(view.steps).length === 0 && !view.unavailable;
}

/** The endpoint row with `key`, if any. */
export function rowOf(view: ServingView, key: string | null | undefined): EndpointRow | null {
  if (!key) return null;
  return view.endpoints.find((row) => row.key === key) ?? null;
}

// ── wording ─────────────────────────────────────────────────────────────

/** A compact remaining time: `45s`, `42m`, `1h05m`. */
export function formatDuration(seconds: number): string {
  const s = Math.max(Math.trunc(seconds), 0);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return `${hours}h${String(minutes).padStart(2, "0")}m`;
}

/** The console glyph of `state` (the ASCII set under `NO_COLOR`). */
export function glyph(state: ServingState, ascii = false): string {
  return (ascii ? STATE_GLYPHS_ASCII : STATE_GLYPHS)[state];
}

/** `text` cut to `width` code points, the last one `…`; null keeps it. */
export function fit(text: string, width?: number | null): string {
  if (width == null) return text;
  const chars = Array.from(text);
  if (chars.length <= width) return text;
  if (width <= 1) return ELLIPSIS.slice(0, Math.max(width, 0));
  return chars.slice(0, width - 1).join("") + ELLIPSIS;
}

/** A registry status word -> [state, WORD]; an unknown word is waiting. */
export function statusState(status: string | null | undefined): StateWord {
  const word = clean(status).trim().toLowerCase();
  return lookup(STATUS, word) ?? ["waiting", word.toUpperCase() || "UNKNOWN"];
}

/** [state, WORD] of an endpoint row: origin first, then visibility, then
 * the registry status. */
export function endpointState(row: EndpointRow): StateWord {
  const byOrigin = lookup(ORIGIN, row.origin);
  if (byOrigin) return byOrigin;
  if (row.visibility === "hidden") return ["blocked", "NOT VISIBLE"];
  if (row.status) return statusState(row.status);
  return row.origin === "planned" ? ["waiting", "PLANNED"] : ["waiting", "PENDING"];
}

/** `1h12m left` / `window@ready` (hard deadline) or `idle 40m` (soft row),
 * only while the row is live; "" otherwise. */
export function timeText(row: EndpointRow): string {
  if (!LIVE_STATES.has(endpointState(row)[0])) return "";
  if (row.hardDeadline) {
    return row.serveRemainingSec == null ? "window@ready" : `${formatDuration(row.serveRemainingSec)} left`;
  }
  return row.expiresInSec == null ? "" : `idle ${formatDuration(row.expiresInSec)}`;
}

function label(model: string | null, variant: string | null): string {
  if (!model) return "";
  return variant ? `${model}/${variant}` : model;
}

function words(...parts: string[]): string {
  return parts.filter(Boolean).join(" ");
}

export interface FormatOptions {
  /** The ASCII glyph set. */
  readonly ascii?: boolean;
  /** Cut to this many code points (after formatting). */
  readonly width?: number | null;
}

/** `<glyph> <WORD> <model>[/<variant>][ <time>]`. */
export function endpointBadge(row: EndpointRow, opts: FormatOptions = {}): string {
  const [state, word] = endpointState(row);
  return fit(words(glyph(state, opts.ascii), word, label(row.model, row.variant), timeText(row)), opts.width);
}

function keepText(row: EndpointRow): string {
  if (!row.keep) return "";
  return `keep:${row.keep}${lookup(KEEP_NOTE, row.keepSource) ?? ""}`;
}

function suffixes(row: EndpointRow): string[] {
  return [
    keepText(row),
    row.visibility === "shared" ? "shared" : "",
    row.origin === "reused" ? "reused" : "",
    lookup(RELEASE, row.release) ?? row.release ?? "",
  ].filter(Boolean);
}

/** The endpoint row: its badge, then `keep:`, `shared` / `reused` and the
 * release word, joined by ` · `. */
export function endpointLine(row: EndpointRow, opts: FormatOptions = {}): string {
  return fit([endpointBadge(row, { ascii: opts.ascii }), ...suffixes(row)].join(SEP), opts.width);
}

/** `error: <error>` for a full row with an error (CLI only), else "". */
export function errorLine(row: EndpointRow, opts: FormatOptions = {}): string {
  if (row.visibility !== "full" || !row.error) return "";
  return fit(`error: ${row.error}`, opts.width);
}

/** `extend: r4 endpoint extend <job_id> --by 30m` for a full, live
 * hard-deadline row whose window has started; "" otherwise. */
export function extendHint(row: EndpointRow): string {
  const started = row.hardDeadline && row.serveRemainingSec != null;
  if (!(started && row.visibility === "full" && row.jobId)) return "";
  if (!LIVE_STATES.has(endpointState(row)[0])) return "";
  return `extend: r4 endpoint extend ${row.jobId} --by 30m`;
}

function stepOf(view: ServingView, step: string): StepServe | undefined {
  return lookup(view.steps, step);
}

/** [state, WORD] of a serving step; null when the view has no such step. */
export function stepState(view: ServingView, step: string): StateWord | null {
  const entry = stepOf(view, step);
  if (!entry) return null;
  if (entry.phase === "routed") {
    const row = rowOf(view, entry.endpoint);
    return row ? endpointState(row) : ["runningStatic", "ROUTED"];
  }
  return lookup(PHASE, entry.phase) ?? ["waiting", entry.phase.toUpperCase() || "UNKNOWN"];
}

function stepTarget(entry: StepServe, row: EndpointRow | null): string {
  const fromRow = row ? label(row.model, row.variant) : "";
  if (fromRow || entry.model) return fromRow || (entry.model as string);
  if (entry.requires.length > 0) return `any ${entry.requires.join("+")} model`;
  return "any model";
}

function waitingTail(entry: StepServe): string[] {
  const parts = [entry.waitStatus ? statusState(entry.waitStatus)[1] : ""];
  if (entry.givesUpInSec != null) parts.push(`gives up in ${formatDuration(entry.givesUpInSec)}`);
  return parts.filter(Boolean);
}

function phaseTail(entry: StepServe): string[] {
  if (entry.phase === "waiting") return waitingTail(entry);
  if (entry.phase === "deferred" && entry.waitsFor.length > 0) return [`after ${entry.waitsFor.join(", ")}`];
  return [];
}

/** The serve badge of a step row: the endpoint badge of a routed step, else
 * `<glyph> <PHASE> <model>` plus the phase's tail; "" for a step the view
 * does not name. */
export function stepBadge(view: ServingView, step: string, opts: FormatOptions = {}): string {
  const entry = stepOf(view, step);
  if (!entry) return "";
  const row = rowOf(view, entry.endpoint);
  if (entry.phase === "routed" && row) return endpointBadge(row, opts);
  const [state, word] = stepState(view, step) ?? ["waiting", "UNKNOWN"];
  const head = words(glyph(state, opts.ascii), word, stepTarget(entry, row));
  return fit([head, ...phaseTail(entry)].join(SEP), opts.width);
}

/** `serving 1/2 ready` over the rows this run serves (hosted rows not
 * counted); "" when there is none. */
export function summary(view: ServingView | null): string {
  if (!view) return "";
  const rows = view.endpoints.filter((row) => row.origin !== "external");
  if (rows.length === 0) return "";
  const ready = rows.filter((row) => endpointState(row)[0] === "runningStatic").length;
  return `serving ${ready}/${rows.length} ready`;
}

/** The one line for an older server, a newer block format or an unavailable
 * block; "" otherwise. */
export function notice(view: ServingView | null): string {
  if (!view) return "serving: not reported by this server";
  if (view.v > SERVING_VERSION) return `serving: newer format (v${view.v}), update r4`;
  if (!view.unavailable) return "";
  return `serving: detail unavailable (${lookup(UNAVAILABLE, view.unavailable) ?? view.unavailable})`;
}
