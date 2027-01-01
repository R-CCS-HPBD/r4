/**
 * The letters and words of the verb menus: the one table (2026-12-25, UX
 * review finding 14). Before, a verb's letter was the first free one of
 * its label, so `stop` was `s` in one menu and `t` in the next, and the
 * same verb was `logs` in Tasks and `log` in the team-up's viewer.
 *
 * - A verb is known by its id. What follows a colon names the object it
 *   acts on (`approve:train`) and has no part in it; `confirm:<id>` is the
 *   verb itself, asked about.
 * - `VERB_LETTERS`: the verb's letter in every menu that has it. A verb
 *   that is not here takes the first letter of its label that is free.
 * - `VERB_LABELS`: the words of a verb that more than one surface has: the
 *   Tasks menu's (the core's `tasks/verbs.ts`), for the viewers.
 * - `reload`'s key is `f5`, not a letter: F5 reads again in every viewer
 *   and page, and the menu's row names it (2026-12-30).
 */

/** Id → letter; "" for a verb whose key is not a letter. */
export const VERB_LETTERS: Readonly<Record<string, string>> = {
  // What reads. The Tasks menu says `dag` and `log` where a viewer says
  // `graph` and `logs`.
  logs: "l",
  log: "l",
  traces: "t",
  graph: "g",
  dag: "g",
  results: "r",
  report: "o",
  diff: "d",
  details: "d",
  definition: "f",
  job: "j",
  events: "v",
  next: "n",
  previous: "b",
  thread: "h",
  // What changes the work.
  approve: "a",
  reject: "e",
  talk: "k",
  run: "n",
  tailor: "i",
  pause: "p",
  resume: "u",
  retry: "y",
  stop: "s",
  keep: "n",
  save: "v",
  clear: "x",
  // Every menu's last rows.
  copy: "c",
  copy_id: "c",
  zoom: "w",
  // 2026-12-30 (UX review rubric-28): the row had no key beside it. F5
  // reads again in every viewer and page, and in the open menu too.
  reload: "f5",
};

export const VERB_LABELS = {
  logs: "logs",
  traces: "traces",
  graph: "graph",
  results: "results",
  report: "report",
  run: "run iteration",
  tailor: "tailor prompts",
  pause: "pause",
  resume: "resume",
  retry: "retry",
  stop: "stop",
  /** The footer's Enter says the first word (`enter wide`, `enter side`). */
  wide: "wide: the whole page",
  side: "side: beside the chat",
  reload: "read again",
} as const;

const CONFIRMED = "confirm:";

/** The letter of verb `id` in every menu; undefined: it has none of its own. */
export function verbLetter(id: string): string | undefined {
  const plain = id.startsWith(CONFIRMED) ? id.slice(CONFIRMED.length) : id;
  const verb = plain.split(":", 1)[0] ?? "";
  return Object.hasOwn(VERB_LETTERS, verb) ? VERB_LETTERS[verb] : undefined;
}
