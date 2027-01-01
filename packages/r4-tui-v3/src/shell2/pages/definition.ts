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
 * the run form; `v` / `V` step through the versions the server lists; `c`
 * lists the registered files (2026-12-30), where Enter reads one.
 * 2026-12-25 (audits WJ-12, WJ-16): `.` lists those and what has no key:
 * the registered code (`code.ts`) and the export. The page says where the
 * last export was saved: the footer's toast cuts a long path.
 */

import { safeText, span } from "../../../../r4-console-core/src/render/index";
import { type CardRow, type CardTone, workflowCardRows } from "../../lib/workflow-card-rows";
import type { WorkflowDefinitionDetail } from "../../lib/workflow-def-types";
import { pageActionRow } from "./row-actions";
import type { DocLine, PickerItem } from "./types";

type Rec = Record<string, unknown>;

/** The keys of the page beside scrolling. */
export const DEFINITION_KEYS = { run: "r", nextVersion: "v", previousVersion: "V", code: "c" } as const;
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

/** What the classic card says of `r`: there it fills the composer, here it
 * opens the run form (2026-12-25). */
const CLASSIC_RUN = /^( *r {2})puts this line in the composer(?:: fill each value after "=", then Enter)?/u;

function lineOf(row: CardRow): DocLine {
  return [span(safeText(row.text.replace(CLASSIC_RUN, "$1opens the run form")), TONE[row.tone])];
}

/** The classic card's line that starts a run. */
const TRIGGER_LINE = /^( *)\/workflow trigger (\S+).*$/u;
/** What follows the `/run` line of the page. */
export const RUN_HINT = "  r  opens the run form too: fill in its fields, then start the run";

/** "how to run" in shell2's words (2026-12-30, UX review rubric-16): the
 * classic card shows `/workflow trigger name@v` and its flags, while the
 * command that starts a workflow here is `/run name@v`, whose form has the
 * parameters and the input files. One name for starting one. */
export function howToRunRows(rows: readonly CardRow[]): CardRow[] {
  const start = rows.findIndex((row) => row.tone === "accent" && row.text === "how to run");
  const after = rows.findIndex((row, index) => index > start && row.tone === "accent");
  const end = after < 0 ? rows.length : after;
  const trigger = start < 0 ? undefined : rows.slice(start + 1, end).find((row) => TRIGGER_LINE.test(row.text));
  if (trigger === undefined) return [...rows];
  const run: CardRow = { text: trigger.text.replace(TRIGGER_LINE, "$1/run $2"), tone: "bright" };
  return [...rows.slice(0, start + 1), run, { text: RUN_HINT, tone: "dim" }, ...rows.slice(end)];
}

/** The card names its files; what reads one stands under their heading.
 * 2026-12-30: `c` lists them (they could only be reached through `.`, so
 * the names on the page looked like rows and were none). */
export const CODE_HINT = "  c lists these files: enter on one reads it";

function withCodeHint(row: CardRow, files: number): DocLine[] {
  const heads = files > 0 && row.tone === "accent" && row.text.startsWith("code (");
  return heads ? [lineOf(row), [span(CODE_HINT, "dim")]] : [lineOf(row)];
}

/** The card's rows as document lines `width` columns wide. `saved`: what
 * the last export of this workflow said; "" for none. */
export function definitionLines(detail: WorkflowDefinitionDetail, width: number, saved = ""): DocLine[] {
  const files = detail.files?.length ?? 0;
  const card = howToRunRows(workflowCardRows(detail, { width: Math.max(20, width - 2), expanded: null, cursor: 0 }));
  const rows = card.flatMap((row) => withCodeHint(row, files));
  return saved === "" ? rows : [[span(safeText(saved), "done")], [], ...rows];
}

/** What `.` offers on the page: the page's keys, and what has none. */
export function definitionActionRow(name: string, version: string, detail: WorkflowDefinitionDetail | null): PickerItem | null {
  if (detail === null) return null;
  const code = (detail.files?.length ?? 0) > 0 ? ["code"] : [];
  const versions = definitionVersions(detail).length > 1 ? ["next", "previous"] : [];
  return pageActionRow("definition", version === "" ? name : `${name}@${version}`, safeText(name), ["run", ...code, ...versions, "export"]);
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
