/**
 * The footer-key vocabulary of shell2: the one place a key label and its
 * word are written (lane ux, 2026-12-04). A footer names "the two or three
 * keys valid for the current focus, then the help key" (console overhaul
 * plan 2026-11-24, section 2.2), so every pane builds its keys from here
 * and no pane spells `esc` its own way.
 *
 * Rules:
 *
 * 1. A label is `<key> <word>`: the key in lower case as it is printed on
 *    a keyboard (`enter`, `esc`, `tab`, `f5`, `^R` for Ctrl+R), then one
 *    word for what it does here.
 * 2. **Esc says where it goes** (`escKey`): `esc clear` while a filter has
 *    text (Esc empties it first), `esc back` inside a stack (a page under
 *    this one, a stage of a card), `esc close` at the top level,
 *    `esc cancel` for an edit that is thrown away.
 * 3. **F5 is `reload`**; it is `retry` only on a pane that shows a failure.
 * 4. **A footer never names a key that only answers with a toast.** A key
 *    that is not wired yet is left out until it works.
 * 5. **The help key is the one that works here** (`helpKey`): `? help`
 *    while the composer has the keys; `f1 help` where typed text is a
 *    filter or an answer, so `?` is a character (every pane, the Sessions
 *    inbox since 2026-12-30); none where no key opens help: the help page
 *    itself (`?` and F1 close it), and under a setup overlay, which keeps
 *    every key.
 * 6. At most `FOOTER_KEYS_MAX` keys before the help key (`footerKeys`), so
 *    a footer is at most three keys and the help key, in that order.
 *    **One exception, and only one:** a page that stands beside the chat,
 *    or was given the whole width from there, names the key that moves it
 *    between the two (`^W wide`, `^W side`) after Esc and before the help
 *    key (`Pane.also`, `pane.ts`). It is a key of the page as a whole, not
 *    of the focus; it is the first to go when the row is short, and no
 *    other key may stand in that place. So `/status` beside the chat reads
 *    `↑↓ scroll · . actions · esc close · ^W wide · f1 help` (written here
 *    2026-12-31: the rule said three and the screen showed four;
 *    `tests/shell2/ux-frame-shell2.test.ts` pins both).
 * 7. **A narrow row gets fewer words, not fewer keys** (`terseKey`, UX
 *    review 2026-12-30, decision D1): where the keys that answer a card do
 *    not fit, `enter` is written `↵` and `or` is left out
 *    (`1-3 ↑↓ ↵ · esc reject`). Only the dock's card does this. In the
 *    ASCII set `enter` stays a word.
 */

/** Every label a shell2 footer or hint row prints. */
export const KEY = {
  // Enter
  open: "enter open",
  choose: "enter choose",
  run: "enter run",
  // The run form (UX review 2026-12-30, rubric-05): Enter on a field shows
  // what would start; Enter there starts it.
  review: "enter review",
  start: "enter start",
  send: "enter send",
  confirm: "enter confirm",
  // The note of an approval names the answer Enter sends (UX review
  // 2026-12-30, finding persona-04).
  approveOnce: "enter approve once",
  rejectNote: "enter reject",
  rename: "enter rename",
  // Esc
  back: "esc back",
  close: "esc close",
  cancel: "esc cancel",
  clear: "esc clear",
  reject: "esc reject",
  revise: "esc revise",
  // A question is not rejected (UX review 2026-12-30, finding rubric-21):
  // Esc on its card asks `dismiss this question?`, and says so.
  dismiss: "esc dismiss",
  toComposer: "esc composer",
  // Tab between a region beside the Thread and the composer (lane L4
  // 2026-12-04, plan P2; seam I15: the help page writes these words)
  tabChat: "tab chat",
  // From the composer to the Thread's last object, where `.` lists its
  // verbs (after a failed turn: retry, edit, details). 2026-12-24.
  tabThread: "tab thread",
  // Enter on an empty composer after a failed turn sends it again (lane
  // chat's `enterEmpty`, keys audit row 5, 2026-12-24).
  retryLast: "enter retry",
  tabTasks: "tab tasks",
  tabPane: "tab pane",
  // F5
  reload: "f5 reload",
  retry: "f5 retry",
  // Moving
  scroll: "↑↓ scroll",
  pageScroll: "pgup pgdn scroll",
  follow: "end follow",
  // A viewer beside the Thread: Enter gives it the whole page, and back
  // (2026-12-24)
  wide: "enter wide",
  side: "enter side",
  // A page beside the chat (2026-12-30, rubric-06): Ctrl+W gives it the
  // whole width, and back. Typed letters are the page's filter.
  pageWide: "^W wide",
  pageSide: "^W side",
  // A viewer with rows (a sub-agent's events, the side questions):
  // `enter open` on a folded row, this on an open one (2026-12-25)
  fold: "enter fold",
  // The interactive terminal (2026-12-24): Ctrl+] passes the keys between
  // the shell and the console; Shift+PgUp pages its scrollback while typing
  shellLeave: "^] leave shell",
  shellType: "^] type",
  shellScroll: "shift+pgup scroll",
  // The live line under a card (2026-12-30, rubric-21): Esc is the card's
  // there, so the key that stops the turn is Ctrl+C, and the line says so.
  stopTurn: "^C stop",
  restart: "enter restart",
  // Lane knowledge, 2026-12-24 (audit C2): the science catalog asks the
  // server for the typed words, and Esc leaves a search for the whole list.
  search: "enter search",
  // 2026-12-25 (audit K2): on Knowledge, typed words that are a question.
  ask: "enter ask",
  allRows: "esc all",
  nextField: "tab next",
  cardPage: "Pg↑↓ card",
  // A pane's own verbs
  actions: ". actions",
  renameSession: "^R rename",
  answer: "^G answer",
  // The footer of a finished turn says it so (`r4-console-core` DETAIL_KEY).
  details: "^O detail",
  // Help
  help: "? help",
  helpF1: "f1 help",
} as const;

export type KeyLabel = (typeof KEY)[keyof typeof KEY];

/** A footer names at most this many keys before the help key. */
export const FOOTER_KEYS_MAX = 3;

export interface EscContext {
  /** Typed filter text Esc empties first. */
  filter?: string;
  /** Panes open in this stack, this one included. Above 1: Esc goes back. */
  depth?: number;
}

/** What Esc does here, in the vocabulary's words (rule 2). */
export function escKey(context: EscContext = {}): KeyLabel {
  if ((context.filter ?? "") !== "") return KEY.clear;
  return (context.depth ?? 1) > 1 ? KEY.back : KEY.close;
}

/** Who has the keys, as far as the help key cares (rule 5). */
export type HelpFocus = "composer" | "typing" | "none";

/** The help key that works for `focus`; "" when no key opens help there. */
export function helpKey(focus: HelpFocus): string {
  if (focus === "composer") return KEY.help;
  return focus === "typing" ? KEY.helpF1 : "";
}

/** The keys of a footer: blanks dropped, at most `FOOTER_KEYS_MAX`. The
 * last key given is kept when there are too many: it is Esc, the way out. */
export function footerKeys(keys: readonly string[]): string[] {
  const named = keys.filter((key) => key !== "");
  if (named.length <= FOOTER_KEYS_MAX) return named;
  return [...named.slice(0, FOOTER_KEYS_MAX - 1), named[named.length - 1] as string];
}

/** The label in fewer columns (rule 7): `1-3 or ↑↓ enter` → `1-3 ↑↓ ↵`,
 * `enter confirm` → `↵ confirm`. The key stays named. With `ascii` the
 * word `enter` stays (`1-3 ↑↓ enter`, drawn `1-3 ^v enter`): the ASCII set
 * has no mark for `↵`, and a terminal that needs that set cannot show it. */
export function terseKey(label: string, ascii = false): string {
  const short = label.replace(" or ", " ");
  return ascii ? short : short.replace(/\benter\b/u, "↵");
}

/** `Pg↑↓ card` in fewer columns: the key without its word. */
export const TERSE_CARD_PAGE = "Pg↑↓";

/** `1-3 or ↑↓ enter` for a card of options; `1 or enter` for one option.
 * Only 1 to 9 answer by digit, so a card of 12 options says `1-9`. */
export function choiceKeys(count: number): string {
  if (count <= 1) return "1 or enter";
  return `1-${Math.min(count, 9)} or ↑↓ enter`;
}
