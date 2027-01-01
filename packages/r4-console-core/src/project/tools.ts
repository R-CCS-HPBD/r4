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
import { isStateChangeTool } from "../lib/ghost-gate";
import { isWriteFamilyTool } from "../lib/modified-files";
import { parseToolArgs } from "../lib/tool-args";
import { recordEdit } from "./edits";
import { type OpenTool, type Projection, type Thread, blockId, count, emit, firstLine, text } from "./state";
import { isTodoTool, parseTodos, setTodos } from "./todos";
import { endText, endThinking, ensureTurn } from "./turn";

/** Calls another block stands for: a spawn is drawn as its task block, a
 * question as its ask block ("one owner per object", plan principle 3).
 * Their tool block is added only if the call fails. */
function standsElsewhere(name: string): boolean {
  return name === "ask_user" || name.endsWith("agent_spawn") || isTodoTool(name);
}

/** A to-do call stands elsewhere only once its list became the plan block
 * (`todos.ts`); one whose arguments held no list keeps its tool row. */
function staysHidden(tool: OpenTool): boolean {
  return !isTodoTool(tool.name) || tool.replaced === true;
}

/** The legacy `tool_call` of a `todo_write`: its list is the turn's plan
 * block (parity row G15, 2026-12-24). */
export function todoCall(p: Projection, thread: Thread, at: number, callId: string, name: string, rawArguments: unknown): void {
  const items = isTodoTool(name) ? parseTodos(rawArguments) : null;
  if (!items) return;
  setTodos(p, thread, at, ensureTurn(p, thread, at), items);
  const tool = thread.tools.findLast((open) => (callId ? open.callId === callId : open.name === name));
  if (tool) tool.replaced = true;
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

/** The arguments text an emitter carries is cut at this many UTF-16 units. */
export const ARGS_MAX = 4000;

/** One argument as text: a string as it is, anything else as compact JSON. */
function argValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function cutArgs(full: string): string {
  if (full.length <= ARGS_MAX) return full;
  // A cut inside a surrogate pair leaves no half character.
  const kept = full.slice(0, ARGS_MAX).replace(/[\uD800-\uDBFF]$/u, "");
  return `${kept}\n… ${full.length - kept.length} more chars`;
}

/** The arguments of a call as display text (2026-12-14: an expanded tool
 * block shows the call, then the result). One string argument is its
 * value (the whole command, the whole code); several are `key: value`
 * lines in the object's order, a value that is not a string as compact
 * JSON. Empty and null values are left out. "" when there is none. */
export function argsTextOf(rawArguments: unknown): string {
  const args = parseToolArgs(rawArguments) as Rec;
  const entries = Object.entries(args).filter(([, value]) => value !== null && value !== undefined && value !== "");
  const [only] = entries;
  if (entries.length === 1 && only && typeof only[1] === "string") return cutArgs(only[1]);
  return cutArgs(entries.map(([key, value]) => `${key}: ${argValue(value)}`).join("\n"));
}

/** The `tool` field of a block: the arguments text only when there is one. */
function toolFields(tool: OpenTool): Rec {
  const fields: Rec = { name: tool.name, primaryArg: tool.primaryArg };
  if (tool.args !== "") fields.args = tool.args;
  return fields;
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
  const block = { id: tool.blockId, turnId, kind: "tool", tool: toolFields(tool) };
  emit(p, at, "block.add", { block });
}

/** The second announcement of a call: what it adds (the primary argument,
 * the arguments text) is patched in; nothing new, nothing emitted. */
function refillArg(p: Projection, at: number, tool: OpenTool, primaryArg: string, args: string): void {
  const next = { primaryArg: primaryArg || tool.primaryArg, args: args || tool.args };
  if (next.primaryArg === tool.primaryArg && next.args === tool.args) return;
  Object.assign(tool, next);
  if (!tool.shown) return;
  emit(p, at, "block.patch", { blockId: tool.blockId, patch: { tool: toolFields(tool) } });
}

/** A call was announced (either line). Idempotent by call id. */
export function toolStart(p: Projection, thread: Thread, at: number, callId: string, name: string, primaryArg: string, args = ""): void {
  const index = callId ? findTool(thread, callId, name) : -1;
  if (index >= 0) {
    refillArg(p, at, thread.tools[index] as OpenTool, primaryArg, args);
    return;
  }
  ensureTurn(p, thread, at);
  endThinking(p, thread, at);
  endText(p, thread, at);
  const tool: OpenTool = { blockId: "", callId, name, primaryArg, args, shown: false };
  thread.tools.push(tool);
  if (!standsElsewhere(name)) addToolBlock(p, thread, at, tool);
}

/** Take the open call a result belongs to; a result with no announced call
 * (an event-log page that starts mid-call) gets its block now. */
function takeTool(p: Projection, thread: Thread, at: number, data: Rec, mustShow: boolean): OpenTool {
  const callId = text(data.tool_call_id);
  const name = text(data.name);
  const index = findTool(thread, callId, name);
  const tool = index >= 0 ? (thread.tools.splice(index, 1)[0] as OpenTool) : { blockId: "", callId, name, primaryArg: "", args: "", shown: false };
  const hidden = index >= 0 && !mustShow && standsElsewhere(name) && staysHidden(tool);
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
  const patch = { tool: { ...toolFields(tool), ...size }, body: result };
  emit(p, at, "block.close", { blockId: tool.blockId, state: "ok", patch });
  registerWrite(p, thread, at, tool);
  // G01 (2026-12-24): the edit and its diff, a row when the turn closes.
  if (isWriteFamilyTool(tool.name)) recordEdit(thread, tool, result);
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
  // The ghost gate's evidence (G14): a tool that changes state ran.
  if (data.status !== "cancelled" && isStateChangeTool(tool.name)) thread.facts.changed = true;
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
