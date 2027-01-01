/**
 * The keys of the page (UX review 2026-12-30, web-next-rubric-05, decision
 * D8): what a key pressed anywhere in the app does, and the list the Keys
 * overlay shows. Every key named here works in this app. Pure.
 *
 * The conversation's welcome line is drawn by the shared console core
 * from the keys the client names: `WELCOME_KEYS` here (the core's own
 * default is the terminal's: `^K sessions`, `^T tasks`). Ctrl+T opens a
 * new tab in most browsers before a page sees it (it does reach the page
 * on macOS), so Activity has Alt+T, which every browser passes on.
 */

/** The welcome line of a conversation with no message yet: keys of this
 * app, in this app's words (web-next-rubric-05 and web-next-persona-14:
 * the line read `^K sessions · ^T tasks`, the terminal's keys and the
 * terminal's word for a conversation). Each is a key of `pageAction` or
 * of the message box. */
export const WELCOME_KEYS: readonly string[] = ["Type to chat", "/ commands", "Ctrl+K find a conversation", "Alt+T activity", "? keys"];

/** One key press, with the physical key (`code`: Alt+T types `†` on a
 * Mac keyboard, so its `key` is not `t`). */
export interface PagePress {
  key: string;
  code?: string;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** Where the key was pressed. */
export type PagePlace =
  /** A text field, a select, an editable element: keys are text. */
  | "text"
  /** The message box while it is empty: `?` is not the start of a message. */
  | "box"
  /** An Ask card: its own keys answer it. */
  | "card"
  /** A dialog (the Keys overlay): its own keys. */
  | "dialog"
  /** Anywhere else: the page, a button, a row. */
  | "page";

export type PageAction =
  /** Open the Keys overlay. */
  | "keys"
  /** Put the focus in the conversation filter. */
  | "filter"
  /** Open or close Activity. */
  | "activity"
  /** Put the focus in the message box (the `/` is then typed into it). */
  | "slash";

function isK(press: PagePress): boolean {
  return press.key.toLowerCase() === "k" && press.alt !== true && (press.ctrl === true || press.meta === true);
}

function isT(press: PagePress): boolean {
  if (press.meta === true) return false;
  const altT = press.alt === true && press.ctrl !== true && (press.code === "KeyT" || press.key.toLowerCase() === "t");
  const ctrlT = press.ctrl === true && press.alt !== true && press.key.toLowerCase() === "t";
  return altT || ctrlT;
}

function isPlain(press: PagePress): boolean {
  return press.ctrl !== true && press.alt !== true && press.meta !== true;
}

/** `?` and `/` by place: in the empty message box `/` is text (it opens
 * the command list there), `?` is not. */
const PLAIN: Readonly<Partial<Record<PagePlace, Readonly<Record<string, PageAction>>>>> = {
  page: { "?": "keys", "/": "slash" },
  box: { "?": "keys" },
};

/**
 * What `press` does at `place`, or undefined when it is not a key of the
 * page (the browser and the control under the focus keep it).
 *
 * - In a dialog: nothing.
 * - Ctrl+K or ⌘K (no Alt): `filter`. Alt+T, or Ctrl+T when the browser
 *   passes it on (no ⌘): `activity`. Both also from a text field and from
 *   an Ask card: a chord is never text nor an answer.
 * - `?` and `/` without Ctrl, Alt or ⌘, on the page: `keys` and `slash`.
 *   `?` in the empty message box: `keys` too (the box stays empty), so the
 *   welcome line's "? keys" is true where a new chat starts. In any other
 *   text field, and in the message box after other text, they are text;
 *   on an Ask card the card says which keys answer it.
 */
export function pageAction(press: PagePress, place: PagePlace): PageAction | undefined {
  if (place === "dialog") return undefined;
  if (isK(press)) return "filter";
  if (isT(press)) return "activity";
  const plain = PLAIN[place];
  if (plain === undefined || !isPlain(press) || !Object.hasOwn(plain, press.key)) return undefined;
  return plain[press.key];
}

export interface KeyRow {
  keys: string;
  does: string;
}

/** The Keys overlay's list: keys that work in this app, in the order a
 * conversation needs them. */
export const KEY_ROWS: readonly KeyRow[] = [
  { keys: "Enter", does: "Send the message (while an answer is written: queue it behind the answer)" },
  { keys: "Shift+Enter", does: "New line in the message" },
  { keys: "↑ in an empty message box", does: "Take back the last queued message, then go through earlier messages (↓ goes forward)" },
  { keys: "Esc Esc", does: "Stop the answer that is being written" },
  { keys: "/", does: "Commands: type / in the message box for the list" },
  { keys: "?", does: "This list: in an empty message box, or when the focus is not in a text field (/help opens it too)" },
  { keys: "Ctrl+K or ⌘K", does: "Find a conversation: the focus goes to the filter" },
  { keys: "Alt+T", does: "Open or close Activity (Ctrl+T too, where the browser does not keep it for a new tab)" },
  { keys: "Esc", does: "Close this list, the command list, the conversations drawer, or Activity when the focus is in it" },
  { keys: "1–9, ↑ ↓, Enter", does: "Answer a question or an approval card that has the focus (the card names its keys)" },
];
