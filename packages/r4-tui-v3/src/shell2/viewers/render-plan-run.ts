/**
 * The body of the plan-run viewer (2026-12-24, next-shell parity wave;
 * audit PRUN-1, PRUN-2, PRUN-3): what the classic Work pane's plan row and
 * its result notice said. The run's status, stage and phase, agents
 * answered of started, tokens and time, each agent's result (or why it has
 * none), the result file and its outputs, the server's problems, note and
 * next step.
 *
 * Pure: a `PlanRunView` in, lines out; rows wrap, text is made safe here.
 */

import { plainStatus, tokensLabel } from "../../../../r4-console-core/src/tasks/index";
import { type GlyphOptions, type Line, SEP, formatElapsed, span, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { DETAIL_INDENT, ROW_INDENT, blank, eventLines, labelled, parts, prose, safe, title } from "./render-team";
import { type PlanAgentView, type PlanRunView, teamState } from "./targets-team";
import { wrapLine } from "./wrap";

/** The run's events did not reach this console (it attached later). */
export const NO_AGENT_EVENTS = "no agent result reached this console (the run's totals are above)";

function agentsText(run: PlanRunView): string {
  if (run.ok === null && run.failed === null) return "";
  const done = `${run.ok ?? 0} ok`;
  const of = run.started === null ? "" : ` of ${run.started}`;
  return parts(`agents ${done}${of}`, run.failed !== null && run.failed > 0 ? `${run.failed} failed` : "");
}

/** `word value`, or "" without a value. */
function named(word: string, value: string): string {
  return value === "" ? "" : `${word} ${safe(value)}`;
}

function costText(run: PlanRunView): string {
  return parts(agentsText(run), run.tokens === null ? "" : tokensLabel(run.tokens), run.elapsedSec === null ? "" : formatElapsed(run.elapsedSec * 1000));
}

function headLines(run: PlanRunView, width: number): Line[] {
  const head = [span(`plan ${safe(run.plan) || safe(run.runId)}`, "bold"), ...(run.status === "" ? [] : [span(SEP), span(plainStatus(safe(run.status)), teamState(run.status))])];
  const where = parts(named("stage", run.stage), named("phase", run.phase), named("attempt", run.attempt));
  const cost = costText(run);
  return [
    ...wrapLine(head, width),
    ...(where === "" ? [] : wrapLine([span(where, "dim")], width)),
    ...(cost === "" ? [] : wrapLine([span(cost)], width)),
    ...(run.budgetWarning ? [{ spans: [span("80% of the token budget is spent", "failed")] }] : []),
  ];
}

function agentRows(agent: PlanAgentView, focused: boolean, width: number, options: GlyphOptions): Line[] {
  const state = teamState(agent.status);
  const rest = parts(plainStatus(safe(agent.status)), safe(agent.model), agent.tokens === null ? "" : tokensLabel(agent.tokens));
  const head = [span(`${" ".repeat(ROW_INDENT)}${stateGlyph(state, options)} `, state), span(safe(agent.agent), "bold"), ...(rest === "" ? [] : [span(`${SEP}${rest}`, "dim")])];
  // The agent the viewer was opened for has its answer whole; the others one row.
  const said = focused ? prose(agent.line, width, DETAIL_INDENT) : labelled(agent.status === "ok" ? "said" : "why", agent.line, width, DETAIL_INDENT);
  return [...wrapLine(head, width, DETAIL_INDENT), ...(agent.line.trim() === "" ? [] : said)];
}

/** The agent the viewer was opened for first, the rest in their order. */
function ordered(run: PlanRunView): PlanAgentView[] {
  const first = run.agents.filter((agent) => agent.agent === run.agent);
  return [...first, ...run.agents.filter((agent) => agent.agent !== run.agent)];
}

function resultLines(run: PlanRunView, width: number): Line[] {
  const outputs = run.outputs === null ? "" : `${run.outputs.map(safe).join(", ") || "none"}${run.outputTruncated ? " (cut by the server)" : ""}`;
  const rows = [
    ...labelled("file", run.resultPath, width),
    ...labelled("outputs", outputs, width),
    ...labelled("ran on", run.venue, width),
    ...run.steps.flatMap((step) => wrapLine([span(`${" ".repeat(ROW_INDENT)}${safe(step)}`)], width, DETAIL_INDENT)),
  ];
  return rows.length === 0 ? [] : [blank(), title("result"), ...rows];
}

function notes(run: PlanRunView, width: number): Line[] {
  return [
    ...labelled("error", run.error, width, 0),
    ...run.problems.flatMap((problem) => labelled("problem", problem, width, 0)),
    ...labelled("note", run.note, width, 0),
    ...labelled("next", run.next, width, 0),
  ];
}

/** The plan run as display lines `width` columns wide. */
export function planRunLines(run: PlanRunView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const agents = ordered(run).flatMap((agent) => agentRows(agent, agent.agent === run.agent, w, options));
  const recent = eventLines(run.recent, run.utcOffsetMin, w);
  return [
    ...headLines(run, w),
    ...notes(run, w),
    blank(),
    title(`agents (${run.agents.length})`),
    // Wrapped (found by test, 2026-12-24): at 44 columns the sentence ran off the viewer.
    ...(agents.length > 0 ? agents : wrapLine([span(`${" ".repeat(ROW_INDENT)}${NO_AGENT_EVENTS}`, "dim")], w, ROW_INDENT)),
    ...resultLines(run, w),
    ...(recent.length === 0 ? [] : [blank(), title("recent"), ...recent]),
  ];
}
