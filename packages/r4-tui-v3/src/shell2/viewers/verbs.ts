/**
 * The verb menu of a viewer (2026-12-24; plan section 2.7: `.` opens one
 * menu for the focused thing, no bare-letter verbs). A viewer was read-only
 * with three keys; what the classic overlays did with letters (`T` traces,
 * `x` cancel, `r` revert) is a verb of this menu. Pure: the verbs of what is
 * shown, and what running one means; `controller.ts` runs it.
 *
 * Every viewer has the common verbs (the whole page or back beside the
 * chat, read again, copy what names the thing). A kind adds its own in
 * `KIND_VERBS`, before the common ones.
 */

import { CONFIRM_PREFIX, KEEP_ID, KEEP_LABEL, answeredVerb, confirmVerbs } from "../menu/confirm";
import type { MenuVerb } from "../menu/types";
import { VERB_LABELS } from "../menu/vocab";
import { RUN_KIND_VERBS } from "./run-verbs";
import { shellVerbs } from "./terminal-frame";
import { AGENT_KIND_VERBS } from "./verbs-agent";
import { BTW_KIND_VERBS, citationVerbs } from "./verbs-steps";
import type { CitationSteps } from "./citation-steps";
import type { ViewerContent, ViewerKind, ViewerState, ViewerTarget } from "./types";
import { TEAM_KIND_VERBS } from "./verbs-team";

/** What running a verb means. */
export type ViewerVerbRun =
  /** The whole page, or back to the column beside the chat. */
  | { kind: "zoom" }
  /** Read the content again. */
  | { kind: "reload" }
  | { kind: "copy"; text: string; done: string }
  /** Show another thing in the viewer's place. */
  | { kind: "open"; target: ViewerTarget }
  /** Show another page of the same thing in its place (2026-12-25): Esc
   * still goes where it went from here. */
  | { kind: "show"; target: ViewerTarget }
  /** The Thread of a Task: the viewer closes. */
  | { kind: "thread"; taskId: string }
  /** Forget this session's side questions; the page closes. */
  | { kind: "clearAsked" }
  /** A slash line, run as if typed (the command port). */
  | { kind: "command"; line: string }
  /** A bridge RPC; `done` is the toast once it answered (a function reads
   * the reply), `reload` reads the content again after it. A failure is a
   * toast of the error. 2026-12-24: `fold` puts what the reply says into
   * the content on screen (a download's files), `timeoutMs` is for a call
   * that is slower than a read, `started` is the toast while it runs.
   * `said` (audit TEAM-10) makes the toast from the reply, for a method
   * whose answer is not always "done" (`teamup.run` on a team that is over
   * answers `started: false`). `session` (TEAM-8): the reply names a
   * session (`session_id`) the console then switches to. */
  | {
      kind: "rpc";
      method: string;
      params: Readonly<Record<string, unknown>>;
      done: string | ((reply: unknown) => string);
      reload?: boolean;
      timeoutMs?: number;
      started?: string;
      fold?: (content: ViewerContent, reply: unknown) => ViewerContent;
      said?: (reply: unknown) => string;
      session?: boolean;
    };

export interface ViewerVerb extends MenuVerb {
  run: ViewerVerbRun;
  /** A verb that cannot be taken back asks first (2026-12-24): the
   * question. Choosing the verb opens a second menu under this title, with
   * the verb again and a way out (`chosenVerb`). The words are the shared
   * table's (`../menu/confirm.ts` `questionOf`). */
  confirm?: string;
}

export interface VerbContext {
  /** The terminal has room for a column beside the Thread (100 columns). */
  zoomable: boolean;
  /** The citations of the same turn (`citation-steps.ts`). */
  steps?: CitationSteps;
}

/** The verbs a kind adds, given what is on screen. */
export type KindVerbs = (state: ViewerState) => ViewerVerb[];

const copyVerb = (label: string, text: string): ViewerVerb => ({ id: "copy", label, run: { kind: "copy", text, done: `copied ${text}` } });

/** One row per kind that has verbs of its own. A lane adds its kind's
 * verbs here (ids are unique within one viewer's list). An id names the
 * object it acts on when the viewer can show another one later (a gate's
 * step, a role, a file): an open menu outlives the read under it. */
export const KIND_VERBS: Readonly<Partial<Record<ViewerKind, KindVerbs>>> = {
  file: (state) => (state.target.kind === "file" ? [copyVerb("copy path", state.target.path)] : []),
  diff: (state) => (state.target.kind === "diff" ? [copyVerb("copy path", state.target.path)] : []),
  log: (state) => (state.target.kind === "log" ? [copyVerb("copy job id", state.target.jobId)] : []),
  // A run's graph, a job, traces, a run's log and its results (lane runs).
  ...RUN_KIND_VERBS,
  // 2026-12-24 (next-shell parity, teams): `verbs-team.ts`.
  ...TEAM_KIND_VERBS,
  // 2026-12-25: a sub-agent, its events, the side questions.
  ...AGENT_KIND_VERBS,
  ...BTW_KIND_VERBS,
  // The terminal (audit T2, T3; 2026-12-24): each verb is its typed `/term` form.
  shell: () => shellVerbs(),
};

function commonVerbs(state: ViewerState, ctx: VerbContext): ViewerVerb[] {
  const zoom: ViewerVerb[] = ctx.zoomable ? [{ id: "zoom", label: state.zoom === true ? VERB_LABELS.side : VERB_LABELS.wide, run: { kind: "zoom" } }] : [];
  return [...zoom, { id: "reload", label: VERB_LABELS.reload, run: { kind: "reload" } }];
}

/** The verbs of the viewer on screen: its kind's own, then the common ones.
 * Never empty (`read again` is always there). */
export function viewerVerbs(state: ViewerState, ctx: VerbContext): ViewerVerb[] {
  const own = KIND_VERBS[state.target.kind]?.(state) ?? [];
  return [...citationVerbs(ctx.steps), ...own, ...commonVerbs(state, ctx)];
}

/** The menu's title: what the verbs act on (`run fxwf-run-0001`, a path). */
export function verbsTitle(target: ViewerTarget): string {
  return target.title;
}

export { CONFIRM_PREFIX, KEEP_ID, KEEP_LABEL };

export type Chosen =
  /** Run it now. */
  | { run: ViewerVerb }
  /** Ask first: a second menu. */
  | { ask: { title: string; verbs: MenuVerb[] } };

/**
 * What choosing item `id` of the viewer's menu means: a verb with `confirm`
 * asks first (a menu of the verb again, as `confirm:<id>`, and `no, leave
 * it`); `confirm:<id>` runs that verb; `keep`, and an id that is no verb of
 * the viewer any more, do nothing (undefined).
 */
export function chosenVerb(verbs: readonly ViewerVerb[], id: string): Chosen | undefined {
  const { id: verbId, confirmed } = answeredVerb(id);
  const verb = verbs.find((one) => one.id === verbId);
  if (verb === undefined) return undefined;
  if (confirmed || verb.confirm === undefined) return { run: verb };
  return { ask: { title: verb.confirm, verbs: confirmVerbs(verb) } };
}
