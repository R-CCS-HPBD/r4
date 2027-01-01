/**
 * The Workflows page's rows (2026-12-30): the registered workflows on a
 * page of their own (`/workflow`, `/workflows`, `/workflow list`), grouped
 * by what they have to do with the session's project. Before, `/skills`
 * and `/mcp` opened the Library with every workflow in it and `/workflow`
 * opened Tasks; the list was every workflow the caller may see, in one
 * group, whatever project it was made for. "Run workflow" (`/run`) lists
 * the same rows.
 *
 * Pure: the `workflow.list` reply in, rows out. It never throws; a reply
 * of the wrong shape gives [].
 *
 * ## What a workflow has to do with a project
 *
 * The catalog has no project field. The one fact it gives is the row's
 * `access` list: an entry `project:<id>` shares the workflow with that
 * project (ADR-080). So, for the session's project `P` (none when it is
 * "" or `default`: nothing is shared with the default bucket):
 *
 * | Group | A row is listed there when |
 * |---|---|
 * | `project` "This project" | `access` names `project:P` |
 * | `system` "System" | else, `scope` is `system` |
 * | `elsewhere` "Other projects" | else, `P` is a project and `access` names other projects |
 * | `shared` "Shared with you" | else, `shared === true` |
 * | `yours` "Yours" | else |
 *
 * The rows of `elsewhere` are folded away: one row stands for them (`2
 * workflows folded`, a title short enough for the title column) and names
 * them in its detail, so a typed filter still
 * finds a folded workflow by its name. Enter on that row (`OTHERS_ID`)
 * lists them; Enter on it again folds them.
 *
 * A row is `workflowRow` of `library.ts` with its group set; the right
 * column of a row of `elsewhere` names its projects.
 */

import { SEP, plural } from "../../../../r4-console-core/src/render/index";
import { oneLine } from "../sessions/entry";
import { workflowItems } from "./library";
import type { PickerGroup, PickerItem } from "./types";

export type WorkflowGroup = "project" | "yours" | "shared" | "system" | "elsewhere";

export const WORKFLOW_GROUPS: readonly PickerGroup[] = [
  { key: "project", title: "This project" },
  { key: "yours", title: "Yours" },
  { key: "shared", title: "Shared with you" },
  { key: "system", title: "System" },
  { key: "elsewhere", title: "Other projects" },
];
export const WORKFLOWS_EMPTY = "no workflows yet";
/** The row that stands for the workflows of other projects. */
export const OTHERS_ID = "workflows-fold:elsewhere";

const PROJECT_ACCESS = "project:";
const ORDER: readonly string[] = WORKFLOW_GROUPS.map((group) => group.key);

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The session's project as a share target; "" when it has none. */
export function shareProject(project: string): string {
  const name = project.trim();
  return name === "default" ? "" : name;
}

/** The projects a row is shared with, in the order given. */
export function projectsOf(entry: Row): string[] {
  const access = Array.isArray(entry.access) ? entry.access : [];
  return access
    .filter((one): one is string => typeof one === "string" && one.startsWith(PROJECT_ACCESS))
    .map((one) => oneLine(one.slice(PROJECT_ACCESS.length)))
    .filter((one) => one !== "");
}

/** The group of a catalog row for the session's project (see the table). */
export function workflowGroup(entry: Row, project: string): WorkflowGroup {
  const projects = projectsOf(entry);
  const here = shareProject(project);
  if (here !== "" && projects.includes(here)) return "project";
  if (entry.scope === "system") return "system";
  if (here !== "" && projects.length > 0) return "elsewhere";
  return entry.shared === true ? "shared" : "yours";
}

/** One catalog entry as `[row id, group, projects]`, read as `library.ts`
 * reads it; null for an entry `workflowItems` skips. */
function placed(entry: unknown, project: string): { id: string; group: WorkflowGroup; projects: string[] } | null {
  if (!isRow(entry)) return null;
  const id = workflowItems({ workflows: [entry] })[0]?.id;
  return id === undefined ? null : { id, group: workflowGroup(entry, project), projects: projectsOf(entry) };
}

function byGroup(a: PickerItem, b: PickerItem): number {
  return ORDER.indexOf(a.group) - ORDER.indexOf(b.group);
}

/** The row that stands for `rows` of other projects, folded or not. */
function foldRow(rows: readonly PickerItem[], all: boolean): PickerItem {
  const names = rows.map((row) => row.title).join(", ");
  return {
    id: OTHERS_ID,
    group: "elsewhere",
    title: `${plural(rows.length, "workflow", "workflows")} ${all ? "listed" : "folded"}`,
    detail: all ? "enter folds them away" : `enter lists them${SEP}${names}`,
    right: "",
    extra: true,
  };
}

/** The rows of the Workflows page for the session's `project`; `all`: the
 * workflows of other projects are listed, not folded. */
export function workflowPageItems(reply: unknown, project: string, all: boolean): PickerItem[] {
  const entries = isRow(reply) && Array.isArray(reply.workflows) ? reply.workflows : [];
  const where = new Map<string, { group: WorkflowGroup; projects: string[] }>();
  for (const entry of entries) {
    const one = placed(entry, project);
    if (one !== null && !where.has(one.id)) where.set(one.id, one);
  }
  const rows = workflowItems(reply)
    .map((item): PickerItem => {
      const at = where.get(item.id);
      const group = at?.group ?? "yours";
      return { ...item, group, right: group === "elsewhere" ? (at?.projects ?? []).join(", ") : item.right };
    })
    .sort(byGroup);
  const others = rows.filter((row) => row.group === "elsewhere");
  if (others.length === 0) return rows;
  const kept = all ? rows : rows.filter((row) => row.group !== "elsewhere");
  return [...kept, foldRow(others, all)];
}
