/**
 * The console's Work and Infrastructure panes as output cards (ADR-103
 * VP-4c). `/work` (`/workflows`) gathers the pane's sections in one card —
 * the workflow catalog, plan runs, teamup sessions, research loops, jobs and
 * endpoints — each from its own bridge read, so one failing section never
 * hides the others. `/work show <wf>` is the definition card (the console's
 * `workflowCardRows`), `/work run <wf>` runs it or, when values are needed,
 * drafts the console's trigger line into the composer. `/work status|cancel
 * <execution>` reads or changes that execution through the bridge; `/work
 * approve <execution> <step> [--reject]` resolves a manual-approval gate;
 * `/work results <execution>` renders its native or legacy result rows; `/work
 * manifest <execution>` renders the full native result manifest. `/work
 * executions` reads one bounded execution page and its continuation cursor.
 * `/work delete NAME[@VERSION]` asks the host before deleting through the bridge.
 * `/work export NAME[@VERSION]` saves a verified archive through the bridge.
 * `/infra` is the backend snapshot (`get_backend_dashboard`). No vscode import.
 */

import { cardTriggerCommand, workflowCardRows } from "../../../packages/r4-tui-v3/src/lib/workflow-card-rows";
import { wfResultsRows } from "../../../packages/r4-tui-v3/src/lib/mgmt-card-format";
import { mapExecutionSteps } from "../../../packages/r4-tui-v3/src/lib/workflow-exec-detail";
import { buildExecDag } from "../../../packages/r4-tui-v3/src/lib/workflow-exec-graph";
import type { WorkflowDefinitionDetail, WorkflowDefStep } from "../../../packages/r4-tui-v3/src/lib/workflow-def-types";
import { planRowLabel, type TeamRunRow } from "../../../packages/r4-tui-v3/src/lib/plan-live";
import { loopsListText } from "../../../packages/r4-tui-v3/src/lib/ops-text";
import { teamListText } from "../../../packages/r4-tui-v3/src/lib/teamup-text";
import { sparkline } from "../../../packages/r4-tui-v3/src/lib/sparkline";
import { progressSuffix } from "../../../packages/r4-tui-v3/src/lib/workflow-activity";
import {
  defaultVersionOf,
  parseWorkflowRef,
  rowVersions,
  shortDigest,
  versionListLabel,
  workflowRefLabel,
} from "../../../packages/r4-tui-v3/src/lib/workflow-versions";
import { splitSlashWords } from "../../../packages/r4-tui-v3/src/lib/source-add-args";

export type OutputLine = { kind: "info" | "error"; text: string };

export interface WorkDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  output(command: string, lines: OutputLine[]): void;
  /** Puts a line in the composer (a trigger line that needs values). */
  draft(text: string): void;
  /** The editor's destructive-action confirmation; absent means refuse. */
  confirm?(message: string, action: string): Promise<boolean>;
}

type Row = Record<string, unknown>;

const CARD_WIDTH = 100;

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : value == null ? fallback : String(value);
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? (value as Row[]) : [];
}

function objectRow(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function words(args: string): string[] {
  return args.split("\t").join(" ").split(" ").filter(Boolean);
}

const RUN_USAGE = "usage: /work run <workflow> [--param KEY=VALUE] [--params-json JSON_OBJECT]";

function inlineParameter(value: string | undefined): Row | string {
  if (value === undefined || value.startsWith("--")) return RUN_USAGE + " — --param requires a value";
  const separator = value.indexOf("=");
  if (separator <= 0 || !value.slice(0, separator).trim()) return RUN_USAGE + " — --param requires KEY=VALUE";
  return { [value.slice(0, separator).trim()]: value.slice(separator + 1) };
}

function jsonParameters(value: string | undefined): Row | string {
  if (value === undefined || value.startsWith("--")) return RUN_USAGE + " — --params-json requires a value";
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return RUN_USAGE + " — --params-json must be a valid JSON object";
    }
    return parsed as Row;
  } catch {
    return RUN_USAGE + " — --params-json must be a valid JSON object";
  }
}

/** JSON supplies the base object; inline KEY=VALUE values override it. */
function runParameters(args: string[]): Row | string {
  let parameters: Row = {};
  const overrides: Row = {};
  for (let index = 0; index < args.length; index++) {
    const option = args[index]!;
    if (option === "--param") {
      const parsed = inlineParameter(args[++index]);
      if (typeof parsed === "string") return parsed;
      Object.assign(overrides, parsed);
    } else if (option === "--params-json") {
      const parsed = jsonParameters(args[++index]);
      if (typeof parsed === "string") return parsed;
      parameters = parsed;
    } else {
      const kind = option.startsWith("--") ? "unknown run option" : "unexpected run argument";
      return RUN_USAGE + " — " + kind + " " + option;
    }
  }
  return Object.assign(parameters, overrides);
}

function runArguments(args: string): string[] | string {
  const split = splitSlashWords(args);
  return split.unterminated ? RUN_USAGE + " — unterminated quote" : split.words.map((word) => word.value);
}

/** The package read for the exact workflow version named by the execution. */
function graphPackageParams(execution: Row): Record<string, unknown> | undefined {
  const name = execution.workflow_name;
  if (typeof name !== "string" || !name.trim()) return undefined;
  const version = execution.workflow_version;
  return typeof version === "string" && version.trim()
    ? { workflow_name: name, version }
    : { workflow_name: name };
}

function gateApprovalParams(args: string[]): Row | undefined {
  const executionId = args[1] ?? "";
  const stepArgs = args.slice(2);
  const rejected = stepArgs[stepArgs.length - 1] === "--reject";
  const step = rejected ? stepArgs.slice(0, -1) : stepArgs;
  if (!executionId || executionId.startsWith("--") || !step.length || step.some((part) => part.startsWith("--"))) return undefined;
  return { execution_id: executionId, step_name: step.join(" "), approved: !rejected };
}

const LOG_USAGE = "usage: /work logs <execution> [--step NAME] [--tail N]";
const EXECUTIONS_USAGE = "usage: /work executions [--status STATUS] [--limit N] [--cursor CURSOR]";
const EXECUTIONS_LIMIT_ERROR = "--limit must be an integer between 1 and 100";
const EXECUTION_USAGE = "usage: /work status|cancel <execution>";
const APPROVAL_USAGE = "usage: /work approve <execution> <step> [--reject]";
const DELETE_USAGE = "usage: /work delete NAME[@VERSION]";
const EXPORT_USAGE = "usage: /work export NAME[@VERSION] [--dest-dir DIR]";
const EXPORT_TIMEOUT_MS = 600_000;
const VERSIONS_USAGE = "usage: /work versions <name>";
const WORKFLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type VersionEntry = { version: string; row: Row; parent: Row };

const DIGEST_FIELDS = ["source_sha256", "digest", "sha256", "code_digest"];
const CREATED_FIELDS = ["created_at", "created", "registered_at", "registered"];
const RUN_COUNT_FIELDS = ["run_count", "runs", "execution_count", "runCount"];
const LAST_RUN_FIELDS = ["last_run_at", "last_run", "last_execution_at", "lastRunAt"];

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function fieldFrom(sources: Row[], fields: string[]): unknown {
  for (const source of sources) {
    for (const field of fields) if (present(source[field])) return source[field];
  }
  return undefined;
}

function versionField(entry: VersionEntry, fields: string[]): unknown {
  const own = fieldFrom([entry.row, objectRow(entry.row.metadata)], fields);
  if (present(own)) return own;
  if (entry.row === entry.parent || entry.version === str(entry.parent.version)) {
    return fieldFrom([entry.parent, objectRow(entry.parent.metadata)], fields);
  }
  return undefined;
}

function versionEntries(workflow: Row): VersionEntry[] {
  const listed = workflow.versions;
  const values = Array.isArray(listed) ? listed : [];
  const listedVersions = rowVersions({
    version: typeof workflow.version === "string" ? workflow.version : null,
    versions: values.filter((value): value is string => typeof value === "string"),
  });
  const entries = values.map((value) => {
    const row = objectRow(value);
    const version = str(row.version ?? row.workflow_version ?? (typeof value === "string" ? value : ""));
    return { version, row, parent: workflow };
  }).filter((entry) => entry.version);
  if (entries.length) return entries;
  if (listedVersions.length) return listedVersions.map((version) => ({ version, row: workflow, parent: workflow }));
  const current = str(workflow.version);
  return current ? [{ version: current, row: workflow, parent: workflow }] : [];
}

function uniqueVersionEntries(entries: VersionEntry[]): VersionEntry[] {
  return entries.filter((entry, index, all) => all.findIndex((other) => other.version === entry.version) === index);
}

function matchingWorkflows(result: Row, name: string): Row[] {
  return rows(result.workflows).filter((workflow) => str(workflow.workflow_name ?? workflow.name) === name);
}

function workflowVersionEntries(workflows: Row[]): VersionEntry[] {
  return uniqueVersionEntries(workflows.flatMap((workflow) => versionEntries(workflow)));
}

function workflowDefaultVersion(workflows: Row[], entries: VersionEntry[]): string {
  const marked = entries.find((entry) => entry.row.default === true || entry.row.is_default === true);
  if (marked) return marked.version;
  const current = workflows.length === 1 ? str(workflows[0]!.version) : "";
  return current || defaultVersionOf(entries.map((entry) => entry.version)) || "";
}

function orderedVersionEntries(entries: VersionEntry[], defaultVersion: string): VersionEntry[] {
  return [...entries.filter((entry) => entry.version === defaultVersion), ...entries.filter((entry) => entry.version !== defaultVersion)];
}

function versionMetadata(entry: VersionEntry): string[] {
  const digest = shortDigest(str(versionField(entry, DIGEST_FIELDS)));
  const created = str(versionField(entry, CREATED_FIELDS));
  const runCount = versionField(entry, RUN_COUNT_FIELDS);
  const lastRun = str(versionField(entry, LAST_RUN_FIELDS));
  const parts = [];
  if (digest) parts.push(`digest ${digest}`);
  if (created) parts.push(`created ${created}`);
  if (present(runCount)) parts.push(`runs ${str(runCount)}`);
  if (lastRun) parts.push(`last run ${lastRun}`);
  return parts;
}

function versionHistoryLines(name: string, workflows: Row[]): OutputLine[] {
  const entries = workflowVersionEntries(workflows);
  if (!entries.length) return [{ kind: "info", text: `workflow ${name}: this server lists no versions` }];
  const defaultVersion = workflowDefaultVersion(workflows, entries);
  const ordered = orderedVersionEntries(entries, defaultVersion);
  const labels = versionListLabel(ordered.map((entry) => entry.version), defaultVersion);
  const lines: OutputLine[] = [{ kind: "info", text: `${name} versions: ${labels}` }];
  for (const entry of ordered) {
    const metadata = versionMetadata(entry);
    const suffix = metadata.length ? ` · ${metadata.join(" · ")}` : "";
    lines.push({ kind: "info", text: `${workflowRefLabel(name, entry.version)}${suffix}` });
  }
  return lines;
}

function deleteRef(value: string): { name: string; version?: string } | undefined {
  const parsed = parseWorkflowRef(value);
  if (!WORKFLOW_NAME.test(parsed.name)) return undefined;
  if (value.includes("@") && parsed.version === undefined) return undefined;
  return parsed;
}

function deleteResultText(result: Row, ref: string): string {
  return str(result.message) || `workflow deleted: ${ref}`;
}

function deleteParams(ref: { name: string; version?: string }): Row {
  return ref.version ? { workflow_name: ref.name, version: ref.version } : { workflow_name: ref.name };
}

function parseExportArgs(args: string[]): { params?: Row; error?: string } {
  if (args.length !== 2 && args.length !== 4) return { error: EXPORT_USAGE };
  const ref = deleteRef(args[1] ?? "");
  if (!ref) return { error: EXPORT_USAGE };
  if (args.length === 2) return { params: deleteParams(ref) };
  const destDir = args[3];
  if (args[2] !== "--dest-dir" || !destDir || destDir.startsWith("--")) return { error: EXPORT_USAGE };
  return { params: { ...deleteParams(ref), dest_dir: destDir } };
}

function exportResultText(result: Row): string {
  const path = str(result.path) || "(no archive path returned)";
  const files = present(result.files) ? str(result.files) : "?";
  const excluded = present(result.excluded) ? str(result.excluded) : "?";
  return `workflow exported: ${path}\nfiles: ${files} · excluded: ${excluded}`;
}

function parseLogOption(flag: string, value: string | undefined, params: Row): string | undefined {
  if (!value) return LOG_USAGE;
  if (flag === "--step") {
    params.step = value;
    return undefined;
  }
  if (!/^\d+$/.test(value)) return "--tail must be a non-negative integer";
  params.tail = Number(value);
  return undefined;
}

function parseLogArgs(args: string[]): { params?: Row; error?: string } {
  const params: Row = {};
  let executionId = "";
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]!;
    if (flag === "--step" || flag === "--tail") {
      const error = parseLogOption(flag, args[++i], params);
      if (error) return { error };
    } else if (flag.startsWith("--") || executionId) {
      return { error: LOG_USAGE };
    } else {
      executionId = flag;
    }
  }
  if (!executionId) return { error: LOG_USAGE };
  params.execution_id = executionId;
  return { params };
}

function parseExecutionsOption(flag: string, value: string | undefined, params: Row): string | undefined {
  if (flag === "--limit") {
    if (!value || !/^\d+$/.test(value)) return EXECUTIONS_LIMIT_ERROR;
    const limit = Number(value);
    if (limit < 1 || limit > 100) return EXECUTIONS_LIMIT_ERROR;
    params.limit = limit;
    return undefined;
  }
  if (!value || value.startsWith("--")) return EXECUTIONS_USAGE;
  params[flag === "--status" ? "status" : "cursor"] = value;
  return undefined;
}

function parseExecutionsArgs(args: string[]): { params?: Row; error?: string } {
  const params: Row = { limit: 50 };
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]!;
    if (flag !== "--status" && flag !== "--limit" && flag !== "--cursor") return { error: EXECUTIONS_USAGE };
    const error = parseExecutionsOption(flag, args[++i], params);
    if (error) return { error };
  }
  return { params };
}

function executionListRow(execution: Row): string {
  const id = str(execution.execution_id) || "?";
  const workflow = str(execution.workflow_name) || str(execution.workflow_id) || "-";
  const status = str(execution.status) || "unknown";
  const timing = ["submitted_at", "started_at", "finished_at"]
    .map((field) => field + ": " + (str(execution[field]) || "-"))
    .join(" · ");
  return id + " · " + workflow + " · " + status + "\n  " + timing;
}

function executionListText(result: Row): string {
  const list = rows(result.executions);
  const cursor = result.next_cursor ? "\nnext_cursor: " + str(result.next_cursor) : "";
  if (!list.length) return "No executions found." + cursor;
  const lines = list.map(executionListRow);
  return "workflow executions (" + list.length + ")\n" + lines.join("\n") + cursor;
}

/** The bridge's status projection, including a server-reported failure. */
function executionStatusText(result: Row): OutputLine {
  const execution = str(result.execution_id, "?");
  const status = str(result.status, "unknown");
  const error = result.error ? " — " + str(result.error) : "";
  return {
    kind: result.error ? "error" : "info",
    text: execution + " · " + status + progressSuffix(result.progress, " · ") + error,
  };
}

function manifestChecksumRows(checksum: unknown): string[] {
  if (typeof checksum === "string") return checksum ? ["  checksum: " + checksum] : [];
  if (!checksum || typeof checksum !== "object") return [];
  const value = checksum as Row;
  const algorithm = str(value.algorithm) || "checksum";
  const digest = present(value.value) ? `  ${algorithm}: ${str(value.value)}` : "";
  const state = present(value.state) ? "  checksum state: " + str(value.state) : "";
  return [digest, state].filter(Boolean);
}

function manifestOutputRows(output: Row, index: number): string[] {
  const lines = [`output ${index + 1}:`];
  const location = str(output.uri) || str(output.native_uri) || str(output.key);
  if (location) lines.push("  native URI/key: " + location);
  for (const [field, label] of [["role", "role"], ["media_type", "media type"]] as const) {
    const value = str(output[field]);
    if (value) lines.push(`  ${label}: ${value}`);
  }
  const size = output.size_bytes ?? output.size;
  if (size !== undefined && size !== null) lines.push("  size: " + str(size) + " bytes");
  return [...lines, ...manifestChecksumRows(output.checksum)];
}

function manifestText(manifest: Row): string {
  const lines = ["workflow result manifest", "schema_version: " + str(manifest.schema_version), "execution_id: " + str(manifest.execution_id)];
  const outputs = rows(manifest.outputs);
  return [...lines, ...(outputs.length ? outputs.flatMap(manifestOutputRows) : ["outputs: none"])].join("\n");
}

/** The workflow catalog section (`workflow.list`). */
export function catalogText(result: Row): string {
  const list = rows(result.workflows);
  if (!list.length) return "workflows: none registered for this project";
  const lines = list.map((w) => {
    const name = str(w.workflow_name) || str(w.name);
    const shared = w.shared ? " (shared)" : "";
    const what = w.description ? " — " + str(w.description).split("\n")[0]!.slice(0, 80) : "";
    return "  △ " + name + shared + what;
  });
  return "workflows (" + list.length + ") — /work show <name> · /work run <name>:\n" + lines.join("\n");
}

/** Plan runs (`team.runs`), with the console's row label. */
export function planRunsText(result: Row): string {
  const list = rows(result.runs).filter((r) => r.kind !== "team" && typeof r.run_id === "string") as unknown as TeamRunRow[];
  if (!list.length) return "plan runs: none";
  const lines = list.map((r) => "  " + planRowLabel(r) + (r.error ? " — " + str(r.error).slice(0, 120) : ""));
  return "plan runs (" + list.length + "):\n" + lines.join("\n");
}

/** Jobs from the backend snapshot. */
export function jobsText(dashboard: Row): string {
  const list = rows(dashboard.jobs);
  if (!list.length) return "jobs: none recent";
  const lines = list.map((j) => {
    const attempts = j.attempts ? " · ×" + str(j.attempts) : "";
    return "  " + [str(j.id, "?"), str(j.type), str(j.status, "unknown")].filter(Boolean).join(" · ") + attempts;
  });
  return "jobs (" + list.length + ") — /job describe|cancel|retry <id>:\n" + lines.join("\n");
}

/** Endpoints from the backend snapshot. */
export function endpointsText(dashboard: Row): string {
  const list = rows(dashboard.endpoints);
  if (!list.length) return "endpoints: none running";
  const lines = list.map((e) => "  " + [str(e.id, "?"), str(e.model), str(e.status, "unknown"), str(e.backend), str(e.location)].filter((x) => x && x !== "-").join(" · "));
  return "endpoints (" + list.length + ") — /endpoint down <id>:\n" + lines.join("\n");
}

/** The console manifest's job detail verbs (its bare-id form is included). */
const JOB_DETAIL_VERBS = new Set(["describe", "status", "show", "get"]);
const JOB_USAGE = "usage: /job [list|ls] | /job [describe|status|show|get] <job_id>";

export function claimsEndpointRead(args: string): boolean {
  const parts = words(args);
  return parts.length === 0 || (parts.length === 1 && ["list", "ls"].includes(parts[0]!.toLowerCase()));
}

export function claimsJobRead(args: string): boolean {
  const parts = words(args);
  if (parts.length === 0 || (parts.length === 1 && ["list", "ls"].includes(parts[0]!.toLowerCase()))) return true;
  if (JOB_DETAIL_VERBS.has(parts[0]!.toLowerCase())) return true;
  return parts.length === 1 && !["cancel", "retry"].includes(parts[0]!.toLowerCase());
}

function jobAttemptText(attempt: Row): string {
  const number = present(attempt.attempt_no) ? str(attempt.attempt_no) : "?";
  const id = str(attempt.attempt_id) || str(attempt.id);
  const fields = [id && `id=${id}`, str(attempt.status, "unknown"), str(attempt.backend), str(attempt.started_at), str(attempt.ended_at)];
  const detail = str(attempt.detail).split("\n", 1)[0]!.slice(0, 120);
  return `  attempt ${number}: ${fields.filter(Boolean).join(" · ")}` + (detail ? ` — ${detail}` : "");
}

function jobMetadataLines(job: Row): string[] {
  const id = str(job.id) || str(job.job_id);
  const status = str(job.status) || str(job.state, "unknown");
  const lines = [`job ${id} · ${status}`];
  const type = str(job.job_type);
  if (type) lines.push("type: " + type);
  return lines;
}

function jobOptionalLines(job: Row): string[] {
  const fields: Array<[string, unknown]> = [
    ["session", job.session_id], ["project", job.project_id], ["pid", job.pid],
    ["task", job.task_description], ["log", job.log_path], ["created", job.created_at],
    ["updated", job.updated_at], ["started", job.started_at], ["ended", job.ended_at],
  ];
  return fields.filter(([, value]) => present(value)).map(([label, value]) => {
    const text = str(value);
    const bounded = label === "task" ? text.split("\n", 1)[0]!.slice(0, 120) : text;
    return `${label}: ${bounded}`;
  });
}

function jobAttemptLines(job: Row): string[] {
  if (!Array.isArray(job.attempts)) return [];
  const attempts = rows(job.attempts);
  const hidden = Math.max(0, attempts.length - 20);
  const visible = attempts.slice(-20);
  return [
    `attempts (${attempts.length}):`,
    ...(hidden ? [`  … ${hidden} earlier attempts not shown`] : []),
    ...(visible.length ? visible.map(jobAttemptText) : ["  none"]),
  ];
}

/** One local or durable get_job row; metadata only, never log contents. */
export function jobDetailText(result: Row): string {
  const job = objectRow(result.job);
  if (!str(job.id) && !str(job.job_id)) return "job not found";
  return [...jobMetadataLines(job), ...jobOptionalLines(job), ...jobAttemptLines(job)].join("\n");
}

/** The snapshot's header and the probes that failed (named, never hidden). */
export function readinessText(dashboard: Row): string {
  const readiness = (dashboard.readiness ?? {}) as Row;
  const ready = readiness.ready ? "ready" : "not ready" + (readiness.error ? " — " + str(readiness.error) : "");
  const errors = Object.entries((dashboard.errors ?? {}) as Row).map(([k, v]) => "  ⚠ " + k + ": " + str(v));
  const head = "backend " + ready + " · project " + str(dashboard.project, "default") + " · gateway " + (str(dashboard.gateway) || "-");
  return [head, ...errors].join("\n");
}

/** The console's live-load sample: active jobs plus endpoints in transition. */
function liveLoad(dashboard: Row): number {
  const activeJobs = rows(dashboard.jobs).filter((job) => ["running", "queued", "pending"].includes(str(job.status))).length;
  const busyEndpoints = rows(dashboard.endpoints).filter((endpoint) => !["ready", "stopped"].includes(str(endpoint.status))).length;
  return activeJobs + busyEndpoints;
}

export class WorkVerbs {
  private loadHistory: number[] = [];

  constructor(private readonly deps: WorkDeps) {}

  /** `/endpoint [list|ls]`: only the dashboard's endpoint section. */
  async endpoint(args: string): Promise<void> {
    const command = ("/endpoint " + args.trim()).trim();
    try {
      const result = objectRow(await this.deps.request("get_backend_dashboard", {}, 30_000));
      this.deps.output(command, [{ kind: "info", text: endpointsText(objectRow(result.dashboard)) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "endpoint: " + errText(error) }]);
    }
  }

  /** `/job [list|ls]` and the console's detail aliases use native reads. */
  async job(args: string): Promise<void> {
    const parts = words(args);
    const command = ("/job " + args.trim()).trim();
    if (parts.length === 0 || (parts.length === 1 && ["list", "ls"].includes(parts[0]!.toLowerCase()))) return this.jobList(command);
    if (parts.length === 1 && JOB_DETAIL_VERBS.has(parts[0]!.toLowerCase())) {
      this.deps.output(command, [{ kind: "info", text: `usage: /job ${parts[0]!.toLowerCase()} <id>` }]);
      return;
    }
    if (parts.length === 1) return this.jobDetail(parts[0]!, command);
    if (parts.length === 2 && JOB_DETAIL_VERBS.has(parts[0]!.toLowerCase())) return this.jobDetail(parts[1]!, command, parts[0]!.toLowerCase());
    this.deps.output(command, [{ kind: "info", text: JOB_USAGE }]);
  }

  private async jobList(command: string): Promise<void> {
    try {
      const result = objectRow(await this.deps.request("get_backend_dashboard", {}, 30_000));
      this.deps.output(command, [{ kind: "info", text: jobsText(objectRow(result.dashboard)) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "job: " + errText(error) }]);
    }
  }

  private async jobDetail(jobId: string, command: string, verb = "show"): Promise<void> {
    try {
      const result = objectRow(await this.deps.request("get_job", { job_id: jobId }, 30_000));
      const job = objectRow(result.job);
      const found = Boolean(str(job.id) || str(job.job_id));
      const reason = str(result.error) || "job not found";
      const text = found ? jobDetailText(result) : `job ${verb}: ${reason.includes(jobId) ? reason : `${reason}: ${jobId}`}`;
      this.deps.output(command, [{ kind: found ? "info" : "error", text }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `job ${verb}: ` + errText(error) }]);
    }
  }

  /** `/work [show|run|graph|logs|results|manifest|status|cancel|approve|delete|versions]`; bare is the whole pane. */
  async work(args: string): Promise<void> {
    const command = ("/work " + args.trim()).trim();
    const parts = this.workArguments(args, command);
    if (!parts) return;
    const [verb = "", name = ""] = parts;
    if (verb === "delete") return this.delete(parts, command);
    if (verb === "versions") return this.versions(parts, command);
    if (verb === "results") return this.results(parts, command);
    if (verb === "manifest") return this.manifest(parts, command);
    if (verb === "approve") return this.approve(parts, command);
    return this.workExecution(verb, name, parts, command);
  }

  private workArguments(args: string, command: string): string[] | undefined {
    const parts = args.trimStart().startsWith("run ") ? runArguments(args) : words(args);
    if (typeof parts === "string") {
      this.deps.output(command, [{ kind: "error", text: parts }]);
      return undefined;
    }
    return parts;
  }

  private async workExecution(verb: string, name: string, args: string[], command: string): Promise<void> {
    if (verb !== "status" && verb !== "cancel") return this.workPane(verb, name, args, command);
    if (!name || args.length !== 2) {
      return this.deps.output(command, [{ kind: "error", text: EXECUTION_USAGE }]);
    }
    return this.execution(verb, name, command);
  }

  /** The pane, definition, run, execution-list and log commands. */
  private async workPane(verb: string, name: string, args: string[], command: string): Promise<void> {
    const definition = this.workDefinition(verb, name, args, command);
    if (definition) return definition;
    if (verb === "export") return this.export(args, command);
    if (verb === "executions") return this.executions(args.slice(1), command);
    if (verb === "logs") return this.logs(args.slice(1), command);
    if (verb === "graph") return this.graph(args, command);
    if (verb) return this.deps.output(command, [{ kind: "error", text: "usage: /work [show <workflow> | run <workflow> | results <execution>]" }]);
    await this.pane(command);
  }

  private workDefinition(verb: string, name: string, args: string[], command: string): Promise<void> | undefined {
    if (verb !== "show" && verb !== "run") return undefined;
    if (!name || (verb === "run" && name.startsWith("--"))) {
      this.deps.output(command, [{ kind: "error", text: "usage: /work " + verb + " <workflow>" }]);
      return Promise.resolve();
    }
    if (verb === "show") return this.show(name, command);
    const parameters = runParameters(args.slice(2));
    if (typeof parameters === "string") {
      this.deps.output(command, [{ kind: "error", text: parameters }]);
      return Promise.resolve();
    }
    return this.run(name, parameters, command);
  }

  /** One execution's declared DAG with its live step statuses; never polls. */
  private async graph(args: string[], command: string): Promise<void> {
    if (args.length !== 2 || !args[1] || args[1].startsWith("--")) {
      return this.deps.output(command, [{ kind: "error", text: "usage: /work graph <execution>" }]);
    }
    let execution: Row;
    try {
      const detail = objectRow(await this.deps.request("workflow.detail", { execution_id: args[1] }, 30_000));
      execution = objectRow(detail.execution);
    } catch (error) {
      return this.deps.output(command, [{ kind: "error", text: "workflow graph failed: " + errText(error) }]);
    }
    const rows = mapExecutionSteps(execution);
    const { definitionSteps, error: packageError } = await this.graphPackage(execution);
    const graph = buildExecDag({ rows, definitionSteps, width: CARD_WIDTH });
    const lines = packageError ? [packageError] : [];
    if (!graph) {
      lines.push({ kind: "info", text: "no graph available: the execution has no steps and no workflow definition is available" });
    } else {
      lines.push({ kind: "info", text: [graph.header, ...graph.lines].join("\n") });
    }
    this.deps.output(command, lines);
  }

  private async graphPackage(execution: Row): Promise<{ definitionSteps?: WorkflowDefStep[]; error?: OutputLine }> {
    const params = graphPackageParams(execution);
    if (!params) return {};
    try {
      const definition = objectRow(await this.deps.request("workflow.package", params, 30_000));
      return { definitionSteps: Array.isArray(definition.steps) ? definition.steps as WorkflowDefStep[] : undefined };
    } catch (error) {
      return { error: { kind: "error", text: "workflow package failed: " + errText(error) } };
    }
  }

  /** One server page; continuation is explicit through the returned cursor. */
  private async executions(args: string[], command: string): Promise<void> {
    const parsed = parseExecutionsArgs(args);
    if (parsed.error) {
      this.deps.output(command, [{ kind: "error", text: parsed.error }]);
      return;
    }
    try {
      const result = ((await this.deps.request("workflow.executions.list", parsed.params, 30_000)) ?? {}) as Row;
      this.deps.output(command, [{ kind: "info", text: executionListText(result) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow executions failed: " + errText(error) }]);
    }
  }

  /** The CLI's per-step log projection; no raw execution record or local paths. */
  private async logs(args: string[], command: string): Promise<void> {
    const parsed = parseLogArgs(args);
    if (parsed.error) {
      this.deps.output(command, [{ kind: "error", text: parsed.error }]);
      return;
    }
    try {
      const result = ((await this.deps.request("workflow.logs", parsed.params)) ?? {}) as Row;
      const lines = Array.isArray(result.lines) ? result.lines : [];
      const output = lines.flatMap((line): OutputLine[] => {
        if (typeof line === "string") return [{ kind: "info", text: line }];
        if (line && typeof line.text === "string") return [{ kind: line.kind === "error" ? "error" : "info", text: line.text }];
        return [];
      });
      const notice = typeof result.notice === "string" ? result.notice : "";
      if (notice) output.push({ kind: "info", text: notice });
      this.deps.output(command, output.length ? output : [{ kind: "info", text: "No logs recorded for this execution." }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow logs failed: " + errText(error) }]);
    }
  }

  /** The pane's sections, read in parallel; a failed read is its own error line. */
  private async pane(command: string): Promise<void> {
    const dashboard = this.read("get_backend_dashboard", 30_000).then((r) => (r.dashboard ?? {}) as Row);
    const sections: Array<[string, Promise<string>]> = [
      ["workflows", this.read("workflow.list").then(catalogText)],
      ["plan runs", this.read("team.runs").then(planRunsText)],
      ["teams", this.read("teamup.list").then(teamListText)],
      ["loops", this.read("loops.list").then(loopsListText)],
      ["jobs", dashboard.then(jobsText)],
      ["endpoints", dashboard.then(endpointsText)],
    ];
    const settled = await Promise.allSettled(sections.map(([, p]) => p));
    const lines: OutputLine[] = settled.map((s, i) =>
      s.status === "fulfilled" ? { kind: "info", text: s.value } : { kind: "error", text: sections[i]![0] + ": unavailable — " + errText(s.reason) },
    );
    this.deps.output(command, lines);
  }

  private async read(method: string, timeoutMs = 20_000): Promise<Row> {
    return ((await this.deps.request(method, {}, timeoutMs)) ?? {}) as Row;
  }

  /** `/work versions NAME`: the registered versions, without triggering a run. */
  async versions(args: string[], command = "/work versions"): Promise<void> {
    const usage = command.startsWith("/workflow") ? "usage: /workflow versions <name>" : VERSIONS_USAGE;
    if (args.length !== 2 || !args[1] || args[1].includes("@")) {
      return this.deps.output(command, [{ kind: "error", text: usage }]);
    }
    const name = args[1];
    try {
      const result = await this.read("workflow.list");
      const workflows = matchingWorkflows(result, name);
      if (!workflows.length) return this.deps.output(command, [{ kind: "info", text: `No workflow named '${name}' is registered.` }]);
      this.deps.output(command, versionHistoryLines(name, workflows));
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow versions failed: " + errText(error) }]);
    }
  }

  private async definition(name: string): Promise<WorkflowDefinitionDetail> {
    const wire = ((await this.deps.request("workflow.package", { workflow_name: name }, 30_000)) ?? {}) as Row;
    return { ...wire, workflow_name: str(wire.workflow_name) || name } as WorkflowDefinitionDetail;
  }

  /** `/work show <wf>`: the console's definition card, and how to run it. */
  private async show(name: string, command: string): Promise<void> {
    try {
      const detail = await this.definition(name);
      const card = workflowCardRows(detail, { width: CARD_WIDTH, expanded: null, cursor: 0 }).map((r) => r.text);
      const trigger = cardTriggerCommand(detail);
      const how = trigger.required ? "run: " + trigger.command + "  (fill the " + trigger.required + " value(s); /work run drafts it)" : "run: /work run " + name;
      this.deps.output(command, [{ kind: "info", text: [...card, "", how].join("\n") }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow.package failed: " + errText(error) }]);
    }
  }

  /** `/work run <wf>`: runs at once, or drafts the trigger line when values are needed. */
  private async run(name: string, parameters: Row, command: string): Promise<void> {
    try {
      const trigger = cardTriggerCommand(await this.definition(name));
      if (trigger.required) {
        this.deps.draft(trigger.command);
        return this.deps.output(command, [{ kind: "info", text: name + " needs " + trigger.required + " value(s): the trigger line is in the composer — fill it and send" }]);
      }
      const result = ((await this.deps.request("workflow.run", { workflow_name: name, parameters, wait: false }, 60_000)) ?? {}) as Row;
      const error = result.error ? " — " + str(result.error) : "";
      this.deps.output(command, [{ kind: result.error ? "error" : "info", text: "▶ " + name + " → " + str(result.execution_id, "?") + " · " + str(result.status, "submitted") + error }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow run failed: " + errText(error) }]);
    }
  }

  /** The server's execution state, or the bridge's failure verbatim. */
  private async execution(verb: "status" | "cancel", executionId: string, command: string): Promise<void> {
    try {
      const result = ((await this.deps.request("workflow." + verb, { execution_id: executionId }, 30_000)) ?? {}) as Row;
      this.deps.output(command, [executionStatusText(result)]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow " + verb + " failed: " + errText(error) }]);
    }
  }

  /** Resolve a manual-approval gate and render the server's resulting state. */
  private async approve(args: string[], command: string): Promise<void> {
    const params = gateApprovalParams(args);
    if (!params) {
      return this.deps.output(command, [{ kind: "error", text: APPROVAL_USAGE }]);
    }
    try {
      const result = ((await this.deps.request("workflow.approve_gate", params, 30_000)) ?? {}) as Row;
      this.deps.output(command, [executionStatusText(result)]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow approve failed: " + errText(error) }]);
    }
  }

  /** `/work results <execution>`: the console's shared native/legacy result rows. */
  private async results(args: string[], command: string): Promise<void> {
    const executionId = args[1] ?? "";
    if (!executionId || args.length !== 2) {
      return this.deps.output(command, [{ kind: "error", text: "usage: /work results <execution>" }]);
    }
    try {
      const result = await this.deps.request("workflow.results", { execution_id: executionId, native: true }, 30_000);
      const rows = wfResultsRows(result ?? {}).map((row) => `${row.key}: ${row.value}`);
      const text = rows.length ? ["workflow results", ...rows].join("\n") : "No results returned for this execution.";
      this.deps.output(command, [{ kind: "info", text }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow results failed: " + errText(error) }]);
    }
  }

  /** `/work manifest <execution>`: inspect the native manifest without downloading it. */
  private async manifest(args: string[], command: string): Promise<void> {
    const executionId = args[1] ?? "";
    if (!executionId || args.length !== 2) {
      return this.deps.output(command, [{ kind: "error", text: "usage: /work manifest <execution>" }]);
    }
    try {
      const result = await this.deps.request("workflow.results", { execution_id: executionId, native: true }, 30_000);
      const manifest = (result ?? {}) as Row;
      if (!present(manifest.schema_version) || !present(manifest.execution_id) || !Array.isArray(manifest.outputs)) {
        return this.deps.output(command, [{ kind: "info", text: "No native result manifest is available for this execution." }]);
      }
      this.deps.output(command, [{ kind: "info", text: manifestText(manifest) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow manifest failed: " + errText(error) }]);
    }
  }

  /** `/work delete NAME[@VERSION]`: confirmation is always before the mutation. */
  private async delete(args: string[], command: string): Promise<void> {
    const ref = args.length === 2 ? deleteRef(args[1] ?? "") : undefined;
    if (!ref) return this.deps.output(command, [{ kind: "error", text: DELETE_USAGE }]);
    const what = ref.version ? `version ${ref.version} of workflow '${ref.name}'` : `workflow '${ref.name}' (every version)`;
    const confirmed = (await this.deps.confirm?.(`Delete ${what}?`, "Delete")) === true;
    if (!confirmed) {
      return this.deps.output(command, [{ kind: "info", text: "workflow delete cancelled; nothing was deleted" }]);
    }
    try {
      const result = ((await this.deps.request("workflow.delete", deleteParams(ref), 30_000)) ?? {}) as Row;
      this.deps.output(command, [{ kind: "info", text: deleteResultText(result, args[1] ?? "") }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow delete failed: " + errText(error) }]);
    }
  }

  /** `/work export`: the companion verifies and saves the archive; chat only reports it. */
  private async export(args: string[], command: string): Promise<void> {
    const parsed = parseExportArgs(args);
    if (parsed.error) {
      this.deps.output(command, [{ kind: "error", text: parsed.error }]);
      return;
    }
    try {
      const result = ((await this.deps.request("workflow.export", parsed.params, EXPORT_TIMEOUT_MS)) ?? {}) as Row;
      this.deps.output(command, [{ kind: "info", text: exportResultText(result) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: "workflow export failed: " + errText(error) }]);
    }
  }

  /** `/infra`: the backend snapshot — readiness, endpoints, jobs, failed probes. */
  async infra(): Promise<void> {
    try {
      const dashboard = (((await this.deps.request("get_backend_dashboard", {}, 30_000)) ?? {}) as Row).dashboard as Row | undefined;
      const d = dashboard ?? {};
      this.loadHistory = [...this.loadHistory, liveLoad(d)].slice(-24);
      this.deps.output("/infra", [
        { kind: "info", text: [readinessText(d), endpointsText(d), jobsText(d)].join("\n\n") },
        { kind: "info", text: "load " + sparkline(this.loadHistory, 26) },
      ]);
    } catch (error) {
      this.deps.output("/infra", [{ kind: "error", text: "infra: " + errText(error) }]);
    }
  }
}
