/**
 * The verbs that step between the citations of a turn, and the one that
 * clears the side questions (2026-12-25; audit Ci4, chat G33). Pure.
 */

import type { CitationSteps, CitationTarget } from "./citation-steps";
import type { ViewerState } from "./types";
import type { ViewerVerb } from "./verbs";

function step(id: string, label: string, target: CitationTarget | undefined): ViewerVerb[] {
  return target === undefined ? [] : [{ id, label, run: { kind: "show", target } }];
}

/** `next` first: `.` then Enter walks through the answer's citations. */
export function citationVerbs(steps: CitationSteps | undefined): ViewerVerb[] {
  return [...step("next", "next citation", steps?.next), ...step("previous", "previous citation", steps?.previous)];
}

function btwVerbs(state: ViewerState): ViewerVerb[] {
  const asked = state.load.phase === "ready" && state.load.content.kind === "btw" ? state.load.content.asked : [];
  const newest = asked[0];
  const copy: ViewerVerb[] = newest?.state === "answered" ? [{ id: "copy", label: "copy newest answer", run: { kind: "copy", text: newest.text, done: "copied the answer" } }] : [];
  return asked.length === 0 ? [] : [...copy, { id: "clear", label: "clear these questions", run: { kind: "clearAsked" } }];
}

/** The row `verbs.ts` adds to `KIND_VERBS`. */
export const BTW_KIND_VERBS = { btw: btwVerbs } as const;
