/** Lane UX-S4, task s4-06: the verb menu, its keys and its rows. */

import { describe, expect, test } from "bun:test";

import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { rowText, spansText } from "../../../r4-console-core/src/render/index";
import { taskVerbs } from "../../../r4-console-core/src/tasks/index";
import { menuItems, menuKey, openMenu, turnVerbs } from "../../src/shell2/menu/model";
import { menuRows, verbFooterKeys } from "../../src/shell2/menu/render";
import type { MenuState, MenuVerb } from "../../src/shell2/menu/types";

/** The verbs of a running workflow run. */
const RUN: MenuVerb[] = taskVerbs({ kind: "workflow", state: "running", steerable: false, external: { runId: "r1" } });

function verbs(...labels: string[]): MenuVerb[] {
  return labels.map((label, index) => ({ id: `v${index}`, label }));
}

function menu(): MenuState {
  return openMenu("wf fit", RUN) as MenuState;
}

describe("menuItems", () => {
  test("the verbs of a run: one free letter each, in order", () => {
    // 2026-12-24 (lane runs): `graph` (it was `open DAG`) and `results` (audit WJ-03).
    expect(RUN.map((verb) => verb.label)).toEqual(["logs", "traces", "graph", "results", "stop", "copy run id"]);
    expect(menuItems(RUN)).toEqual([
      { id: "logs", label: "logs", key: "l" },
      { id: "traces", label: "traces", key: "t" },
      { id: "dag", label: "graph", key: "g" },
      { id: "results", label: "results", key: "r" },
      { id: "stop", label: "stop", key: "s" },
      { id: "copy_id", label: "copy run id", key: "c" },
    ]);
  });

  test("a letter that is taken goes to the next free one of the label", () => {
    expect(menuItems(verbs("stop", "step", "sts")).map((item) => item.key)).toEqual(["s", "t", ""]);
    expect(menuItems(verbs("pause", "pin", "pan")).map((item) => item.key)).toEqual(["p", "i", "a"]);
  });

  test("letters only, lower-cased; a label without one has no key", () => {
    expect(menuItems(verbs("Open DAG", "3D view", "…", "", "ÉCOLE")).map((item) => item.key)).toEqual(["o", "d", "", "", "c"]);
  });

  test("the input is not changed, ids and labels pass through", () => {
    const list = verbs("stop", "logs");
    const items = menuItems(list);
    expect(list).toEqual([{ id: "v0", label: "stop" }, { id: "v1", label: "logs" }]);
    expect(items.map((item) => item.id)).toEqual(["v0", "v1"]);
  });
});

describe("openMenu", () => {
  test("the first item is highlighted", () => {
    expect(menu()).toEqual({ title: "wf fit", items: menuItems(RUN), selected: 0 });
  });

  test("no verb, no menu", () => {
    expect(openMenu("x", [])).toBeNull();
  });
});

describe("menuKey", () => {
  test("down and up move the highlight and wrap", () => {
    const down = menuKey(menu(), "down");
    expect(down).toEqual({ menu: { ...menu(), selected: 1 } });
    expect(menuKey(menu(), "up").menu?.selected).toBe(5);
    expect(menuKey({ ...menu(), selected: 5 }, "down").menu?.selected).toBe(0);
    expect(Object.hasOwn(down, "run")).toBe(false);
  });

  test("moving gives a new menu and leaves the old one alone", () => {
    const before = menu();
    const after = menuKey(before, "down").menu;
    expect(after).not.toBe(before);
    expect(before.selected).toBe(0);
  });

  test("enter runs the highlighted item and closes", () => {
    expect(menuKey(menu(), "enter")).toEqual({ menu: null, run: "logs" });
    expect(menuKey({ ...menu(), selected: 2 }, "enter")).toEqual({ menu: null, run: "dag" });
  });

  test("escape and a second dot close without running", () => {
    for (const chord of ["escape", "."]) {
      const result = menuKey(menu(), chord);
      expect(result).toEqual({ menu: null });
      expect(Object.hasOwn(result, "run")).toBe(false);
    }
  });

  test("an accelerator letter runs its item, in either case", () => {
    expect(menuKey(menu(), "l")).toEqual({ menu: null, run: "logs" });
    expect(menuKey(menu(), "T")).toEqual({ menu: null, run: "traces" });
    expect(menuKey(menu(), "c")).toEqual({ menu: null, run: "copy_id" });
  });

  test("a digit runs the item at that position", () => {
    expect(menuKey(menu(), "1")).toEqual({ menu: null, run: "logs" });
    expect(menuKey(menu(), "6")).toEqual({ menu: null, run: "copy_id" });
  });

  test("the menu keeps every other key: nothing happens", () => {
    const open = menu();
    for (const chord of ["x", "7", "9", "0", "tab", "left", "right", "ctrl+t", "ctrl+s", "backspace", "space", "pageup", ""]) {
      const result = menuKey(open, chord);
      expect(result.menu).toBe(open);
      expect(result.run).toBeUndefined();
    }
  });

  test("an item without a letter is never run by a key that types nothing", () => {
    const open = openMenu("x", verbs("…", "stop")) as MenuState;
    expect(menuKey(open, "").menu).toBe(open);
    expect(menuKey(open, "s")).toEqual({ menu: null, run: "v1" });
  });
});

describe("turnVerbs", () => {
  test("a failed turn can be retried, edited, looked into", () => {
    expect(turnVerbs({ status: "failed" })).toEqual([
      { id: "retry", label: "retry" },
      { id: "edit", label: "edit" },
      { id: "details", label: "details" },
      // 2026-12-25 (keys C6): a failed turn leads to the log.
      { id: "log", label: "log" },
    ]);
  });

  // 2026-12-24 (parity rows G21, G22, keys C10 to C13): every turn has
  // verbs; until then only a failed one had.
  test("a running turn can only be looked into; no turn has no verbs", () => {
    expect(turnVerbs({ status: "running", id: "t2", user: "go" })).toEqual([{ id: "details", label: "details" }]);
    expect(turnVerbs(undefined)).toEqual([]);
  });

  test("a finished turn of the session can be sent again, edited, saved and forked", () => {
    expect(turnVerbs({ status: "done", id: "t2", user: "fit the residuals" })).toEqual([
      { id: "retry", label: "resend" },
      { id: "edit", label: "edit (rewinds to here)" },
      { id: "details", label: "details" },
      { id: "save", label: "save to knowledge" },
      { id: "fork", label: "fork session" },
    ]);
    expect(turnVerbs({ status: "stopped", id: "t2", user: "fit" }).map((verb) => verb.id)).toEqual(["retry", "edit", "details", "fork"]);
  });

  test("a turn the server has no number for is not saved; one with no prompt is not sent again", () => {
    expect(turnVerbs({ status: "done", id: "history-2", user: "fit" }).map((verb) => verb.id)).toEqual(["retry", "edit", "details", "fork"]);
    expect(turnVerbs({ status: "done", id: "t3", user: "  " }).map((verb) => verb.id)).toEqual(["details", "save", "fork"]);
  });

  test("a sub-agent's turn has only its details", () => {
    expect(turnVerbs({ status: "done", id: "t1", user: "check", taskId: "agent:1" })).toEqual([{ id: "details", label: "details" }]);
  });

  test("the letters of a finished turn's menu are the shared table's", () => {
    const open = openMenu("turn", turnVerbs({ status: "done", id: "t2", user: "fit" })) as MenuState;
    expect(open.items.map((item) => item.key)).toEqual(["y", "e", "d", "v", "f"]);
  });
});

describe("menuRows", () => {
  test("a title row, then one row per item", () => {
    const rows = menuRows(menu(), 80);
    expect(rows.map(rowText)).toEqual([" . wf fit", " ▸ l logs", "   t traces", "   g graph", "   r results", "   s stop", "   c copy run id"]);
    expect(rows.every((row) => row.region === "dock")).toBe(true);
  });

  test("the spans: lead, accelerator, label", () => {
    const rows = menuRows({ ...menu(), selected: 1 }, 80);
    expect(rows[0]!.spans).toEqual([{ text: " . wf fit", style: "bold" }]);
    expect(rows[1]!.spans).toEqual([{ text: "   " }, { text: "l ", style: "dim" }, { text: "logs" }]);
    expect(rows[2]!.spans).toEqual([{ text: " ▸ ", style: "bold" }, { text: "t ", style: "dim" }, { text: "traces", style: "bold" }]);
  });

  test("an item without a letter keeps its column", () => {
    const rows = menuRows(openMenu("x", verbs("stop", "sts")) as MenuState, 80);
    expect(rows.map(rowText)).toEqual([" . x", " ▸ s stop", "   t sts"]);
    const none = menuRows(openMenu("x", verbs("…")) as MenuState, 80);
    expect(none[1]!.spans).toEqual([{ text: " ▸ ", style: "bold" }, { text: "  ", style: "dim" }, { text: "…", style: "bold" }]);
  });

  test("the ASCII set points with >", () => {
    expect(menuRows(menu(), 80, { ascii: true }).map(rowText)[1]).toBe(" > l logs");
    expect(menuRows(menu(), 80, { ascii: false }).map(rowText)[1]).toBe(" ▸ l logs");
  });

  test("every row is cut to the width", () => {
    const long = openMenu("a very long title of a task that does not fit", verbs("a verb with a label that is much too long")) as MenuState;
    for (const row of menuRows(long, 16)) expect(displayWidth(spansText(row.spans))).toBeLessThanOrEqual(16);
    expect(rowText(menuRows(long, 16)[0]!).startsWith(" . a very")).toBe(true);
  });
});

describe("verbFooterKeys", () => {
  test("an open menu's footer is the same for every menu: the verbs are above it (2026-12-25)", () => {
    expect(verbFooterKeys(RUN)).toEqual(["enter run", "esc close"]);
    expect(verbFooterKeys(verbs("retry"))).toEqual(["enter run", "esc close"]);
  });

  test("no verb, no keys", () => {
    expect(verbFooterKeys([])).toEqual([]);
  });
});
