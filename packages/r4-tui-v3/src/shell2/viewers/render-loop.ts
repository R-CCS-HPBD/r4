/**
 * The body of the loop viewer (2026-12-24, next-shell parity wave; audit
 * LOOP-1, LOOP-2): the classic loop card. The goal, `status (phase)`,
 * `iter i/max`, hypotheses, experiments and findings so far, the parallel
 * tracks, and what each recent iteration tried and concluded.
 *
 * Pure: a `LoopView` in, lines out; rows wrap, text is made safe here.
 */

import { type GlyphOptions, type Line, SEP, span, stateGlyph } from "../../../../r4-console-core/src/render/index";
import { plainStatus } from "../../../../r4-console-core/src/tasks/index";
import { DETAIL_INDENT, ROW_INDENT, blank, iterationText, labelled, moment, parts, prose, safe, title } from "./render-team";
import { type LoopIterationView, type LoopTrackView, type LoopView, teamState } from "./targets-team";
import { wrapLine } from "./wrap";

export const NO_ITERATIONS = "no iteration recorded yet";

function count(label: string, value: number | null): string {
  return value === null ? "" : `${label} ${value}`;
}

/** `63%` from a rate of 0.63 (or of 63); "" when the store gives none. */
function rateText(rate: number | null): string {
  if (rate === null) return "";
  return `success ${Math.round(rate <= 1 ? rate * 100 : rate)}%`;
}

function whereText(loop: LoopView): string {
  if (loop.runtime === "") return "";
  const durable = loop.durable === null ? "" : loop.durable ? "survives a restart" : "ends with this console";
  return parts(`runs ${safe(loop.runtime)}`, durable);
}

function headLines(loop: LoopView, width: number): Line[] {
  const status = parts(plainStatus(safe(loop.status)), loop.phase === "" ? "" : `phase ${safe(loop.phase)}`);
  const head = [span(`loop ${safe(loop.loopId)}`, "bold"), ...(status === "" ? [] : [span(SEP), span(status, teamState(loop.status))])];
  const sums = parts(
    iterationText(loop.iteration, loop.maxIterations),
    count("hypotheses", loop.hypotheses),
    count("experiments", loop.experiments),
    count("findings", loop.findings),
    rateText(loop.successRate),
  );
  const started = moment(loop.startedAt, loop.utcOffsetMin);
  const ended = moment(loop.completedAt, loop.utcOffsetMin);
  const times = parts(started === "" ? "" : `started ${started}`, ended === "" ? "" : `ended ${ended}`, whereText(loop));
  return [
    ...wrapLine(head, width),
    ...(sums === "" ? [] : wrapLine([span(sums)], width)),
    ...(times === "" ? [] : wrapLine([span(times, "dim")], width)),
  ];
}

function trackRows(track: LoopTrackView, width: number, options: GlyphOptions): Line[] {
  const state = teamState(track.status);
  const rest = parts(plainStatus(safe(track.status)), track.turns === null ? "" : `turns ${track.turns}`);
  const head = [span(`${" ".repeat(ROW_INDENT)}${stateGlyph(state, options)} `, state), span(safe(track.id), "bold"), ...(rest === "" ? [] : [span(`${SEP}${rest}`, "dim")])];
  return [...wrapLine(head, width, DETAIL_INDENT), ...labelled("hypothesis", track.hypothesis, width, DETAIL_INDENT)];
}

function iterationRows(row: LoopIterationView, width: number, options: GlyphOptions): Line[] {
  const state = teamState(row.status);
  const rest = parts(safe(row.phase), plainStatus(safe(row.status)));
  const head = [span(`${" ".repeat(ROW_INDENT)}${stateGlyph(state, options)} `, state), span(`#${safe(row.n)}`, "bold"), ...(rest === "" ? [] : [span(`${SEP}${rest}`, "dim")])];
  return [
    ...wrapLine(head, width, DETAIL_INDENT),
    ...labelled("hypothesis", row.hypothesis, width, DETAIL_INDENT),
    ...row.summary.flatMap((entry) => prose(entry, width, DETAIL_INDENT)),
  ];
}

function tracksTitle(loop: LoopView): string {
  const active = loop.tracks.filter((track) => teamState(track.status) === "running").length;
  const of = loop.maxTracks === null ? "" : `, at most ${loop.maxTracks} at once`;
  return `tracks (${active} of ${loop.tracks.length} active${of})`;
}

/** The loop as display lines `width` columns wide. */
export function loopLines(loop: LoopView, width: number, options: GlyphOptions = {}): Line[] {
  const w = Math.max(1, Math.floor(width));
  const tracks = loop.tracks.flatMap((track) => trackRows(track, w, options));
  const iterations = loop.iterations.flatMap((row) => iterationRows(row, w, options));
  return [
    ...headLines(loop, w),
    ...labelled("goal", loop.goal, w, 0),
    ...(tracks.length === 0 ? [] : [blank(), title(tracksTitle(loop)), ...tracks]),
    blank(),
    title(`recent iterations (${loop.iterations.length})`),
    ...(iterations.length > 0 ? iterations : [{ spans: [span(`${" ".repeat(ROW_INDENT)}${NO_ITERATIONS}`, "dim")] }]),
  ];
}
