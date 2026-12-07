/**
 * `/status`: the full health of the console as one document (plan section
 * 2.2: healthy connection chips are not in the footer; full health is
 * `/status`). Pure.
 *
 * Blocks (plan 2026-12-04, gaps CN5, CN6, O3; G9 circles):
 * - Connection: the bridge, the gateway's readiness and its words, the
 *   UMRS and HPC rows (from the readiness `checks`/`components` when the
 *   server names them), and one platform check.
 * - Identity: who the console is signed in as, the credential KIND, the
 *   profile and the active source (`/connect`, `/source` change them).
 * - Session: project, model, mode, venue, web access, sandbox.
 * - Operations: endpoints ready (`list_stoppable_endpoints`, when the page
 *   read it), durable jobs by state, team-ups, loops and workflow runs
 *   (the Tasks the runtime polls into the session).
 * - Exceptions.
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

import { type Span, SEP, pad, safeText, span } from "../../../../r4-console-core/src/render/index";
import { failedMark } from "../settings/active";
import { type SessionView, type Task, tableList } from "../../../../r4-console-core/src/view/index";
import { displayWidth } from "../sessions/render-kit";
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
  /** The `list_stoppable_endpoints` reply, when the page read it. */
  endpoints?: unknown;
}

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
const LABEL_WIDTH = 16;
const MAP_ROWS_MAX = 24;
const NOT_REPORTED = "not reported";
const GOOD_STATES: ReadonlySet<string> = new Set(["ok", "ready", "up", "healthy", "true", "connected"]);

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalar(value: unknown): string {
  if (typeof value === "string") return safeText(value).trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function heading(text: string): DocLine {
  return [span(` ${text}`, "bold")];
}

function row(label: string, value: string, style?: Span["style"]): DocLine {
  const name = safeText(label);
  return [pad(3), span(name), pad(Math.max(1, LABEL_WIDTH - displayWidth(name))), span(value === "" ? "unknown" : safeText(value), style)];
}

/** A state word in the colour of what it says (gap G9: the classic circles). */
function stateRow(label: string, value: string): DocLine {
  if (value === "" || value === NOT_REPORTED) return row(label, value, "dim");
  return row(label, value, GOOD_STATES.has(value.toLowerCase()) ? "done" : "failed");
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

function readinessRows(readiness: Rec | null): DocLine[] {
  if (readiness === null) return [];
  const words = READINESS_KEYS.map((key) => [key, scalar(readiness[key])] as const).filter(([, value]) => value !== "");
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

/** The credential as its kind word, never its value. */
function credentialWord(value: unknown): string {
  const kind = scalar(value).toLowerCase();
  if (!CREDENTIAL_KINDS.has(kind)) return "";
  return kind === "none" ? "none (signed out)" : kind;
}

function identityRows(reply: unknown): DocLine[] {
  const config = configOf(reply);
  const user = scalar(config.username);
  const credential = credentialWord(config.credential);
  return [
    heading("Identity"),
    row("user", user === "" ? "not signed in" : user, user === "" ? "dim" : undefined),
    row("signed in with", credential, credential.startsWith("none") ? "failed" : undefined),
    row("profile", scalar(config.profile)),
    row("source", scalar(config.source_name)),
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
    row("mode", session.mode),
    row("venue", session.venue),
    row("web access", sessionSetting(input.reply, "web_access")),
    row("sandbox", sessionSetting(input.reply, "sandbox")),
  ];
}

/** `ready of N`, from the `list_stoppable_endpoints` reply; how to see them otherwise. */
function endpointsWord(reply: unknown): string {
  const list = isRec(reply) && Array.isArray(reply.endpoints) ? reply.endpoints : undefined;
  if (list === undefined) return "not read here: /compute lists them";
  const ready = list.filter((one) => isRec(one) && scalar(one.status).toLowerCase() === "ready").length;
  return `${ready} of ${list.length}`;
}

function tasksOf(view: SessionView, kind: string): Task[] {
  return view.tasks ? tableList(view.tasks).filter((task) => task.kind === kind) : [];
}

/** `2 running · 1 failed`, or `none`. */
function byState(tasks: readonly Task[]): string {
  if (tasks.length === 0) return "none";
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(task.state, (counts.get(task.state) ?? 0) + 1);
  return [...counts].map(([state, count]) => `${count} ${state}`).join(SEP);
}

function operationRows(input: StatusInput): DocLine[] {
  return [
    heading("Operations"),
    row("endpoints ready", endpointsWord(input.endpoints)),
    row("jobs", byState(tasksOf(input.view, "job"))),
    row("workflow runs", byState(tasksOf(input.view, "workflow"))),
    row("team-ups", byState(tasksOf(input.view, "teamup"))),
    row("loops", byState(tasksOf(input.view, "loop"))),
  ];
}

function exceptionRows(exceptions: readonly string[]): DocLine[] {
  if (exceptions.length === 0) return [heading("Exceptions"), [pad(3), span("none", "dim")]];
  return [heading("Exceptions"), ...exceptions.map((text): DocLine => [pad(3), span(`${failedMark()} ${safeText(text)}`, "failed")])];
}

function connectionRows(input: StatusInput, readiness: Rec | null): DocLine[] {
  const bridgeUp = input.bridge === "up";
  return [
    heading("Connection"),
    row("bridge", input.bridge, bridgeUp ? "done" : "failed"),
    readyRow(readiness, input.error),
    ...readinessRows(readiness),
    ...serviceRows(readiness),
    platformRow(input, readiness),
  ];
}

/** The `/status` document. */
export function statusLines(input: StatusInput): DocLine[] {
  const readiness = readinessOf(input.reply);
  return [
    ...connectionRows(input, readiness),
    [],
    ...identityRows(input.reply),
    [],
    ...sessionRows(input),
    [],
    ...operationRows(input),
    [],
    ...exceptionRows(input.exceptions),
  ];
}

/** One line for a toast or a plain dump: `bridge up · gateway ready`. */
export function statusSummary(input: StatusInput): string {
  const readiness = readinessOf(input.reply);
  const gateway = readiness === null ? "gateway not known" : readiness.ready === true ? "gateway ready" : "gateway not ready";
  return [`bridge ${input.bridge}`, gateway, ...input.exceptions.map((text) => safeText(text))].join(SEP);
}
