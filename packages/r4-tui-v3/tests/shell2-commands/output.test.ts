/**
 * Lane UX-S6c: what a command printed and where it shows. One short line
 * is a toast, more is the output page; nothing is a Thread row.
 */
import { describe, expect, test } from "bun:test";

import { OutputCollector, type Shown, TOAST_MAX, cardLines, errorCardLines, showText } from "../../src/shell2/commands";

function collector(): { out: OutputCollector; shown: Shown[] } {
  const shown: Shown[] = [];
  return { out: new OutputCollector((one) => shown.push(one)), shown };
}

describe("showText", () => {
  test("one short line is a toast; blank lines are dropped", () => {
    expect(showText("/x", ["  done  ", ""])).toEqual({ kind: "toast", text: "done" });
  });

  test("two lines, or one long line, is a page", () => {
    expect(showText("/x", ["a\nb"])).toEqual({ kind: "page", title: "/x", lines: ["a", "b"] });
    const long = "x".repeat(TOAST_MAX + 1);
    expect(showText("/x", [long]).kind).toBe("page");
  });

  test("nothing printed shows nothing", () => {
    expect(showText("/x", [" ", ""])).toEqual({ kind: "none" });
  });
});

describe("OutputCollector", () => {
  test("lines of one command are held until it answers", () => {
    const { out, shown } = collector();
    out.begin("/teamup list");
    out.add("team a");
    out.add("team b");
    expect(shown).toEqual([]);
    expect(out.held()).toEqual(["team a", "team b"]);
    out.end();
    expect(shown).toEqual([{ kind: "page", title: "/teamup list", lines: ["team a", "team b"] }]);
    expect(out.holding()).toBe(false);
  });

  test("a command that runs another joins it: one page", () => {
    const { out, shown } = collector();
    out.begin("/outer");
    out.add("one");
    out.begin("/inner");
    out.add("two");
    out.end();
    expect(shown).toEqual([]);
    out.end();
    expect(shown).toEqual([{ kind: "page", title: "/outer", lines: ["one", "two"] }]);
  });

  test("a line while no command runs is shown at once; an extra end is ignored", () => {
    const { out, shown } = collector();
    out.add("job 7 done");
    out.end();
    expect(shown).toEqual([{ kind: "toast", text: "job 7 done" }]);
  });
});

describe("cards", () => {
  test("a known card uses the classic formatters, without its frame", () => {
    const lines = cardLines("wf-list", { workflows: [{ workflow_name: "fit", description: "fit the residuals" }], count: 1 });
    expect(lines[0]).toBe("UMRS workflows");
    expect(lines.join("\n")).toContain("fit");
    expect(lines.at(-1)).toBe("1 workflow(s) total");
  });

  test("an unknown card shows its plain fields, never a JSON dump", () => {
    const lines = cardLines("new-kind", { status: "ok", count: 2, nested: { a: 1 } });
    expect(lines).toEqual(["new-kind", "status: ok", "count: 2"]);
    expect(lines.join("\n")).not.toContain("{");
  });

  test("an error card is a ✗ line and its detail", () => {
    expect(errorCardLines({ what: "queue append failed", detail: "timeout" })).toEqual(["✗ queue append failed", "timeout"]);
    expect(errorCardLines({})).toEqual(["✗ error"]);
  });
});
