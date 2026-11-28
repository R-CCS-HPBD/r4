/**
 * The viewer as rows (lane UX-S6b): the head row, then a window of the body.
 * Pure. Every text off the wire is cleaned here (`clean.ts`) before a
 * renderer sees it, so no renderer has to be trusted with a control
 * character.
 */

import {
  type GlyphOptions,
  type Line,
  MARK,
  type Row,
  SEP,
  type Span,
  justify,
  safeText,
  span,
  stateGlyph,
  truncateSpans,
} from "../../../../r4-console-core/src/render/index";
import type { Screen } from "../state/screen";
import { cleanText, terminalText } from "./clean";
import { citationLines } from "./render-citation";
import { dagLines } from "./render-dag";
import { diffLines } from "./render-diff";
import { textLines } from "./render-text";
import type { CitationView, DagModel, ViewerContent, ViewerState, ViewerTarget } from "./types";

/** The footer keys while a viewer has them. */
export const VIEWER_KEYS: readonly string[] = ["pgup pgdn scroll", "end follow", "f5 reload", "^T tasks", "esc close"];
export const LOADING = "loading…";
export const BORDER = "│";
export const BORDER_ASCII = "|";

export interface FrameInput extends GlyphOptions {
  /** Columns of the viewer, its border included. */
  width: number;
  /** Rows of the viewer, its head row included. */
  height: number;
  /** A column beside the Thread: every row starts with the border. */
  border: boolean;
}

export interface ViewerWindow {
  /** Exactly `input.height` rows (none below 1). */
  rows: Row[];
  /** The first body line shown. */
  top: number;
  /** Body rows on screen. */
  page: number;
  /** Body lines in all. */
  lines: number;
}

export function viewerFooterKeys(): readonly string[] {
  return VIEWER_KEYS;
}

function textBody(target: ViewerTarget, text: string, width: number): Line[] {
  if (target.kind === "terminal") return textLines(terminalText(text), width);
  if (target.kind === "file") return textLines(cleanText(text), width, { numbers: true });
  return textLines(cleanText(text), width);
}

function cleanModel(model: DagModel): DagModel {
  const steps = model.steps.map((step) => ({ ...step, name: safeText(step.name), dependsOn: step.dependsOn.map((d) => safeText(d)) }));
  return { ...model, runId: safeText(model.runId), workflow: safeText(model.workflow), status: safeText(model.status), steps };
}

function cleanCitation(c: CitationView): CitationView {
  return { ...c, title: safeText(c.title), sourceId: safeText(c.sourceId), artifactId: safeText(c.artifactId), text: cleanText(c.text) };
}

type BodyBuilder = (target: ViewerTarget, content: ViewerContent, width: number, options: GlyphOptions) => Line[];

const BODY: Readonly<Record<ViewerContent["kind"], BodyBuilder>> = {
  text: (target, content, width) => textBody(target, (content as Extract<ViewerContent, { kind: "text" }>).text, width),
  diff: (_target, content, width) => diffLines(cleanText((content as Extract<ViewerContent, { kind: "diff" }>).diffText), width),
  dag: (_target, content, width, options) => dagLines(cleanModel((content as Extract<ViewerContent, { kind: "dag" }>).model), width, options),
  citation: (_target, content, width) => citationLines(cleanCitation((content as Extract<ViewerContent, { kind: "citation" }>).citation), width),
};

/** The body of the viewer, `width` columns wide, before it is windowed. */
export function bodyLines(state: ViewerState, width: number, options: GlyphOptions = {}): Line[] {
  const { load } = state;
  if (load.phase === "loading") return [{ spans: [span(LOADING, "dim")] }];
  if (load.phase === "error") {
    return [{ spans: truncateSpans([span(`${stateGlyph("failed", options)} `, "failed"), span(safeText(cleanText(load.message)))], width) }];
  }
  return BODY[load.content.kind](state.target, load.content, width, options);
}

function position(state: ViewerState, top: number, page: number, lines: number): string {
  if (state.load.phase !== "ready") return state.load.phase === "loading" ? "loading" : "failed";
  if (lines <= page) return `${lines} lines`;
  const end = Math.min(lines, top + page);
  return `${top + 1}–${end} of ${lines}${state.follow ? `${SEP}following` : ""}`;
}

/** The head row's spans: ` ▤ <title>` and, at the right, `<kind> · <where>`. */
export function viewerHead(state: ViewerState, width: number, top: number, page: number, lines: number): Span[] {
  const left = [span(` ${MARK.artifact} ${safeText(cleanText(state.target.title))}`, "bold")];
  const right = [span(`${state.target.kind}${SEP}${position(state, top, page, lines)}`, "dim")];
  return justify(left, right, width);
}

function topOf(state: ViewerState, page: number, lines: number): number {
  const max = Math.max(0, lines - page);
  return state.follow ? max : Math.min(max, Math.max(0, Math.floor(state.scroll)));
}

/** The viewer as rows: the head, then the body from the first line shown
 * (the tail when `follow`). */
export function viewerFrame(state: ViewerState, input: FrameInput): ViewerWindow {
  const height = Math.floor(input.height);
  const cols = Math.max(1, Math.floor(input.width) - (input.border ? 1 : 0));
  const body = bodyLines(state, cols, input);
  const page = Math.max(1, height - 1);
  const top = topOf(state, page, body.length);
  if (height < 1) return { rows: [], top, page, lines: body.length };
  const lead: Span[] = input.border ? [span(input.ascii ? BORDER_ASCII : BORDER, "border")] : [];
  const head: Row = { region: "thread", spans: [...lead, ...viewerHead(state, cols, top, page, body.length)] };
  const rest = Array.from({ length: height - 1 }, (_, index): Row => {
    const line = body[top + index];
    return { region: "thread", spans: line ? [...lead, ...truncateSpans(line.spans, cols)] : [...lead] };
  });
  return { rows: [head, ...rest], top, page, lines: body.length };
}

/** A viewer page under 120 columns: the full screen's header and footer,
 * the viewer in place of the Thread, live line and dock, and one dim row
 * in place of the composer. */
export function viewerPageScreen(full: Screen, rows: readonly Row[], width: number): Screen {
  const hint: Row = { region: "composer", spans: truncateSpans([span(` ${MARK.user} `), span("viewer · esc back", "dim")], width) };
  return { header: full.header, thread: [...rows], live: [], dock: [], composer: [hint], footer: full.footer };
}
