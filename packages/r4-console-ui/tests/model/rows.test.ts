import { describe, expect, test } from "vitest";

import type { Row } from "../../src/core";
import { rowViews, safeHref } from "../../src/model/rows";

describe("safeHref", () => {
  test("accepts http, https and mailto in any case, trimmed", () => {
    expect(safeHref("https://example.org/a?b=1")).toBe("https://example.org/a?b=1");
    expect(safeHref("  HTTP://example.org  ")).toBe("HTTP://example.org");
    expect(safeHref("mailto:someone@example.org")).toBe("mailto:someone@example.org");
  });

  test("refuses everything else", () => {
    const bad = [
      undefined,
      "",
      "   ",
      "javascript:alert(1)",
      " JavaScript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "/relative/path",
      "example.org",
      "https://exa mple.org",
      "https://example.org/\u0007",
      "https://example.org/\u0085",
      "https://example.org/\nx",
    ];
    for (const href of bad) expect(safeHref(href)).toBeUndefined();
  });
});

describe("rowViews", () => {
  const rows: Row[] = [
    { region: "header", spans: [{ text: " demo · fit" }, { text: "idle", style: "dim" }] },
    {
      region: "thread",
      id: "t1/tool",
      expandable: true,
      spans: [{ text: "   " }, { text: "✓", style: "done" }, { text: " read_file  " }],
    },
    { region: "thread", lang: "python", spans: [{ text: "│ import numpy", style: "code" }] },
    {
      region: "thread",
      spans: [
        { text: "see " },
        { text: "docs", style: "link", href: "https://example.org/docs" },
        { text: " or " },
        { text: "this", style: "link", href: "javascript:alert(1)" },
        { text: "plain", href: "https://example.org/x" },
      ],
    },
    { region: "thread", spans: [] },
  ];

  test("keys, classes, ids, text kept as it is", () => {
    const views = rowViews(rows);
    expect(views.map((v) => v.key)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    expect(views[0]?.className).toBe("r4-row r4-region-header");
    expect(views[1]?.className).toBe("r4-row r4-region-thread r4-expandable");
    expect(views[1]?.id).toBe("t1/tool");
    expect(views[1]?.expandable).toBe(true);
    expect(views[0]?.expandable).toBe(false);
    expect(views[1]?.text).toBe("   ✓ read_file  ");
    expect(views[4]?.text).toBe("");
    expect(views[4]?.spans).toEqual([]);
    expect("id" in (views[0] as object)).toBe(false);
  });

  test("span classes come from the tokens mapping", () => {
    const views = rowViews(rows);
    expect(views[0]?.spans).toEqual([
      { key: "s0", text: " demo · fit", className: "" },
      { key: "s1", text: "idle", className: "r4-s-dim" },
    ]);
    expect(views[1]?.spans[1]).toEqual({ key: "s1", text: "✓", className: "r4-s-done" });
  });

  test("a code row keeps its language", () => {
    expect(rowViews(rows)[2]?.lang).toBe("python");
    expect("lang" in (rowViews(rows)[0] as object)).toBe(false);
  });

  test("only a safe link span gets an href", () => {
    const spans = rowViews(rows)[3]?.spans ?? [];
    expect(spans[1]).toEqual({ key: "s1", text: "docs", className: "r4-s-link", href: "https://example.org/docs" });
    expect(spans[3]?.href).toBeUndefined();
    expect(spans[3]?.className).toBe("r4-s-link");
    expect(spans[4]?.href).toBeUndefined();
  });

  test("the focus id marks its row", () => {
    const views = rowViews(rows, "t1/tool");
    expect(views[1]?.focused).toBe(true);
    expect(views[1]?.className).toBe("r4-row r4-region-thread r4-expandable r4-focused");
    expect(views.filter((v) => v.focused)).toHaveLength(1);
    expect(rowViews(rows, "nope").some((v) => v.focused)).toBe(false);
  });

  test("an unknown region or style degrades, never throws", () => {
    const odd = [{ region: "side", spans: [{ text: "x", style: "sparkle" }] }] as unknown as Row[];
    const [view] = rowViews(odd);
    expect(view?.className).toBe("r4-row r4-region-thread");
    expect(view?.spans[0]?.className).toBe("");
  });
});
