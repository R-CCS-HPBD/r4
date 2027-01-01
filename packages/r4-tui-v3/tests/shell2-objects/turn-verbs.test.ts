/**
 * What a turn's verb does (`src/shell2/objects/turn-verbs.ts`; 2026-12-24,
 * next-shell parity rows G21, G22, keys C5 and C10 to C13). Until then
 * `details` showed a toast, and only a failed turn had `retry` and `edit`.
 */

import { describe, expect, test } from "bun:test";
import { Log } from "../../../r4-console-core/tests/render/fixtures";
import type { SessionView } from "../../../r4-console-core/src/view/index";
import { type TurnVerbPort, retryableTurn, runTurnVerb } from "../../src/shell2/objects";

function view(): SessionView {
  return new Log()
    .turn(0, "t1", "first prompt")
    .done([1, 2], "t1/text", "text", { body: "one" })
    .endTurn(3, "t1", "done")
    .turn(10, "t2", "second prompt")
    .done([11, 12], "t2/err", "error", { summary: "boom", error: { kind: "model" } }, "failed")
    .endTurn(13, "t2", "failed")
    .view();
}

function port(session: SessionView, rewind: (turnId: string) => Promise<string> = async (turnId) => `prompt of ${turnId}`) {
  const calls: string[] = [];
  const api: TurnVerbPort = {
    view: () => session,
    rewindTo: (turnId) => {
      calls.push(`rewind ${turnId}`);
      return rewind(turnId);
    },
    submit: (text) => void calls.push(`submit ${text}`),
    setDraft: (text) => void calls.push(`draft ${text}`),
    dispatch: (line) => void calls.push(`dispatch ${line}`),
    disclose: (turnId) => void calls.push(`disclose ${turnId}`),
    toast: (text) => void calls.push(`toast ${text}`),
  };
  return { api, calls };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("runTurnVerb", () => {
  test("retry of a failed turn rewinds to its prompt and sends it again", async () => {
    const { api, calls } = port(view());
    runTurnVerb(api, "t2", "retry");
    await settle();
    expect(calls).toEqual(["rewind t2", "submit prompt of t2"]);
  });

  test("retry of a finished turn sends its prompt again and cuts nothing", async () => {
    const { api, calls } = port(view());
    runTurnVerb(api, "t1", "retry");
    await settle();
    expect(calls).toEqual(["submit first prompt"]);
  });

  test("edit rewinds, and the prompt comes back to the composer", async () => {
    const { api, calls } = port(view());
    runTurnVerb(api, "t1", "edit");
    await settle();
    expect(calls).toEqual(["rewind t1", "draft prompt of t1"]);
  });

  test("a rewind the bridge refuses is said, and nothing is sent", async () => {
    const { api, calls } = port(view(), async () => {
      throw new Error("a turn is running: stop it (Esc Esc) first");
    });
    runTurnVerb(api, "t2", "retry");
    await settle();
    expect(calls).toEqual(["rewind t2", "toast ✗ retry failed: a turn is running: stop it (Esc Esc) first"]);
  });

  test("details opens the turn's blocks; save and fork run their commands", () => {
    const { api, calls } = port(view());
    runTurnVerb(api, "t1", "details");
    runTurnVerb(api, "t1", "save");
    runTurnVerb(api, "t1", "fork");
    expect(calls).toEqual(["disclose t1", "dispatch /save t1", "dispatch /fork"]);
  });
});

describe("retryableTurn: Enter on an empty composer (keys C5)", () => {
  test("the last turn, when it failed and has a prompt", () => {
    expect(retryableTurn(view())?.id).toBe("t2");
  });

  test("not a finished last turn, not one without a prompt, not a bridge that exited", () => {
    const done = new Log().turn(0, "t1", "p").endTurn(3, "t1", "done").view();
    const noPrompt = new Log().turn(0, "t1", "").endTurn(3, "t1", "failed").view();
    const exited = new Log()
      .turn(0, "t1", "p")
      .done([1, 2], "t1/err", "error", { summary: "R4 bridge exited", error: { kind: "bridge_exit" } }, "failed")
      .endTurn(3, "t1", "failed")
      .view();
    const earlier = new Log().turn(0, "t1", "p").endTurn(3, "t1", "failed").turn(4, "t2", "q").endTurn(5, "t2", "done").view();
    for (const session of [done, noPrompt, exited, earlier, new Log().view()]) expect(retryableTurn(session)).toBeUndefined();
  });

  test("a sub-agent's failed turn is not the session's", () => {
    const child = new Log().turn(0, "t1", "p").endTurn(3, "t1", "done").turn(4, "k1", "child", { taskId: "agent:1" }).endTurn(5, "k1", "failed").view();
    expect(retryableTurn(child)).toBeUndefined();
  });
});
