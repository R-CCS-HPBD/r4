/**
 * The rows of `/status` that the classic status bar and `/health` showed
 * and the first status page did not (next-shell parity wave, 2026-12-24).
 * Pure; never throws. `status.ts` places them in its blocks.
 *
 * | Audit row | Rows | Read from |
 * |---|---|---|
 * | IC-09 | Session: remote runtime, lease, sources, web policy | `get_status.state.session.venue_runtime` |
 * | IC-10 | Session: web search `up` / `down` / `none` | `search_server.status` |
 * | IC-11, slash A18 | Sources: one row per source (kind, active, health) | `source.list_remote`, `list_models` |
 * | IC-12 | Quota and usage: CPU, disk, session tokens, nearest endpoint expiry | `quota.units`, `get_status.state.usage` |
 * | IC-17 | Operations: models, skills | `list_models`, `get_status.state.skills` |
 * | G31 | Operations: this machine (`CPU 31% · RAM 64% · host`) | `get_resources` |
 * | G28, IC-31, slash A19 | Identity: circles, authorization | `circles.list`, the check of `lib/authz-audit.ts` |
 *
 * Each read is the page's own and may fail alone: a row whose read has not
 * answered says `asking…`, one whose read failed says `not known: <why>`
 * (dim: the page is not broken because one service is away).
 *
 * `attentionLines` is what is off among these rows, for the Exceptions
 * block: a lease under five minutes, a paused or failed runtime, sources
 * that failed their probe, a quota from 95 %, authorization flags.
 *
 * Security: the source rows show a source's name and kind, never its
 * address or whether a key is stored; nothing here reads `config`.
 */

import { type Span, SEP, formatBytes, formatTokens, plural, safeText } from "../../../../r4-console-core/src/render/index";
import type { AuthzFlag } from "../../lib/authz-audit";
import { probeProblems, problemText } from "../../lib/models-merge";
import { colorFor } from "../../lib/resource-monitor";
import { searchBackend } from "../../lib/web-status";
import { failedMark } from "../settings/active";
import { heading, row } from "./doc-kit";
import { spanText } from "./endpoint";
import { AUTHZ_LABEL } from "./row-actions";
import { machineHost, machineSummary } from "./machine";
import type { DocLine } from "./types";

/** The result of the authorization check (`probeAuthz`). */
export interface AuthzResult {
  flags: readonly AuthzFlag[];
  probed: number;
}

/** The page's own reads beside `get_status`; a key absent: not answered yet. */
export interface StatusMore {
  /** Epoch ms: what a lease is counted from. */
  now: number;
  sources?: unknown;
  models?: unknown;
  quota?: unknown;
  search?: unknown;
  circles?: unknown;
  resources?: unknown;
  /** The last check's result; null while it runs; absent: never run. */
  authz?: AuthzResult | null;
  /** Why a read failed, by its key here (`sources`, `quota`, …). */
  errors?: Readonly<Record<string, string>>;
}

type Rec = Record<string, unknown>;
type Style = Span["style"];

/** A lease with less than this left is an exception (the classic chip's rule). */
export const LEASE_WARN_SEC = 300;
const BAD_RUNTIME: ReadonlySet<string> = new Set(["paused", "failed"]);
const ASKING = "asking…";

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? safeText(value).trim() : "";
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function list(value: unknown, key: string): Rec[] {
  const rows = isRec(value) ? value[key] : undefined;
  return Array.isArray(rows) ? rows.filter(isRec) : [];
}

function join(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(SEP);
}

/** What a row says while its read has no answer: asking, or why not. */
function pending(more: StatusMore, key: string): DocLine | null {
  if ((more as unknown as Rec)[key] !== undefined) return null;
  const why = more.errors?.[key] ?? "";
  return row(LABELS[key] ?? key, why === "" ? ASKING : `not known: ${why}`, "dim");
}

const LABELS: Readonly<Record<string, string>> = {
  sources: "sources",
  quota: "quota",
  search: "web search",
  circles: "circles",
  resources: "this machine",
  models: "models",
};

function sessionOf(reply: unknown): Rec {
  return isRec(reply) && isRec(reply.state) && isRec(reply.state.session) ? reply.state.session : {};
}

function stateOf(reply: unknown): Rec {
  return isRec(reply) && isRec(reply.state) ? reply.state : {};
}

// ── Session: the remote runtime (IC-09) and the web search (IC-10) ────────

interface Runtime {
  state: string;
  phase: string;
  reason: string;
  /** Seconds of lease left; null when the runtime names no lease. */
  leaseSec: number | null;
  sources: string[];
  defaultSource: string;
  webPolicy: string;
}

function leaseSec(expires: unknown, now: number): number | null {
  const at = typeof expires === "string" ? Date.parse(expires) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((at - now) / 1000)) : null;
}

/** The remote runtime of the session, or null for a local one. */
export function runtimeOf(reply: unknown, now: number): Runtime | null {
  const raw = sessionOf(reply).venue_runtime;
  if (!isRec(raw) || str(raw.state) === "") return null;
  return {
    state: str(raw.state),
    phase: str(raw.phase),
    reason: str(raw.reason),
    leaseSec: leaseSec(raw.lease_expires_at, now),
    sources: Array.isArray(raw.source_names) ? raw.source_names.map(str).filter((one) => one !== "") : [],
    defaultSource: str(raw.default_source),
    webPolicy: str(raw.web_policy),
  };
}

function runtimeStyle(runtime: Runtime): Style {
  if (BAD_RUNTIME.has(runtime.state) || runtime.phase === "error") return "failed";
  return runtime.state === "running" ? "done" : "dim";
}

function leaseRow(runtime: Runtime): DocLine[] {
  if (runtime.leaseSec === null) return [];
  const low = runtime.leaseSec < LEASE_WARN_SEC;
  return [row("lease", `${spanText(runtime.leaseSec * 1000)} left`, low ? "failed" : undefined)];
}

function runtimeSources(runtime: Runtime): string {
  const names = runtime.sources.join(", ");
  if (names === "") return "none";
  return runtime.defaultSource === "" ? names : `${names} (default ${runtime.defaultSource})`;
}

/** The Session rows of a remote session; [] for a local one. */
export function runtimeRows(reply: unknown, now: number): DocLine[] {
  const runtime = runtimeOf(reply, now);
  if (runtime === null) return [];
  const words = join([runtime.phase === "" ? runtime.state : `${runtime.state} (${runtime.phase})`, runtime.reason]);
  return [row("remote runtime", words, runtimeStyle(runtime)), ...leaseRow(runtime), row("its sources", runtimeSources(runtime)), row("its web policy", runtime.webPolicy === "" ? "not reported" : runtime.webPolicy)];
}

const SEARCH_WORDS: Readonly<Record<string, readonly [string, Style]>> = {
  up: ["up", "done"],
  down: ["down (/search-server up starts it)", "failed"],
  none: ["none set up (/search-server up starts one)", "dim"],
  starting: ["starting", "dim"],
  unknown: ["not reported", "dim"],
};

/** `up`, `down (/search-server up starts it)`, …: the backend `web_search`
 * would use, in words, with the style of its row (IC-10). */
export function searchWords(reply: unknown): readonly [string, Style] {
  return SEARCH_WORDS[searchBackend(isRec(reply) ? reply : null)] ?? (SEARCH_WORDS.unknown as readonly [string, Style]);
}

/** `web search  up`: the backend `web_search` would use (IC-10). */
export function searchRow(more: StatusMore): DocLine {
  const wait = pending(more, "search");
  if (wait !== null) return wait;
  const [words, style] = searchWords(more.search);
  return row("web search", words, style);
}

// ── Sources (IC-11) ────────────────────────────────────────────────────────

/** What `list_models` says of a source: its models, or why it has none. */
function sourceHealth(name: string, models: unknown): { words: string; bad: boolean } {
  const problem = probeProblems(models).find((one) => one.source === name);
  if (problem !== undefined) return { words: `probe failed: ${safeText(problem.error)}`, bad: true };
  const count = list(models, "models").filter((one) => str(one.source) === name || str(one.name).endsWith(`@${name}`)).length;
  return { words: count === 0 ? "" : plural(count, "model", "models"), bad: false };
}

function sourceRow(source: Rec, active: string, models: unknown): DocLine {
  const name = str(source.name);
  const health = sourceHealth(name, models);
  const words = join([str(source.kind), name === active ? "active" : "", health.words, str(source.remote)]);
  return row(name, words === "" ? "listed" : words, health.bad ? "failed" : name === active ? undefined : "dim");
}

/** The Sources block: one row per source the console knows (`/source`
 * lists and changes them). `active` is the source in use. */
export function sourceRows(more: StatusMore, active: string): DocLine[] {
  const wait = pending(more, "sources");
  if (wait !== null) return [heading("Sources"), wait];
  const rows = list(more.sources, "rows").filter((one) => str(one.name) !== "");
  if (rows.length === 0) return [heading("Sources"), row("sources", "none yet (/source add, /connect)", "dim")];
  return [heading(`Sources (${rows.length})`), ...rows.map((one) => sourceRow(one, active, more.models))];
}

/** The sources whose probe failed, for the model count and the exceptions. */
function failedProbes(more: StatusMore): number {
  return probeProblems(more.models).length;
}

// ── Quota and usage (IC-12) ────────────────────────────────────────────────

interface Pole {
  current: number;
  limit: number;
}

function poleOf(value: unknown): Pole | null {
  if (!isRec(value) || !finite(value.current) || !finite(value.limit)) return null;
  return { current: value.current, limit: value.limit };
}

/** How full a pole is, as the machine rows say it: green, yellow, red. */
function poleLevel(pole: Pole): "green" | "yellow" | "red" {
  return pole.limit > 0 ? colorFor((pole.current / pole.limit) * 100) : "green";
}

const LEVEL_STYLE: Readonly<Record<"green" | "yellow" | "red", Style>> = { green: undefined, yellow: "blocked", red: "failed" };

function poleRow(label: string, pole: Pole | null, words: (n: number) => string): DocLine {
  if (pole === null) return row(label, "not reported", "dim");
  const limit = pole.limit > 0 ? ` of ${words(pole.limit)}` : " (no limit)";
  return row(label, `${words(pole.current)}${limit}`, LEVEL_STYLE[poleLevel(pole)]);
}

function quotaRows(more: StatusMore): DocLine[] {
  const wait = pending(more, "quota");
  if (wait !== null) return [wait];
  const quota = isRec(more.quota) ? more.quota : {};
  return [poleRow("cpu processes", poleOf(quota.cpu_process), String), poleRow("disk", poleOf(quota.disk_bytes), formatBytes)];
}

function tokensRow(usage: Rec): DocLine {
  const summary = isRec(usage.summary) ? usage.summary : {};
  if (!finite(summary.total_tokens)) return row("session tokens", "not reported", "dim");
  const calls = finite(summary.llm_calls) ? plural(summary.llm_calls, "call", "calls") : "";
  return row("session tokens", join([formatTokens(summary.total_tokens), calls]));
}

function expiryRow(usage: Rec): DocLine {
  const budget = isRec(usage.budget) ? usage.budget : {};
  const nearest = budget.nearest_expiry_seconds;
  if (!finite(nearest)) return row("endpoint expiry", budget.active_endpoint_count === 0 ? "no endpoint is up" : "none set", "dim");
  const low = finite(budget.warning_threshold_seconds) && nearest <= budget.warning_threshold_seconds;
  return row("endpoint expiry", `nearest in ${spanText(nearest * 1000)}`, low ? "failed" : undefined);
}

/** The Quota and usage block. `/governance` has the ownership and the audit. */
export function quotaUsageRows(reply: unknown, more: StatusMore): DocLine[] {
  const usage = isRec(stateOf(reply).usage) ? (stateOf(reply).usage as Rec) : {};
  return [heading("Quota and usage"), ...quotaRows(more), tokensRow(usage), expiryRow(usage)];
}

// ── Operations: models, skills, this machine (IC-17, G31) ──────────────────

function modelsRow(more: StatusMore): DocLine {
  const wait = pending(more, "models");
  if (wait !== null) return wait;
  const failed = failedProbes(more);
  const count = plural(list(more.models, "models").length, "model", "models");
  return failed === 0 ? row("models", count) : row("models", `${count}${SEP}${failed === 1 ? "1 source failed its probe" : `${failed} sources failed their probe`}`, "failed");
}

function skillsRow(reply: unknown): DocLine {
  const skills = list(stateOf(reply), "skills");
  if (!Array.isArray(stateOf(reply).skills)) return row("skills", "not reported", "dim");
  const active = skills.filter((one) => one.active === true).length;
  return row("skills", `${skills.length}${SEP}${active} active`);
}

function machineRow(more: StatusMore): DocLine {
  const wait = pending(more, "resources");
  if (wait !== null) return wait;
  const summary = machineSummary(more.resources);
  const words = join([summary.words, machineHost(more.resources)]);
  return row("this machine", words === "" ? "not reported" : words, words === "" ? "dim" : LEVEL_STYLE[summary.level]);
}

/** The rows Operations gains. */
export function operationMoreRows(reply: unknown, more: StatusMore): DocLine[] {
  return [modelsRow(more), skillsRow(reply), machineRow(more)];
}

// ── Identity: circles, authorization (G28, IC-31, slash A19) ───────────────

function circlesRow(more: StatusMore): DocLine {
  const wait = pending(more, "circles");
  if (wait !== null) return wait;
  const names = list(more.circles, "circles").map((one) => str(one.name) || str(one.circle_id)).filter((one) => one !== "");
  return names.length === 0 ? row("circles", "none", "dim") : row("circles", `${names.length}: ${names.join(", ")}`);
}

/** What the authorization row says, and how. */
export function authzWords(authz: AuthzResult | null | undefined): readonly [string, Style] {
  if (authz === undefined) return ["not checked (. actions runs the check)", "dim"];
  if (authz === null) return ["checking…", "dim"];
  if (authz.flags.length === 0) return [`no flags (${plural(authz.probed, "call", "calls")} probed)`, "done"];
  return [`${plural(authz.flags.length, "flag", "flags")} (${plural(authz.probed, "call", "calls")} probed)`, "failed"];
}

/** The rows Identity gains. */
export function identityMoreRows(more: StatusMore): DocLine[] {
  const [words, style] = authzWords(more.authz);
  return [circlesRow(more), row(AUTHZ_LABEL, words, style)];
}

// ── what is off ────────────────────────────────────────────────────────────

function runtimeAttention(reply: unknown, now: number): string[] {
  const runtime = runtimeOf(reply, now);
  if (runtime === null) return [];
  const bad = BAD_RUNTIME.has(runtime.state) ? [join([`remote runtime ${runtime.state}`, runtime.reason])] : [];
  const lease = runtime.leaseSec !== null && runtime.leaseSec < LEASE_WARN_SEC ? [`lease ends in ${spanText(runtime.leaseSec * 1000)}`] : [];
  return [...bad, ...lease];
}

function quotaAttention(more: StatusMore): string[] {
  const quota = isRec(more.quota) ? more.quota : {};
  const full = (label: string, value: unknown): string[] => {
    const pole = poleOf(value);
    return pole !== null && poleLevel(pole) === "red" ? [`${label} quota nearly used`] : [];
  };
  return [...full("cpu", quota.cpu_process), ...full("disk", quota.disk_bytes)];
}

function authzAttention(more: StatusMore): string[] {
  return (more.authz?.flags ?? []).map((flag) => `authz ${safeText(flag.rpc)}: ${flag.kind === "rpc_failed" ? "call failed" : "answer without a scope"}${SEP}${safeText(flag.detail)}`);
}

/** What is off among the rows of this module, one line each. */
export function attentionLines(reply: unknown, more: StatusMore): string[] {
  const probes = probeProblems(more.models).map((one) => `source ${safeText(problemText(one))}`);
  return [...runtimeAttention(reply, more.now), ...probes, ...quotaAttention(more), ...authzAttention(more)];
}

/** One exception line as the Exceptions block draws it. */
export function attentionRow(text: string): DocLine {
  return [{ text: "   " }, { text: `${failedMark()} ${safeText(text)}`, style: "failed" }];
}
