/**
 * The seam of the verb menu (plan section 2.6 "Verbs" and 2.7: `.` opens one
 * menu for the focused node; accelerator letters work only while the menu is
 * open). Types only; `model.ts`, `render.ts` and `actions.ts` are pure.
 *
 * | Module | Exports |
 * |---|---|
 * | `model.ts` | `menuItems`, `openMenu`, `menuKey`, `turnVerbs` |
 * | `render.ts` | `menuRows`, `verbFooterKeys` |
 * | `actions.ts` | `idTail`, `verbCommand` |
 *
 * Chords are named as in `../tasks/types.ts`.
 */

/** A verb as the core's `taskVerbs` gives it, or one of a turn. */
export interface MenuVerb {
  id: string;
  label: string;
}

export interface MenuItem extends MenuVerb {
  /** The accelerator: one lower-case letter a to z, or "" when the label
   * has no letter that is still free. */
  key: string;
}

export interface MenuState {
  /** What the menu is for: `experiment`, `job 468124`, `turn`. */
  title: string;
  /** Never empty. */
  items: readonly MenuItem[];
  /** Index of the highlighted item. */
  selected: number;
}

export interface MenuResult {
  /** null: the menu closed. */
  menu: MenuState | null;
  /** The id of the item to run. */
  run?: string;
}

/** The views a verb opens (lane UX-S6b's viewers). */
export type VerbView = "logs" | "traces" | "dag" | "report";

/** What running a verb on a Task means. The mount executes it; nothing here
 * talks to a bridge. */
export type VerbCommand =
  /** A bridge RPC. `done` is the toast once it answered. */
  | { kind: "rpc"; method: string; params: Readonly<Record<string, string>>; done: string }
  /** A durable job's cancel or retry: `run-verb.ts` sends `/job cancel <id>`
   * or `/job retry <id>` through `dispatch_slash_command` (2026-12-04). */
  | { kind: "adapter"; action: "cancelJob" | "retryJob"; id: string; done: string }
  | { kind: "copy"; text: string; done: string }
  /** Show something of the Task: its Thread or log (`logs`), its traces, its
   * DAG, a team-up's report (`report`, 2026-12-04). */
  | { kind: "view"; view: VerbView; taskId: string }
  | { kind: "refused"; reason: string };
