/**
 * One small handler per legacy event type (`{"event": {type, message,
 * data}}`). The same table reads the session's wire and a sub-agent's event
 * log, whose rows are these events stored (subagent.ts).
 */

import { type Rec } from "../view/fields";
import { agentResult, agentSpawn } from "./agents";
import { classifyError } from "./errors";
import { turnOpened } from "./session";
import { type Projection, type Thread, count, firstLine, text } from "./state";
import { startRound } from "./closing";
import { argsTextOf, isExecutorEcho, primaryArgOf, todoCall, toolBlocked, toolResult, toolStart } from "./tools";
import { addError, addNotice, appendText, appendThinking, endText, endThinking, setContext } from "./turn";

export type EventHandler = (p: Projection, thread: Thread, at: number, data: Rec, message: string) => void;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** `thinking` is surfaced for two kinds only (bridge_server
 * `_SURFACED_THINKING_KINDS`): the retrieval line and the model-scale notice. */
const thinking: EventHandler = (p, thread, at, data, message) => {
  if (data.kind === "context_pack") setContext(p, thread, at, { passages: plural(count(data.n), "passage") }, "");
  else if (data.kind === "model_scale") addNotice(p, thread, at, firstLine(message));
};

function skillsPart(data: Rec): string {
  const skills = Array.isArray(data.selected_skills) ? data.selected_skills.filter((name) => typeof name === "string") : [];
  return skills.length > 0 ? `skills ${skills.join(", ")}` : "";
}

/** One record per model call; the context line changes only when the
 * numbers do. `callable_tools`/`wire_tools` are what the request carried. */
const toolSelection: EventHandler = (p, thread, at, data, message) => {
  const callable = count(data.callable_tools ?? data.candidate_tools);
  const wire = count(data.wire_tools ?? data.available_tools);
  setContext(p, thread, at, { skills: skillsPart(data), tools: `${callable}/${wire} tools` }, message);
};

const responseChunk: EventHandler = (p, thread, at, _data, message) => {
  if (message === "") return;
  thread.streamed = true;
  appendText(p, thread, at, message);
};

/** A round's closing text. The bridge forwards it only when the round
 * streamed nothing; an event log stores it after the chunks too. */
const responseDone: EventHandler = (p, thread, at, _data, message) => {
  if (!thread.streamed) appendText(p, thread, at, message);
  endText(p, thread, at);
};

const toolCall: EventHandler = (p, thread, at, data) => {
  const callId = text(data.tool_call_id);
  const name = text(data.name);
  toolStart(p, thread, at, callId, name, primaryArgOf(data.arguments), argsTextOf(data.arguments));
  todoCall(p, thread, at, callId, name, data.arguments);
};

/** The executor's error line repeats in the `tool_result` that follows; any
 * other error is a row of its own. */
const errorEvent: EventHandler = (p, thread, at, _data, message) => {
  if (isExecutorEcho(message)) return;
  addError(p, thread, at, classifyError({ message }), firstLine(message));
};

export const EVENT_HANDLERS: Readonly<Record<string, EventHandler>> = {
  turn_opened: (p, thread, at, data) => {
    if (thread === p.main) turnOpened(p, at, data);
  },
  thinking,
  tool_selection: toolSelection,
  response_start: (_p, thread, at) => {
    thread.streamed = false;
    startRound(thread, at);
  },
  response_chunk: responseChunk,
  response_done: responseDone,
  reasoning_delta: (p, thread, at, _data, message) => appendThinking(p, thread, at, message),
  reasoning_done: (p, thread, at) => endThinking(p, thread, at),
  tool_call: toolCall,
  tool_result: toolResult,
  tool_blocked: toolBlocked,
  tools_disabled: (p, thread, at, _data, message) => addNotice(p, thread, at, firstLine(message)),
  context_compact: (p, thread, at, _data, message) => addNotice(p, thread, at, firstLine(message) || "context compacted"),
  agent_spawn: agentSpawn,
  agent_result: (p, _thread, at, data, message) => agentResult(p, at, data, message),
  error: errorEvent,
};
