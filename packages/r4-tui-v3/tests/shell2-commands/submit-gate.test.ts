/**
 * Plan 2026-12-04 gaps T1 and C6 (interface I3): the armed team-up and the
 * first-send web question hold a typed message instead of sending it.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  type GateStore,
  type SubmitGateDeps,
  TEAM_NOT_ACCEPTED,
  type TeamArm,
  WEB_NOT_CHOSEN,
  bindGateStore,
  classicGateDeps,
  createSubmitGate,
  releaseHeld,
  teamStartedText,
} from "../../src/shell2/commands/submit-gate";

function deps(over: Partial<SubmitGateDeps> & { arm?: TeamArm | null; web?: boolean } = {}) {
  const log: string[] = [];
  let arm = over.arm ?? null;
  let web = over.web ?? false;
  let answer: ((text: string) => void) | null = null;
  const made: SubmitGateDeps = {
    armed: () => arm,
    disarm: () => {
      log.push("disarm");
      arm = null;
    },
    startTeam: async (one, goal) => void log.push(`team:${one.plan ? `plan:${one.plan.template}` : one.crew}:${goal}`),
    webChoiceNeeded: () => web,
    askWeb: (text, release) => {
      log.push(`ask:${text}`);
      answer = (chosen) => {
        web = false;
        release(chosen);
      };
    },
    ...over,
  };
  return { made, log, answer: (text: string) => answer?.(text), arm: (next: TeamArm | null) => (arm = next) };
}

const HPC: TeamArm = { crew: "hpc", parallel: 1, plan: null };

describe("createSubmitGate", () => {
  it("nothing armed, a web choice made: the message passes", () => {
    const { made, log } = deps();
    const gate = createSubmitGate(made);
    expect(gate.check("hello", () => log.push("released"))).toBe("pass");
    expect(gate.exception?.()).toBeUndefined();
    expect(log).toEqual([]);
  });

  it("armed: the message is the team's goal, the arm is spent, nothing is sent", () => {
    const { made, log } = deps({ arm: HPC });
    const gate = createSubmitGate(made);
    expect(gate.exception?.()).toBe("armed: team hpc");
    expect(gate.check("find the bug", () => log.push("released"))).toBe("held");
    expect(log).toEqual(["disarm", "team:hpc:find the bug"]);
    expect(gate.check("next one", () => log.push("released"))).toBe("pass");
    expect(gate.exception?.()).toBeUndefined();
  });

  it("F5: a relay passes an armed team-up, which stays armed", () => {
    const { made, log } = deps({ arm: HPC });
    const gate = createSubmitGate(made);
    expect(gate.check("I ran `!ls`: …", () => log.push("released"), true)).toBe("pass");
    expect(log).toEqual([]);
    expect(gate.exception?.()).toBe("armed: team hpc");
  });

  it("F5: a relay still waits for the web choice, and its answer releases it, not a team", () => {
    const d = deps({ web: true, arm: HPC });
    const gate = createSubmitGate(d.made);
    expect(gate.check("relay", (text) => d.log.push(`released:${text}`), true)).toBe("held");
    d.answer("relay");
    expect(d.log).toEqual(["ask:relay", "released:relay"]);
  });

  it("an armed plan template starts the plan", () => {
    const { made, log } = deps({ arm: { crew: "research", parallel: 1, plan: { template: "review", args: {} } } });
    const gate = createSubmitGate(made);
    expect(gate.exception?.()).toBe("armed: team plan review");
    expect(gate.check("check the PR", () => undefined)).toBe("held");
    expect(log).toContain("team:plan:review:check the PR");
  });

  it("no web choice: held, the question opens, the answer releases the message", () => {
    const { made, log, answer } = deps({ web: true });
    const gate = createSubmitGate(made);
    expect(gate.exception?.()).toBe(WEB_NOT_CHOSEN);
    expect(gate.check("hello web", (text) => log.push(`released:${text}`))).toBe("held");
    expect(log).toEqual(["ask:hello web"]);
    answer("hello web");
    expect(log).toEqual(["ask:hello web", "released:hello web"]);
  });

  it("web asked first, then an armed team-up still takes the released message", () => {
    const d = deps({ web: true, arm: HPC });
    const gate = createSubmitGate(d.made);
    expect(gate.check("goal", (text) => d.log.push(`released:${text}`))).toBe("held");
    d.answer("goal");
    expect(d.log).toEqual(["ask:goal", "disarm", "team:hpc:goal"]);
  });

  it("a blank message is not the gate's", () => {
    const { made } = deps({ arm: HPC, web: true });
    expect(createSubmitGate(made).check("  ", () => undefined)).toBe("pass");
  });
});

describe("classicGateDeps over the bound classic store", () => {
  afterEach(() => bindGateStore(null));

  function store(started: { accepted: boolean } | null = { accepted: true }) {
    const log: string[] = [];
    const workspace: GateStore["workspace"] = {
      teamupArmed: true,
      teamupArmedCrew: "code",
      teamupArmedParallel: 2,
      teamupArmedPlan: null,
      webAccessPrompt: null,
    };
    const bound: GateStore = {
      workspace,
      actions: {
        setTeamupArmed: (on) => {
          workspace.teamupArmed = on;
          log.push(`armed:${on}`);
        },
        openWebAccessPrompt: (prompt) => {
          workspace.webAccessPrompt = prompt as unknown as Record<string, unknown>;
          log.push(`prompt:${JSON.stringify(prompt)}`);
        },
        sendSystemNotice: (text) => log.push(`notice:${text}`),
      },
      teams: async () => ({
        startCrew: async (goal: string, opts: { crew?: never; parallelRoles?: number }) => {
          log.push(`startCrew:${goal}:${String(opts.crew)}:${opts.parallelRoles}`);
          // The classic team actions notice their own failure, then answer null.
          if (started === null) log.push("notice:team start failed: boom");
          return started;
        },
        startPlan: async (template: string, goal: string) => void log.push(`startPlan:${template}:${goal}`),
      }),
    };
    return { bound, log, workspace };
  }

  it("armed: disarms, starts the crew through the classic team actions, prints the receipt", async () => {
    const { bound, log } = store();
    bindGateStore(bound);
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => false, warm: async () => undefined, giveBack: () => undefined }));
    expect(gate.exception?.()).toBe("armed: team code");
    expect(gate.check("fix it", () => log.push("released"))).toBe("held");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(["armed:false", "startCrew:fix it:code:2", `notice:${teamStartedText("code")}`]);
  });

  it("R6: a team that fails to start keeps its own notice and gives the goal back", async () => {
    const { bound, log } = store(null);
    bindGateStore(bound);
    const back: string[] = [];
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => false, warm: async () => undefined, giveBack: (text, why) => back.push(`${text}|${why}`) }));
    expect(gate.check("find the bug", () => log.push("released"))).toBe("held");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(["armed:false", "startCrew:find the bug:code:2", "notice:team start failed: boom"]);
    expect(back).toEqual(["find the bug|"]);
  });

  it("R6: a crew the server did not accept gives the goal back with the reason", async () => {
    const { bound } = store({ accepted: false });
    bindGateStore(bound);
    const back: string[] = [];
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => false, warm: async () => undefined, giveBack: (text, why) => back.push(`${text}|${why}`) }));
    gate.check("goal", () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(back).toEqual([`goal|${TEAM_NOT_ACCEPTED}`]);
  });

  it("web: the classic question opens as first-submit, and its answer's message is released", async () => {
    const { bound, log, workspace } = store();
    workspace.teamupArmed = false;
    bindGateStore(bound);
    const released: string[] = [];
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => true, warm: async () => void log.push("warm"), giveBack: () => undefined }));
    expect(gate.check("hello web", (text) => released.push(text))).toBe("held");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(["warm", `prompt:${JSON.stringify({ purpose: "first-submit", remote: false, pendingText: "hello web" })}`]);
    // The overlay's answer sends the held text with `sendChatMessage` (a sink → releaseHeld).
    expect(releaseHeld("hello web")).toBe(true);
    expect(released).toEqual(["hello web"]);
  });

  it("a second message while the question is open joins it", async () => {
    const { bound, log, workspace } = store();
    workspace.teamupArmed = false;
    workspace.webAccessPrompt = { purpose: "first-submit", remote: false, pendingText: "one" };
    bindGateStore(bound);
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => true, warm: async () => undefined, giveBack: () => undefined }));
    gate.check("two", () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log.at(-1)).toBe(`prompt:${JSON.stringify({ purpose: "first-submit", remote: false, pendingText: "one", pendingMore: ["two"] })}`);
  });

  it("the store never loaded: the message goes back to the composer with the reason", async () => {
    const back: string[] = [];
    const gate = createSubmitGate(classicGateDeps({ webChoiceNeeded: () => true, warm: async () => undefined, giveBack: (text, why) => back.push(`${text}|${why}`) }));
    expect(gate.check("hello", () => undefined)).toBe("held");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(back[0]).toStartWith(`hello|${WEB_NOT_CHOSEN}`);
    expect(releaseHeld("x")).toBe(true);
  });

  it("nothing bound and nothing held: releaseHeld is false and the message is shell2's own", () => {
    expect(releaseHeld("x")).toBe(false);
  });
});
