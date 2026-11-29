/**
 * Asks: tool approvals and `ask_user` questions.
 *
 * An approval is a state of its tool block (plan section 2.3, 80-C): the
 * block goes `waiting` and points at the Ask. The request names the tool
 * but no call id, so it pairs with the newest open call of that tool. A
 * question has its own `ask` block; the `ask_user` tool call behind it gets
 * no row of its own (tools.ts).
 */

import { type Rec } from "../view/fields";
import { type Projection, blockId, emit, firstLine, own, rec, syncRunState, text, wireId } from "./state";
import { newestToolNamed } from "./tools";
import { ensureTurn } from "./turn";

const APPROVAL_LABELS: Readonly<Record<string, (tool: string) => string>> = {
  once: () => "Yes, once",
  always: (tool) => `Yes, always for ${tool} this session`,
  reject: () => "No",
};
/** What a bridge that sends no option list accepts. */
const DEFAULT_APPROVAL_OPTIONS = ["once", "reject"];

function approvalOptions(options: unknown, tool: string): { id: string; label: string }[] {
  const ids = Array.isArray(options) ? options.filter((id) => typeof id === "string" && id !== "") : [];
  const list: string[] = ids.length > 0 ? ids : DEFAULT_APPROVAL_OPTIONS;
  return list.map((id) => ({ id, label: own(APPROVAL_LABELS, id)?.(tool) ?? id }));
}

/** What the user is asked to allow: the command, the code or the path. */
function previewOf(args: Rec): string {
  const named = [args.command, args.code, args.path, args.file_path, args.url].find((value) => typeof value === "string" && value !== "");
  if (typeof named === "string") return named;
  return Object.keys(args).length > 0 ? JSON.stringify(args) : "";
}

/** The control envelope comes first and is the only line with the arguments. */
export function approvalEnvelope(p: Projection, payload: Rec): void {
  const id = wireId(payload.request_id);
  if (id) p.approvalArgs[id] = rec(payload.arguments);
}

function approvalAsk(p: Projection, request: Rec, askId: string, tool: string): Rec {
  const args = own(p.approvalArgs, wireId(request.id)) ?? {};
  const ask: Rec = {
    id: askId,
    kind: "approval",
    prompt: text(request.description) || `Run ${tool}?`,
    options: approvalOptions(request.options, tool),
    allowNote: false,
  };
  // `_approval_preview` puts the server-computed unified diff on the legacy
  // request; the canonical envelope carries the edit arguments, not that diff.
  const preview = text(request.diff) || previewOf(args);
  if (preview) ask.preview = preview;
  if (text(request.fence_reason)) ask.reason = text(request.fence_reason);
  return ask;
}

/** The `approval_request` line the console answers. */
export function approvalRequest(p: Projection, at: number, request: Rec): void {
  const id = wireId(request.id);
  if (id === "") return;
  const askId = `approval:${id}`;
  const tool = text(request.tool);
  ensureTurn(p, p.main, at);
  const block = newestToolNamed(p.main, tool);
  const ask = approvalAsk(p, request, askId, tool);
  if (block) ask.blockId = block.blockId;
  emit(p, at, "ask.open", { ask });
  if (block) emit(p, at, "block.patch", { blockId: block.blockId, patch: { state: "waiting", ref: { askId } } });
  p.asks[askId] = { blockId: block ? block.blockId : null, own: false };
  delete p.approvalArgs[id];
  syncRunState(p, at);
}

/** The console's `approval_response`: the tool block runs again (a rejected
 * call then ends with `tool_blocked` or a failed result of its own). */
export function approvalResponse(p: Projection, at: number, response: Rec): void {
  const askId = `approval:${wireId(response.id)}`;
  const track = own(p.asks, askId);
  if (!track) return;
  delete p.asks[askId];
  emit(p, at, "ask.resolve", { askId, answer: text(response.decision) });
  if (track.blockId) emit(p, at, "block.patch", { blockId: track.blockId, patch: { state: "running" } });
  syncRunState(p, at);
}

function questionOptions(options: unknown): { id: string; label: string }[] {
  const labels = Array.isArray(options) ? options.filter((label) => typeof label === "string" && label !== "") : [];
  return labels.map((label: string) => ({ id: label, label }));
}

/** `ask_user_request`: an `ask` block in the turn and an open question. */
export function askUserRequest(p: Projection, at: number, request: Rec): void {
  const id = wireId(request.id);
  if (id === "") return;
  const askId = `question:${id}`;
  const prompt = text(request.question);
  const turnId = ensureTurn(p, p.main, at);
  const block = blockId(p.main, "ask");
  emit(p, at, "block.add", { block: { id: block, turnId, kind: "ask", state: "waiting", summary: firstLine(prompt), ref: { askId } } });
  const ask = { id: askId, kind: "question", prompt, options: questionOptions(request.options), allowNote: false, blockId: block };
  emit(p, at, "ask.open", { ask });
  p.asks[askId] = { blockId: block, own: true };
  syncRunState(p, at);
}

/** The console's `ask_user_response`; a null answer dismissed the question. */
export function askUserResponse(p: Projection, at: number, response: Rec): void {
  const askId = `question:${wireId(response.id)}`;
  const track = own(p.asks, askId);
  if (!track) return;
  delete p.asks[askId];
  const answered = typeof response.answer === "string";
  if (answered) emit(p, at, "ask.resolve", { askId, answer: response.answer });
  else emit(p, at, "ask.resolve", { askId, state: "expired" });
  const close: Rec = answered ? { state: "ok", patch: { body: response.answer } } : { state: "stopped" };
  emit(p, at, "block.close", { blockId: track.blockId, ...close });
  syncRunState(p, at);
}
