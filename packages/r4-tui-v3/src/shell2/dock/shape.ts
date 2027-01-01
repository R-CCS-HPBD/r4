/**
 * The Ask as this shell shows it: the one place for lane-side shaping of
 * what the projection hands over (UX review 2026-12-30). The card itself
 * is drawn by the core renderer; the wire is not touched: an answer still
 * sends the option's id (`answer.ts`). Pure.
 *
 * A plan (findings rubric-02 / persona-03, decision D1):
 * - The options are shown narrowest first: run and ask before each tool,
 *   keep planning, edit the request, and last the standing grant, run on
 *   autopilot. A card opens with its first option selected, so Enter alone
 *   never switches to the mode where tools run without asking.
 * - The body is the plan: the text of the session's newest turn. The
 *   request that made it is the line under it (`request: …`), and stays on
 *   the Ask as `request` for `plan-edit.ts`. A plan with no text in the
 *   view (a session resumed at the gate) keeps the request as its body.
 *
 * An approval (finding rubric-25, decision D9): the standing grant names
 * what the tool does, not the tool's identifier: `Yes, always for
 * shell_exec this session` is `Yes, and do not ask again for shell commands
 * this session` (no `in`: with `? enter confirms` after it the question of
 * the confirm stage is still one row at 80 columns). A tool with no words
 * here keeps its name.
 */

import { type SessionView, turnsOf } from "../../../../r4-console-core/src/view/index";
import { EDIT_REQUEST, type PlanAsk, withPlanEdit } from "./plan-edit";
import type { Ask } from "./types";

export const PLAN_ASK_LABEL = "run it — ask before each tool";
export const PLAN_AUTO_LABEL = "run on autopilot — tools run without asking";
/** The plan's text is cut after this many code points (the card pages it). */
export const PLAN_TEXT_MAX = 4000;
const REQUEST_MAX = 160;

/** Shown order; an id that is not listed keeps its place before autopilot. */
const PLAN_ORDER: readonly string[] = ["execute_ask", "keep_planning", EDIT_REQUEST];
const PLAN_LABELS: Readonly<Record<string, string>> = { execute_ask: PLAN_ASK_LABEL, execute_auto: PLAN_AUTO_LABEL };

export interface ShapeOptions {
  /** The shell has a composer: a plan offers `edit the request`. */
  edit?: boolean;
}

function rank(id: string): number {
  if (id === "execute_auto") return PLAN_ORDER.length + 1;
  const index = PLAN_ORDER.indexOf(id);
  return index < 0 ? PLAN_ORDER.length : index;
}

function planOptions(options: Ask["options"]): Ask["options"] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => rank(a.option.id) - rank(b.option.id) || a.index - b.index)
    .map(({ option }) => (Object.hasOwn(PLAN_LABELS, option.id) ? { ...option, label: PLAN_LABELS[option.id] as string } : option));
}

function clipped(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** The plan as the agent wrote it: the text blocks of the newest turn of
 * the Ask's Thread; "" when the view has none. */
export function planText(view: SessionView, taskId?: string): string {
  const turn = turnsOf(view, taskId).at(-1);
  const parts = (turn?.blocks ?? []).filter((block) => block.kind === "text").map((block) => (block.body ?? "").trim());
  return clipped(parts.filter((part) => part !== "").join("\n\n"), PLAN_TEXT_MAX);
}

function oneLine(text: string): string {
  return clipped(text.replace(/\s+/gu, " ").trim(), REQUEST_MAX);
}

function shapePlan(ask: Ask, view: SessionView, options: ShapeOptions): PlanAsk {
  const base = options.edit ? withPlanEdit(ask) : ask;
  const shaped: PlanAsk = { ...base, options: planOptions(base.options) };
  const request = ask.preview ?? "";
  const text = planText(view, ask.taskId);
  if (text === "" || request.trim() === "") return shaped;
  return { ...shaped, request, preview: text, reason: `request: ${oneLine(request)}` };
}

/** What a tool does, for the standing grant of its approval. */
const TOOL_WORDS: Readonly<Record<string, string>> = {
  shell_exec: "shell commands",
  python_exec: "Python code",
  write_file: "writing files",
  edit_file: "editing files",
  apply_patch: "editing files",
  read_file: "reading files",
  grep_search: "searching files",
  glob_search: "listing files",
  web_search: "web searches",
  web_fetch: "reading web pages",
  kg_search: "searching the knowledge graph",
};

/** The projection's label of `always` (`r4-console-core` `project/asks.ts`). */
const ALWAYS_LABEL = /^Yes, always for (\S+) this session$/u;

/** `Yes, and do not ask again for shell commands this session`. */
export function standingGrantLabel(tool: string): string {
  const words = Object.hasOwn(TOOL_WORDS, tool) ? (TOOL_WORDS[tool] as string) : tool;
  return `Yes, and do not ask again for ${words} this session`;
}

function approvalOption(option: Ask["options"][number]): Ask["options"][number] {
  const tool = option.id === "always" ? ALWAYS_LABEL.exec(option.label)?.[1] : undefined;
  return tool === undefined ? option : { ...option, label: standingGrantLabel(tool) };
}

function shapeApproval(ask: Ask): Ask {
  const options = ask.options.map(approvalOption);
  return options.some((option, index) => option !== ask.options[index]) ? { ...ask, options } : ask;
}

/** The Ask the dock works on and draws. */
export function shapeAsk(ask: Ask, view: SessionView, options: ShapeOptions = {}): Ask {
  if (ask.kind === "plan") return shapePlan(ask, view, options);
  return ask.kind === "approval" ? shapeApproval(ask) : ask;
}
