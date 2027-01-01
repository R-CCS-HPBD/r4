/**
 * The verbs of the sub-agent viewers (2026-12-25, audit AGENT-1, AGENT-2):
 * its Thread, its raw events (with the pages of a long log) and its facts.
 * Pure: `controller.ts` runs them.
 */

import { eventsTarget } from "./targets-agent";
import type { ViewerState } from "./types";
import type { ViewerVerb } from "./verbs";

const thread = (taskId: string): ViewerVerb => ({ id: "thread", label: "open its thread", run: { kind: "thread", taskId } });

function copy(id: string, label: string, text: string, done: string): ViewerVerb[] {
  return text === "" ? [] : [{ id, label, run: { kind: "copy", text, done } }];
}

function agentVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "agent") return [];
  const base = { sid: target.sid, taskId: target.taskId, title: target.title, agentId: target.agentId };
  const agent = state.load.phase === "ready" && state.load.content.kind === "agent" ? state.load.content.agent : undefined;
  return [
    thread(target.agentId),
    { id: "events", label: "raw events", run: { kind: "open", target: eventsTarget(base) } },
    ...copy("copy", "copy session id", agent?.sessionId ?? "", `copied ${agent?.sessionId}`),
    ...copy("prompt", "copy system prompt", agent?.systemPrompt ?? "", "copied the system prompt"),
  ];
}

function eventVerbs(state: ViewerState): ViewerVerb[] {
  const target = state.target;
  if (target.kind !== "agentlog") return [];
  const log = state.load.phase === "ready" && state.load.content.kind === "agentlog" ? state.load.content.log : undefined;
  const previous = target.trail.at(-1);
  const pages: ViewerVerb[] = [];
  if (log !== undefined && log.next !== null) {
    const page = { after: log.next, before: log.before + log.events.length };
    pages.push({ id: "next", label: "next page", run: { kind: "show", target: { ...target, page, trail: [...target.trail, target.page] } } });
  }
  if (previous !== undefined) pages.push({ id: "previous", label: "previous page", run: { kind: "show", target: { ...target, page: previous, trail: target.trail.slice(0, -1) } } });
  const facts: ViewerVerb = { id: "details", label: "details", run: { kind: "open", target: { kind: "agent", sid: target.sid, taskId: target.taskId, title: target.title, agentId: target.agentId } } };
  // Opened from the facts, Esc goes back to them.
  return [...pages, thread(target.agentId), ...(state.back?.target.kind === "agent" ? [] : [facts])];
}

/** The rows `verbs.ts` adds to `KIND_VERBS`. */
export const AGENT_KIND_VERBS = { agent: agentVerbs, agentlog: eventVerbs } as const;
