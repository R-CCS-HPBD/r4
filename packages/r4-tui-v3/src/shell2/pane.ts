/**
 * The one frame of a full-width pane (lane ux, 2026-12-04): every page of
 * `pages/`, the Sessions inbox, the Tasks page, a viewer page and the help
 * or command-output page are drawn through `paneScreen`, so they have the
 * same four parts in the same rows. Pure.
 *
 * ```
 *  physics › Settings › Models                      ⠋ loading · 1 needs you   header   1 row
 *  MODELS (3)                                                                 body     the rest
 *  ▌ glm-5.3   …
 *  › type to filter                                                           prompt   1 row
 *  glm-5.3 · chat · ctx 9%            enter choose · f5 reload · esc back · f1 help   footer   1 row
 * ```
 *
 * - **Header**: the project and the crumbs of the stack (bold); at the
 *   right what the pane's read is doing (`stateChip`: loading, failed,
 *   stale, degraded) and the attention summary every screen has. The right
 *   side is never cut before the left.
 * - **Body**: exactly the rows the Thread, the live line and the dock had
 *   (`paneRoom`), less the rows of `dock` (an open verb menu).
 * - **Prompt**: one row in the composer's place: the pane's own filter or
 *   field, or what it is (`read-only`). The composer stays mounted, hidden
 *   (`PANE_PROMPT` tells the layout), so its draft survives the pane. A
 *   pane never shows a second prompt above the composer's.
 * - **Footer**: at the left `model · mode · ctx`, or under a toast
 *   `toast · mode · ctx`; at the right the exceptions, the two or three
 *   keys of the pane and the help key (`keys-vocab.ts`). The mode chip and
 *   an exception never yield (plan, "The mode chip is never truncated";
 *   the core's `pageFooterRow` has the same rule), but for one: the
 *   autopilot mark (`tools run without asking`, `no asking` under 90
 *   columns) says again what the mode chip `autopilot` says, so it goes
 *   before any key does (2026-12-30: at 40 columns it took every key of
 *   every page for as long as autopilot was on). What yields, in order:
 *   the model, `ctx`, then the keys one by one from the front (Esc is the
 *   last key to go), then the help key. A toast is kept whole and the keys
 *   yield to it; only when the toast, the mode and the exceptions do not
 *   fit together is the toast cut.
 *
 * Fixed chrome is 3 rows (header, prompt, footer), as on the Thread; a pane
 * has no live line.
 */

import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import {
  type GlyphOptions,
  MARK,
  type PaneStateKind,
  type Row,
  SEP,
  type Span,
  accountProject,
  attentionSummary,
  justify,
  pad,
  safeText,
  span,
  spansWidth,
  stateChip,
  truncateSpans,
} from "../../../r4-console-core/src/render/index";
import { sessionAttention } from "../../../r4-console-core/src/tasks/index";
import type { SessionView } from "../../../r4-console-core/src/view/index";
import { footerKeys } from "./keys-vocab";
import { activeAccount } from "./state/account";
import { AUTOPILOT_MARK, autopilotMark } from "./state/mode-notice";
import { PANE_PROMPT, type Screen } from "./state/screen";

/** What the session gives every pane: the same words on every header and footer. */
export interface PaneChrome {
  project: string;
  model: string;
  mode: string;
  ctxPct: number;
  attention: { running: number; needsYou: number };
  /** Footer exceptions (`umrs down`, `offline: no bridge`). */
  exceptions: readonly string[];
  /** The toast on screen; "" for none. */
  toast: string;
  glyphs?: GlyphOptions;
}

export interface PaneChromeInput {
  attention?: { running: number; needsYou: number };
  exceptions?: readonly string[];
  toast?: string;
  glyphs?: GlyphOptions;
}

/** The chrome of the session on screen. */
export function paneChrome(view: SessionView, input: PaneChromeInput = {}): PaneChrome {
  const { project, model, mode, ctxPct } = view.session;
  return {
    project,
    model,
    mode,
    ctxPct,
    attention: input.attention ?? sessionAttention(view),
    exceptions: input.exceptions ?? [],
    toast: input.toast ?? "",
    ...(input.glyphs === undefined ? {} : { glyphs: input.glyphs }),
  };
}

/** The chrome of a caller that knows only the project (a test, a host
 * without the session): no model, no mode, nothing running. */
export function bareChrome(project: string): PaneChrome {
  return { project, model: "", mode: "", ctxPct: 0, attention: { running: 0, needsYou: 0 }, exceptions: [], toast: "" };
}

export interface Pane {
  /** The stack after the project: `["Settings", "Models"]`. */
  crumbs: readonly string[];
  /** What the pane's read is doing; absent (or `empty`): nothing to say. */
  state?: PaneStateKind;
  /** The rows of the body, top first; padded or cut to the room. */
  body: readonly Row[];
  /** The row in the composer's place; absent: the composer stays. */
  prompt?: readonly Span[];
  /** Rows between the body and the prompt (an open verb menu). */
  dock?: readonly Row[];
  /** The keys of the focus, most useful first, Esc last. */
  keys: readonly string[];
  /** The help key that works here (`helpKey`); "" for none. */
  help: string;
  /** A key of the page as a whole, named after the keys of the focus and
   * before the help key (`^W wide`, 2026-12-30). It is beside the three
   * keys, not one of them, and is the first to go when the row is short. */
  also?: string;
}

/** What a pane that takes no typed text says in the composer's place. */
export const READ_ONLY = "read-only";

/** Rows a pane's body and dock share: what the Thread, the live line and
 * the dock had in the frame under it. */
export function paneRoom(screen: Screen): number {
  return screen.thread.length + screen.live.length + screen.dock.length;
}

/** `rows` as exactly `room` rows of region "thread": blank rows below a
 * short body, the first `room` rows of a long one. */
export function paneBody(rows: readonly Row[], room: number): Row[] {
  const size = Math.max(0, Math.floor(room));
  const shown = rows.slice(0, size);
  const blanks = Array.from({ length: size - shown.length }, (): Row => ({ region: "thread", spans: [] }));
  return [...shown, ...blanks];
}

/** A dim prompt row for a pane that takes no text: `   read-only · 1–20 of 200`. */
export function hintPrompt(...parts: readonly string[]): Span[] {
  const text = parts.filter((part) => part !== "").join(SEP);
  return [pad(3), span(text, "dim")];
}

/** `1–20 of 200`, or "" when every line is on screen. */
export function positionText(top: number, room: number, total: number): string {
  if (total <= room) return "";
  return `${top + 1}–${Math.min(total, top + room)} of ${total}`;
}

function joined(parts: readonly Span[]): Span[] {
  return parts.flatMap((part, index) => (index === 0 ? [part] : [span(SEP, "dim"), part]));
}

/** ` project › Settings › Models` and, at the right, `⠋ loading · 1 needs you`. */
export function paneHeaderRow(pane: Pick<Pane, "crumbs" | "state">, chrome: PaneChrome, width: number): Row {
  const chip = pane.state === undefined ? [] : stateChip(pane.state, chrome.glyphs);
  const summary = attentionSummary(chrome.attention);
  const between = chip.length > 0 && summary.length > 0 ? [span(SEP, "dim")] : [];
  const right = [...chip, ...between, ...summary];
  const crumbs = pane.crumbs.map((crumb) => `${MARK.crumb} ${safeText(crumb)}`);
  const parts = [safeText(accountProject(activeAccount(), chrome.project)), ...crumbs].filter((part) => part !== "");
  const left = crumbPath(parts, width - spansWidth(right) - (right.length > 0 ? 3 : 1));
  return { region: "header", spans: justify([span(` ${left}`, "bold")], right, width) };
}

/** What stands for the parts of a path left out at its start. */
export const CRUMBS_CUT = "…";

/** `project › Library › Workflows` in `room` columns, from its parts
 * (`project`, `› Library`, `› Workflows`). A path that does not fit loses
 * its first parts, never its last: the name of the page on screen stays
 * (UX review 2026-12-30, rubric-06: `fixture-alpha › Library › Workfl…`
 * named the project and cut the page). */
export function crumbPath(parts: readonly string[], room: number): string {
  const joinedParts = (from: number): string => [...(from > 0 ? [CRUMBS_CUT] : []), ...parts.slice(from)].join(" ");
  for (let from = 0; from < parts.length; from += 1) {
    const path = joinedParts(from);
    if (displayWidth(path) <= room) return path;
  }
  return joinedParts(Math.max(0, parts.length - 1));
}

const sepJoined = (...parts: readonly string[]): string => parts.filter((part) => part !== "").join(SEP);

/** What stands at the left of the footer, widest first. The last one ends
 * in the mode chip: the mode is never the thing that yields (plan, "The
 * mode chip is never truncated"). A toast stands before the mode, as on
 * the Thread's footer; a caller without the session has no chip. */
function footerLefts(chrome: PaneChrome, toast: string): string[] {
  const { model, mode } = chrome;
  const ctx = model === "" && mode === "" ? "" : `ctx ${Math.round(chrome.ctxPct)}%`;
  if (toast !== "") return [sepJoined(toast, mode, ctx), sepJoined(toast, mode)];
  return [sepJoined(model, mode, ctx), sepJoined(mode, ctx), mode];
}

/** The right sides to try, widest first: the keys go one by one from the
 * front (the last is Esc, the way out), then the help key. The exceptions
 * are in every one: an exception never yields to a key. */
function footerRights(pane: Pick<Pane, "keys" | "help" | "also">, chrome: PaneChrome): Span[][] {
  const warn = chrome.exceptions.map((text) => span(safeText(text), "failed"));
  const keys = footerKeys(pane.keys).map((text) => span(text, "dim"));
  const help = pane.help === "" ? [] : [span(pane.help, "dim")];
  const also = (pane.also ?? "") === "" ? [] : [joined([...warn, ...keys, span(pane.also ?? "", "dim"), ...help])];
  const withKeys = keys.map((_key, index) => joined([...warn, ...keys.slice(index), ...help]));
  return [...also, ...withKeys, joined([...warn, ...help]), joined(warn)];
}

function footerSpans(left: string, right: readonly Span[], width: number): Span[] | undefined {
  // One blank before the left side, and one between the two when both are there.
  const lead = left === "" ? 0 : displayWidth(left) + (right.length > 0 ? 2 : 1);
  if (lead + spansWidth(right) > width) return undefined;
  return justify(left === "" ? [] : [span(` ${left}`)], right, width);
}

/** Nothing fits whole. The mode chip stays whole; the exceptions get the
 * room that is left, and a toast what is left after both (as the core's
 * footer: only the notice is cut, its mode tail stays). */
function footerLastResort(toast: string, mode: string, warn: readonly Span[], width: number): Span[] {
  const reserved = mode === "" ? 0 : displayWidth(mode) + 2;
  const right = truncateSpans(warn, Math.max(0, width - reserved));
  if (toast === "") return justify(mode === "" ? [] : [span(` ${mode}`)], right, width);
  const tail = mode === "" ? "" : `${SEP}${mode}`;
  const room = width - spansWidth(right) - displayWidth(tail) - 2;
  return justify([span(" "), ...truncateSpans([span(toast)], Math.max(0, room)), span(tail)], right, width);
}

function firstFit(lefts: readonly string[], right: readonly Span[], width: number): Span[] | undefined {
  for (const left of lefts) {
    const spans = footerSpans(left, right, width);
    if (spans) return spans;
  }
  return undefined;
}

/** The footer with the autopilot mark, as this width says it, beside
 * every key of the pane; undefined when autopilot is off or a key would
 * have to go for it (the mark goes instead: the mode chip stays). */
function markedFooter(pane: Pick<Pane, "keys" | "help" | "also">, chrome: PaneChrome, lefts: readonly string[], width: number): Span[] | undefined {
  if (!chrome.exceptions.includes(AUTOPILOT_MARK)) return undefined;
  const exceptions = chrome.exceptions.map((one) => (one === AUTOPILOT_MARK ? autopilotMark(width) : one));
  const whole = footerRights(pane, { ...chrome, exceptions })[0] ?? [];
  return firstFit(lefts, whole, width);
}

/** The footer row (the rules are at the top of this file). */
export function paneFooterRow(pane: Pick<Pane, "keys" | "help" | "also">, chrome: PaneChrome, width: number): Row {
  const toast = safeText(chrome.toast);
  const lefts = footerLefts(chrome, toast);
  const marked = markedFooter(pane, chrome, lefts, width);
  if (marked) return { region: "footer", spans: marked };
  const rights = footerRights(pane, { ...chrome, exceptions: chrome.exceptions.filter((one) => one !== AUTOPILOT_MARK) });
  for (const right of rights) {
    const spans = firstFit(lefts, right, width);
    if (spans) return { region: "footer", spans };
  }
  const warn = rights[rights.length - 1] ?? [];
  return { region: "footer", spans: footerLastResort(toast, chrome.mode, warn, width) };
}

/** The frame with the pane in place of the Thread, the live line and the
 * dock of `base` (the rules are at the top of this file). */
export function paneScreen(base: Screen, pane: Pane, chrome: PaneChrome, width: number): Screen {
  const dock = [...(pane.dock ?? [])];
  const screen: Screen = {
    ...base,
    header: [paneHeaderRow(pane, chrome, width)],
    thread: paneBody(pane.body, paneRoom(base) - dock.length),
    live: [],
    dock,
    footer: [paneFooterRow(pane, chrome, width)],
  };
  if (pane.prompt === undefined) return screen;
  return { ...screen, composer: [{ region: "composer", spans: truncateSpans(pane.prompt, width) }], [PANE_PROMPT]: true };
}
