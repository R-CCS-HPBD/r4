/**
 * What `.` offers on the Research page (2026-12-25; teams RES-3, RES-4).
 * Pure: a row in, the rows of the Actions page out; an action row back to
 * what it does. Work is started by the `/project …` command and by nothing
 * else: the page hands the line over, it calls no start verb itself.
 */

import { CONFIRMS } from "./changes";
import type { PickerItem } from "./types";

export type ResearchAct =
  /** Run the line now (it was asked on its row). */
  | { kind: "run"; line: string }
  /** Words for the composer; the person finishes or sends them. */
  | { kind: "draft"; text: string; as: "command" | "question" }
  /** Ask once more over these rows. */
  | { kind: "confirm"; items: PickerItem[] }
  | { kind: "projects" }
  | { kind: "none" };

export interface ActionContext {
  project: string;
  goal: string;
}

interface Spec {
  title: string;
  detail: (row: PickerItem, ctx: ActionContext) => string;
  right: string;
  act: (row: PickerItem, ctx: ActionContext) => ResearchAct;
}

/** An argument of a `/project` line; one with a blank is quoted. */
export function lineArg(value: string): string {
  return /[\s"']/u.test(value) ? `"${value.replace(/"/gu, '\\"')}"` : value;
}

const command = (verb: string, tail = "") => (_row: PickerItem, ctx: ActionContext): string => `/project ${verb} ${lineArg(ctx.project)}${tail}`;
const runs = (verb: string, tail = "") => (row: PickerItem, ctx: ActionContext): ResearchAct => ({ kind: "run", line: command(verb, tail)(row, ctx) });
const drafts = (verb: string) => (row: PickerItem, ctx: ActionContext): ResearchAct => ({ kind: "draft", as: "command", text: `${command(verb)(row, ctx)} ` });

const QUESTIONS: Readonly<Record<string, string>> = {
  hypotheses: "What evidence do we have for and against this hypothesis, and what would test it next?",
  plan: "How should we do this step, and what does it need first?",
  goal: "What is the next step towards this goal?",
};
const WHY = "What does this mean for the project, and how do we fix it?";

/** The question `ask about this` drafts: the row's words, then a question. */
export function questionAbout(row: PickerItem, project: string): string {
  return `Project ${project}, ${row.title}: "${row.detail}". ${Object.hasOwn(QUESTIONS, row.group) ? QUESTIONS[row.group] : WHY}`;
}

function startRows(row: PickerItem): PickerItem[] {
  const one = (verb: string, title: string, detail: string, right: string): PickerItem => ({ id: `do:research:${verb}:${row.id}`, group: "actions", title, detail, right, wrap: true });
  return [
    one("keep", "do not start", "nothing happens", ""),
    one("start", "start", "up to 10 iterations; its experiments use node hours", CONFIRMS),
    one("start-approved", "start approved", "the same, and you certify that the project is ready", CONFIRMS),
  ];
}

const SPECS: Readonly<Record<string, Spec>> = {
  ask: { title: "ask about this", detail: () => "a question in the composer; you send it", right: "", act: (row, ctx) => ({ kind: "draft", as: "question", text: questionAbout(row, ctx.project) }) },
  run: { title: "start a loop", detail: (_row, ctx) => `on the server, for: ${ctx.goal}`, right: "asks once more", act: (row) => ({ kind: "confirm", items: startRows(row) }) },
  plan: { title: "plan a goal", detail: (_row, ctx) => (ctx.goal === "" ? "write the goal in the composer" : "write it in the composer; it replaces this plan"), right: "/project plan", act: drafts("plan") },
  readiness: { title: "readiness", detail: () => "check it: reads the project's files on this computer", right: CONFIRMS, act: runs("readiness") },
  import: { title: "add files", detail: () => "write their paths in the composer", right: "/project import", act: drafts("import") },
  init: { title: "build graph", detail: () => "from the project's files on this computer", right: CONFIRMS, act: runs("init") },
  projects: { title: "projects", detail: () => "switch to another one", right: "page", act: () => ({ kind: "projects" }) },
  cancel: { title: "cancel", detail: (row) => `the running ${row.title}`, right: CONFIRMS, act: (row) => ({ kind: "run", line: `/project cancel ${row.id.slice("job:".length)}` }) },
  // The rows of the second question; `run` opens them.
  keep: { title: "", detail: () => "", right: "", act: () => ({ kind: "none" }) },
  start: { title: "", detail: () => "", right: "", act: runs("run") },
  "start-approved": { title: "", detail: () => "", right: "", act: runs("run", " --approve") },
};

const PREFIX = "do:research:";

/** The Actions rows of a row of the page. */
export function researchActionItems(row: PickerItem, ctx: ActionContext): PickerItem[] {
  return (row.actions ?? [])
    .filter((verb) => Object.hasOwn(SPECS, verb))
    .map((verb) => ({ verb, spec: SPECS[verb] as Spec }))
    .map(({ verb, spec }) => ({ id: `${PREFIX}${verb}:${row.id}`, group: "actions", title: spec.title, detail: spec.detail(row, ctx), right: spec.right, wrap: true }));
}

/** The verb and the row an action id names, or null for another page's. */
export function researchActionOf(actionId: string): { verb: string; rowId: string } | null {
  const match = /^do:research:([a-z-]+):(.+)$/u.exec(actionId);
  return match === null || !Object.hasOwn(SPECS, match[1] as string) ? null : { verb: match[1] as string, rowId: match[2] as string };
}

export function researchAct(verb: string, row: PickerItem, ctx: ActionContext): ResearchAct {
  return (SPECS[verb] as Spec).act(row, ctx);
}

/** The composer's next draft: a question joins what is there, a command
 * needs an empty one. null: refused, the person's words stay. */
export function joinDraft(current: string, text: string, kind: "command" | "question"): string | null {
  if (current.trim() === "") return text;
  return kind === "command" ? null : `${current.trimEnd()}\n${text}`;
}
