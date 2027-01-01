/**
 * The pages behind the rows of the Research page (2026-12-25): the plan, one
 * hypothesis, objective or experiment with every field the plan has, and the
 * readiness with what to do. Pure: document lines out.
 */

import { type Rec, day, fieldsLines, headingLine, isRec, join, num, proseLines, rec, rowsUnder, text } from "./read";
import { type ResearchRead, approvalOf, blockerText, blockersOf, confidenceText, costOf, goalOf, levelOf, planEntryOf, remedyOf, withRemedy } from "./research";
import type { DocLine } from "./types";

type Pair = readonly [string, string];

function list(value: unknown): string {
  return Array.isArray(value) ? value.map((one) => text(one)).filter((one) => one !== "").join("; ") : "";
}

/** `key: value` pairs of an object, one line. */
function pairs(value: unknown): string {
  return isRec(value) ? Object.entries(value).map(([key, one]) => `${text(key)}: ${text(typeof one === "string" ? one : JSON.stringify(one))}`).join("; ") : "";
}

function section(title: string, lines: readonly DocLine[]): DocLine[] {
  return lines.length === 0 ? [] : [[], headingLine(title), ...lines];
}

export const PLAN_NUMBERS = "The numbers are the planner's own estimates; no run changes them.";
export const NO_TASK_STATUS = "The plan keeps no status for a step. What runs is in Tasks (^T).";

function planLines(read: ResearchRead, width: number): DocLine[] | null {
  if (read.plan.kind !== "plan") return null;
  const plan = read.plan.plan;
  const chance = num(plan.success_probability);
  const count = (key: string): string => String(rowsUnder(plan, key).length);
  const sources = Array.isArray(plan.source_knowledge_ids) ? plan.source_knowledge_ids.length : null;
  return [
    headingLine(goalOf(read.plan)),
    ...fieldsLines(
      [
        ["project", read.project],
        ["plan", join([text(plan.plan_id), text(plan.status)])],
        ["made", day(plan.created_at)],
        ["from", sources === null ? "" : `${sources} knowledge items`],
        ["hypotheses", count("hypotheses")],
        ["objectives", count("objectives")],
        ["experiments", count("experiments")],
        ["success", chance === null ? "" : `${Math.round(chance * 100)}%`],
        ["expected", list(plan.expected_outcomes)],
      ],
      width,
    ),
    ...section("Description", proseLines(text(plan.description), width)),
    [],
    ...proseLines(PLAN_NUMBERS, width, "dim"),
  ];
}

const FIELDS: Readonly<Record<"hypothesis" | "objective" | "experiment", (entry: Rec) => Pair[]>> = {
  hypothesis: (one) => [
    ["type", text(one.hypothesis_type)],
    ["confidence", confidenceText(one.confidence).replace("confidence ", "")],
    ["why", text(one.rationale)],
    ["expected", text(one.expected_outcome)],
    ["for", list(one.evidence_for)],
    ["against", list(one.evidence_against)],
  ],
  objective: (one) => [
    ["type", text(one.objective_type)],
    ["details", text(one.description)],
    ["done when", text(one.success_criteria)],
  ],
  experiment: (one) => [
    ["type", text(one.experiment_type)],
    ["details", text(one.description)],
    ["expected", text(one.expected_outcome)],
    ["checked by", text(one.validation_method).replace(/_/gu, " ")],
    ["cost", costOf(one)],
    ["resources", pairs(one.required_resources)],
    ["parameters", pairs(one.parameters)],
  ],
};

/** The hypothesis an experiment tests, in its own words. */
function tested(read: ResearchRead, entry: Rec): string {
  const id = text(entry.hypothesis_id);
  if (id === "" || read.plan.kind !== "plan") return "";
  const found = rowsUnder(read.plan.plan, "hypotheses").find((one) => text(one.hypothesis_id) === id);
  return found === undefined ? id : text(found.statement);
}

function entryLines(read: ResearchRead, rowId: string, width: number): DocLine[] | null {
  const found = planEntryOf(read.plan, rowId);
  if (found === null) return null;
  const { kind, entry } = found;
  const tests: Pair[] = kind === "experiment" ? [["tests", tested(read, entry)]] : [];
  return [
    headingLine(text(entry.statement) || text(entry.title) || text(entry.description)),
    ...fieldsLines([...FIELDS[kind](entry), ...tests], width),
    [],
    ...proseLines(kind === "hypothesis" ? PLAN_NUMBERS : NO_TASK_STATUS, width, "dim"),
  ];
}

const APPROVE = (project: string): string => `r4 project approve ${project}`;

function approvalLines(read: ResearchRead, width: number): DocLine[] {
  const words = approvalOf(read.readiness);
  if (words === "" || words.startsWith("approved")) return [];
  return proseLines(`Approval is yours, never the agent's: in a terminal, ${APPROVE(read.project)}`, width);
}

function serverLines(read: ResearchRead, width: number): DocLine[] {
  if (read.readinessError !== "") return proseLines(`not known: ${read.readinessError}`, width, "failed");
  const reply = rec(read.readiness);
  const [words, state] = levelOf(reply);
  const can = typeof reply.can_run === "boolean" ? (reply.can_run ? "yes" : "no") : "";
  const checks = rowsUnder(reply, "readiness_checks").map((check): Pair => [text(check.check), join([check.passed === true ? "passed" : "not passed", text(check.details)])]);
  return [
    ...proseLines(words, width, state),
    ...fieldsLines([["can run", can], ["approval", approvalOf(reply)], ...checks], width),
    ...blockersOf(reply).flatMap((one) => proseLines(withRemedy(blockerText(one), remedyOf(one, read.project)), width)),
    ...approvalLines(read, width),
  ];
}

function issueLines(issue: Rec, width: number): DocLine[] {
  return fieldsLines([[text(issue.severity) || "issue", withRemedy(text(issue.description), text(issue.recommendation))]], width);
}

function checkLines(check: Rec | null, width: number): DocLine[] {
  if (check === null) return proseLines("not checked in this console: . then readiness", width, "dim");
  const [words, state] = levelOf(check);
  return [
    ...proseLines(words, width, state),
    ...fieldsLines([["confidence", text(check.confidence_level)], ["advice", text(check.recommendation)]], width),
    ...rowsUnder(check, "issues").flatMap((issue) => issueLines(issue, width)),
    ...fieldsLines([["next steps", list(check.next_steps)]], width),
  ];
}

function readinessPage(read: ResearchRead, width: number): DocLine[] {
  return [headingLine("On the server"), ...serverLines(read, width), ...section("Last check on this computer", checkLines(read.check, width))];
}

const READINESS_ROWS = /^(?:ready|blocker|check|issue):/u;

/** The page behind a row, or null when the row has none. */
export function researchDetail(read: ResearchRead, rowId: string, width: number): DocLine[] | null {
  if (rowId === "goal:plan") return planLines(read, width);
  return READINESS_ROWS.test(rowId) ? readinessPage(read, width) : entryLines(read, rowId, width);
}

const CRUMBS: Readonly<Record<string, string>> = { goal: "Plan", hypothesis: "Hypothesis", objective: "Objective", experiment: "Experiment" };

export function researchCrumb(rowId: string): string {
  const [kind = "", index = ""] = rowId.split(":");
  if (!Object.hasOwn(CRUMBS, kind)) return "Readiness";
  return /^\d+$/u.test(index) ? `${CRUMBS[kind]} ${Number(index) + 1}` : (CRUMBS[kind] as string);
}
