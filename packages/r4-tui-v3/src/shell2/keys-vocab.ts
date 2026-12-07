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
 *    filter or an answer, so `?` is a character; none where neither opens
 *    help (the Sessions inbox, the help page itself).
 * 6. At most `FOOTER_KEYS_MAX` keys before the help key (`footerKeys`).
 */

/** Every label a shell2 footer or hint row prints. */
export const KEY = {
  // Enter
  open: "enter open",
  choose: "enter choose",
  run: "enter run",
  send: "enter send",
  confirm: "enter confirm",
  rename: "enter rename",
  // Esc
  back: "esc back",
  close: "esc close",
  cancel: "esc cancel",
  clear: "esc clear",
  reject: "esc reject",
  revise: "esc revise",
  toComposer: "esc composer",
  // Tab between a region beside the Thread and the composer (lane L4
  // 2026-12-04, plan P2; seam I15: the help page writes these words)
  tabChat: "tab chat",
  tabTasks: "tab tasks",
  tabPane: "tab pane",
  // F5
  reload: "f5 reload",
  retry: "f5 retry",
  // Moving
  scroll: "↑↓ scroll",
  pageScroll: "pgup pgdn scroll",
  follow: "end follow",
  nextField: "tab next",
  cardPage: "Pg↑↓ card",
  // A pane's own verbs
  actions: ". actions",
  renameSession: "^R rename",
  answer: "^G answer",
  details: "^O details",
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

/** `1-3 or ↑↓ enter` for a card of options; `1 or enter` for one option.
 * Only 1 to 9 answer by digit, so a card of 12 options says `1-9`. */
export function choiceKeys(count: number): string {
  if (count <= 1) return "1 or enter";
  return `1-${Math.min(count, 9)} or ↑↓ enter`;
}
