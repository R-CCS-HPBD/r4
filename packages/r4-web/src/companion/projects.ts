/**
 * The projects the signed-in person can choose from: `GET /gw/projects`
 * (umrs/src/umrs/api/projects.py `list_my_projects`). `projects` are the rows
 * the person owns (an admin: every row), `memberships` the ids of the
 * projects the person is a member of; the choice is both.
 */

import { httpFailure } from "./format";
import { accountFetch } from "./gateway";

export interface ProjectChoice {
  id: string;
  /** "" when the project has no name of its own, or only its id is known. */
  name: string;
}

interface ProjectRow {
  project_id?: unknown;
  name?: unknown;
  retired_at?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function rowChoice(row: ProjectRow | null): ProjectChoice | null {
  const id = text(row?.project_id);
  if (!id || row?.retired_at) return null;
  return { id, name: text(row?.name) };
}

/** The choices of one answer, by id, each once; rows first (they carry names). */
export function parseProjects(body: unknown): ProjectChoice[] {
  const answer = (body ?? {}) as { projects?: unknown; memberships?: unknown };
  const choices = new Map<string, ProjectChoice>();
  for (const row of list(answer.projects)) {
    const choice = rowChoice(row as ProjectRow | null);
    if (choice && !choices.has(choice.id)) choices.set(choice.id, choice);
  }
  for (const member of list(answer.memberships)) {
    const id = text(member);
    if (id && !choices.has(id)) choices.set(id, { id, name: "" });
  }
  return [...choices.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchProjects(): Promise<ProjectChoice[]> {
  const response = await accountFetch("/gw/projects");
  if (!response.ok) throw await httpFailure(response);
  return parseProjects(await response.json());
}

/** How long one answer serves every page: a new project shows up after this. */
const FRESH_MS = 60_000;
let asked: { at: number; answer: Promise<ProjectChoice[]> } | null = null;

/** How the last request ended: the list, or "unavailable"; null before any ended. */
export type ProjectsOutcome = ProjectChoice[] | "unavailable" | null;
let outcome: ProjectsOutcome = null;

/**
 * What the last request found, so the next page starts with the same control
 * (the list, or the typed field) instead of changing kind once it is asked again.
 */
export function lastProjects(): ProjectsOutcome {
  return outcome;
}

/**
 * The person's projects. One request serves every title bar on the page and
 * the pages opened within a minute; a failed request is asked again next time.
 */
export function listMyProjects(now: number = Date.now()): Promise<ProjectChoice[]> {
  if (asked && now - asked.at < FRESH_MS) return asked.answer;
  const mine = { at: now, answer: fetchProjects() };
  asked = mine;
  mine.answer.then(
    (projects) => {
      if (asked === mine) outcome = projects;
    },
    () => {
      if (asked !== mine) return;
      asked = null;
      outcome = "unavailable";
    },
  );
  return mine.answer;
}

/** Another person may be signed in now: the next page asks again. */
export function forgetProjects(): void {
  asked = null;
  outcome = null;
}
