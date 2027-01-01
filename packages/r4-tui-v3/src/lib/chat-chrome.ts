/**
 * How the chat column spends its fixed rows (UX review 2026-12-30,
 * rubric-28: on a short terminal the rows go to the conversation and to
 * cards that need an answer).
 *
 * At 80x24 five rows showed the reply: the rest was the "Chat with R4"
 * title, the panel's blank padding rows, a blank row between every part, a
 * "Thought:" row and a timing row that stayed after the turn, and a
 * three-row message box. Below SHORT_TERMINAL_ROWS the title, the padding
 * rows and the blank rows go and the message box is one row high.
 */

/** Terminal rows from which the chat column has its roomy layout. */
export const SHORT_TERMINAL_ROWS = 30;

export interface ChatChrome {
  /** The "Chat with R4" title row is shown. */
  title: boolean;
  /** Blank rows above and below the panel's content (0 or 1). */
  padY: 0 | 1;
  /** Blank rows between the parts of the column (0 or 1). */
  gap: 0 | 1;
  /** Height of the message box. */
  composerRows: 1 | 3;
  /** The stand-alone timing row ("first words after …") is shown. */
  timing: boolean;
}

export function chatChrome(termRows: number, verbose = false): ChatChrome {
  const roomy = termRows >= SHORT_TERMINAL_ROWS;
  return {
    title: roomy,
    padY: roomy ? 1 : 0,
    gap: roomy ? 1 : 0,
    composerRows: roomy ? 3 : 1,
    timing: roomy || verbose,
  };
}

/** Rows the short layout gives back to a waiting card, compared with the
 * roomy one: the title, two padding rows, two of the message box and the
 * blank rows between the parts. Counted low on purpose: a card that
 * thinks it has less room than it has still shows every key. */
export const SHORT_CHROME_ROWS_SAVED = 7;

export function chromeRowsSaved(termRows: number): number {
  return termRows >= SHORT_TERMINAL_ROWS ? 0 : SHORT_CHROME_ROWS_SAVED;
}

export interface ThoughtView {
  text: string;
  open: boolean;
  expanded: boolean;
}

/** Is the "Thought:" widget on screen? While the model thinks, yes. Once
 * the turn has ended it leaves (Alt+T or Ctrl+O bring it back), and while a
 * card waits for an answer it gives its rows to the card. */
export function thoughtVisible(
  thought: ThoughtView,
  turn: { running: boolean; cardWaiting: boolean; verbose: boolean },
): boolean {
  if (!thought.open && !thought.text) return false;
  if (thought.expanded || turn.verbose) return true;
  if (turn.cardWaiting) return false;
  return thought.open || turn.running;
}
