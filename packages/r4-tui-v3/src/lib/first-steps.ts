/**
 * What a researcher can type first, in plain words: one list for the title
 * screen, the empty chat's greeting and the welcome row (UX review
 * 2026-12-30, tui-classic-rubric-14: the title screen spoke of "pane verbs",
 * "card verbs" and "selectable overlays", the footer said "esc to skip"
 * without saying what, and "Ctrl+P lists keyboard shortcuts" was not true:
 * it searches the commands). No function keys: some terminals cannot send
 * them, /help is the same screen.
 */

/** One line in its wordings, longest first: a narrow terminal gets fewer
 * words, never fewer commands or keys (wave decision D7; at 60 columns the
 * title cut "/job li" and "Ctrl+P" mid-word). */
type Wordings = string[];

const CHAT_STEP: Wordings = ["Type a question and press Enter to chat with R4", "Type a question, press Enter"];
const TOUR_STEP: Wordings = [
  "/tour  guided tour · /help  keys and commands · Ctrl+P  all commands",
  "/tour · /help keys, commands · Ctrl+P all commands",
  "/tour · /help · Ctrl+P commands",
];

/** A console with a platform behind it. */
const LIVE_STEPS: Wordings[] = [
  CHAT_STEP,
  [
    "/project list  projects · /workflow  workflows · /job list  jobs",
    "/project list · /workflow · /job list",
  ],
  TOUR_STEP,
];

/** The demo adapter (also the fallback when the r4 CLI is missing): only
 * what works on sample data. /project, /workflow and /job all answer
 * "requires a live backend" there (wave decisions D6, D8). */
const DEMO_STEPS: Wordings[] = [
  ["Type a question and press Enter (demo: no model answers)", "Type a question, press Enter (demo)"],
  [
    "/endpoints  sample endpoints and jobs · /health  how to connect",
    "/endpoints sample data · /health how to connect",
    "/endpoints · /health",
  ],
  TOUR_STEP,
];

const TITLE_HINTS: Wordings = [
  "enter to send or begin · esc to skip this title screen · /help for commands",
  "enter to send or begin · esc to skip the title · /help",
  "enter begin · esc skip title · /help",
];

/** The longest wording that fits `width` cells, else the shortest. */
function fit(wordings: Wordings, width: number): string {
  return wordings.find((text) => text.length <= width) ?? wordings[wordings.length - 1]!;
}

/** The three first-run lines for this console: `demo` picks the list that
 * works on sample data, `width` the wording that fits (cells per line). */
export function firstSteps(demo = false, width = Number.POSITIVE_INFINITY): string[] {
  return (demo ? DEMO_STEPS : LIVE_STEPS).map((wordings) => fit(wordings, width));
}

/** The live console's lines in full (each fits 80 columns). */
export const FIRST_STEPS = firstSteps();

/** Title screen footer. With an empty box Enter and Esc both open the chat;
 * with text, Enter sends it and Esc carries it into the chat's composer. */
export const TITLE_HINT = TITLE_HINTS[0]!;

/** The footer in the wording that fits `width` cells. */
export function titleHint(width = Number.POSITIVE_INFINITY): string {
  return fit(TITLE_HINTS, width);
}

/** The sign-in line of a signed-out console (lib/signin-notice): short
 * enough for one row at 80 columns. */
export const SIGNED_OUT_LINE = "You are not signed in. Type /connect to sign in, or /login <token>.";

/** The same in the greeting, which is on screen until the first message
 * (at 80x24 the transcript row above it can be scrolled off). */
export const SIGNED_OUT_STEP = "· Not signed in: type /connect to sign in";

/** Rows of the empty chat's greeting, under its "First steps" head; a
 * signed-out console leads with the sign-in step, a demo console lists
 * what works on sample data. */
export function greetingRows(signedOut = false, demo = false): string[] {
  const rows = firstSteps(demo).slice(1).map((row) => `· ${row}`);
  return signedOut ? [SIGNED_OUT_STEP, ...rows] : rows;
}
