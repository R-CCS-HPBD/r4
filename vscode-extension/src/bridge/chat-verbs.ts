/**
 * The console's chat verbs the host answers itself (ADR-103 VP-2c):
 * `/rewind` and the message edit (the console's edit-and-resend: the prompt
 * returns to the composer and the next send first cuts the session history
 * at that turn, `session.truncate`), `/btw` (a side question: no tools, not
 * in the history, works mid-turn), `/bg` (background `!` commands),
 * `/explain <error.id>`, `/evidence [status]`, `/quota`, `/source`, `/tasks`, `/usage`, `/grants`,
 * `/catalog <query>`, `/palette`, and `/files` transfers, including single-file and recursive bucket uploads/downloads.
 * No vscode import (hooks; tests).
 */

import * as fs from "node:fs/promises";
import * as nodePath from "node:path";
import { parseAcquisitionArgs } from "../../../packages/r4-tui-v3/src/lib/acquisition";
import { bridgeErrorHint } from "../../../packages/r4-tui-v3/src/bridge/wire";
import { EXPLAIN_USAGE, explainText, type ExplainAnswer } from "../../../packages/r4-tui-v3/src/lib/explain-text";
import { redactSecretFlags } from "../../../packages/r4-tui-v3/src/lib/secret-redact";
import { formatClockSeconds, parseStamp } from "../../../packages/r4-console-core/src/render/format";
import { safeText } from "../../../packages/r4-console-core/src/render/safe";
import type { CatalogSearchResult, GrantRow, GrantsMineResult, ListTasksResult, SourceListRemoteResult, TaskRow, UsageMeResult } from "../../../packages/r4-tui-v3/src/bridge/rpc-types.gen";

export type OutputLine = { kind: "info" | "error"; text: string };

/** The console's REWIND_KEEP: a refusal cuts nothing and sends nothing. */
const REWIND_KEEP = "nothing was cut or sent — your text stays in the composer; sending posts it as a new turn";
const BG_KEEP = 20;
const FILES_TRANSFER_TIMEOUT = 120_000;
/** Rows one read-only card lists; the rest are counted. */
const CARD_ROWS = 30;

/** Keep in step with the console's commands/files-command.ts. */
const FILES_USAGE =
  "files — gateway file transfer:\n" +
  "  /files upload <path> [key]                      upload into the project namespace\n" +
  "  /files upload <path> [key] --bucket <bucket> [-r]  upload into your bucket (-r: a folder)\n" +
  "  /files list --bucket <bucket> [--prefix P]      list your bucket\n" +
  "  /files download <key> <dest>                    download an object to a local path\n" +
  "  /files download <prefix> <dest> --bucket <bucket> -r  download a prefix recursively\n" +
  "  /bucket list · /bucket create <project> <alias> your buckets";

export interface PromptRow {
  turnId: string;
  text: string;
}

export interface ChatVerbsDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  post(message: Record<string, unknown>): void;
  sessionId(): string;
  output(command: string, lines: OutputLine[]): void;
  isRemote(): boolean;
  /** Adopt the session snapshot returned by a session-scoped RPC. */
  adoptState(state: unknown): void;
  /** `/rewind`: the user's prompts, newest first (null = backed out). */
  pickPrompt?(rows: PromptRow[]): Promise<string | null>;
  openPalette?(): void | Thenable<unknown>;
  now?(): number;
}

interface BgTask {
  id: number;
  label: string;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: number;
  endedAt?: number;
  detail?: string;
}

interface UploadReply {
  key?: string;
  bucket?: string;
  uri?: string;
  size?: number;
}

interface RecursiveUploadFile {
  path: string;
  relativePath: string;
}

interface RecursiveUploadCollection {
  files: RecursiveUploadFile[];
  rejected: string[];
}

interface RecursiveDownloadArgs {
  bucket: string;
  prefix: string;
  destination: string;
}

interface DownloadReply {
  key?: string;
  dest?: string;
}

interface ListReply {
  ok?: boolean;
  bucket?: string;
  prefix?: string;
  objects?: Array<Record<string, unknown>>;
}

// The console's evidence-command row shape, including its legacy fallbacks.
interface EvidenceRow {
  evidence_id?: string;
  id?: string;
  claim_id?: string;
  claim?: string;
  content?: string;
  citation?: string;
  status?: string;
  source_type?: string;
}

interface QuotaPole {
  current?: number;
  limit?: number;
}

interface QuotaUnits {
  user_id?: string;
  cpu_process?: QuotaPole;
  disk_bytes?: QuotaPole;
}

/** The console page's event-log read (`shell2/pages/log.ts`). */
const LOG_LIMIT = 200;
const LOG_TIMEOUT_MS = 30_000;
const LOG_EMPTY = " · no events yet";
const NO_CLOCK = "--:--:--";

interface EventLogEvent {
  at: string;
  type: string;
  message: string;
  tool: string;
  toolStatus: string;
  durationMs: number | null;
}

/** The console's one-line wire text rule, without its TUI render imports. */
function eventText(value: unknown): string {
  return typeof value === "string" ? safeText(value).replace(/\s+/gu, " ").trim() : "";
}

function eventOf(value: unknown): EventLogEvent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const event = {
    at: eventText(row.timestamp),
    type: eventText(row.event_type),
    message: eventText(row.message),
    tool: eventText(row.tool_name),
    toolStatus: eventText(row.tool_status),
    durationMs: typeof row.tool_duration_ms === "number" && Number.isFinite(row.tool_duration_ms) ? row.tool_duration_ms : null,
  };
  return event.type || event.message || event.tool ? event : null;
}

function parseEvents(reply: unknown): EventLogEvent[] {
  if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return [];
  const rows = (reply as Record<string, unknown>).events;
  if (!Array.isArray(rows)) return [];
  return rows.map(eventOf).filter((event): event is EventLogEvent => event !== null);
}

function eventClock(at: string, tzOffsetMin: number): string {
  const ms = parseStamp(at);
  return ms === undefined ? NO_CLOCK : formatClockSeconds(ms, tzOffsetMin);
}

/** Plain-text form of the console's `logLine`: clock, type, tool, message. */
function eventLine(event: EventLogEvent, tzOffsetMin: number): string {
  const type = event.type ? `${event.type}  ` : "";
  const status = event.toolStatus ? ` ${event.toolStatus}` : "";
  const duration = event.durationMs === null ? "" : ` ${(event.durationMs / 1000).toFixed(1)}s`;
  const tool = event.tool ? `${event.tool}${status}${duration}` : "";
  const message = event.message ? `${tool ? " · " : ""}${event.message}` : "";
  return ` ${eventClock(event.at, tzOffsetMin)}  ${type}${tool}${message}`;
}

function eventLogText(reply: unknown, tzOffsetMin: number): string {
  const events = parseEvents(reply);
  return events.length === 0 ? LOG_EMPTY : events.map((event) => eventLine(event, tzOffsetMin)).join("\n");
}

function taskLine(task: TaskRow): string {
  return `${task.id}  ${task.title}  ${task.status}  ${task.progress}%`;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The console's quota gauge: healthy, approaching (75%), or at/over limit. */
function quotaGauge(row: QuotaPole): string {
  const current = row.current ?? 0;
  const limit = row.limit ?? 0;
  if (limit <= 0) return "· ";
  const ratio = current / limit;
  if (ratio >= 1) return "⛔ ";
  return ratio >= 0.75 ? "⚠ " : "✓ ";
}

function evidenceRowText(row: EvidenceRow): string {
  return row.content || row.citation || row.claim || row.claim_id || "?";
}

function evidenceRowLine(row: EvidenceRow): string {
  const id = row.evidence_id ?? row.id ?? "?";
  const claim = evidenceRowText(row).replace(/\s+/g, " ").slice(0, 72);
  const bits = [`  ${id}`, row.status ?? "?", claim];
  if (row.source_type) bits.push(`[${row.source_type}]`);
  return bits.join(" · ");
}

/** One field of an untrusted row on one bounded line ("" when absent). */
function fieldText(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

/** `label value`, or "" when the row does not carry the field. */
function labelled(label: string, value: unknown): string {
  const text = fieldText(value);
  return text && `${label} ${text}`;
}

function rowLine(parts: string[]): string {
  return `  ${parts.filter(Boolean).join(" · ")}`;
}

const SOURCE_URL_USERINFO = /(\b[a-z][a-z0-9+.-]{0,15}:\/\/)[^\s/@]+@/gi;
const SOURCE_URL_SECRET = /([?&](?:api[_-]?key|access[_-]?key|secret|token|password|passwd)=)[^&#\s]*/gi;
const SOURCE_SENSITIVE = /(?:[\w-]*(?:api[_-]?key|secret|token|password|passwd|credential|authorization|bearer)[\w-]*|\b[a-z][a-z0-9+.-]{0,15}:\/\/[^\s/@]+@)/i;

/** Source URLs and diagnostics never carry userinfo or credential values. */
function stripSourceCredentials(text: string): string {
  return redactSecretFlags(text.replace(SOURCE_URL_USERINFO, "$1").replace(SOURCE_URL_SECRET, "$1•••"));
}

function sourceUrlText(value: unknown): string {
  const raw = value === undefined || value === null ? "" : String(value);
  return fieldText(stripSourceCredentials(raw));
}

/** Fail closed when an error names a secret; never retain its prefix. */
function sourceErrorText(error: unknown): string {
  const raw = errText(error);
  if (SOURCE_SENSITIVE.test(raw)) return "request failed (details redacted)";
  return stripSourceCredentials(raw) || "source.list_remote failed";
}

function sourceRowLine(value: unknown): string {
  const row = record(value);
  return rowLine([
    fieldText(row.name) || "?",
    fieldText(row.kind) || "?",
    `provider ${fieldText(row.provider) || "-"}`,
    sourceUrlText(row.url),
    `key ${row.has_api_key === true ? "yes" : "no"}`,
    `remote ${fieldText(row.remote) || "?"}`,
    `pushed ${row.pushed === true ? "yes" : "no"}`,
    `eligible ${row.eligible === true ? "yes" : "no"}`,
  ]);
}

function sourceInventoryText(out: Partial<SourceListRemoteResult>): string {
  const rows = out.rows ?? [];
  const availability = out.remote_available === true ? "available" : "unavailable";
  const header = `sources (${rows.length}) · sealed remote ${availability}:`;
  return rows.length === 0 ? `${header}\n  no sources registered` : cardText(header, rows.map(sourceRowLine));
}

function cardText(header: string, lines: string[]): string {
  const more = lines.length > CARD_ROWS ? [`  … ${lines.length - CARD_ROWS} more`] : [];
  return [header, ...lines.slice(0, CARD_ROWS), ...more].join("\n");
}

/** A `usage.me` row: the group's column, then the server's summed counters. */
function usageRowLine(row: Record<string, unknown>, groupBy: string): string {
  return rowLine([
    fieldText(row[groupBy] ?? row.model) || "?",
    labelled("requests", row.request_count),
    labelled("prompt", row.total_prompt_tokens),
    labelled("completion", row.total_completion_tokens),
    labelled("total", row.total_tokens),
  ]);
}

function grantRowLine(row: Partial<GrantRow>): string {
  return rowLine([
    `${fieldText(row.asset_kind) || "?"}:${fieldText(row.asset_id) || "?"}`,
    labelled(`to ${fieldText(row.grantee_kind)}`.trim(), row.grantee_id),
    labelled("by", row.created_by),
    labelled("pin", row.version_pin),
    labelled("expires", row.expires_at),
  ]);
}

function bucketValue(args: string[]): string | null | undefined {
  const index = args.findIndex((word) => word === "--bucket" || word.startsWith("--bucket="));
  if (index < 0) return undefined;
  const word = args[index]!;
  const value = word === "--bucket" ? args[index + 1] : word.slice("--bucket=".length);
  return value && !value.startsWith("-") ? value : null;
}

function optionValue(args: string[], option: string): string | undefined {
  const index = args.findIndex((word) => word === option || word.startsWith(`${option}=`));
  if (index < 0) return undefined;
  const word = args[index]!;
  const value = word === option ? args[index + 1] : word.slice(option.length + 1);
  return value && !value.startsWith("-") ? value : undefined;
}

function bucketUploadError(rest: string[], bucket: string | null | undefined): string | null {
  if (hasRecursiveFlag(rest)) return "files upload: recursive bucket upload is not available in VS Code yet";
  if (bucket === undefined) return null;
  if (bucket === null) return "files upload: name the bucket — /files upload <path> [key] --bucket <bucket>";
  if (!rest[0] || rest[0].startsWith("--")) return "files upload: give a local path — /files upload <path> [key]";
  return null;
}

function hasRecursiveFlag(args: string[]): boolean {
  return args.includes("-r") || args.includes("--recursive");
}

/** Positional prefix/destination words, excluding recursive download options and their values. */
function recursiveDownloadPositionals(rest: string[]): string[] {
  const valueFlags = new Set(["--bucket", "--prefix", "-o", "--output"]);
  const positional: string[] = [];
  let skipValue = false;
  for (const word of rest) {
    if (skipValue) {
      skipValue = false;
      continue;
    }
    if (valueFlags.has(word)) {
      skipValue = true;
      continue;
    }
    if (hasRecursiveFlag([word]) || word.startsWith("--bucket=") || word.startsWith("--prefix=") || word.startsWith("--output=")) continue;
    if (!word.startsWith("-")) positional.push(word);
  }
  return positional;
}

/** Parse only the recursive form; the legacy single-object parser stays untouched. */
function parseRecursiveDownloadArgs(rest: string[]): RecursiveDownloadArgs | string {
  const bucket = bucketValue(rest);
  if (bucket === undefined || bucket === null) return "files download: recursive download needs --bucket <bucket>";
  const positional = recursiveDownloadPositionals(rest);
  const prefixOption = optionValue(rest, "--prefix");
  const prefix = prefixOption ?? positional[0];
  const destination = optionValue(rest, "-o") ?? optionValue(rest, "--output") ?? (prefixOption === undefined ? positional[1] : positional[0]);
  if (prefix === undefined || !destination) {
    return "files download: give a prefix and destination — /files download <prefix> <dest> --bucket <bucket> -r";
  }
  return { bucket, prefix, destination };
}

function isWithinRoot(candidate: string, root: string): boolean {
  const relative = nodePath.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(relative));
}

async function resolvesWithinRoot(candidate: string, root: string): Promise<boolean> {
  try {
    return isWithinRoot(await fs.realpath(candidate), root);
  } catch {
    return false;
  }
}

/** Check existing symlinks and walk missing parents until an existing ancestor is found. */
async function resolvesWithinRootOrMissing(candidate: string, root: string): Promise<boolean> {
  try {
    return isWithinRoot(await fs.realpath(candidate), root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    const parent = nodePath.dirname(candidate);
    return parent !== candidate && resolvesWithinRootOrMissing(parent, root);
  }
}

/** Resolve a key below the selected prefix, refusing traversal and symlink escapes. */
async function recursiveDownloadTarget(
  key: string,
  prefix: string,
  destination: string,
  resolvedRoot: string,
): Promise<string | null> {
  const relative = key.startsWith(prefix) ? key.slice(prefix.length).replace(/^\/+/, "") : key;
  const fallback = nodePath.posix.basename(key);
  const target = nodePath.resolve(destination, relative || fallback);
  if (!isWithinRoot(target, resolvedRoot)) return null;
  if (!(await resolvesWithinRootOrMissing(target, resolvedRoot))) return null;
  return target;
}

async function isRegularFile(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await fs.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function walkUploadDirectory(
  directory: string,
  resolvedRoot: string,
  relativeDirectory: string,
  files: RecursiveUploadFile[],
  rejected: string[],
): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = nodePath.join(directory, entry.name);
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (!(await resolvesWithinRoot(fullPath, resolvedRoot))) {
      rejected.push(fullPath);
    } else if (entry.isDirectory()) {
      await walkUploadDirectory(fullPath, resolvedRoot, relativePath, files, rejected);
    } else if (await isRegularFile(fullPath)) {
      files.push({ path: fullPath, relativePath });
    }
  }
}

async function collectUploadFiles(root: string): Promise<RecursiveUploadCollection> {
  const resolvedRoot = await fs.realpath(root);
  const files: RecursiveUploadFile[] = [];
  const rejected: string[] = [];
  await walkUploadDirectory(root, resolvedRoot, "", files, rejected);
  files.sort((left, right) => left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0);
  rejected.sort();
  return { files, rejected };
}

async function recursiveUploadRoot(rest: string[], bucket: string | null | undefined): Promise<string | null> {
  const localPath = rest[0];
  if (!hasRecursiveFlag(rest) || !bucket || !localPath || localPath.startsWith("--")) return null;
  return (await isDirectory(localPath)) ? localPath : null;
}

function recursivePrefix(rest: string[]): string {
  const candidate = rest[1];
  return candidate && !candidate.startsWith("-") ? candidate.replace(/^\/+|\/+$/g, "") : "";
}

function uploadParams(rest: string[], path: string, bucket: string | undefined): Record<string, string> {
  const candidate = rest[1];
  const key = bucket !== undefined && candidate?.startsWith("--") ? undefined : candidate;
  return { path, ...(key ? { key } : {}), ...(bucket ? { bucket } : {}) };
}

function uploadText(out: UploadReply, path: string): string {
  return `files upload ✓ ${out.key ?? path}` +
    (out.bucket ? ` [${out.bucket}]` : "") +
    (out.size !== undefined ? ` ${out.size} B` : "") +
    (out.uri ? `\n  uri: ${out.uri}` : "");
}

function fileObjectText(object: Record<string, unknown>): string {
  const key = typeof object.key === "string" ? object.key : "(unnamed object)";
  const metadata = ["size", "last_modified", "etag", "content_type"]
    .filter((name) => object[name] !== undefined && object[name] !== null)
    .map((name) => `${name}: ${String(object[name])}`);
  return `${key}${metadata.length ? `\n  ${metadata.join(" · ")}` : ""}`;
}

function catalogRowText(row: Record<string, unknown>): string {
  const key = [row.s3_key, row.key, row.id].map(str).find(Boolean) ?? "(unnamed catalog asset)";
  const summary = [row.summary, row.deterministic_summary, row.title].map(str).find(Boolean) ?? "";
  const metadata = [
    str(row.state),
    [row.detected_modality, row.modality].map(str).find(Boolean) ?? "",
    typeof row.relevance_score === "number" ? `relevance ${row.relevance_score.toFixed(3)}` : "",
  ].filter(Boolean);
  return `${key}${metadata.length ? ` · ${metadata.join(" · ")}` : ""}${summary ? `\n  ${summary}` : ""}`;
}

/** Why the history cannot be cut at this prompt, or null (the console's rewindRefusal). */
export function rewindRefusal(remote: boolean, text: string, turnId: string): string | null {
  if (remote) {
    return `cannot rewind a remote session: its context lives on the server — fork the session to run it locally; ${REWIND_KEEP}`;
  }
  if (text.startsWith("/")) return `cannot rewind to a slash command: it is not a chat turn; ${REWIND_KEEP}`;
  if (!turnId) return `cannot rewind: this turn has no session id — ${REWIND_KEEP}`;
  return null;
}

/** The user's chat prompts in a snapshot, newest first (slash lines are not turns). */
export function promptRows(messages: unknown): PromptRow[] {
  const rows = Array.isArray(messages) ? messages.map(record) : [];
  return rows
    .filter((m) => m.role === "user" && !str(m.content).startsWith("/"))
    .map((m) => ({ turnId: str(record(m.metadata).turn_id), text: str(m.content) }))
    .filter((row) => row.turnId)
    .reverse();
}

export class ChatVerbs {
  private rewind: PromptRow | null = null;
  private readonly bgTasks: BgTask[] = [];
  private nextTask = 1;

  constructor(private readonly deps: ChatVerbsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** A session change drops a pending rewind (it named the other session's turn). */
  reset(): void {
    this.rewind = null;
  }

  get pendingRewind(): PromptRow | null {
    return this.rewind;
  }

  /** `/acquisition [open|off|extend]`: read or set this session's knowledge writes. */
  async acquisition(args: string): Promise<void> {
    const command = `/acquisition ${args}`.trim();
    const parsed = parseAcquisitionArgs(args);
    if (!parsed.ok) {
      this.deps.output(command, [{ kind: "error", text: parsed.error }]);
      return;
    }
    try {
      const result = record(await this.deps.request("set_knowledge_acquisition", parsed.params, 15_000));
      if (result.state) this.deps.adoptState(result.state);
      this.deps.output(command, [{ kind: "info", text: str(result.summary) || "knowledge acquisition updated" }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `acquisition failed: ${errText(error)}` }]);
    }
  }

  /** `/evidence [status]`: the console's read-only, caller-scoped evidence rows. */
  async evidence(args: string): Promise<void> {
    const command = `/evidence ${args}`.trim();
    const status = args.trim() || undefined;
    try {
      const out = record(await this.deps.request(
        "evidence.list",
        status ? { status, limit: 30 } : { limit: 30 },
        15_000,
      )) as { evidence?: EvidenceRow[]; count?: number };
      const rows = Array.isArray(out.evidence) ? out.evidence : [];
      if (rows.length === 0) {
        const text = status
          ? `evidence: no rows with status "${status}" — plane is honest, never sampled`
          : "evidence: no rows yet — claims land here as the loop produces them";
        this.deps.output(command, [{ kind: "info", text }]);
        return;
      }
      const text = `evidence (${out.count ?? rows.length}):\n${rows.slice(0, 30).map(evidenceRowLine).join("\n")}`;
      this.deps.output(command, [{ kind: "info", text }]);
    } catch (error) {
      const hint = bridgeErrorHint(error);
      const text = `evidence failed: ${errText(error)}${hint ? `\n  → ${hint}` : ""}`;
      this.deps.output(command, [{ kind: "error", text }]);
    }
  }

  /** `/quota`: the caller's read-only CPU-process and disk-byte gauges. */
  async quota(): Promise<void> {
    try {
      const payload = (await this.deps.request("quota.units", {}, 15_000)) as QuotaUnits;
      const cpu = payload.cpu_process ?? {};
      const disk = payload.disk_bytes ?? {};
      const text = [
        `quota — ${payload.user_id ?? "caller"}`,
        `${quotaGauge(cpu)}cpu process  · ${cpu.current ?? "?"}/${cpu.limit ?? "?"}`,
        `${quotaGauge(disk)}disk bytes   · ${disk.current ?? "?"}/${disk.limit ?? "?"}`,
      ].join("\n");
      this.deps.output("/quota", [{ kind: "info", text }]);
    } catch (error) {
      this.deps.output("/quota", [{ kind: "error", text: `quota: ${errText(error)}` }]);
    }
  }

  /** `/source`: the local inventory and sealed-remote badges (read-only). */
  async source(): Promise<void> {
    try {
      const out = (await this.deps.request("source.list_remote", {}, 15_000)) as Partial<SourceListRemoteResult> | null;
      if (!Array.isArray(out?.rows)) throw new Error("the bridge sent no source rows");
      this.deps.output("/source", [{ kind: "info", text: sourceInventoryText(out) }]);
    } catch (error) {
      const hint = bridgeErrorHint(error);
      const safeHint = hint && !SOURCE_SENSITIVE.test(hint) ? stripSourceCredentials(hint) : "";
      this.deps.output("/source", [{ kind: "error", text: `source: ${sourceErrorText(error)}${safeHint ? `\n  → ${safeHint}` : ""}` }]);
    }
  }

  /** `/usage`: the caller's token usage, grouped by model (read-only). */
  async usage(): Promise<void> {
    await this.readCard("usage", async () => {
      const out = (await this.deps.request("usage.me", {}, 15_000)) as Partial<UsageMeResult> | null;
      if (!Array.isArray(out?.rows)) throw new Error("the bridge sent no usage rows");
      const who = fieldText(out.user_id) || "caller";
      if (out.rows.length === 0) return `usage — ${who}: no rows in range`;
      const groupBy = fieldText(out.group_by) || "model";
      return cardText(`usage — ${who} (${groupBy}):`, out.rows.map((row) => usageRowLine(record(row), groupBy)));
    });
  }

  /** `/grants`: the live grants the caller received (read-only). */
  async grants(): Promise<void> {
    await this.readCard("grants", async () => {
      const out = (await this.deps.request("grants.mine", {}, 15_000)) as Partial<GrantsMineResult> | null;
      if (!Array.isArray(out?.grants)) throw new Error("the bridge sent no grant rows");
      if (out.grants.length === 0) return "grants — none received by the caller";
      return cardText(`grants (${out.grants.length}):`, out.grants.map((row) => grantRowLine(record(row))));
    });
  }

  /** `/logs` and `/log`: the session's events, oldest first, as chat text. */
  async logs(command = "/logs"): Promise<void> {
    await this.readCard("logs", async () => {
      const reply = await this.deps.request("get_event_log", { limit: LOG_LIMIT }, LOG_TIMEOUT_MS);
      return eventLogText(reply, -new Date().getTimezoneOffset());
    }, command);
  }

  /** `/tasks`: the session's read-only task graph. */
  async tasks(): Promise<void> {
    await this.readCard("tasks", async () => {
      const out = (await this.deps.request("list_tasks", {}, 15_000)) as Partial<ListTasksResult> | null;
      const rows = Array.isArray(out?.tasks) ? out.tasks : [];
      return rows.length === 0 ? " · no tasks yet" : rows.map(taskLine).join("\n");
    });
  }

  /** One read as one card: its text, or the bridge's error with its hint. */
  private async readCard(verb: string, read: () => Promise<string>, command = `/${verb}`): Promise<void> {
    try {
      this.deps.output(command, [{ kind: "info", text: await read() }]);
    } catch (error) {
      const hint = bridgeErrorHint(error);
      this.deps.output(command, [{ kind: "error", text: `${verb}: ${errText(error)}${hint ? `\n  → ${hint}` : ""}` }]);
    }
  }

  /** `/catalog <query>`: read-only science catalogue search. */
  async catalog(args: string): Promise<void> {
    const query = args.trim();
    const command = `/catalog ${query}`.trim();
    if (!query) {
      this.deps.output(command, [{ kind: "error", text: "usage: /catalog <query>" }]);
      return;
    }
    try {
      const out = record(await this.deps.request("catalog_search", { q: query }, 15_000)) as CatalogSearchResult;
      const rows = Array.isArray(out.results) ? out.results : [];
      const total = typeof out.total === "number" ? out.total : rows.length;
      const header = `Catalog search q=${JSON.stringify(str(out.query) || query)} project=${str(out.project_id) || "?"} — ${total} result(s)`;
      const lines = total === 0
        ? [{ kind: "info" as const, text: "(no catalog assets match)" }]
        : rows.map((row) => ({ kind: "info" as const, text: catalogRowText(record(row)) }));
      this.deps.output(command, [{ kind: "info", text: header }, ...lines]);
    } catch (error) {
      const hint = bridgeErrorHint(error);
      this.deps.output(command, [{ kind: "error", text: `catalog search failed: ${errText(error)}${hint ? `\n  → ${hint}` : ""}` }]);
    }
  }

  /** `/rewind [cancel]`: pick an earlier prompt (bare), or keep the history. */
  async rewindCommand(args: string): Promise<void> {
    if (args.trim().toLowerCase() === "cancel") {
      const had = this.rewind !== null;
      this.rewind = null;
      this.deps.post({ type: "rewindPending", sessionId: this.deps.sessionId(), turnId: "" });
      this.deps.output("/rewind cancel", [{ kind: "info", text: had ? "rewind cancelled — the history stays as it is" : "no rewind pending" }]);
      return;
    }
    const rows = await this.prompts();
    if (!rows) return;
    if (!rows.length) return this.deps.output("/rewind", [{ kind: "info", text: "nothing to rewind to: no chat prompt in this session yet" }]);
    const turnId = await this.deps.pickPrompt?.(rows);
    const row = rows.find((r) => r.turnId === turnId);
    if (row) this.begin(row.turnId, row.text);
  }

  /** `/undo`: cut the last prompt and everything after it from the session
   * (not only from the screen: the model would keep it), text back to edit. */
  async undo(): Promise<void> {
    const rows = await this.prompts("/undo");
    if (!rows) return;
    const last = rows[0];
    if (!last) return this.deps.output("/undo", [{ kind: "info", text: "nothing to undo: no chat prompt in this session" }]);
    const sessionId = this.deps.sessionId();
    if (this.deps.isRemote()) {
      return this.deps.output("/undo", [{ kind: "error", text: "cannot undo in a remote session: its context lives on the server — fork the session to run it locally" }]);
    }
    try {
      await this.deps.request("session.truncate", { turn_id: last.turnId }, 30_000);
    } catch (error) {
      return this.deps.output("/undo", [{ kind: "error", text: `undo failed — nothing was cut: ${errText(error)}` }]);
    }
    this.deps.post({ type: "truncateFrom", sessionId, turnId: last.turnId });
    this.deps.post({ type: "restoreDraft", sessionId, text: last.text, force: true });
  }

  private async prompts(command = "/rewind"): Promise<PromptRow[] | null> {
    try {
      return promptRows(record(await this.deps.request("get_state", {}, 15_000)).messages);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `${command.slice(1)} failed: ${errText(error)}` }]);
      return null;
    }
  }

  /** The prompt returns to the composer; the next send replaces the conversation from it. */
  begin(turnId: string, text: string): void {
    const sessionId = this.deps.sessionId();
    const refusal = rewindRefusal(this.deps.isRemote(), text, turnId);
    this.deps.post({ type: "restoreDraft", sessionId, text, force: true });
    if (refusal) {
      this.rewind = null;
      this.deps.post({ type: "notice", sessionId, text: refusal });
      return;
    }
    this.rewind = { turnId, text };
    this.deps.post({ type: "rewindPending", sessionId, turnId });
    this.deps.post({
      type: "notice",
      sessionId,
      text: "rewound — the prompt is back in the composer; sending replaces the conversation from there (/rewind cancel keeps it)",
    });
  }

  /** Before a send: cut the history at the pending rewind. False = do not send
   * (the cut failed; the text goes back to the composer). */
  async cutBeforeSend(text: string): Promise<boolean> {
    const pending = this.rewind;
    if (!pending) return true;
    this.rewind = null;
    const sessionId = this.deps.sessionId();
    try {
      await this.deps.request("session.truncate", { turn_id: pending.turnId }, 30_000);
      this.deps.post({ type: "truncateFrom", sessionId, turnId: pending.turnId });
      return true;
    } catch (error) {
      this.deps.post({ type: "rewindPending", sessionId, turnId: "" });
      this.deps.post({ type: "error", sessionId, message: `rewind failed (nothing was cut or sent): ${errText(error)}` });
      this.deps.post({ type: "restoreDraft", sessionId, text, force: true });
      return false;
    }
  }

  /** `/btw <question>`: answered from this conversation, no tools, not recorded. */
  async btw(question: string): Promise<void> {
    const q = question.trim();
    const command = `/btw ${q}`.trim();
    if (!q) return this.deps.output(command, [{ kind: "error", text: "usage: /btw <question> — a side question; no tools, not added to the history" }]);
    try {
      const result = record(await this.deps.request("session.side_question", { question: q }, 120_000));
      this.deps.output(command, [{ kind: "info", text: str(result.answer) || "(no answer)" }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `btw failed: ${errText(error)}` }]);
    }
  }

  /** A `!cmd` started (the console's background work list). */
  shellStarted(label: string): number {
    const id = this.nextTask++;
    this.bgTasks.push({ id, label, status: "running", startedAt: this.now() });
    if (this.bgTasks.length > BG_KEEP) this.bgTasks.shift();
    return id;
  }

  shellEnded(id: number, status: "done" | "failed" | "cancelled", detail?: string): void {
    const task = this.bgTasks.find((t) => t.id === id);
    if (!task) return;
    Object.assign(task, { status, endedAt: this.now(), detail });
  }

  /** `/bg`: the console's lines (newest first). */
  bg(): void {
    if (!this.bgTasks.length) {
      this.deps.output("/bg", [{ kind: "info", text: "no background work (`!cmd` runs in the background; chat tabs run turns side by side)" }]);
      return;
    }
    const now = this.now();
    const lines = [...this.bgTasks].reverse().map((t) => {
      const secs = Math.round(((t.endedAt ?? now) - t.startedAt) / 1000);
      return `${t.status.padEnd(9)} shell ${secs}s  ${t.label}${t.detail ? `  — ${t.detail}` : ""}`;
    });
    this.deps.output("/bg", [{ kind: "info", text: `background work (${this.bgTasks.length}):\n${lines.join("\n")}` }]);
  }

  /** `/explain <error.id>`: the registry's cause and fix. */
  async explain(args: string): Promise<void> {
    const errorId = args.trim();
    const command = `/explain ${errorId}`.trim();
    if (!errorId) return this.deps.output(command, [{ kind: "error", text: EXPLAIN_USAGE }]);
    try {
      const out = record(await this.deps.request("explain", { error_id: errorId }, 15_000)) as ExplainAnswer;
      this.deps.output(command, [{ kind: "info", text: explainText(errorId, out) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `explain failed: ${errText(error)}` }]);
    }
  }

  /** `/files`: bucket uploads (including recursive folders) and object listings. */
  async files(args: string): Promise<void> {
    const tokens = args.trim().split(/\s+/).filter(Boolean);
    const verb = (tokens.shift() ?? "").toLowerCase();
    const command = `/files ${args.trim()}`.trim();
    if (verb === "upload") return this.upload(tokens, command);
    if (verb === "download") return this.download(tokens, command);
    if (verb === "list" || verb === "ls") return this.list(tokens, command);
    this.deps.output(command, [{ kind: "error", text: FILES_USAGE }]);
  }

  private async upload(rest: string[], command: string): Promise<void> {
    const bucket = bucketValue(rest);
    const recursiveRoot = await recursiveUploadRoot(rest, bucket);
    if (recursiveRoot && bucket) return this.uploadRecursive(rest, command, recursiveRoot, bucket);
    const error = bucketUploadError(rest, bucket);
    if (error) return this.deps.output(command, [{ kind: "error", text: error }]);
    const path = rest[0];
    if (!path) {
      return this.deps.output(command, [{ kind: "error", text: "files upload: give a local path — /files upload <path> [key]" }]);
    }
    try {
      const out = record(await this.deps.request(
        "files.upload",
        uploadParams(rest, path, bucket ?? undefined),
        FILES_TRANSFER_TIMEOUT,
      )) as UploadReply;
      this.deps.output(command, [{ kind: "info", text: uploadText(out, path) }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `files upload failed: ${errText(error)}` }]);
    }
  }

  private async uploadRecursive(rest: string[], command: string, root: string, bucket: string): Promise<void> {
    let collection: RecursiveUploadCollection;
    try {
      collection = await collectUploadFiles(root);
    } catch (error) {
      return this.deps.output(command, [{ kind: "error", text: `files upload failed: ${errText(error)}` }]);
    }
    const prefix = recursivePrefix(rest);
    const lines: OutputLine[] = collection.rejected.map((rejected) => ({
      kind: "error",
      text: `✗ ${rejected}: refusing a path outside the selected root`,
    }));
    for (const file of collection.files) {
      const key = prefix ? `${prefix}/${file.relativePath}` : file.relativePath;
      try {
        const out = record(await this.deps.request(
          "files.upload",
          { path: file.path, key, bucket },
          FILES_TRANSFER_TIMEOUT,
        )) as UploadReply;
        lines.push({ kind: "info", text: uploadText({ ...out, key: out.key ?? key, bucket: out.bucket ?? bucket }, key) });
      } catch (error) {
        lines.push({ kind: "error", text: `files upload failed: ${file.relativePath}: ${errText(error)}` });
      }
    }
    if (!lines.length) lines.push({ kind: "info", text: `files upload: no regular files under ${root}` });
    this.deps.output(command, lines);
  }

  private async download(rest: string[], command: string): Promise<void> {
    if (hasRecursiveFlag(rest)) {
      await this.downloadRecursive(rest, command);
      return;
    }
    const key = rest[0];
    const dest = rest[1];
    if (!key || !dest) {
      return this.deps.output(command, [{ kind: "error", text: "files download: give the object key and a local destination — /files download <key> <dest>" }]);
    }
    try {
      const out = record(await this.deps.request("files.download", { key, dest }, FILES_TRANSFER_TIMEOUT)) as DownloadReply;
      this.deps.output(command, [{ kind: "info", text: `files download ✓ ${out.key ?? key} → ${out.dest ?? dest}` }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `files download failed: ${errText(error)}` }]);
    }
  }

  /** List a bucket prefix, then download each object below the local destination. */
  private async downloadRecursive(rest: string[], command: string): Promise<void> {
    const parsed = parseRecursiveDownloadArgs(rest);
    if (typeof parsed === "string") {
      this.deps.output(command, [{ kind: "error", text: parsed }]);
      return;
    }
    const { bucket, prefix, destination } = parsed;
    let resolvedRoot: string;
    try {
      await fs.mkdir(destination, { recursive: true });
      resolvedRoot = await fs.realpath(destination);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `files download failed: ${errText(error)}` }]);
      return;
    }
    let objects: Array<Record<string, unknown>>;
    try {
      const out = record(await this.deps.request("files.list", { bucket, prefix }, FILES_TRANSFER_TIMEOUT)) as ListReply;
      objects = Array.isArray(out.objects) ? out.objects : [];
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `files download failed: ${errText(error)}` }]);
      return;
    }
    const lines: OutputLine[] = [];
    let downloaded = 0;
    for (const object of objects) {
      const line = await this.downloadRecursiveObject(object, bucket, prefix, destination, resolvedRoot);
      if (line.kind === "info") downloaded += 1;
      lines.push(line);
    }
    lines.push({ kind: "info", text: `files download ${bucket}/${prefix} (${downloaded}/${objects.length} object(s) downloaded)` });
    this.deps.output(command, lines);
  }

  private async downloadRecursiveObject(
    object: Record<string, unknown>,
    bucket: string,
    prefix: string,
    destination: string,
    resolvedRoot: string,
  ): Promise<OutputLine> {
    const key = str(record(object).key);
    const target = key ? await recursiveDownloadTarget(key, prefix, destination, resolvedRoot) : null;
    if (!target) {
      return { kind: "error", text: `files download failed: ${key || "(missing key)"}: refusing a key outside the destination root` };
    }
    try {
      const out = record(await this.deps.request("files.download", { key, bucket, dest: target }, FILES_TRANSFER_TIMEOUT)) as DownloadReply;
      return { kind: "info", text: `files download ✓ ${out.key ?? key} → ${out.dest ?? target}` };
    } catch (error) {
      return { kind: "error", text: `files download failed: ${key}: ${errText(error)}` };
    }
  }

  private async list(rest: string[], command: string): Promise<void> {
    const bucket = bucketValue(rest);
    if (!bucket) {
      return this.deps.output(command, [{ kind: "error", text: "files list: name the bucket — /files list --bucket <bucket> [--prefix P]" }]);
    }
    const prefix = optionValue(rest, "--prefix") ?? "";
    try {
      const out = record(await this.deps.request("files.list", { bucket, prefix }, FILES_TRANSFER_TIMEOUT)) as ListReply;
      const objects = Array.isArray(out.objects) ? out.objects : [];
      const lines = objects.map((object) => ({ kind: "info" as const, text: fileObjectText(object) }));
      this.deps.output(command, [{ kind: "info", text: `files list ${out.bucket ?? bucket} (${objects.length} object(s))` }, ...lines]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `files list failed: ${errText(error)}` }]);
    }
  }

  /** `/palette`: VS Code's own command palette, on R4's commands. */
  async palette(): Promise<void> {
    if (this.deps.openPalette) await this.deps.openPalette();
    else this.deps.output("/palette", [{ kind: "error", text: "the command palette is not available here" }]);
  }
}
