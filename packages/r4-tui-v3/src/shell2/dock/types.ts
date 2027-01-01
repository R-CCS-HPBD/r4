/**
 * The dock seam (UI overhaul plan 2026-11-24, sections 2.2, 2.3 and 2.7;
 * lane UX-S3): every type, every constant and the small helpers the dock
 * modules share. The modules are pure and import this one (and, since
 * 2026-12-30, `hint.ts` for the texts of a key that answers nothing):
 *
 *   focus.ts   who has the keys: the card of an Ask, or the composer
 *   keys.ts    one key on a card that lists options, or asks "reject?"
 *   guard.ts   keys typed as a card appears are not answers (2026-12-30)
 *   refused.ts Enter after a refused letter is not an answer (2027-01-01)
 *   hint.ts    the one line a key that answers nothing gets
 *   shape.ts   the Ask as this shell shows it (plan order, plan text)
 *   note.ts    one key or one paste while a note (or a free answer) is typed
 *   answer.ts  what an answer sends to the bridge
 *   render.ts  the dock as rows, drawn by the core renderer
 *   cap.ts     how many rows the dock may take; the Thread cut to the rest
 *
 * `index.ts` and `../state/dock.ts` put them together.
 *
 * Words: an Ask is OPEN while it waits for an answer. The dock shows one
 * Ask. That Ask has the FOCUS when its card has the keys; otherwise the
 * composer has them and the Ask is one row (`? approval waiting — ^G to
 * answer`). A chord is the name of one key press, as `chordOf` of
 * `../composer/keys.ts` names it: `enter`, `escape`, `up`, `down`, `tab`,
 * `backspace`, `space`, `ctrl+g`, `pageup`, and the character itself for a
 * key that types one (`1`, `y`, `?`, `é`).
 */

import type { Ask } from "../../../../r4-console-core/src/view/index";

import { isRewind } from "./rewind";

export type { Ask };

/** What the focused card shows.
 * `choose`: the numbered options. `note`: a one-line text input (a note
 * for the option `pending`, or a free answer when `pending` is undefined).
 * `confirm`: "reject?" for an approval, "revise?" for a plan (Esc never
 * performs that action by itself); with `pending` set it asks for a
 * standing grant instead (`isStanding`): Enter there sends that option. */
export type DockStage = "choose" | "note" | "confirm";

/** The dock's own state. Plain data; every function returns a new object
 * and never changes its argument. */
export interface DockState {
  /** Id of the Ask whose card has the keys. Absent: the composer has them. */
  focus?: string;
  /** True when `syncDock` focused the card automatically, not by Ctrl+G/click. */
  automatic?: boolean;
  /** The stage of the focused card. `choose` when nothing has the focus. */
  stage: DockStage;
  /** Index (from 0) of the highlighted option. 0 when nothing has the focus. */
  selected: number;
  /** `note` stage: the id of the option the note goes with. Absent: the
   * text is a free answer (a question). `confirm` stage: the id of the
   * standing grant Enter sends. Absent: Enter rejects (revises a plan). */
  pending?: string;
  /** The text typed in the `note` stage. "" outside it, except in a
   * `confirm` stage that was entered from a `note` stage. */
  note: string;
  /** Ids of the open Asks the dock has already seen, oldest first. An Ask
   * takes the focus by itself only the first time it is seen. */
  seen: readonly string[];
}

/** What the focus policy needs to know of the rest of the shell. */
export interface DockEnv {
  /** The composer holds a draft: an arriving Ask must not take the keys. */
  typing: boolean;
  /** The Task whose Thread is on screen; absent: the session's own Thread. */
  taskId?: string;
}

/** `none`: no open Ask. `row`: one row, no focus. `card`: the focused card. */
export type DockMode = "none" | "row" | "card";

/** What the dock draws: the state resolved against the open Asks. */
export interface DockFace {
  mode: DockMode;
  /** The Ask shown. Absent exactly when `mode` is `none`. */
  ask?: Ask;
  stage: DockStage;
  selected: number;
  pending?: string;
  note: string;
  /** Open Asks beside the one shown. */
  more: number;
  /** Wrapped preview/reason row at the top of the card's evidence window. */
  scroll?: number;
}

/** Local scroll state for one focused card; it is never an answer decision. */
export interface DockScrollPosition {
  askId: string;
  offset: number;
}

/** What a key asked for. The shell runs it (answer.ts). */
export type DockEffect =
  | {
      kind: "answer";
      askId: string;
      /** The chosen option. Absent: a free answer, the text is `note`. */
      optionId?: string;
      /** A note, trimmed, never "". Absent: no note. */
      note?: string;
    }
  | { kind: "reject"; askId: string };

export interface KeyResult {
  state: DockState;
  /** True: the dock used the key, nobody else may act on it. False: the
   * key is not the dock's (a shell chord, or this module has no say). */
  used: boolean;
  effect?: DockEffect;
  /** The key answered nothing: one line that names the keys that do
   * (UX review 2026-12-30: no key on a card is swallowed in silence). */
  hint?: string;
}

/** ADR-104 D-3: what the bridge accepts as the answer to an approval. */
export type ApprovalDecision = "once" | "always" | "reject";

/** ADR-104 D-1: the only actions accepted by the existing confirm_plan RPC. */
export type PlanAction = "execute_auto" | "execute_ask" | "keep_planning";
export const PLAN_ACTIONS = ["execute_auto", "execute_ask", "keep_planning"] as const;

export function isPlanAction(value: unknown): value is PlanAction {
  return typeof value === "string" && (PLAN_ACTIONS as readonly string[]).includes(value);
}

/** One thing to send, in order. */
export type DockCall =
  | { call: "approval"; id: string; decision: ApprovalDecision }
  | { call: "question"; id: string; answer: string | null }
  | { call: "plan"; sessionId: string; action: PlanAction }
  | { call: "message"; text: string }
  | { call: "toast"; text: string };

/** Where the calls go: the session runtime and the shell's toast. */
export interface DockPorts {
  answerApproval(id: string, decision: ApprovalDecision): void;
  answerQuestion(id: string, answer: string | null): void;
  /** Present where the shell routes plan confirmations; other shells toast. */
  confirmPlan?(action: PlanAction, sessionId: string): void;
  /** Send (or queue) a message as the user typed it. */
  submit(text: string): void;
  toast(text: string): void;
  /** Present where the shell can rewind (gap C5): truncate the session
   * before the prompt of turn `turnId`; resolves with that prompt. */
  rewindTo?(turnId: string): Promise<string>;
  /** Present where the shell has a composer: replace its draft. */
  setDraft?(text: string): void;
  /** The composer's draft, which `setDraft` would replace. */
  draft?(): string;
  /** Present where typed-ahead keys are kept from a card that just took
   * the keys (`guard.ts`): the clock, epoch milliseconds. */
  now?(): number;
  /** When the last key before now was pressed, anywhere in the shell. */
  lastKeyAt?(): number | undefined;
  /** Columns of the screen: a hint takes fewer words on a narrow one. */
  width?(): number;
  /** Present where a toast can be taken back: the hint `text` describes a
   * stage of a card that is over. Only that text goes; another toast stays. */
  clearToast?(text: string): void;
}

// ── constants ───────────────────────────────────────────────────────────────

/** A note is at most this many code points. */
export const NOTE_MAX = 200;
/** The caret drawn after the note text. */
export const CARET = "▌";
/** `note › use the venv▌` */
export const NOTE_LEAD = "note › ";
/** `answer › ak135▌`: the note stage of a free answer. */
export const ANSWER_LEAD = "answer › ";
export const NOTE_KEYS = "enter sends · esc back";
/** The note stage names its answer where Enter is pressed (2026-12-30). */
export const NOTE_ONCE_LEAD = "approve once, with note › ";
export const NOTE_REJECT_LEAD = "reject, with note › ";
export const NOTE_ONCE_KEYS = "enter approves once and sends the note · esc back";
export const NOTE_REJECT_KEYS = "enter rejects and sends the note · esc back";
export const CONFIRM_REJECT = "reject? enter confirms";
/** A standing grant is asked for once more, in its own words. */
export const CONFIRM_AUTOPILOT = "run on autopilot? enter confirms";
export const CONFIRM_AUTOPILOT_KEYS = "tools then run without asking · esc goes back";
export const CONFIRM_ALWAYS_KEYS = "that tool then runs without asking · esc goes back";
/** `Yes, always for shell_exec this session? enter confirms` */
export function confirmAlways(label: string): string {
  return `${label}? enter confirms`;
}
export const CONFIRM_REVISE = "revise? enter confirms";
export const CONFIRM_DISMISS = "dismiss this question? enter confirms";
export const CONFIRM_KEYS = "esc goes back";
/** Toast: the Ask has an id the console has no bridge call for. */
export const NOT_ANSWERABLE = "this Ask cannot be answered in the console yet";
/** Toast: an approval was answered with an option the bridge does not know. */
export const UNKNOWN_OPTION = "that option cannot be sent to R4";

/** Keys that stay the shell's while a card has the focus. */
const SHELL_CHORDS: ReadonlySet<string> = new Set(["pageup", "pagedown", "f1"]);

// ── shared helpers (implemented here: every module may use them) ────────────

export function initialDock(): DockState {
  return { stage: "choose", selected: 0, note: "", seen: [] };
}

/** `selected` of a card that opens with no option picked (the rewind card):
 * the first arrow picks the first option, Enter alone picks nothing. */
export const NONE_SELECTED = -1;

/** The state with no focus: the composer has the keys again. `seen` stays. */
export function released(state: DockState): DockState {
  return { stage: "choose", selected: 0, note: "", seen: state.seen };
}

/** The stage a card opens in: an Ask with no option is answered by text. */
export function startStage(ask: Pick<Ask, "options">): DockStage {
  return ask.options.length === 0 ? "note" : "choose";
}

/** Tab adds a note. An approval takes one (it is sent as the next
 * message), a question takes a free answer; a plan gate says so itself.
 * The rewind card is sent to nobody, so it takes none. */
export function noteAllowed(ask: Pick<Ask, "kind" | "allowNote"> & { id?: string }): boolean {
  if (isRewind(ask.id)) return false;
  return ask.allowNote || ask.kind === "approval" || ask.kind === "question";
}

/** A standing grant: an answer that also answers later Asks (`always` of
 * an approval, `execute_auto` of a plan). It is never sent by one key: the
 * card asks once more (stage `confirm` with `pending`). */
export function isStanding(ask: Pick<Ask, "kind">, optionId: string | undefined): boolean {
  if (ask.kind === "approval") return optionId === "always";
  return ask.kind === "plan" && optionId === "execute_auto";
}

/** A chord the dock never uses: every `ctrl+` and `alt+` chord, PgUp, PgDn
 * and F1. The shell keeps them (Ctrl+G, Ctrl+O, scrolling) under a card. */
export function isShellChord(chord: string): boolean {
  return chord.startsWith("ctrl+") || chord.startsWith("alt+") || SHELL_CHORDS.has(chord);
}
