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

/** The lines under an approval's preview (parity row G05, 2026-12-24; the
 * classic card shows all three, the projection kept only the fence reason):
 * who asks, when it is not the lead agent; why no answer covers the
 * session, for a tool that is never approved for one; why this call is
 * asked on its own, for a fenced one. They are the parts of `Ask.reason`,
 * joined as the reasons a deployment sends are (` · `): the renderer draws
 * the reason as one wrapped text. */
function approvalReason(request: Rec): string {
  const agent = text(request.agent);
  const fence = text(request.fence_reason);
  return [
    agent ? `asked by ${agent}` : "",
    request.risk_tier === "never_auto" ? "never approved for the session: you answer this one each time" : "",
    fence ? `fenced: ${fence} (this call only)` : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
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
  // 2026-12-25: with neither a diff nor arguments (a gate, a bridge that
  // sends no envelope) the description is all there is to read: whole, as
  // the preview, because a card shows a prompt cut to one line and pages a
  // preview.
  // `_approval_preview` puts the server-computed unified diff on the legacy
  // request; the canonical envelope carries the edit arguments, not that diff.
  const preview = text(request.diff) || previewOf(args) || text(request.description);
  if (preview) ask.preview = preview;
  const reason = approvalReason(request);
  if (reason) ask.reason = reason;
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

/** The console's `ask_user_response`; a null answer dismissed the question.
 * The Ask ends `expired` with `dismissed: true` (UX review 2026-12-30,
 * web-next-rubric-12: the thread recorded the user's own dismissal as
 * `→ expired`, the word for a question that ran out). */
export function askUserResponse(p: Projection, at: number, response: Rec): void {
  const askId = `question:${wireId(response.id)}`;
  const track = own(p.asks, askId);
  if (!track) return;
  delete p.asks[askId];
  const answered = typeof response.answer === "string";
  if (answered) emit(p, at, "ask.resolve", { askId, answer: response.answer });
  else emit(p, at, "ask.resolve", { askId, state: "expired", dismissed: true });
  const close: Rec = answered ? { state: "ok", patch: { body: response.answer } } : { state: "stopped" };
  emit(p, at, "block.close", { blockId: track.blockId, ...close });
  syncRunState(p, at);
}
