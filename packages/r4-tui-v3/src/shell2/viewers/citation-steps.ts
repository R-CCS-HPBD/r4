/**
 * The citations of one turn, to step through in the citation viewer
 * (2026-12-25, audit knowledge Ci4: the classic preview stepped with the
 * arrows), and what a citation row carries to its viewer. Pure.
 */

import { citationNotes } from "../../../../r4-console-core/src/lib/citation-mark";
import { type Artifact, type Block, type SessionView, turnsOf } from "../../../../r4-console-core/src/view/index";
import { tableGet } from "../../../../r4-console-core/src/view/state";
import type { ViewerTarget } from "./types";

export type CitationTarget = Extract<ViewerTarget, { kind: "citation" }>;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** The handles `citation.open` falls back on and the preview, from the
 * row's body (knowledge rows Ci1, Ci3). Controls never reach a target. */
export function citationHandles(block: Block | undefined): Partial<Pick<CitationTarget, "sourceId" | "projectId" | "preview">> {
  return Object.fromEntries(Object.entries(citationNotes(block?.body)).filter(([, value]) => value !== "" && !CONTROL.test(value)));
}

function targetOf(artifact: Artifact, block: Block): CitationTarget {
  return {
    kind: "citation",
    sid: artifact.sessionId,
    title: artifact.title === "" ? artifact.ref : artifact.title,
    artifactId: artifact.id,
    citeSid: artifact.ref,
    turnId: block.turnId,
    ...citationHandles(block),
  };
}

/** The turn a citation was opened from: its row's own, else the turn the
 * artifact names (a passage cited again later names the later turn). */
function turnOfTarget(view: SessionView, target: CitationTarget): string | undefined {
  if (target.turnId !== undefined) return target.turnId;
  return target.artifactId === undefined ? undefined : tableGet(view.artifacts, target.artifactId)?.producedBy?.turnId;
}

export interface CitationSteps {
  /** `2 of 5`: from 1. */
  at: number;
  of: number;
  previous?: CitationTarget;
  next?: CitationTarget;
}

/** The citations of the same turn around `target`, in the Thread's order;
 * undefined when it is no citation of a turn on hand, or the only one. */
export function citationSteps(view: SessionView, target: ViewerTarget): CitationSteps | undefined {
  if (target.kind !== "citation") return undefined;
  const turnId = turnOfTarget(view, target);
  const blocks = turnsOf(view).find((turn) => turn.id === turnId)?.blocks ?? [];
  const all = blocks.flatMap((block) => {
    const artifact = block.ref?.artifactId === undefined ? undefined : tableGet(view.artifacts, block.ref.artifactId);
    return artifact?.kind === "citation" ? [targetOf(artifact, block)] : [];
  });
  const index = all.findIndex((one) => one.artifactId === target.artifactId);
  if (index === -1 || all.length < 2) return undefined;
  const previous = all[index - 1];
  const next = all[index + 1];
  return { at: index + 1, of: all.length, ...(previous ? { previous } : {}), ...(next ? { next } : {}) };
}
