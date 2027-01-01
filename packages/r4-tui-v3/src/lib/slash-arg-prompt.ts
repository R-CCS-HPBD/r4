/**
 * What to say when a slash command needs more input (UX review 2026-12-30,
 * tui-classic-rubric-20). Enter on "/project" or "/job" put the command
 * back in the composer and printed nothing, so it read as a dead key: a
 * second Enter did the same, and text typed next was appended blindly.
 *
 * The command still returns to the composer; this is the line that says
 * why, and lists the choices. Pure: the callers pass the catalog rows.
 */

export interface ArgPromptEntry {
  name: string;
  help?: string;
  aliases?: string[];
  subcommands?: string[];
  argsHint?: string;
}

export interface SubcommandHelp {
  name: string;
  help: string;
}

const COMPOSER_TAIL = "It is in the composer: add the rest, then Enter.";

/** The words of a seeded draft: "/project create " → ["project", "create"].
 * Placeholders a handler put in the seed ("<id>", "[new name]") are not words. */
function seedWords(seed: string): string[] {
  return seed
    .trim()
    .replace(/^\//, "")
    .split(/\s+/)
    .filter((word) => word && !/^[<[]/.test(word) && !/[>\]]$/.test(word));
}

function findEntry(name: string, entries: readonly ArgPromptEntry[]): ArgPromptEntry | undefined {
  const lower = name.toLowerCase();
  return entries.find((e) => e.name === lower) ?? entries.find((e) => (e.aliases ?? []).includes(lower));
}

/** "<a|b|c>" is a list of sub-commands written as a usage token: not useful
 * beside the list itself. */
function usageOf(entry: ArgPromptEntry | undefined): string {
  const hint = (entry?.argsHint ?? "").trim();
  return hint && !/^<[\w|-]+>$/.test(hint) ? hint : "";
}

function bareCommandNotice(name: string, entry: ArgPromptEntry | undefined): string {
  const subs = entry?.subcommands ?? [];
  if (subs.length > 0) return `/${name} needs a sub-command: ${subs.join(" · ")}.`;
  const usage = usageOf(entry);
  if (usage) return `/${name} needs more: /${name} ${usage}.`;
  const help = (entry?.help ?? "").trim();
  return help ? `/${name} needs more input. ${help}.`.replace(/\.\.$/, ".") : `/${name} needs more input.`;
}

function subCommandNotice(words: string[], subs: readonly SubcommandHelp[]): string {
  const path = `/${words.join(" ")}`;
  const help = subs.find((s) => s.name === words[1])?.help.trim() ?? "";
  return help ? `${path} needs more input. ${help}.`.replace(/\.\.$/, ".") : `${path} needs more input.`;
}

/**
 * The notice for a draft a command handed back (`/project `, `/job `,
 * `/project create `). `subHelp` maps a command to its sub-commands' usage
 * lines (the /project table).
 */
export function argPromptNotice(
  seed: string,
  entries: readonly ArgPromptEntry[],
  subHelp: Readonly<Record<string, readonly SubcommandHelp[]>> = {},
): string {
  const words = seedWords(seed);
  const typed = words[0];
  if (!typed) return "";
  const entry = findEntry(typed, entries);
  const name = entry?.name ?? typed;
  const body =
    words.length > 1
      ? subCommandNotice([name, ...words.slice(1)], subHelp[name] ?? [])
      : bareCommandNotice(name, entry);
  return `${body} ${COMPOSER_TAIL}`;
}

/** The draft to seed: the handler's text, its trailing blanks made one. */
export function argPromptDraft(seed: string): string {
  return seed.replace(/\s+$/, " ");
}

/** The key the notice is stored under, so a repeated Enter updates one row. */
export function argPromptKey(seed: string): string {
  return `slash-args:${seedWords(seed).join(" ")}`;
}
