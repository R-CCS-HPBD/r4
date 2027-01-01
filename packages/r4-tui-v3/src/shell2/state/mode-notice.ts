/**
 * What the console says of the session's mode (UX review 2026-12-30).
 *
 * rubric-23: Shift+Tab to plan said nothing while `/mode plan` said
 * `mode → plan (…)`. One table now gives the line of a mode change,
 * whichever key made it: the composer's Shift+Tab (`app.tsx`) and the
 * frozen `/mode <name>` (whose line passes `commands/sinks.ts`) both say
 * `modeNotice`. Autopilot is marked in the footer for as long as it is on
 * (`AUTOPILOT_MARK`, an exception of the frame).
 *
 * persona-05: a plan gets its accept / revise card only in plan mode.
 * The plan line says so, bare `/mode` lists the three modes (`modeLines`),
 * and a request for a plan made outside plan mode gets one Thread note
 * (`PLAN_MODE_NOTE`, `asksForPlan`). Pure.
 */

import { parseShellRelay } from "../thread/local-rows";

export type ModeName = "chat" | "plan" | "autopilot";

const MODES: readonly ModeName[] = ["chat", "plan", "autopilot"];

/** What each mode does, in one line (`/mode`). */
export const MODE_DOES: Readonly<Record<ModeName, string>> = {
  chat: "tools that change something ask first",
  plan: "read-only tools · the first reply is a plan to accept or revise",
  autopilot: "tools run without asking · deleting your files still asks",
};

/** The same for the rows of bare `/mode`: short enough that a row of the
 * output page is not wrapped at 60 columns (a wrapped row lost its
 * column). */
export const MODE_ROW: Readonly<Record<ModeName, string>> = {
  chat: "tools that change something ask first",
  plan: "read-only tools · a plan to accept or revise",
  autopilot: "tools run without asking, except deleting",
};

const CHANGE_HINT = "shift+tab changes mode";
/** Bare `/mode` with no bridge: neither the key nor `/mode <name>` works
 * there, so neither is named (D8). */
export const MODE_OFFLINE = "the mode cannot change while offline";

/** The footer's mark while tools run without asking. No rule of the core's
 * exception order names it, so it is drawn as the failures are and ranks
 * before the plain facts. */
export const AUTOPILOT_MARK = "tools run without asking";
/** The mark on a row too narrow for the long one beside the mode and the
 * keys: with the long mark the footer lost `? help` (and `^T tasks`) for
 * as long as autopilot was on, and at 80 columns it touched `ctx 0%`. */
export const AUTOPILOT_MARK_SHORT = "no asking";
/** Rows this wide and wider hold the long mark with room to spare. */
export const AUTOPILOT_MARK_WIDE = 90;

/** The mark as a row of `width` columns says it. */
export function autopilotMark(width: number): string {
  return width >= AUTOPILOT_MARK_WIDE ? AUTOPILOT_MARK : AUTOPILOT_MARK_SHORT;
}

/** The one line of a change to `mode`. Autopilot's is the warning that
 * stays until the next key (`composer/model.ts` `AUTOPILOT_NOTICE`). */
export function modeNotice(mode: string): string {
  if (mode === "autopilot") return `autopilot: ${MODE_DOES.autopilot} · ${CHANGE_HINT}`;
  if (mode === "plan" || mode === "chat") return `mode → ${mode} · ${MODE_DOES[mode]}`;
  return `mode → ${mode}`;
}

const MODE_LINE = /^mode → (chat|plan|autopilot)\b/u;

/** The lines a mode change printed (the server's `mode → plan (…)`, and
 * `pending plan cleared (left plan mode)` before it) as the one line the
 * console says; undefined when no line is a mode change. */
export function modeSaid(lines: readonly string[]): string | undefined {
  const kept = lines.flatMap((line) => line.split("\n")).map((line) => line.trim()).filter((line) => line !== "");
  const mode = kept.map((line) => MODE_LINE.exec(line)?.[1]).find((name) => name !== undefined);
  if (mode === undefined) return undefined;
  return [...kept.filter((line) => !MODE_LINE.test(line)), modeNotice(mode)].join(" · ");
}

/** The `output` of `set_interaction_mode`'s reply as lines (strings or
 * `{text}`). */
export function replyLines(reply: unknown): string[] {
  const output = (reply as { output?: unknown } | null | undefined)?.output;
  if (!Array.isArray(output)) return [];
  return output.map((item) => (typeof item === "string" ? item : String((item as { text?: unknown } | null)?.text ?? "")));
}

/** What Shift+Tab says once the bridge answered `reply` to a switch to `asked`. */
export function switchSaid(reply: unknown, asked: string): string {
  const applied = (reply as { mode?: unknown } | null | undefined)?.mode;
  return modeSaid(replyLines(reply)) ?? modeNotice(typeof applied === "string" && applied !== "" ? applied : asked);
}

/** Bare `/mode`: the mode now and what each of the three does. `offline`:
 * there is no bridge, so the last line does not name keys that are
 * refused there. */
export function modeLines(current: string, offline = false): string[] {
  const width = Math.max(...MODES.map((mode) => mode.length));
  const row = (mode: ModeName): string => `${mode === current ? "›" : " "} ${mode.padEnd(width)}  ${MODE_ROW[mode]}`;
  return [`mode: ${current || "unknown"}`, ...MODES.map(row), offline ? MODE_OFFLINE : `${CHANGE_HINT}, or /mode <name>`];
}

/** The Thread note under a plan that was asked for outside plan mode. */
export const PLAN_MODE_NOTE = "a plan you can accept or revise needs plan mode: shift+tab to plan, then ask again";
/** The Thread line of a plan that was kept without running (Esc then
 * Enter, or `edit the request`), in the words of the plan card. */
export const PLAN_KEPT_NOTE = "plan not run: still planning · send a message to change the plan";
export const PLAN_KEPT_NOTE_KEY = "plan-kept";
/** The note's key: one per session (the next one replaces it in place). */
export const PLAN_MODE_NOTE_KEY = "plan-mode";

/** `plan …` as the first word: `plan the next experiment`. */
const PLAN_FIRST = /^(?:please\s+)?plan\b/iu;
/** `plan` as the verb inside a sentence (`can you plan my analysis`), not
 * the noun after an article (`what is the plan for the seminar`). */
const PLAN_VERB = /(?<!\b(?:the|a|an|this|that|its|his|her|their|our|my|your)\s)\bplan\s+(?:my|our|the|this|that|a|an|how|out)\b/iu;
/** A plan asked for as a thing: `give me a plan`, `draft a short plan`. */
const PLAN_ASKED = /\b(?:make|write|draft|propose|give|create|outline|prepare|suggest|come\s+up\s+with)\s+(?:(?:me|us)\s+)?(?:up\s+)?an?\s+(?:[\w-]+\s+){0,2}plan\b/iu;

/** The user asked for a plan in words of their own. Narrow on purpose: a
 * request form, in a message that is neither a command nor a `!command`'s
 * result; a mention of a plan (`explain the Marshall plan`) is not one.
 * The reply is never read. */
export function asksForPlan(text: string): boolean {
  const said = text.trim();
  if (said === "" || said.startsWith("/") || said.startsWith("!") || parseShellRelay(text) !== undefined) return false;
  return [PLAN_FIRST, PLAN_VERB, PLAN_ASKED].some((form) => form.test(said));
}

/** A turn that ended `end` in `mode` after the user said `text` gets the note. */
export function planNoteDue(text: string, mode: string, end: string): boolean {
  return end === "done" && mode !== "plan" && asksForPlan(text);
}
