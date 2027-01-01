/**
 * The commands of the message box (UX review 2026-12-30, web-next-rubric-05,
 * decision D2). A command is one `/word` typed alone; Enter runs exactly
 * what is typed or what the user marked in the list, never the nearest
 * match. Nothing here is sent to the model. Pure.
 */

import type { Command } from "../ui";

export interface AppCommand {
  /** Without the slash, lower case. */
  name: string;
  /** What it does, in a few words. */
  does: string;
}

export const COMMANDS: readonly AppCommand[] = [
  { name: "help", does: "Show the keys and commands" },
  { name: "new", does: "Start a new conversation" },
  { name: "conversations", does: "Find a conversation" },
  { name: "activity", does: "Open or close Activity" },
  { name: "models", does: "Open Model Services" },
  { name: "workflows", does: "Open Workflows" },
  { name: "media", does: "Open Media review" },
  { name: "stop", does: "Stop the answer that is being written" },
  { name: "pause", does: "Pause the current hosted session" },
  { name: "resume", does: "Resume the current hosted session" },
];

/** The names, for console-ui's composer (`ComposerEnv.commands`). */
export const COMMAND_NAMES: readonly string[] = COMMANDS.map((command) => command.name);

/** Said by `/stop` when no answer is being written. */
export const NOTHING_TO_STOP = "No answer is being written, so there is nothing to stop.";
/** Said by a venue lifecycle command without a current hosted session. */
export const NO_HOSTED_SESSION = "Open a hosted session before using /pause or /resume.";
/** Under the box while the list is open and nothing is marked. */
export const MENU_HINT = "↑ ↓ choose a command · Enter runs a command typed in full · Esc closes the list";

type VenueLifecycleCommand = Extract<Command, { kind: "venue.pause" | "venue.resume" }>;

/** The existing venue command for an exact lifecycle name and hosted
 * session. Other names (notably `stop`) and a missing session build nothing. */
export function venueLifecycleCommand(name: string, sid: string | undefined): VenueLifecycleCommand | undefined {
  if (sid === undefined) return undefined;
  if (name === "pause") return { kind: "venue.pause", sid };
  if (name === "resume") return { kind: "venue.resume", sid };
  return undefined;
}

/** The local feedback for a lifecycle command that has no session to send. */
export function venueLifecycleNotice(name: string, sid: string | undefined): string | undefined {
  if (sid !== undefined || (name !== "pause" && name !== "resume")) return undefined;
  return NO_HOSTED_SESSION;
}

/** A slash and the start of one word, nothing after it. */
const PREFIX = /^\/([A-Za-z][A-Za-z0-9-]*)?$/;

/**
 * The commands to list while `text` is in the message box: every command
 * when it is `/` alone, those whose name starts with the word after the
 * slash otherwise (case ignored). Any other text (a message, a path, a
 * slash after other words): none.
 */
export function commandMenu(text: string): readonly AppCommand[] {
  const match = PREFIX.exec(text);
  if (match === null) return [];
  const prefix = (match[1] ?? "").toLowerCase();
  return COMMANDS.filter((command) => command.name.startsWith(prefix));
}

/** Edits (insert, delete, replace one character) that turn `a` into `b`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const replace = (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(replace, (row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** How far `word` is from the command `name`: 0 when one starts with the
 * other, else the number of edits. */
function gap(word: string, name: string): number {
  return name.startsWith(word) || word.startsWith(name) ? 0 : distance(word, name);
}

/** Edits a word of this length may be away from a command: one, and two
 * from seven letters on. A short word is near too many names (`/tmp` is
 * two edits from `stop`). */
function allowed(word: string): number {
  return word.length >= 7 ? 2 : 1;
}

/**
 * The command the user may have meant by `typed` (`/hel` → `help`), or
 * undefined: the nearest name, when one starts with the other or they
 * differ by a typing slip (`allowed`). It is only ever offered, never run.
 */
export function suggestion(typed: string): string | undefined {
  const word = typed.replace(/^\//, "").toLowerCase();
  if (word === "") return undefined;
  let best: { name: string; gap: number } | undefined;
  for (const { name } of COMMANDS) {
    const away = gap(word, name);
    if (away <= allowed(word) && (best === undefined || away < best.gap)) best = { name, gap: away };
  }
  return best?.name;
}

/** What the box says when Enter was pressed on a `/word` that is no
 * command: it was not sent, what it may have been, what to do next. */
export function noCommandText(typed: string): string {
  const meant = suggestion(typed);
  const next = meant === undefined ? "Type / alone to see the commands." : `Did you mean /${meant}?`;
  return `No command ${typed}: nothing was sent. ${next} To send this text as a message, add words to it.`;
}
