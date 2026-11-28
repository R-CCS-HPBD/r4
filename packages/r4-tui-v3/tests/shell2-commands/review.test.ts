/**
 * Lane UX-S6c review: defects found by the adversarial pass, each with a
 * test that failed on the lane's first commit.
 */
import { describe, expect, test } from "bun:test";

import { openPage, pageScreen, textLines } from "../../src/shell2/help";
import { migrateOverrides, overrideTarget } from "../../src/shell2/keymap";
import { spansText } from "../../src/shell2/sessions/render-kit";
import type { Screen } from "../../src/shell2/state/screen";

const CONTROL = /[\x00-\x1f\x7f-\x9f]/u;

function frame(threadRows: number): Screen {
  const row = (region: "header" | "thread" | "composer" | "footer") => ({ region, spans: [] });
  return {
    header: [row("header")],
    thread: Array.from({ length: threadRows }, () => row("thread")),
    live: [],
    dock: [],
    composer: [row("composer")],
    footer: [row("footer")],
  };
}

describe("the text page paints no control characters", () => {
  test("output lines, the title and a toast on the page are display-safe", () => {
    // A workflow name or an error from the server is untrusted: an OSC 52
    // sequence in one would write the user's clipboard.
    const page = openPage("output", "/wf \x1b[2J", textLines(["name: \x1b]52;c;aGk=\x07x", "a\tb"]));
    const shown = pageScreen(frame(4), page, "proj", 80, "done \x1b[31mred");
    const painted = [...shown.header, ...shown.thread, ...shown.footer].map((row) => spansText(row.spans));
    for (const text of painted) expect(text).not.toMatch(CONTROL);
    expect(painted.join("\n")).toContain("a    b");
  });
});

describe("saved overrides never take a key that types or edits", () => {
  test("a plain character, Tab, Enter, Esc or an arrow is dropped with its reason", () => {
    const migrated = migrateOverrides({ "help.toggle": "?", "palette.open": "tab", "tab.new": "escape", "todos.toggle": "up", "tab.next": "x" });
    for (const chord of ["?", "tab", "escape", "up", "x"]) expect(overrideTarget(migrated, chord)).toBeUndefined();
    expect(migrated.dropped).toHaveLength(5);
  });

  test("a chord shell2 uses for another job (Tasks, clear and quit, new line) is dropped", () => {
    const migrated = migrateOverrides({ "palette.open": "ctrl+t", "help.toggle": "ctrl+c", "tab.new": "ctrl+j", "todos.toggle": "ctrl+t" });
    expect(overrideTarget(migrated, "ctrl+c")).toBeUndefined();
    expect(overrideTarget(migrated, "ctrl+j")).toBeUndefined();
    // Its own default is no override: the shell handles Ctrl+T where it is.
    expect(overrideTarget(migrated, "ctrl+t")).toBeUndefined();
    expect(migrated.dropped.map((one) => one.cmd)).toEqual(["palette.open", "help.toggle", "tab.new"]);
  });

  test("a chord with Ctrl or Alt, or a function key, still migrates", () => {
    const migrated = migrateOverrides({ "help.toggle": "F10", "palette.open": "ctrl+y", "tab.new": "alt+s" });
    expect(overrideTarget(migrated, "f10")).toBe("f1");
    expect(overrideTarget(migrated, "ctrl+y")).toBe("ctrl+p");
    expect(overrideTarget(migrated, "alt+s")).toBe("ctrl+k");
  });
});
