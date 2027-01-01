/**
 * Words for what the server sends: dates, failures, job types.
 *
 * One place, so every page shows a date the same way and reports a failed
 * load in the same sentence.
 */

/* ── dates ─────────────────────────────────────────────────────────────── */

export const NO_VALUE = "—";

/** A date the server sent: an ISO string, or epoch seconds (milliseconds when large). */
export function parseTime(value: unknown): Date | null {
  let date: Date | null = null;
  if (typeof value === "number" && Number.isFinite(value)) {
    date = new Date(value > 1e12 ? value : value * 1000);
  } else if (typeof value === "string" && value.trim() !== "") {
    const text = value.trim();
    date = /^\d+(\.\d+)?$/.test(text) ? parseTime(Number(text)) : new Date(text);
  }
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

function localParts(date: Date, timeZone?: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

/**
 * `2026-12-30 12:04 GMT+9`: the reader's own zone, named. Nothing sent is
 * shown as a dash; what cannot be read as a date is shown as received.
 * `seconds` is for lines of a log, where two entries share a minute.
 */
export function formatTime(value: unknown, timeZone?: string, seconds = false): string {
  if (isEmpty(value)) return NO_VALUE;
  const date = parseTime(value);
  if (!date) return String(value);
  const part = localParts(date, timeZone);
  const clock = seconds ? `${part.hour}:${part.minute}:${part.second}` : `${part.hour}:${part.minute}`;
  return `${part.year}-${part.month}-${part.day} ${clock} ${part.timeZoneName}`;
}

/** The same moment in UTC, for a tooltip and the `dateTime` attribute. */
export function isoTime(value: unknown): string | undefined {
  return parseTime(value)?.toISOString();
}

/* ── failures ──────────────────────────────────────────────────────────── */

/** A request the server answered with an error status. */
export class HttpFailure extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "HttpFailure";
    this.status = status;
  }
}

export interface Failure {
  /** One plain sentence: what failed and why. */
  sentence: string;
  /** What the server or the browser said, as received; never markup. */
  detail: string;
}

const UNREACHABLE = new Set([502, 503, 504]);

/** A refusal is the project's, not a sign-out: the frame says when a session has ended. */
function clientReason(status: number): string {
  if (status === 401 || status === 403) return `this project refused the request (${status})`;
  if (status === 404) return `not found (${status})`;
  return `the request was refused (${status})`;
}

function statusReason(status: number): string {
  if (UNREACHABLE.has(status)) return `the server is unreachable (${status})`;
  if (status >= 500) return `the server reported an error (${status})`;
  return clientReason(status);
}

function statusOf(cause: unknown): number | null {
  const status = (cause as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 ? status : null;
}

function isNetworkError(cause: unknown): boolean {
  return cause instanceof TypeError
    || (cause instanceof Error && /failed to fetch|networkerror|load failed/i.test(cause.message));
}

/**
 * Raw text for the secondary line. A proxy's HTML page is not shown, and
 * neither is a bare status: the sentence already carries the number.
 */
export function plainDetail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("<") || /^HTTP \d{3}$/.test(trimmed)) return "";
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

/**
 * What the server said about a failure: the `detail` of a JSON answer, or
 * its plain text. A proxy's HTML error page says nothing a person can use,
 * so it is dropped; the status number carries the reason.
 */
export function serverDetail(body: string): string {
  try {
    const detail = (JSON.parse(body) as { detail?: unknown } | null)?.detail;
    if (typeof detail === "string") return plainDetail(detail);
  } catch {
    // Not JSON: plain text, or markup.
  }
  return plainDetail(body);
}

/** The failure of a request the server answered with an error status. */
export async function httpFailure(response: Response): Promise<HttpFailure> {
  const detail = serverDetail(await response.text().catch(() => ""));
  return new HttpFailure(detail || `HTTP ${response.status}`, response.status);
}

function messageOf(cause: unknown): string {
  if (cause instanceof Error) return plainDetail(cause.message);
  return typeof cause === "string" ? plainDetail(cause) : "";
}

/**
 * `what` is the clause before the reason: "The jobs could not be loaded".
 * `cause` is the thrown error, or the HTTP status of the answer.
 */
export function describeFailure(what: string, cause: unknown): Failure {
  const status = typeof cause === "number" ? cause : statusOf(cause);
  const detail = messageOf(cause);
  if (status !== null) return { sentence: `${what}: ${statusReason(status)}.`, detail };
  if (isNetworkError(cause)) {
    return { sentence: `${what}: the server did not answer. Check your network connection.`, detail };
  }
  return { sentence: `${what}.`, detail };
}

/** The same as one line of text, for a pane that keeps its error as a string. */
export function failureText(what: string, cause: unknown): string {
  const { sentence, detail } = describeFailure(what, cause);
  const known = typeof cause === "number" || statusOf(cause) !== null || isNetworkError(cause);
  return known || !detail ? sentence : `${sentence} Detail: ${detail}`;
}

/* ── job types ─────────────────────────────────────────────────────────── */

const JOB_TYPE_WORDS: Record<string, string> = {
  workflow: "workflow",
  workflow_run: "workflow run",
  workflow_step: "workflow step",
  source_import: "data import",
  endpoint_provision: "model serving",
};

/** The kind of work in words; a kind this console has no word for keeps the server's, spaced. */
export function jobTypeWord(jobType: string | null | undefined): string {
  if (!jobType) return "";
  return JOB_TYPE_WORDS[jobType] ?? jobType.replaceAll("_", " ");
}
