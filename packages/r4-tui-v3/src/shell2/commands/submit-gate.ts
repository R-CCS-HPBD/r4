/**
 * The submit gate (plan 2026-12-04, gaps T1 and C6, interface I3): what the
 * classic composer did to a typed message before it became a turn.
 *
 * - `/teamup on [crew|plan:<template>]` arms the NEXT message as a team
 *   goal (classic `stores/index.ts`, the armed one-shot). The gate disarms,
 *   starts the crew (`teamup.start`) or the plan (`team.plan_run`) through
 *   the classic team actions (whose bridge is shell2's rail), and the
 *   message is not sent to the model.
 * - A session with no web-access choice asks first (ADR-099 D-2): the gate
 *   opens the classic web-access question (`purpose: "first-submit"`), and
 *   the answer releases the held message. Esc returns it to the composer
 *   (the classic `returnHeld`, through the `setPendingChatDraft` sink).
 *
 * `createSubmitGate` is pure over its deps; `classicGateDeps` reads the
 * classic store `classic.ts` binds when it loads (`bindGateStore`), so a
 * console that never ran a command never loads the store for this.
 */

import type { SubmitGate } from "../state/runtime";

type Rec = Record<string, unknown>;

/** Interface I3 (`SessionRuntime.setSubmitGate`). */
export type { SubmitGate };

/** An armed team-up: a crew, or a plan template. */
export interface TeamArm {
  crew: string;
  parallel: number;
  plan: { template: string; args: Record<string, string> } | null;
}

export interface SubmitGateDeps {
  /** The armed team-up; null when none is armed. */
  armed(): TeamArm | null;
  disarm(): void;
  /** Start the team for `goal`; the deps say what happened. */
  startTeam(arm: TeamArm, goal: string): Promise<void>;
  /** The session has no web-access choice yet (runtime, interface I4). */
  webChoiceNeeded(): boolean;
  /** Ask the web-access question; the answer calls `release` with the text. */
  askWeb(text: string, release: (text: string) => void): void;
}

export const WEB_NOT_CHOSEN = "web: not chosen";

export function armedException(arm: TeamArm): string {
  return arm.plan ? `armed: team plan ${arm.plan.template}` : `armed: team ${arm.crew}`;
}

export function createSubmitGate(deps: SubmitGateDeps): SubmitGate {
  /** The armed one-shot takes the message; true when it did. */
  const team = (text: string): boolean => {
    const arm = deps.armed();
    if (!arm || text.trim() === "") return false;
    deps.disarm();
    void deps.startTeam(arm, text);
    return true;
  };
  /** After the web answer, an armed team still takes the message. */
  const afterWeb =
    (release: (text: string) => void) =>
    (text: string): void => {
      if (!team(text)) release(text);
    };
  return {
    // A relay (F5) waits for the web choice but never takes the armed team.
    check(text, release, relay = false) {
      if (text.trim() === "") return "pass";
      if (deps.webChoiceNeeded()) {
        deps.askWeb(text, relay ? release : afterWeb(release));
        return "held";
      }
      return !relay && team(text) ? "held" : "pass";
    },
    exception() {
      const arm = deps.armed();
      if (arm) return armedException(arm);
      return deps.webChoiceNeeded() ? WEB_NOT_CHOSEN : undefined;
    },
  };
}

// ── the classic store, bound by classic.ts ─────────────────────────────────

/** What the gate reads and calls of the classic store (`stores/index.ts`). */
export interface GateStore {
  workspace: {
    teamupArmed: boolean;
    teamupArmedCrew: string;
    teamupArmedParallel: number;
    teamupArmedPlan: { template: string; args: Record<string, string> } | null;
    webAccessPrompt: Rec | null;
  };
  actions: {
    setTeamupArmed(on: boolean): void;
    openWebAccessPrompt(prompt: never): void;
    sendSystemNotice(text: string): void;
  };
  /** `stores/teams.ts` `teamsActions`, loaded on use. */
  teams(): Promise<{
    /** Null: it failed, and its own notice said why. */
    startCrew(goal: string, opts: { crew?: never; parallelRoles?: number }): Promise<{ accepted: boolean } | null>;
    startPlan(template: string, goal: string, args?: Record<string, string>): Promise<unknown>;
  }>;
}

/** The receipt of a crew the server accepted (shell2 words: Tasks, not the Work pane). */
export function teamStartedText(crew: string): string {
  // 2026-12-25 (teams D4): the started note names Tasks once a Task
  // exists; a start that fails is an error row, not a row to follow.
  return `⚙ team-up ${crew} accepted: the server is starting it`;
}
export const TEAM_NOT_ACCEPTED = "team-up not accepted by the server: your goal is back in the composer";

let bound: GateStore | null = null;
/** The release of the message the web question holds; the answer's
 * `sendChatMessage` (a sink, `classic.ts`) calls it. */
let heldRelease: ((text: string) => void) | null = null;

/** `classic.ts` binds the store when it loads, and unbinds it on release. */
export function bindGateStore(store: GateStore | null): void {
  bound = store;
  if (!store) heldRelease = null;
}

/** The web question's answer sends a held message: true when the gate
 * held one (the text goes to its release), false otherwise. */
export function releaseHeld(text: string): boolean {
  const release = heldRelease;
  if (!release) return false;
  release(text);
  return true;
}

function armOf(store: GateStore | null): TeamArm | null {
  const ws = store?.workspace;
  if (!ws?.teamupArmed) return null;
  return { crew: ws.teamupArmedCrew, parallel: ws.teamupArmedParallel, plan: ws.teamupArmedPlan };
}

/** Start the armed team. Null: it started; else why the goal goes back to
 * the composer ("" when the team actions' own notice already said why:
 * review R6, that toast must not be overwritten). */
async function startClassicTeam(store: GateStore, arm: TeamArm, goal: string): Promise<string | null> {
  const teams = await store.teams();
  if (arm.plan) {
    // The plan's own card asks the human; the team actions print the receipt.
    await teams.startPlan(arm.plan.template, goal, arm.plan.args);
    return null;
  }
  const started = await teams.startCrew(goal, { crew: arm.crew as never, parallelRoles: arm.parallel });
  if (started === null) return "";
  if (!started.accepted) return TEAM_NOT_ACCEPTED;
  store.actions.sendSystemNotice(teamStartedText(arm.crew));
  return null;
}

/** The question for `text`: a new one, or the open first-submit question
 * takes it after its own (the classic `holdForWebChoice` rule). */
function openWebQuestion(store: GateStore, text: string): void {
  const open = store.workspace.webAccessPrompt;
  if (open?.purpose === "first-submit") {
    const more = Array.isArray(open.pendingMore) ? (open.pendingMore as string[]) : [];
    store.actions.openWebAccessPrompt({ ...open, pendingMore: [...more, text] } as never);
    return;
  }
  store.actions.openWebAccessPrompt({ purpose: "first-submit", remote: false, pendingText: text } as never);
}

export interface ClassicGateOptions {
  /** Interface I4: absent (the runtime lane has not landed) means pass. */
  webChoiceNeeded(): boolean;
  /** Load the command layer (store and overlays) before the question opens. */
  warm(): Promise<void>;
  /** The store never loaded, or the team did not start: the text goes back
   * to the composer, with `why` as a toast ("" keeps the toast on screen). */
  giveBack(text: string, why: string): void;
}

/** The gate's deps over the bound classic store. */
export function classicGateDeps(opts: ClassicGateOptions): SubmitGateDeps {
  const ask = async (text: string): Promise<void> => {
    await opts.warm();
    if (bound) openWebQuestion(bound, text);
    else opts.giveBack(text, `${WEB_NOT_CHOSEN} — choose the agent's web access (/web), then send it again`);
  };
  return {
    armed: () => armOf(bound),
    disarm: () => bound?.actions.setTeamupArmed(false),
    startTeam: async (arm, goal) => {
      const why = bound ? await startClassicTeam(bound, arm, goal) : null;
      if (why !== null) opts.giveBack(goal, why);
    },
    webChoiceNeeded: () => opts.webChoiceNeeded(),
    askWeb: (text, release) => {
      heldRelease = release;
      void ask(text).catch((error: unknown) => opts.giveBack(text, `${WEB_NOT_CHOSEN}: ${String(error)}`));
    },
  };
}
