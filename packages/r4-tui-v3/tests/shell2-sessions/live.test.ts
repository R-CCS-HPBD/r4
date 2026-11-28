/** An open session's facts for the inbox, from its folded view (task s5-02).
 * Acceptance at the unit level: the pending question text is shown. */

import { describe, expect, it } from "bun:test";
import { sessionAttention } from "../../../r4-console-core/src/tasks/index";
import { staleSessionView } from "../../../r4-console-core/src/view/state";
import { liveSession, liveSessions } from "../../src/shell2/sessions/live";
import { Log, SEC, T0 } from "./helpers";

describe("liveSession", () => {
  it("a quiet session has no counts and no question", () => {
    expect(liveSession(new Log("s1").view())).toEqual({
      id: "s1",
      title: "fit residuals",
      project: "example",
      running: 0,
      needsYou: 0,
      question: "",
      askFrom: "",
      askAt: undefined,
    });
  });

  it("takes id, title and project from the session", () => {
    const made = liveSession(new Log("s9", { title: "", project: "" }).view());
    expect(made).toMatchObject({ id: "s9", title: "", project: "" });
  });

  it("counts as the core's sessionAttention counts", () => {
    const log = new Log("s1").turn("t1", T0).task({ id: "old", title: "old", state: "sleeping" }).task({ id: "kid", title: "kid", parentId: "old" });
    const view = log.view();
    const made = liveSession(view);
    expect({ running: made.running, needsYou: made.needsYou }).toEqual(sessionAttention(view));
    expect(made.running).toBe(2);
  });

  it("shows the question of an Ask of the session itself", () => {
    const made = liveSession(new Log("s1").turn("t1", T0).ask("a1", T0 + 5 * SEC, "Run this command?").view());
    expect(made).toMatchObject({ needsYou: 1, question: "Run this command?", askFrom: "", askAt: T0 + 5 * SEC });
  });

  it("names the Task that asks", () => {
    const log = new Log("s1").task({ id: "role:reviewer", title: "reviewer", state: "waiting", askId: "a1" }).ask("a1", T0 + SEC, "write results/fit.md?", "role:reviewer");
    expect(liveSession(log.view())).toMatchObject({ question: "write results/fit.md?", askFrom: "reviewer", askAt: T0 + SEC });
  });

  it("an Ask that names a Task the session does not have has no asker", () => {
    const made = liveSession(new Log("s1").ask("a1", T0, "ok?", "role:gone").view());
    expect(made).toMatchObject({ question: "ok?", askFrom: "" });
  });

  it("takes the oldest open Ask, whatever the arrival order", () => {
    const log = new Log("s1")
      .task({ id: "k1", title: "first asker" })
      .task({ id: "k2", title: "second asker" })
      .ask("old", T0 + SEC, "the old question", "k1")
      .ask("new", T0 + 9 * SEC, "the new question", "k2");
    const made = liveSession(log.view());
    expect(made).toMatchObject({ needsYou: 2, question: "the old question", askFrom: "first asker", askAt: T0 + SEC });
  });

  it("an answered Ask is not pending", () => {
    const log = new Log("s1").ask("a1", T0 + SEC, "first?").ask("a2", T0 + 2 * SEC, "second?").resolve("a1", T0 + 3 * SEC);
    expect(liveSession(log.view())).toMatchObject({ needsYou: 1, question: "second?", askAt: T0 + 2 * SEC });
    const none = log.resolve("a2", T0 + 4 * SEC).view();
    expect(liveSession(none)).toMatchObject({ needsYou: 0, question: "", askFrom: "", askAt: undefined });
  });

  it("makes the question and the asker one display-safe line", () => {
    const log = new Log("s1").task({ id: "k", title: "re\nviewer  one" }).ask("a1", T0, "  write\n\nresults/fit.md?\x1b[31m \x07 ", "k");
    const made = liveSession(log.view());
    expect(made.question.startsWith("write results/fit.md?")).toBe(true);
    expect(made.question).not.toMatch(/[\x00-\x1f\x7f-\x9f]/u);
    expect(made.question).toBe(made.question.trim());
    expect(made.askFrom).toBe("re viewer one");
  });
});

describe("liveSessions", () => {
  it("keeps the order and leaves out a session with no id and the skipped ones", () => {
    const views = [new Log("b").view(), staleSessionView(""), new Log("boot").view(), new Log("a").view()];
    expect(liveSessions(views, new Set(["boot"])).map((one) => one.id)).toEqual(["b", "a"]);
    expect(liveSessions(views).map((one) => one.id)).toEqual(["b", "boot", "a"]);
    expect(liveSessions([])).toEqual([]);
  });
});
