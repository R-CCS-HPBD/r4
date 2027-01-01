/**
 * `/status`: the full health of the console as one document (plan section
 * 2.2: healthy connection chips are not in the footer; full health is
 * `/status`). Pure.
 *
 * Blocks (plan 2026-12-04, gaps CN5, CN6, O3; G9 circles):
 * - Connection: the local agent, the gateway's readiness and its words, the
 *   UMRS and HPC rows (from the readiness `checks`/`components` when the
 *   server names them), and one platform check.
 * - Identity: who the console is signed in as, the credential KIND, the
 *   profile and the active source (`/connect`, `/source` change them).
 * - Session: project, model, mode, where it runs (`runs on`), web access, sandbox.
 * - Operations: endpoints ready (`list_stoppable_endpoints`, when the page
 *   read it), durable jobs by state, team-ups, loops and workflow runs
 *   (the Tasks the runtime polls into the session).
 * - Exceptions.
 *
 * 2026-12-24 (next-shell parity wave): with `more` (the page's own reads,
 * `./status-more.ts`) the document also has what the classic status bar and
 * `/health` showed: the remote runtime, its lease, its sources and web
 * policy and the web search under Session; a Sources block; models, skills
 * and this machine under Operations; a "Quota and usage" block; circles and
 * the authorization check under Identity. What is off is shown first: the
 * Exceptions block opens the document when it has a line, and closes it
 * (`none`) when it has none. A document has no selected row, so its verbs
 * are the page's (`STATUS_VERBS`, `.`).
 *
 * Security: the `get_status` reply carries the session snapshot, whose
 * `config` holds the gateway address and a credential field. This page
 * reads an allowlist only: the readiness words below, two session settings
 * (web access, sandbox) and four display-only identity fields of `config`
 * (`username`, `credential`, `profile`, `source_name`). The credential is
 * shown only as one of its kind words (`jwt`, `api-key`, `none`); any other
 * value is "unknown", so a token is never drawn. The gateway address is
 * never read. Every text is drawn through the core's `safeText`, so a
 * server cannot write a control sequence to the terminal.
 */

import { SEP, pad, safeText, span } from "../../../../r4-console-core/src/render/index";
import { type SessionView, type Task, tableList } from "../../../../r4-console-core/src/view/index";
import { NOT_REPORTED, heading, row, stateRow } from "./doc-kit";
import { endpointState } from "./endpoint";
import { type StatusMore, attentionLines, attentionRow, identityMoreRows, operationMoreRows, quotaUsageRows, runtimeRows, searchRow, sourceRows } from "./status-more";
import type { DocLine } from "./types";

export interface StatusInput {
  /** The `get_status` reply; undefined while it is asked for or when it failed. */
  reply: unknown;
  /** Why the reply is missing ("" while loading). */
  error: string;
  /** The runtime's bridge state (`up`, `starting`, `down`, `offline`). */
  bridge: string;
  /** The footer's exceptions (`umrs down`, `signed out`, …). */
  exceptions: readonly string[];
  view: SessionView;
  /** The list reads answered whole, by bridge method; absent: none was. */
  listed?: ReadonlySet<string>;
  /** The `list_stoppable_endpoints` reply, when the page read it. */
  endpoints?: unknown;
  /** The page's other reads (`./status-more.ts`); absent: their rows and
   * blocks are not drawn (a caller that reads `get_status` alone). */
  more?: StatusMore;
}

/** What `.` offers on the page: where each block is changed. */
export const STATUS_VERBS: readonly string[] = ["sources", "connect", "governance", "web", "compute", "models", "settings", "authz"];

/** Readiness keys shown, in order, when they hold a string, a number or a boolean. */
export const READINESS_KEYS: readonly string[] = ["mode", "status", "version", "message", "error"];
/** Readiness maps of `name → state` shown one row each. */
export const READINESS_MAPS: readonly string[] = ["checks", "components"];
/** The identity fields of the snapshot's `config` this page reads, and no other. */
export const IDENTITY_KEYS: readonly string[] = ["username", "credential", "profile", "source_name"];
/** The credential kinds the bridge reports (`bridge_server._session_identity_hint`). */
export const CREDENTIAL_KINDS: ReadonlySet<string> = new Set(["jwt", "api-key", "none"]);
/** The readiness check that is a service, by the name the server gives it. */
const SERVICE_CHECKS: ReadonlyArray<readonly [string, RegExp]> = [
  ["umrs", /umrs/iu],
  ["hpc", /hpc|slurm/iu],
];
const MAP_ROWS_MAX = 24;

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalar(value: unknown): string {
  if (typeof value === "string") return safeText(value).trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function readinessOf(reply: unknown): Rec | null {
  return isRec(reply) && isRec(reply.readiness) ? reply.readiness : null;
}

function readyRow(readiness: Rec | null, error: string): DocLine {
  if (readiness === null) return row("gateway", error === "" ? "asking…" : `not known: ${error}`, error === "" ? "dim" : "failed");
  const ready = readiness.ready === true;
  return row("gateway", ready ? "ready" : "not ready", ready ? "done" : "failed");
}

function mapState(value: unknown): string {
  if (isRec(value)) return scalar(value.status) || scalar(value.state) || scalar(value.ok);
  return scalar(value);
}

/** Every `name → state` of the readiness maps, in order. */
function mapEntries(readiness: Rec): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const key of READINESS_MAPS) {
    const map = readiness[key];
    if (!isRec(map)) continue;
    for (const [name, value] of Object.entries(map).slice(0, MAP_ROWS_MAX)) entries.push([name, mapState(value)]);
  }
  return entries;
}

/** The label of a readiness word. The gateway's `mode` is how the
 * console is connected, not the session's mode: the page had two rows
 * named `mode` (UX review 2026-12-30, persona-16). */
const READINESS_LABELS: Readonly<Record<string, string>> = { mode: "connection" };

function readinessRows(readiness: Rec | null): DocLine[] {
  if (readiness === null) return [];
  const words = READINESS_KEYS.map((key) => [READINESS_LABELS[key] ?? key, scalar(readiness[key])] as const).filter(([, value]) => value !== "");
  return [...words.map(([key, value]) => row(key, value)), ...mapEntries(readiness).map(([name, value]) => stateRow(name, value))];
}

/** The UMRS and HPC rows: a check the server named after the service is
 * already a row of the maps; a service it did not name says "not reported"
 * (a gateway that reports no checks), so the row is never missing. */
function serviceRows(readiness: Rec | null): DocLine[] {
  const names = readiness === null ? [] : mapEntries(readiness).map(([name]) => name);
  const missing = SERVICE_CHECKS.filter(([, pattern]) => !names.some((name) => pattern.test(name)));
  return missing.map(([label]) => stateRow(label, NOT_REPORTED));
}

/** One word for the whole platform, as the classic `/health` gave it. */
function platformRow(input: StatusInput, readiness: Rec | null): DocLine {
  if (readiness === null) return row("platform check", input.error === "" ? "asking…" : "not known", "dim");
  const bad = input.bridge !== "up" || readiness.ready !== true || input.exceptions.length > 0;
  return bad ? row("platform check", "degraded", "failed") : row("platform check", "good", "done");
}

function configOf(reply: unknown): Rec {
  if (!isRec(reply) || !isRec(reply.state) || !isRec(reply.state.config)) return {};
  return reply.state.config;
}

const CREDENTIAL_WORDS: Readonly<Record<string, string>> = { jwt: "a login token", "api-key": "an API key", none: "none (signed out)" };

/** The credential as its kind in words, never its value. */
function credentialWord(value: unknown): string {
  const kind = scalar(value).toLowerCase();
  return CREDENTIAL_KINDS.has(kind) ? (CREDENTIAL_WORDS[kind] ?? "") : "";
}

function identityRows(input: StatusInput): DocLine[] {
  const config = configOf(input.reply);
  const user = scalar(config.username);
  const credential = credentialWord(config.credential);
  return [
    heading("Identity"),
    row("user", user === "" ? "not signed in" : user, user === "" ? "dim" : undefined),
    row("signed in with", credential, credential.startsWith("none") ? "failed" : undefined),
    row("profile", scalar(config.profile)),
    row("source", scalar(config.source_name)),
    ...(input.more === undefined ? [] : identityMoreRows(input.more)),
  ];
}

function sessionSetting(reply: unknown, key: "web_access" | "sandbox"): string {
  if (!isRec(reply) || !isRec(reply.state) || !isRec(reply.state.session)) return "";
  const value = reply.state.session[key];
  return isRec(value) ? scalar(value.mode) : "";
}

function sessionRows(input: StatusInput): DocLine[] {
  const session = input.view.session;
  return [
    heading("Session"),
    row("project", session.project),
    row("model", session.model),
    row("session mode", session.mode),
    row("runs on", session.venue),
    row("web access", sessionSetting(input.reply, "web_access")),
    ...(input.more === undefined ? [] : [searchRow(input.more)]),
    row("sandbox", sessionSetting(input.reply, "sandbox")),
    ...(input.more === undefined ? [] : runtimeRows(input.reply, input.more.now)),
  ];
}

/** `ready of N`, from the `list_stoppable_endpoints` reply; how to see them otherwise. */
function endpointsWord(reply: unknown): string {
  const list = isRec(reply) && Array.isArray(reply.endpoints) ? reply.endpoints : undefined;
  if (list === undefined) return "not read here: /compute lists them";
  // 2026-12-24: the words the endpoint rows read as ready (`endpoint.ts`), not `ready` alone.
  const ready = list.filter((one) => isRec(one) && endpointState(scalar(one.status)) === "done").length;
  return `${ready} of ${list.length}`;
}

function tasksOf(view: SessionView, kind: string): Task[] {
  return view.tasks ? tableList(view.tasks).filter((task) => task.kind === kind) : [];
}

/** The lists that hold each kind of work: a plan run is a team-up too. */
const LISTS = {
  job: ["jobs.durable.list"],
  workflow: ["workflow.executions.list"],
  teamup: ["teamup.list", "team.runs"],
  loop: ["loops.list"],
} as const;

/** `2 running · 1 failed`, or `none`. 2026-12-25: until the server's list
 * was read whole it is `not known yet`, or what is known and that there
 * may be more; it said `none` of a list nobody had asked for. */
function workRow(input: StatusInput, label: string, kind: keyof typeof LISTS): DocLine {
  const read = LISTS[kind].every((method) => input.listed?.has(method));
  const tasks = tasksOf(input.view, kind);
  if (tasks.length === 0) return row(label, read ? "none" : "not known yet", read ? undefined : "dim");
  return row(label, `${byState(tasks)}${read ? "" : `${SEP}there may be more`}`);
}

function byState(tasks: readonly Task[]): string {
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(task.state, (counts.get(task.state) ?? 0) + 1);
  return [...counts].map(([state, count]) => `${count} ${state}`).join(SEP);
}

function operationRows(input: StatusInput): DocLine[] {
  return [
    heading("Operations"),
    row("endpoints ready", endpointsWord(input.endpoints)),
    workRow(input, "jobs", "job"),
    workRow(input, "workflow runs", "workflow"),
    workRow(input, "team-ups", "teamup"),
    workRow(input, "loops", "loop"),
    ...(input.more === undefined ? [] : operationMoreRows(input.reply, input.more)),
  ];
}

/** Everything that is off: the footer's exceptions, then what the page's
 * own reads found (`attentionLines`). */
export function statusExceptions(input: StatusInput): string[] {
  return [...input.exceptions, ...(input.more === undefined ? [] : attentionLines(input.reply, input.more))];
}

function exceptionRows(exceptions: readonly string[]): DocLine[] {
  if (exceptions.length === 0) return [heading("Exceptions"), [pad(3), span("none", "dim")]];
  // The row has its own failure mark: a word that carries one (`✗ agent
  // stopped`) was drawn `✗ ✗ …`.
  return [heading("Exceptions"), ...exceptions.map((text) => attentionRow(text.replace(/^✗\s+/u, "")))];
}

/** The blocks only the page's own reads fill; [] without them. */
function moreBlocks(input: StatusInput): DocLine[][] {
  if (input.more === undefined) return [];
  return [sourceRows(input.more, scalar(configOf(input.reply).source_name)), quotaUsageRows(input.reply, input.more)];
}

/** The local agent process (the runtime's bridge state) in the footer's
 * words (`state/status-words.ts`): `agent stopped`, `offline`. */
const AGENT_WORDS: Readonly<Record<string, string>> = { up: "running", starting: "starting", down: "stopped: Enter on an empty line starts it again", offline: "none: the console is offline" };

function agentWord(bridge: string): string {
  return AGENT_WORDS[bridge] ?? bridge;
}

function connectionRows(input: StatusInput, readiness: Rec | null): DocLine[] {
  const bridgeUp = input.bridge === "up";
  return [
    heading("Connection"),
    row("local agent", agentWord(input.bridge), bridgeUp ? "done" : "failed"),
    readyRow(readiness, input.error),
    ...readinessRows(readiness),
    ...serviceRows(readiness),
    platformRow(input, readiness),
  ];
}

/** The `/status` document: what is off first, then the blocks, one blank
 * line between two. */
export function statusLines(input: StatusInput): DocLine[] {
  const readiness = readinessOf(input.reply);
  const off = statusExceptions(input);
  const [sources = [], quota = []] = moreBlocks(input);
  const blocks = [
    off.length > 0 ? exceptionRows(off) : [],
    connectionRows(input, readiness),
    identityRows(input),
    sessionRows(input),
    sources,
    operationRows(input),
    quota,
    off.length > 0 ? [] : exceptionRows(off),
  ].filter((block) => block.length > 0);
  return blocks.flatMap((block, index) => (index === 0 ? block : [[], ...block]));
}

/** One line for a toast or a plain dump: `local agent running · gateway ready`. */
export function statusSummary(input: StatusInput): string {
  const readiness = readinessOf(input.reply);
  const gateway = readiness === null ? "gateway not known" : readiness.ready === true ? "gateway ready" : "gateway not ready";
  return [`local agent ${agentWord(input.bridge).split(":")[0]}`, gateway, ...input.exceptions.map((text) => safeText(text))].join(SEP);
}
