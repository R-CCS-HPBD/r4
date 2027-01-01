/**
 * The research plan `/project plan` saved (2026-12-25, teams RES-1):
 * `<config home>/projects-data/<project>/research_plan.json`, written by
 * `r4 project plan` (`save_research_plan`). The classic reader
 * (`lib/r4-project-path.ts`) answers null for a file it cannot read too; a
 * page must not say `no plan` of a plan that is there.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { projectDataDir } from "../../lib/r4-project-path";
import { isRec } from "./read";

export const PLAN_FILE = "research_plan.json";

function isMissing(error: unknown): boolean {
  return isRec(error) && (error as { code?: unknown }).code === "ENOENT";
}

/** The saved plan, null when there is none; rejects when it is unreadable. */
export async function readPlanFile(project: string): Promise<unknown> {
  // An id is one directory name; anything else names no plan of ours.
  if (project === "" || project !== path.basename(project) || project.startsWith("..")) return null;
  const body = await readFile(path.join(projectDataDir(project), PLAN_FILE), "utf8").catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (body === null) return null;
  const plan = parsed(body);
  if (!isRec(plan)) throw new Error(`the saved plan is not readable: ${PLAN_FILE} is not a plan`);
  return plan;
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
