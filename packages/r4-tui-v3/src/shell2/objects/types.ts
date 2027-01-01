/** The small pure object/navigation seam; mounted hosts keep only ObjectControllerState. */
import type { Row, ThreadUi } from "../../../../r4-console-core/src/render/index";
import type { Artifact, Ask, Block, SessionView, Task, Turn } from "../../../../r4-console-core/src/view/index";
import type { VerbCommand } from "../menu/types";
import type { ViewerTarget } from "../viewers/types";

/** Only the Thread region owns objects. Rows in every other region are chrome. */
export interface ObjectScreen {
  readonly thread: readonly Row[];
}

export interface ObjectFrameInput {
  readonly screen: ObjectScreen;
  readonly view: SessionView;
  /** The Task whose Thread is drawn; absent for the session's own Thread. */
  readonly taskId?: string;
  /** The host's existing global-detail fallback, used only when an id has no override. */
  readonly detail?: boolean;
}

export type ThreadObjectKind = "block" | "fold" | "turn" | "task" | "artifact" | "ask";

/** One semantic row, in renderer order. `id` is exactly the core's focus/expand key. */
export interface ThreadObject {
  readonly id: string;
  readonly rowIndex: number;
  readonly kind: ThreadObjectKind;
  readonly expandable: boolean;
  readonly turn: Turn;
  /** Present for a semantic block, including Task/Artifact/Ask blocks. */
  readonly block?: Block;
  /** Present only when the Block's ref resolves in this SessionView. */
  readonly task?: Task;
  readonly artifact?: Artifact;
  readonly ask?: Ask;
}

/** UI-local state only: no resource records or second Task/Artifact store. */
export interface ObjectControllerState {
  /** Session scope. A different sid resets focus and disclosure. */
  readonly sid: string;
  /** The Task Thread scope; absent for the session's own Thread. */
  readonly taskId?: string;
  /** Last focused object index; -1 before the first focus. */
  readonly index: number;
  readonly focusId?: string;
  readonly expand: Readonly<Record<string, number>>;
}

/** A derived selection snapshot. Input rows and entity arrays are never changed. */
export interface ObjectSelection {
  readonly state: ObjectControllerState;
  readonly objects: readonly ThreadObject[];
  readonly focusedIndex: number;
  readonly focused?: ThreadObject;
  readonly detail: boolean;
  /** Forward to the core's existing `ThreadUi`, then render again. */
  readonly ui: Readonly<Pick<ThreadUi, "focus" | "expand">>;
}

export type FocusMove = "first" | "last" | "next" | "previous" | "pageNext" | "pagePrevious";

/** The verbs of a turn (`menu/model.ts` `turnVerbs`). 2026-12-24: `save`
 * and `fork` joined (parity rows G21, keys C12 and C13); 2026-12-25: `log`
 * of a failed turn (keys C6). */
export const TURN_VERB_IDS = ["retry", "edit", "details", "log", "save", "fork"] as const;
export type TurnVerbId = (typeof TURN_VERB_IDS)[number];

/** Parent wiring only. Nothing here executes an RPC, an adapter action, or an answer. */
export type ObjectAction =
  | { readonly kind: "open_task"; readonly sid: string; readonly taskId: string }
  | { readonly kind: "focus_ask"; readonly sid: string; readonly askId: string }
  | { readonly kind: "open_viewer"; readonly target: ViewerTarget }
  /** A page beside the chat, with what to look for on it (keys C14,
   * 2026-12-24: a citation's artifact, on the Knowledge page). */
  | { readonly kind: "open_page"; readonly page: "knowledge"; readonly target: string; readonly title: string }
  | { readonly kind: "run_verb"; readonly command: VerbCommand }
  | {
      readonly kind: "turn_verb";
      readonly sid: string;
      readonly turnId: string;
      readonly verb: TurnVerbId;
    }
  | { readonly kind: "unavailable"; readonly reason: string; readonly verb?: string };

export interface ObjectMenuItem {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly reason?: string;
}

export interface ObjectActivation {
  readonly selection: ObjectSelection;
  /** Absent when disclosure itself completed the activation. */
  readonly action?: ObjectAction;
}

export interface ObjectKeyResult extends ObjectActivation {
  /** False lets the host route the chord elsewhere. */
  readonly used: boolean;
  /** Open `objectMenu(selection, menuObjectId)` in the host's existing menu. */
  readonly menuObjectId?: string;
  /** The selection is already blurred; return keyboard focus to the composer. */
  readonly leaveFocus?: boolean;
}
