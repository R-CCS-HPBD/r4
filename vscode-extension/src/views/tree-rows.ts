/**
 * What the sidebar tree rows say (review 2026-12-30). Pure: no `vscode`
 * import, so the providers and the unit tests share it.
 *
 * - A list that could not be loaded is one row in plain words with a retry;
 *   the server's raw answer is in the hover, never in the row.
 * - A row is named by what the researcher calls the thing; its status is in
 *   the description and in the name a screen reader announces.
 */

/** The fields a provider copies onto its `vscode.TreeItem`. */
export interface RowSpec {
  label: string;
  description: string;
  tooltip: string;
  /** What a screen reader announces: the name and the status, in words. */
  accessibleLabel: string;
  contextValue: string;
  /** A codicon id, where the row's state is shown by its icon. */
  icon?: string;
  /** The command a click on the row runs. */
  command?: { command: string; title: string };
}

/** The command a click on an error row (and its inline button) runs. */
export const RETRY_COMMAND = "r4.retryView";

/** What went wrong while loading, in one plain sentence; the raw text kept apart. */
export interface LoadProblem {
  sentence: string;
  detail: string;
  status?: number;
  /** True when no answer came, or the server itself failed. */
  unreachable: boolean;
}

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" && status > 0 ? status : undefined;
}

const STATUS_SENTENCES: Record<number, string> = {
  401: "Your sign-in has expired: sign in again",
  403: "Your account is not allowed to see this",
  404: "This server does not offer this list",
};

function sentenceFor(status: number | undefined): string {
  if (status === undefined) return "The server does not answer: try again";
  const known = STATUS_SENTENCES[status];
  if (known) return known;
  return status >= 500
    ? `The server answered ${status}: try again`
    : `The server answered ${status}`;
}

export function loadProblem(err: unknown): LoadProblem {
  const status = statusOf(err);
  const detail = err instanceof Error ? err.message : String(err ?? "");
  return {
    sentence: sentenceFor(status),
    detail,
    status,
    unreachable: status === undefined || status >= 500,
  };
}

/**
 * The row of a list that could not be loaded. `view` is the context prefix
 * (`job`, `endpoint`, …), `what` the list in the researcher's words
 * (`jobs`), `source` the source that failed when several are polled.
 */
export function errorRow(view: string, what: string, err: unknown, source?: string): RowSpec {
  const problem = loadProblem(err);
  const where = source ?? "the R4 server";
  const label = problem.unreachable ? `Cannot reach ${where}` : `Could not load ${what}`;
  const tooltip = [
    `${label}. ${problem.sentence}.`,
    "Click to retry.",
    problem.detail ? `Details: ${problem.detail}` : "",
  ].filter(Boolean).join("\n");
  return {
    label,
    description: problem.sentence,
    tooltip,
    accessibleLabel: `${label}. ${problem.sentence}. Press Enter to retry.`,
    contextValue: `${view}-error`,
    icon: "warning",
    command: { command: RETRY_COMMAND, title: "Retry" },
  };
}

/** A list that loaded and has nothing in it: says so, and the next step if there is one. */
export function emptyRow(view: string, label: string, next = ""): RowSpec {
  return {
    label,
    description: next,
    tooltip: next ? `${label}. ${next}.` : label,
    accessibleLabel: next ? `${label}. ${next}.` : label,
    contextValue: `${view}-empty`,
  };
}

// ── Jobs ───────────────────────────────────────────────────────

export interface JobLike {
  id?: string;
  type?: string;
  status?: string;
  created_at?: string;
  error?: string;
}

const AGE_STEPS: [number, string][] = [
  [60, "min"],
  [24, "h"],
  [Number.POSITIVE_INFINITY, "d"],
];

/** `2026-12-30T01:00:00Z` → `3 h ago`; a time that cannot be read is shown as it came. */
export function relativeTime(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  let amount = Math.floor((now - then) / 60_000);
  if (amount < 1) return "just now";
  for (const [size, unit] of AGE_STEPS) {
    if (amount < size) return `${amount} ${unit} ago`;
    amount = Math.floor(amount / size);
  }
  return iso;
}

/** The name a job goes by: its type, else its id. */
export function jobName(job: JobLike): string {
  return job.type || job.id || "job";
}

function commonPrefix(texts: string[]): string {
  let prefix = texts[0] ?? "";
  for (const text of texts) {
    while (!text.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

/**
 * The part of each id that tells jobs of one name apart: what follows the
 * ids' common start, up to the next `-` or `_` when that is still unique
 * (`fx-job-0001-running`, `fx-job-0003-queued` → `0001`, `0003`).
 */
export function idMarks(ids: string[]): string[] {
  // The common start, back to the end of its last whole part.
  const start = commonPrefix(ids).search(/[^-_]*$/);
  const rests = ids.map((id) => id.slice(start));
  const heads = rests.map((rest) => rest.split(/[-_]/)[0]);
  return new Set(heads).size === ids.length && heads.every(Boolean) ? heads : rests;
}

/** For each job that shares its name with another: the mark that tells it apart. */
function marksByJob(jobs: JobLike[]): Map<JobLike, string> {
  const byName = new Map<string, JobLike[]>();
  for (const job of jobs) byName.set(jobName(job), [...(byName.get(jobName(job)) ?? []), job]);
  const marks = new Map<JobLike, string>();
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const found = idMarks(group.map((job) => job.id ?? ""));
    group.forEach((job, index) => marks.set(job, found[index]));
  }
  return marks;
}

/** The label of one job: its name; jobs that share a name also show what tells their ids apart. */
function jobLabel(job: JobLike, marks: Map<JobLike, string>): string {
  const mark = marks.get(job);
  return mark ? `${jobName(job)} #${mark}` : jobName(job);
}

function jobRow(job: JobLike, marks: Map<JobLike, string>, now: number): RowSpec {
  const status = (job.status ?? "").toLowerCase();
  const label = jobLabel(job, marks);
  const age = relativeTime(job.created_at, now);
  const id = job.id ?? "";
  const lines = [
    `Job ${id}`,
    `Status: ${status || "unknown"}`,
    job.created_at ? `Started: ${job.created_at}` : "",
    job.error ? `Error: ${job.error}` : "",
    "Click for details.",
  ];
  const spoken = [jobName(job), status || "status unknown", age, `job ${id}`, job.error ? `error: ${job.error}` : ""];
  return {
    label,
    description: [status, age].filter(Boolean).join(" · "),
    tooltip: lines.filter(Boolean).join("\n"),
    accessibleLabel: spoken.filter(Boolean).join(", "),
    contextValue: `job-${status}`,
  };
}

/** One row per job (the first 50), each told apart by name. */
export function jobRows(jobs: JobLike[], now: number): RowSpec[] {
  const shown = jobs.slice(0, 50);
  const marks = marksByJob(shown);
  return shown.map((job) => jobRow(job, marks, now));
}

// ── MCP ────────────────────────────────────────────────────────

const MCP_STATUS_ICONS: Record<string, string> = { healthy: "pass", ready: "pass", unhealthy: "error" };

function toolCount(n: number): string {
  return n === 1 ? "1 tool" : `${n} tools`;
}

/** An MCP server: the status as an icon and a word, never as `$(icon)` text. */
export function mcpServerRow(server: { name?: string; status?: string }, tools: number): RowSpec {
  const status = server.status || "unknown";
  const name = server.name ?? "";
  const description = `${status} · ${toolCount(tools)}`;
  return {
    label: name,
    description,
    tooltip: `MCP server ${name}\nStatus: ${status}\n${toolCount(tools)}`,
    accessibleLabel: `${name}, MCP server, ${status}, ${toolCount(tools)}`,
    contextValue: "mcp-server",
    icon: MCP_STATUS_ICONS[status.toLowerCase()] ?? "question",
  };
}

const MCP_APPS_WORDS: Record<string, string> = {
  active: "Connected",
  connecting: "Connecting…",
  disconnected: "Not connected. Click to connect",
};

/** The hover of the `MCP Apps` row: what it is, its state, what a click does. */
export function mcpAppsTooltip(state: string, url?: string): string {
  const lines = [
    "MCP Apps: the live connection that lets tools of the R4 server show their own panels.",
    `${MCP_APPS_WORDS[state] ?? state}.`,
    url ?? "",
  ];
  return lines.filter(Boolean).join("\n");
}

// ── Models ─────────────────────────────────────────────────────

const MODEL_TYPE_WORDS: Record<string, string> = {
  llm: "language model",
  vlm: "vision model (reads images)",
  embedding: "embedding model",
  reranker: "reranking model",
};

const SCOPE_WORDS: Record<string, string> = {
  system: "available to everyone on this server",
  project: "available to your project",
  user: "registered by you",
};

export interface ModelLike {
  name?: string;
  scope?: string;
  model_type?: string;
  max_model_len?: number;
}

/** `word: what it means`, or nothing when the row does not show the word. */
function explained(word: string | undefined, meanings: Record<string, string>, fallback: string): string {
  return word ? `${word}: ${meanings[word.toLowerCase()] ?? fallback}` : "";
}

/** The short words of a model row (`llm`, `ctx 128K`), spelled out for the hover. */
export function modelTooltip(model: ModelLike, ctx: string, source?: string): string {
  const lines = [
    model.name ?? "",
    explained(model.model_type, MODEL_TYPE_WORDS, "model type"),
    ctx ? `ctx ${ctx}: context window of ${ctx} tokens` : "",
    explained(model.scope, SCOPE_WORDS, "scope"),
    source ? `via ${source}: the source that serves it` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

/** Name first, then the description: what a screen reader should say for a plain row. */
export function spokenRow(name: string, ...rest: (string | undefined)[]): string {
  return [name, ...rest].filter(Boolean).join(", ");
}
