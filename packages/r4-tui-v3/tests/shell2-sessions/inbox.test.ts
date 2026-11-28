/** The inbox as rows: merge, groups, filter, order (task s5-03). Acceptance
 * at the unit level: a second session is listed, the session on screen is
 * marked, and a blocked session shows its pending question. */

import { describe, expect, it } from "bun:test";
import { NEW_TITLE, inboxRows, inboxSections, questionLine } from "../../src/shell2/sessions/inbox";
import type { InboxInput, InboxRow } from "../../src/shell2/sessions/types";
import { DAY, HOUR, SEC, T0, entry, live } from "./helpers";

function rows(over: Partial<InboxInput>): InboxRow[] {
  return inboxRows({ entries: [], live: [], currentId: "", ...over });
}

function ids(list: readonly InboxRow[]): string[] {
  return list.map((one) => one.id);
}

function only(list: readonly InboxRow[], id: string): InboxRow {
  const found = list.find((one) => one.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
}

describe("questionLine", () => {
  it("names who asks before the question", () => {
    expect(questionLine({ question: "write results/fit.md?", askFrom: "reviewer" })).toBe("reviewer › write results/fit.md?");
    expect(questionLine({ question: "Run this command?", askFrom: "" })).toBe("Run this command?");
    expect(questionLine({ question: "", askFrom: "reviewer" })).toBe("");
  });
});

describe("one row", () => {
  it("an entry that is not open", () => {
    const made = rows({ entries: [entry("a", { title: "old fit", turns: 5, updatedAt: T0 - 2 * HOUR })] });
    expect(made).toEqual([
      { id: "a", title: "old fit", project: "example", group: "recent", state: "done", open: false, current: false, counts: "", question: "", detail: "5 turns", at: T0 - 2 * HOUR },
    ]);
  });

  it("the glyph and the words of a closed session follow its state", () => {
    const made = rows({
      entries: [
        entry("ok", { state: "completed", turns: 1 }),
        entry("bad", { state: "error", turns: 2 }),
        entry("halt", { state: "stopped", turns: 0 }),
        entry("open-end", { state: "ongoing", venue: "local", turns: 0 }),
        entry("odd", { state: "paused", turns: 4 }),
      ],
    });
    expect(only(made, "ok")).toMatchObject({ state: "done", detail: "1 turn", group: "recent" });
    expect(only(made, "bad")).toMatchObject({ state: "failed", detail: "failed · 2 turns", group: "recent" });
    expect(only(made, "halt")).toMatchObject({ state: "stopped", detail: "stopped", group: "recent" });
    expect(only(made, "open-end")).toMatchObject({ state: "waiting", detail: "", group: "recent" });
    expect(only(made, "odd")).toMatchObject({ state: "waiting", detail: "4 turns", group: "recent" });
  });

  it("a session the server runs on a venue is working", () => {
    const made = rows({
      entries: [entry("far", { state: "ongoing", venue: "frontend" }), entry("cl", { state: "ongoing", venue: "cluster:alpha" }), entry("old", { state: "ongoing", venue: "" })],
    });
    expect(only(made, "far")).toMatchObject({ group: "working", state: "running", detail: "running on frontend", counts: "", open: false });
    expect(only(made, "cl")).toMatchObject({ group: "working", detail: "running on cluster:alpha" });
    expect(only(made, "old").group).toBe("recent");
  });

  it("an open session that asks shows its question and when it was asked", () => {
    const asking = live("s1", { title: "fit residuals", running: 1, needsYou: 1, question: "write results/fit.md?", askFrom: "reviewer", askAt: T0 - 21 * SEC });
    const made = rows({ entries: [entry("s1", { title: "stale name", turns: 4, updatedAt: T0 - HOUR })], live: [asking], currentId: "s1" });
    expect(made).toEqual([
      {
        id: "s1",
        title: "fit residuals",
        project: "example",
        group: "needsYou",
        state: "needsYou",
        open: true,
        current: true,
        counts: "1 running · 1 needs you",
        question: "reviewer › write results/fit.md?",
        detail: "4 turns",
        at: T0 - 21 * SEC,
      },
    ]);
  });

  it("an open session that works shows its counts, not a question", () => {
    const busy = live("s2", { title: "mouse", running: 2, question: "", askAt: undefined });
    const made = rows({ entries: [entry("s2", { updatedAt: T0 - HOUR, turns: 2 })], live: [busy] });
    expect(made[0]).toMatchObject({ group: "working", state: "running", counts: "2 running", question: "", detail: "2 turns", at: T0 - HOUR, open: true, current: false });
  });

  it("an open, quiet session is recent and keeps its entry's glyph", () => {
    const made = rows({ entries: [entry("s3", { state: "error", turns: 1 })], live: [live("s3")] });
    expect(made[0]).toMatchObject({ group: "recent", state: "failed", counts: "", detail: "failed · 1 turn", open: true });
  });

  it("an open session that is not listed yet is still a row", () => {
    const made = rows({ live: [live("fresh", { title: "", project: "" })], currentId: "fresh" });
    expect(made).toEqual([
      { id: "fresh", title: NEW_TITLE, project: "", group: "recent", state: "waiting", open: true, current: true, counts: "", question: "", detail: "", at: undefined },
    ]);
  });

  it("the open session's title and project win; the entry fills a blank", () => {
    const listed = entry("s1", { title: "listed name", project: "listed-project" });
    expect(rows({ entries: [listed], live: [live("s1", { title: "", project: "" })] })[0]).toMatchObject({ title: "listed name", project: "listed-project" });
    expect(rows({ entries: [listed], live: [live("s1", { title: "live name", project: "live-project" })] })[0]).toMatchObject({ title: "live name", project: "live-project" });
  });

  it("a question is shown only in the needs-you group", () => {
    const made = rows({ live: [live("s1", { needsYou: 0, running: 1, question: "left over?", askFrom: "x" })] });
    expect(made[0]?.question).toBe("");
  });
});

describe("which sessions", () => {
  it("one row per session: an open session and its entry are merged", () => {
    const made = rows({ entries: [entry("a"), entry("b")], live: [live("b", { running: 1 })] });
    expect(ids(made).sort()).toEqual(["a", "b"]);
  });

  it("an archived entry is hidden unless it is open", () => {
    const entries = [entry("gone", { archived: true }), entry("kept", { archived: true })];
    expect(ids(rows({ entries, live: [live("kept")] }))).toEqual(["kept"]);
  });

  it("an open session with no id is not a row", () => {
    expect(rows({ live: [live("", { needsYou: 1, question: "?" })], entries: [entry("a")] }).map((one) => one.id)).toEqual(["a"]);
  });

  it("no current id marks no row", () => {
    expect(rows({ entries: [entry("a")], live: [live("b")], currentId: "" }).every((one) => !one.current)).toBe(true);
    expect(only(rows({ entries: [entry("a")], currentId: "a" }), "a").current).toBe(true);
  });
});

describe("filter", () => {
  const input: Partial<InboxInput> = {
    entries: [entry("a", { title: "Fit Residuals", project: "example" }), entry("b", { title: "yield eval", project: "mouse" })],
    live: [live("c", { title: "night compare", project: "example", needsYou: 1, question: "delete the cache?", askAt: T0 })],
  };

  it("matches the title, the project and the question, ignoring case", () => {
    expect(ids(rows({ ...input, filter: "fit" }))).toEqual(["a"]);
    expect(ids(rows({ ...input, filter: "MOUSE" }))).toEqual(["b"]);
    expect(ids(rows({ ...input, filter: "cache" }))).toEqual(["c"]);
  });

  it("every term must match", () => {
    expect(ids(rows({ ...input, filter: "example  night" }))).toEqual(["c"]);
    expect(ids(rows({ ...input, filter: "example eval" }))).toEqual([]);
  });

  it("a blank filter keeps every row", () => {
    expect(rows({ ...input, filter: "   " })).toHaveLength(3);
    expect(rows({ ...input, filter: "" })).toHaveLength(3);
    expect(rows(input)).toHaveLength(3);
  });
});

describe("order", () => {
  it("groups top to bottom: needs you, working, recent", () => {
    const made = rows({
      entries: [entry("r"), entry("remote", { state: "ongoing", venue: "frontend" })],
      live: [live("w", { running: 1 }), live("n", { needsYou: 1, question: "?", askAt: T0 })],
    });
    expect(made.map((one) => one.group)).toEqual(["needsYou", "working", "working", "recent"]);
    expect(ids(made)).toEqual(["n", "w", "remote", "r"]);
  });

  it("needs you: the oldest question first, one without a time last", () => {
    const asking = (id: string, askAt: number | undefined) => live(id, { needsYou: 1, question: "?", askAt });
    const made = rows({ live: [asking("late", T0 + 9 * SEC), asking("none", undefined), asking("early", T0), asking("tie", T0 + 9 * SEC)] });
    expect(ids(made)).toEqual(["early", "late", "tie", "none"]);
  });

  it("working: open sessions in their order, then the venue ones newest first", () => {
    const far = (id: string, updatedAt: number | undefined) => entry(id, { state: "ongoing", venue: "frontend", updatedAt });
    const made = rows({
      entries: [far("f-old", T0 - DAY), far("f-none", undefined), far("f-new", T0), entry("w1", { updatedAt: T0 - 9 * DAY })],
      live: [live("w2", { running: 1 }), live("w1", { running: 3 })],
    });
    expect(ids(made)).toEqual(["w2", "w1", "f-new", "f-old", "f-none"]);
  });

  it("recent: open first, then pinned, then the rest, each newest first", () => {
    const made = rows({
      entries: [
        entry("old", { updatedAt: T0 - 3 * DAY }),
        entry("pin-old", { pinned: true, updatedAt: T0 - 9 * DAY }),
        entry("none-1", { updatedAt: undefined }),
        entry("new", { updatedAt: T0 }),
        entry("pin-new", { pinned: true, updatedAt: T0 - DAY }),
        entry("none-2", { updatedAt: undefined }),
        entry("same", { updatedAt: T0 - 3 * DAY }),
        entry("here", { pinned: true, updatedAt: T0 - 30 * DAY }),
      ],
      live: [live("fresh"), live("here")],
      currentId: "here",
    });
    expect(ids(made)).toEqual(["fresh", "here", "pin-new", "pin-old", "new", "old", "same", "none-1", "none-2"]);
  });

  it("does not change its input", () => {
    const entries = Object.freeze([Object.freeze(entry("b", { updatedAt: T0 - DAY })), Object.freeze(entry("a", { updatedAt: T0 }))]);
    const lives = Object.freeze([Object.freeze(live("z", { running: 1 }))]);
    expect(ids(inboxRows({ entries, live: lives, currentId: "" }))).toEqual(["z", "a", "b"]);
    expect(entries.map((one) => one.id)).toEqual(["b", "a"]);
  });
});

describe("wire text in a row", () => {
  it("a venue or an open session's title is drawn as one safe line", () => {
    const made = rows({
      entries: [entry("far", { state: "ongoing", venue: "front\x1b]0;pwned\x07\nend" })],
      live: [live("open", { title: "fit\x1b[2J\n  run" })],
    });
    for (const one of made) expect(`${one.title} ${one.detail}`).not.toMatch(/[\x00-\x1f\x7f]/u);
    expect(only(made, "far").detail.startsWith("running on front")).toBe(true);
  });
});

describe("inboxSections", () => {
  it("groups the rows under their titles and leaves out an empty group", () => {
    const made = rows({ entries: [entry("r1"), entry("r2", { updatedAt: T0 - DAY })], live: [live("n", { needsYou: 1, question: "?", askAt: T0 })] });
    const sections = inboxSections(made);
    expect(sections.map((section) => [section.key, section.title, ids(section.rows)])).toEqual([
      ["needsYou", "NEEDS YOU", ["n"]],
      ["recent", "RECENT", ["r1", "r2"]],
    ]);
  });

  it("no rows, no sections", () => {
    expect(inboxSections([])).toEqual([]);
  });
});
