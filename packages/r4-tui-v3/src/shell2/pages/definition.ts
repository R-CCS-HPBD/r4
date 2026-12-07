/**
 * The workflow definition page (shell2 parity D6, 2026-12-04): Enter on a
 * Library workflow shows what the classic Library card shows (meta, "how
 * to run", parameters, the step graph, the steps), read from
 * `workflow.package { workflow_name[, version] }` and drawn by the classic
 * card's own pure row builder (`../../lib/workflow-card-rows.ts`). Before,
 * Enter went straight to the run form: the graph and the trigger line were
 * not reachable in shell2.
 *
 * Pure: the reply in, document lines out. `r` (or Enter) on the page opens
 * the run form; `v` / `V` step through the versions the server lists.
 */

import { safeText, span } from "../../../../r4-console-core/src/render/index";
import { type CardRow, type CardTone, workflowCardRows } from "../../lib/workflow-card-rows";
import type { WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import type { DocLine } from "./types";

type Rec = Record<string, unknown>;

/** The keys of the page beside scrolling. */
export const DEFINITION_KEYS = { run: "r", nextVersion: "v", previousVersion: "V" } as const;
/** The footer label of `r`. */
export const DEFINITION_RUN_KEY = "r run";

const TONE: Readonly<Record<CardTone, DocLine[number]["style"] | undefined>> = {
  fg: undefined,
  dim: "dim",
  accent: "heading",
  bright: "bold",
};

/** The definition of a `workflow.package` reply, or null when it is not one. */
export function definitionOf(reply: unknown, name: string): WorkflowDefinitionDetail | null {
  if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return null;
  const wire = reply as Rec;
  const workflowName = typeof wire.workflow_name === "string" && wire.workflow_name !== "" ? wire.workflow_name : name;
  return { ...(wire as unknown as WorkflowDefinitionDetail), workflow_name: workflowName };
}

function lineOf(row: CardRow): DocLine {
  return [span(safeText(row.text), TONE[row.tone])];
}

/** The card's rows as document lines `width` columns wide. */
export function definitionLines(detail: WorkflowDefinitionDetail, width: number): DocLine[] {
  return workflowCardRows(detail, { width: Math.max(20, width - 2), expanded: null, cursor: 0 }).map(lineOf);
}

/** The versions the server lists for the definition (`versions[].version`
 * or plain strings), newest as sent. */
export function definitionVersions(detail: WorkflowDefinitionDetail): string[] {
  const list = (detail as unknown as Rec).versions;
  if (!Array.isArray(list)) return [];
  return list
    .map((one) => (typeof one === "string" ? one : typeof (one as Rec)?.version === "string" ? ((one as Rec).version as string) : ""))
    .filter((one) => one !== "");
}
