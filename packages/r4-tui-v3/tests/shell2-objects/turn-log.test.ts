/** `log` of a failed turn (keys C6, 2026-12-25). */

import { expect, test } from "bun:test";
import { runTurnVerb } from "../../src/shell2/objects/turn-verbs";
import { Log } from "../../../r4-console-core/tests/render/fixtures";

test("log runs /log and changes nothing in the session", () => {
  const calls: string[] = [];
  const say = (name: string) => (text: string) => void calls.push(`${name}:${text}`);
  const view = new Log().turn(0, "t1", "go").endTurn(1, "t1", "failed").view();
  runTurnVerb({ view: () => view, rewindTo: async (id) => (calls.push(`rewind:${id}`), ""), submit: say("submit"), setDraft: say("draft"), dispatch: say("run"), disclose: say("open"), toast: say("toast") }, "t1", "log");
  expect(calls).toEqual(["run:/log"]);
});
