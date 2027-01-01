/**
 * Key handling of the tool-approval card (UX review 2026-12-30, D1).
 *
 * One function decides every key that reaches a waiting card, from its
 * three doors: the card's own KeyTrap, the global keymap's approval verbs,
 * and the composer when it kept native focus. The rules are
 * lib/approval-options approvalKeyAction; this module holds the card's
 * state (marked row, hint) and the side effects:
 *
 *  - text the person meant for the composer is appended to the tab's draft
 *    and the card says so (never swallowed, never an answer);
 *  - while text typed at the card is in the draft, no letter and no bare
 *    Enter answers (a slow "actually wait" must not approve on its `y`, nor
 *    on the Enter that was meant to send it). The deliberate way forward
 *    leaves the text alone: an arrow marks a row (no sentence contains one)
 *    and Enter then answers it, the text still in the draft. Backspace
 *    takes the text back, Esc still rejects, and the card says so;
 *  - pasted text is kept for the composer like typed text;
 *  - a letter answer (y, n, r, and the `a` that marks the standing grant)
 *    waits one letter window (lib/card-guard LETTER_WINDOW_MS): a printable
 *    key or a paste inside it makes the letter and what follows text ("you
 *    should not", "no stop", "run it later" answer nothing), else the
 *    letter answers when the window ends. Enter inside the window takes
 *    the letter at once; any other key takes it back and does its own work
 *    (Esc rejects, an arrow marks a row, Ctrl+U clears);
 *  - "always this session" is a marked row confirmed with Enter, never one
 *    letter; an `a` that turns out to start a word goes to the draft too,
 *    with the letter typed after it, whatever that letter is and however
 *    slowly it comes (`a` then a letter is never an answer);
 *  - a command with rows that were never on screen is not allowed: the
 *    first press scrolls, and the card says to read on; the press that
 *    shows the last rows starts the guard of a new card, so a double press
 *    does not allow rows that were on screen for a tenth of a second.
 */

import { createSignal } from "solid-js";
import { actions, activeTab, workspace } from "../stores";
import { respondToolApproval } from "../bridge/approval-bridge";
import {
  approvalHint,
  approvalKeyAction,
  approvalRowAction,
  type ApprovalHintReason,
  type ApprovalKeyAction,
  type ApprovalOption,
  type ApprovalRow,
  type ApprovalRowAction,
} from "../lib/approval-options";
import {
  afterLetterWindow,
  cardAppeared,
  cardGone,
  cardGuarded,
  cardRevealed,
  noteTextKey,
  revealGuarded,
} from "../lib/card-guard";

export interface ApprovalCardDeps {
  /** The answers the card on screen offers ([] when none is open). */
  options: () => readonly ApprovalOption[];
  /** Rows of the command that were never on screen. */
  unread: () => number;
  /** Show the next page of the command. */
  scrollPage: () => void;
  /** PgUp / PgDn (and the arrows of a card without option rows). */
  scrollKey: (name: string) => boolean;
  /** Open the reject-with-feedback stage. */
  openFeedback: () => void;
  /** Text cells of the card's hint line. */
  width: () => number;
  /** The option rows are on screen (else the arrows scroll the command). */
  rowsShown: () => boolean;
}

/** The door the composer uses while it holds native focus: the mounted
 * card's key function (null when no card is mounted). */
let mountedCardKey: ((name: string, char: string, ctrl?: boolean) => boolean) | null = null;

let mountedCardPaste: ((text: string) => boolean) | null = null;

const ENTER_KEYS = new Set(["return", "enter"]);
const ARROW_KEYS = new Set(["up", "down"]);

/** Hand one key to the card on screen. False: no card, or not a card key. */
export function approvalCardKey(name: string, char: string, ctrl = false): boolean {
  return mountedCardKey ? mountedCardKey(name, char, ctrl) : false;
}

/** The guard id of the active tab's card (ids are per bridge, so per tab). */
export function approvalGuardId(): string | null {
  const card = activeTab().toolApproval;
  return card ? `approval:${workspace.activeChatTabId}:${String(card.id)}` : null;
}

/** Hand pasted text to the card on screen: kept for the composer, never an
 * answer. False: no card (the paste is the caller's). */
export function approvalCardPaste(text: string): boolean {
  return mountedCardPaste ? mountedCardPaste(text) : false;
}

/** Append text typed at a card to the tab's draft: the store field (the
 * truth) and the composer's own buffer (the seeded-draft channel). */
export function keepTypedText(text: string): void {
  setDraftText(`${activeTab().chatDraft ?? ""}${text}`);
}

function setDraftText(next: string): void {
  actions.setChatDraft(next);
  actions.setPendingChatDraft(next);
}

/** A letter answer waiting for its window to end. */
interface HeldLetter {
  id: string;
  action: ApprovalKeyAction;
  key: string;
  char: string;
  cancel: () => void;
}

/** A printable key that would answer, open the feedback stage or mark the
 * standing grant: y, r, n, a. (Esc, Enter and the arrows type nothing.) */
function isLetterAnswer(action: ApprovalKeyAction, char: string): boolean {
  return char !== "" && LETTER_ANSWERS.has(action.kind);
}

const LETTER_ANSWERS = new Set<ApprovalKeyAction["kind"]>(["answer", "feedback", "select"]);

export function createApprovalCardKeys(deps: ApprovalCardDeps) {
  const [selected, setSelected] = createSignal<ApprovalRow>("once");
  const [hint, setHint] = createSignal<string | null>(null);
  /** `a` marked the standing grant and no key came since: a printable key
   * now means the `a` began a word. */
  let markedByLetter = false;
  /** The character that marked it ("A" of "Actually"), kept as typed. */
  let markChar = "a";
  /** An arrow marked the row: with text kept, Enter may answer it. */
  let arrowMarked = false;
  let guardId: string | null = null;
  /** Text typed at this card (the tail of the tab's draft). */
  let typed = "";
  /** A letter answer inside its window (see the header). */
  let held: HeldLetter | null = null;

  /** Forget the held letter (its timer too) and hand it back. */
  const takeHeld = (): HeldLetter | null => {
    const was = held;
    held = null;
    was?.cancel();
    return was;
  };

  const hintFor = (reason: ApprovalHintReason): string =>
    approvalHint(deps.options(), reason, { width: deps.width(), typed, selected: selected(), arrows: deps.rowsShown() });

  /** The hint while text is kept: what Enter does once an arrow marked a row. */
  const keptHint = (): string => hintFor(arrowMarked ? "marked" : "text");

  /** A new card (or none): nothing carries over from the previous one. */
  const reset = (): void => {
    if (guardId) cardGone(guardId);
    guardId = approvalGuardId();
    if (guardId) cardAppeared(guardId, Date.now());
    setSelected("once");
    setHint(null);
    takeHeld();
    markedByLetter = false;
    arrowMarked = false;
    typed = "";
  };

  /** Backspace / Ctrl+U on text typed at the card: take it back out of the
   * draft. False when there is none (the key is then not the card's). */
  const eraseTyped = (count: number): boolean => {
    if (typed.length === 0) return false;
    const cut = Math.min(count, typed.length);
    const draft = activeTab().chatDraft ?? "";
    typed = typed.slice(0, typed.length - cut);
    if (draft.length >= cut) setDraftText(draft.slice(0, draft.length - cut));
    setHint(typed ? keptHint() : null);
    return true;
  };

  const editKey = (key: string, ctrl: boolean): boolean => {
    if (key === "backspace") return eraseTyped(1);
    if (ctrl && key === "u") return eraseTyped(typed.length);
    return false;
  };

  /** Text kept at the card holds every key but one: Enter after an arrow
   * marked a row (a deliberate, non-text way to answer; the draft stays). */
  const textHolds = (key: string): boolean => typed.length > 0 && !(arrowMarked && ENTER_KEYS.has(key));

  /** A key that is text whatever its letter: the card is guarded, text
   * typed at it is kept, or a character follows the marking `a` ("ay…",
   * "and…", "are…": the y / n / r is not an answer, at any speed). */
  const isGuarded = (id: string, key: string, char: string, now: number): boolean =>
    cardGuarded(id, now) || textHolds(key) || (char !== "" && markedByLetter);

  /** Keep text for the composer (typed or pasted): never an answer. */
  const keep = (text: string, now: number): boolean => {
    // Typing never leaves the standing grant marked.
    setSelected("once");
    markedByLetter = false;
    arrowMarked = false;
    noteTextKey(now);
    typed += text;
    keepTypedText(text);
    setHint(hintFor("text"));
    return true;
  };

  /** A text key; the `a` that marked the row comes back first when this
   * key shows it began a word. */
  const keepText = (char: string, now: number): boolean => keep(`${markedByLetter ? markChar : ""}${char}`, now);

  /** Pasted text is text, and so is a letter still inside its window. */
  const onPaste = (text: string): boolean => {
    if (!approvalGuardId() || text === "") return false;
    return keep(`${takeHeld()?.char ?? ""}${text}`, Date.now());
  };

  /** The press that shows the last rows starts a guard: the rows were not
   * on screen long enough to be read. */
  const noteShown = (before: number, now: number): void => {
    if (guardId && before > 0 && deps.unread() === 0) cardRevealed(guardId, now);
  };

  const showMore = (now: number): boolean => {
    const before = deps.unread();
    deps.scrollPage();
    noteShown(before, now);
    setHint(hintFor(deps.unread() > 0 ? "unread" : "shown"));
    return true;
  };

  /** Allow answers wait until the whole command has been shown, and a
   * moment longer (lib/card-guard, the reveal guard). */
  const answer = (decision: ApprovalOption, now: number): boolean => {
    if (decision === "reject") return respondToolApproval(decision);
    if (deps.unread() > 0) return showMore(now);
    if (guardId && revealGuarded(guardId, now)) {
      setHint(hintFor("shown"));
      return true;
    }
    return respondToolApproval(decision);
  };

  const confirm = (action: ApprovalRowAction, now: number): boolean => {
    if (action.kind === "answer") return answer(action.decision, now);
    deps.openFeedback();
    return true;
  };

  const select = (row: ApprovalRow, name: string, char: string): boolean => {
    setSelected(row);
    markedByLetter = name === "a";
    markChar = char || "a";
    arrowMarked = ARROW_KEYS.has(name);
    setHint(typed ? keptHint() : null);
    return true;
  };

  const scroll = (name: string, now: number): boolean => {
    const before = deps.unread();
    const used = deps.scrollKey(name);
    noteShown(before, now);
    return used;
  };

  const apply = (action: ApprovalKeyAction, name: string, char: string, now: number): boolean => {
    switch (action.kind) {
      case "select":
        return select(action.row, name, char);
      case "text":
        return keepText(char, now);
      case "ignored":
        setHint(typed ? keptHint() : hintFor("guard"));
        return true;
      case "pass":
        return scroll(name, now);
      default:
        return confirm(action, now);
    }
  };

  /** The window of a held letter ended with no key after it: it answers. */
  const releaseHeld = (): void => {
    const was = takeHeld();
    if (was && approvalGuardId() === was.id) apply(was.action, was.key, was.char, Date.now());
  };

  /** A letter answer waits one window for the key that may follow it. */
  const hold = (id: string, action: ApprovalKeyAction, key: string, char: string): boolean => {
    held = { id, action, key, char, cancel: afterLetterWindow(releaseHeld) };
    return true;
  };

  const decide = (id: string, key: string, char: string, ctrl: boolean, now: number): boolean => {
    if (editKey(key, ctrl)) return true;
    const action = approvalKeyAction(key, deps.options(), {
      selected: selected(),
      guarded: isGuarded(id, key, char, now),
      printable: char !== "",
      rowsHidden: !deps.rowsShown(),
    });
    return isLetterAnswer(action, char) ? hold(id, action, key, char) : apply(action, key, char, now);
  };

  /** The key after a held letter, inside its window. A printable one makes
   * both text. Enter ends the window: the letter answers now, and only the
   * marking `a` leaves the card there for that Enter (`a` then Enter). Any
   * other key takes the letter back and does its own work: an editing or a
   * moving key is never the one that makes a letter allow a tool. */
  const afterHeld = (was: HeldLetter, key: string, char: string, ctrl: boolean, now: number): boolean => {
    if (char !== "") return keep(`${was.char}${char}`, now);
    if (key === "backspace") return true;
    if (!ENTER_KEYS.has(key)) return decide(was.id, key, char, ctrl, now);
    apply(was.action, was.key, was.char, now);
    return was.action.kind === "select" ? decide(was.id, key, char, ctrl, now) : true;
  };

  /** One key at the waiting card. `char` is the character the key would
   * type ("" for Enter, arrows, chords). */
  const onKey = (name: string, char: string, ctrl = false): boolean => {
    const id = approvalGuardId();
    if (!id) return false;
    const now = Date.now();
    const key = (name ?? "").toLowerCase();
    const was = takeHeld();
    return was ? afterHeld(was, key, char, ctrl, now) : decide(id, key, char, ctrl, now);
  };

  /** A click on a row is a deliberate answer (no card guard); the unread
   * rule and its reveal guard are kept. */
  const confirmRow = (row: ApprovalRow): boolean => {
    setSelected(row);
    return confirm(approvalRowAction(row), Date.now());
  };

  const mount = (): (() => void) => {
    mountedCardKey = onKey;
    mountedCardPaste = onPaste;
    return () => {
      if (mountedCardKey === onKey) mountedCardKey = null;
      if (mountedCardPaste === onPaste) mountedCardPaste = null;
      takeHeld();
      if (guardId) cardGone(guardId);
    };
  };

  return { selected, hint, onKey, onPaste, confirmRow, reset, mount };
}
