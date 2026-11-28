/**
 * Tool call ↔ result pairing (the UX-C2 spike, findings in the README).
 *
 * A call is announced twice, a control envelope (`tool_call_start`: a
 * one-argument summary, often empty) and then the legacy `tool_call` event
 * (the arguments as a JSON string); both carry `tool_call_id`. It ends with
 * a legacy `tool_result` or `tool_blocked`, each preceded by a
 * `tool_call_end` envelope built from that same line (it says only `done`,
 * `error` or `cancelled`, so it cannot tell blocked from failed). So: the first
 * announcement adds the block, the second fills the primary argument, and
 * the legacy end line closes it. A line without a call id pairs with the
 * oldest open call of the same tool name.
 */

import { type Rec } from "../view/fields";
import { isWriteFamilyTool } from "../lib/modified-files";
import { parseToolArgs } from "../lib/tool-args";
import { type OpenTool, type Projection, type Thread, blockId, count, emit, firstLine, text } from "./state";
import { endText, endThinking, ensureTurn } from "./turn";

/** Calls another block stands for: a spawn is drawn as its task block, a
 * question as its ask block ("one owner per object", plan principle 3).
 * Their tool block is added only if the call fails. */
function standsElsewhere(name: string): boolean {
  return name === "ask_user" || name.endsWith("agent_spawn");
}

/** Argument keys in the order they name what a call is about. */
const PRIMARY_KEYS = ["command", "code", "pattern", "query", "q", "url", "path", "file_path", "task", "question"];

/** The primary argument of a call, from the `arguments` JSON string of the
 * legacy `tool_call` event: the first line of the first key that names it,
 * else of the first string argument. */
export function primaryArgOf(rawArguments: unknown): string {
  const args = parseToolArgs(rawArguments) as Rec;
  const named = PRIMARY_KEYS.map((key) => args[key]).find((value) => typeof value === "string" && value !== "");
  const first = named ?? Object.values(args).find((value) => typeof value === "string" && value !== "");
  return firstLine(text(first));
}

/** `40 lines`, or `9 chars` for a one-line result. `chars` is the size of
 * the full result when the wire names it (`result_chars`). */
export function resultSizeOf(result: string, chars: number): string {
  const lines = result.replace(/\n+$/, "").split("\n").length;
  if (lines > 1) return `${lines} lines`;
  return `${chars || result.length} chars`;
}

function findTool(thread: Thread, callId: string, name: string): number {
  if (callId) return thread.tools.findIndex((tool) => tool.callId === callId);
  return thread.tools.findIndex((tool) => tool.name === name);
}

/** The newest open call of that tool name (an approval names no call id). */
export function newestToolNamed(thread: Thread, name: string): OpenTool | undefined {
  return thread.tools.findLast((tool) => tool.name === name && tool.shown);
}

function addToolBlock(p: Projection, thread: Thread, at: number, tool: OpenTool): void {
  const turnId = ensureTurn(p, thread, at);
  tool.blockId = tool.callId ? `${turnId}:tool:${tool.callId}` : blockId(thread, "tool");
  tool.shown = true;
  const block = { id: tool.blockId, turnId, kind: "tool", tool: { name: tool.name, primaryArg: tool.primaryArg } };
  emit(p, at, "block.add", { block });
}

function refillArg(p: Projection, at: number, tool: OpenTool, primaryArg: string): void {
  if (primaryArg === "" || primaryArg === tool.primaryArg) return;
  tool.primaryArg = primaryArg;
  if (!tool.shown) return;
  emit(p, at, "block.patch", { blockId: tool.blockId, patch: { tool: { name: tool.name, primaryArg } } });
}

/** A call was announced (either line). Idempotent by call id. */
export function toolStart(p: Projection, thread: Thread, at: number, callId: string, name: string, primaryArg: string): void {
  const index = callId ? findTool(thread, callId, name) : -1;
  if (index >= 0) {
    refillArg(p, at, thread.tools[index] as OpenTool, primaryArg);
    return;
  }
  ensureTurn(p, thread, at);
  endThinking(p, thread, at);
  endText(p, thread, at);
  const tool: OpenTool = { blockId: "", callId, name, primaryArg, shown: false };
  thread.tools.push(tool);
  if (!standsElsewhere(name)) addToolBlock(p, thread, at, tool);
}

/** Take the open call a result belongs to; a result with no announced call
 * (an event-log page that starts mid-call) gets its block now. */
function takeTool(p: Projection, thread: Thread, at: number, data: Rec, mustShow: boolean): OpenTool {
  const callId = text(data.tool_call_id);
  const name = text(data.name);
  const index = findTool(thread, callId, name);
  const tool = index >= 0 ? (thread.tools.splice(index, 1)[0] as OpenTool) : { blockId: "", callId, name, primaryArg: "", shown: false };
  const hidden = index >= 0 && !mustShow && standsElsewhere(name);
  if (!tool.shown && !hidden) addToolBlock(p, thread, at, tool);
  return tool;
}

function stripPrefix(line: string, prefix: string): string {
  return line.startsWith(prefix) ? line.slice(prefix.length).trim() : line;
}

/** `fit_out/report.md` → figure or file. */
function artifactKind(path: string): string {
  return /\.(png|jpe?g|gif|svg|pdf|webp)$/i.test(path) ? "figure" : "file";
}

/** A write tool that succeeded produced a file: register it. */
function registerWrite(p: Projection, thread: Thread, at: number, tool: OpenTool): void {
  if (!isWriteFamilyTool(tool.name) || tool.primaryArg === "") return;
  const producedBy: Rec = thread.taskId ? { turnId: thread.turnId, taskId: thread.taskId } : { turnId: thread.turnId };
  const artifact = { id: `file:${tool.primaryArg}`, kind: artifactKind(tool.primaryArg), title: tool.primaryArg, ref: tool.primaryArg, producedBy };
  emit(p, at, "artifact.add", { artifact });
}

function closeOk(p: Projection, thread: Thread, at: number, tool: OpenTool, data: Rec): void {
  const result = text(data.result);
  const size: Rec = { resultSize: resultSizeOf(result, count(data.result_chars)) };
  if (data.result_truncated === true) size.truncated = true;
  const patch = { tool: { name: tool.name, primaryArg: tool.primaryArg, ...size }, body: result };
  emit(p, at, "block.close", { blockId: tool.blockId, state: "ok", patch });
  registerWrite(p, thread, at, tool);
}

const FAILED_STATUSES = ["error", "failed", "fail"];

function closeFailed(p: Projection, at: number, tool: OpenTool, data: Rec, message: string): void {
  const summary = stripPrefix(firstLine(message), `Error executing ${tool.name}:`);
  const patch = { summary, body: text(data.result), error: { kind: "tool" } };
  emit(p, at, "block.close", { blockId: tool.blockId, state: "failed", patch });
}

/** Legacy `tool_result`: the call ended. `data.status` is absent for a
 * success, `error` when the executor failed, `cancelled` when the turn was
 * stopped under it. A failed call is never hidden. */
export function toolResult(p: Projection, thread: Thread, at: number, data: Rec, message: string): void {
  const failed = FAILED_STATUSES.includes(text(data.status));
  const tool = takeTool(p, thread, at, data, failed);
  if (!tool.shown) return;
  if (failed) closeFailed(p, at, tool, data, message);
  else if (data.status === "cancelled") emit(p, at, "block.close", { blockId: tool.blockId, state: "stopped" });
  else closeOk(p, thread, at, tool, data);
}

/** Legacy `tool_blocked`: policy refused the call; it has no result event. */
export function toolBlocked(p: Projection, thread: Thread, at: number, data: Rec, message: string): void {
  const tool = takeTool(p, thread, at, data, true);
  const summary = stripPrefix(firstLine(message), `Tool ${tool.name}`);
  emit(p, at, "block.close", { blockId: tool.blockId, state: "blocked", patch: { summary, error: { kind: "policy" } } });
}

/** An executor error is two lines: an `error` event with no call id, then
 * the `tool_result` that carries the same text. The first is the echo. */
export function isExecutorEcho(message: string): boolean {
  return message.startsWith("Error executing ");
}
