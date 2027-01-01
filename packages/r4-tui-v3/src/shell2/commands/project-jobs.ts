/**
 * What a project job ended with, as command output.
 *
 * Audit slash.md A17 (2026-12-24): `/project readiness` ends with its report
 * in the classic readiness store, which this console does not draw: the
 * command said `done` and nothing else. The report is printed here, after
 * the classic handler's own `done` line. A `run` job prints its own summary
 * and findings as notices (`lib/loop-run-result.ts`), which the sinks show;
 * `import`, `init` and `plan` end with their `done` line only.
 *
 * 2026-12-25 (knowledge K2): a typed `/project verify` said `done` and never
 * its answer: it is printed too, with its evidence. A job whose result is
 * on a page (`shown`) is not printed over it.
 */

import { answerLines } from "../pages/answer";

type Rec = Record<string, unknown>;

/** The bridge event of a project job (`commands/project-job-events.ts`). */
export const JOB_EVENT = "project_job_event";

/** A readiness report, as `lib/readiness-sync.ts` parses it. */
export interface ReadinessReport {
  ready: boolean;
  readinessLevel?: unknown;
  readinessChecks: ReadonlyArray<{ check: string; passed: boolean; details: string }>;
  blockers: readonly string[];
}

/** The parser, handed in: its module loads the classic store. */
export type ReadinessParser = (raw: Rec) => ReadinessReport;

const isRec = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);

function checkLine(check: ReadinessReport["readinessChecks"][number]): string {
  const detail = check.details === "" ? "" : `  ${check.details}`;
  return `  ${check.passed ? "pass" : "fail"}  ${check.check}${detail}`;
}

/** The level, when the report has one (`none` is the parser's word for
 * a report without). */
function levelWord(level: unknown): string {
  const known = (typeof level === "string" && level !== "" && level !== "none") || typeof level === "number";
  return known ? ` · level ${String(level)}` : "";
}

function headLine(report: ReadinessReport, project: string): string {
  const level = levelWord(report.readinessLevel);
  const name = project === "" ? "" : ` ${project}`;
  return `project${name}: ${report.ready ? "ready" : "not ready"}${level}`;
}

/** The report as lines: the verdict, each check, what blocks. */
export function readinessLines(report: ReadinessReport, project = ""): string[] {
  const blockers = report.blockers.map((one) => `  blocked by: ${one}`);
  return [headLine(report, project), ...report.readinessChecks.map(checkLine), ...blockers];
}

/** The answer page's words; the output page wraps them itself. */
const ANSWER_COLS = 1000;

function verifyLines(result: Rec): string[] {
  const question = typeof result["question"] === "string" ? result["question"] : "";
  const lines = answerLines({ question, reply: result, from: "computer", serverError: null }, ANSWER_COLS);
  return lines.map((spans) => spans.map((one) => one.text).join("")).filter((line) => line.trim() !== "");
}

function reportLines(result: Rec, parse: ReadinessParser): string[] {
  const project = typeof result["project_id"] === "string" ? result["project_id"] : "";
  return readinessLines(parse(result), project);
}

const PRINTED: Readonly<Record<string, (result: Rec, parse: ReadinessParser) => string[]>> = { readiness: reportLines, verify: verifyLines };

/** The lines of a job event: a finished readiness or verify job that
 * carried its result. Anything else prints nothing here. */
export function jobResultLines(raw: unknown, parse: ReadinessParser): string[] {
  if (!isRec(raw) || raw["phase"] !== "done" || !isRec(raw["result"])) return [];
  const operation = String(raw["operation"]);
  return Object.hasOwn(PRINTED, operation) ? (PRINTED[operation]?.(raw["result"], parse) ?? []) : [];
}

interface Listening {
  on(event: string, handler: (raw: unknown) => void): unknown;
}

const hasOn = (bridge: unknown): bridge is Listening => isRec(bridge) && typeof bridge["on"] === "function";

const bound = new WeakSet<object>();

/** Print the results of the jobs of this bridge, once per bridge. The
 * print waits a task: the classic handler's `done` line comes first. */
export function bindJobResults(bridge: unknown, parse: ReadinessParser, print: (text: string) => void, shown: (raw: unknown) => boolean = () => false): void {
  if (!hasOn(bridge) || bound.has(bridge)) return;
  bound.add(bridge);
  bridge.on(JOB_EVENT, (raw) => {
    if (shown(raw)) return;
    const lines = jobResultLines(raw, parse);
    if (lines.length > 0) setTimeout(() => lines.forEach(print), 0);
  });
}
