/**
 * Lane UX-S6c: removed-key toasts and the migration of saved key
 * overrides by action name (plan 2026-11-24 section 2.7).
 */
import { describe, expect, test } from "bun:test";

import {
  REMOVED_KEYS,
  SHELL2_ACTIONS,
  loadMigratedOverrides,
  migrateOverrides,
  migrationToast,
  normalizeChord,
  overrideTarget,
  removedKeyToast,
} from "../../src/shell2/keymap";

describe("removed keys", () => {
  test("F2–F7 and Alt+T answer with a toast that names the replacement", () => {
    for (const chord of ["f2", "f3", "f4", "f5", "f6", "f7", "alt+t"]) {
      const text = removedKeyToast(chord);
      expect(text).toBeDefined();
      expect(text).toMatch(/removed: /u);
    }
    expect(removedKeyToast("f7")).toContain("/settings");
  });

  test("keys shell2 uses are not removed keys", () => {
    for (const chord of ["f1", "ctrl+t", "ctrl+g", "ctrl+k", "ctrl+o", "ctrl+p", "ctrl+c", "?", "a"]) {
      expect(removedKeyToast(chord)).toBeUndefined();
    }
    expect(Object.keys(REMOVED_KEYS)).not.toContain("f1");
  });

  test("D3, C4: Alt+W (the newest run's DAG) and Ctrl+N (a new session) are live, not removed", () => {
    expect(removedKeyToast("alt+w")).toBeUndefined();
    expect(removedKeyToast("ctrl+n")).toBeUndefined();
  });

  test("P2: the keys that were silent answer with their replacement", () => {
    for (const chord of ["ctrl+alt+w", "ctrl+shift+t", "ctrl+pageup", "ctrl+pagedown", "ctrl+shift+y", "ctrl+shift+1", "ctrl+shift+7", "alt+1", "alt+3"]) {
      expect(removedKeyToast(chord)).toBeDefined();
    }
    expect(removedKeyToast("ctrl+alt+w")).toContain("^N");
    // 2026-12-24 (keys audit rows 2 and 18, lane chrome): Ctrl+B works
    // again, so it is no removed key; the activity-tab and Logs-pane keys
    // say what they were, not what PgUp and Ctrl+Y do.
    expect(removedKeyToast("ctrl+b")).toBeUndefined();
    for (const chord of ["ctrl+pageup", "ctrl+pagedown", "ctrl+shift+[", "ctrl+shift+]"]) {
      expect(removedKeyToast(chord)).toBe("the activity tabs are removed: ^T opens Tasks, /log the log; PgUp and PgDn scroll the Thread");
    }
    expect(removedKeyToast("ctrl+shift+y")).toBe("Ctrl+Shift+Y (Logs pane) is removed: /log for the log; the Thread and Tasks show the work");
    // Alt+Left and Alt+Right move by word in the text input.
    expect(removedKeyToast("alt+left")).toBeUndefined();
    expect(removedKeyToast("alt+right")).toBeUndefined();
  });
});

describe("normalizeChord", () => {
  test("the order and spelling chordOf uses", () => {
    expect(normalizeChord("Shift+Ctrl+P")).toBe("ctrl+shift+p");
    expect(normalizeChord("meta+x")).toBe("alt+x");
    expect(normalizeChord(" F3 ")).toBe("f3");
    expect(normalizeChord("ctrl+return")).toBe("ctrl+enter");
  });
});

describe("migrateOverrides", () => {
  test("a classic command with a shell2 action keeps its chord, by action name", () => {
    const migrated = migrateOverrides({ "palette.open": "ctrl+shift+p", "todos.toggle": "alt+j", "help.toggle": "F10" });
    expect(migrated.chords).toEqual({ "ctrl+shift+p": SHELL2_ACTIONS.palette, "alt+j": "ctrl+t", f10: "f1" });
    expect(migrated.dropped).toEqual([]);
    expect(overrideTarget(migrated, "ctrl+shift+p")).toBe("ctrl+p");
    expect(overrideTarget(migrated, "ctrl+p")).toBeUndefined();
  });

  test("a pane or approval override is dropped with the reason", () => {
    const migrated = migrateOverrides({ "space.goto.research": "alt+r", "approval.yes": "ctrl+y", "research.runDemo": "x" });
    expect(migrated.chords).toEqual({});
    expect(migrated.dropped.map((one) => one.reason)).toEqual([
      "panes are removed",
      "the Ask card's keys are fixed (digits, y a n)",
      "its pane or overlay is removed",
    ]);
  });

  test("one toast for the whole file; none for an empty file", () => {
    expect(migrationToast(migrateOverrides({}))).toBe("");
    const text = migrationToast(migrateOverrides({ "palette.open": "ctrl+shift+p", "space.goto.loop": "f8" }));
    expect(text).toBe("saved key overrides: 1 migrated, 1 dropped (panes are removed) · ? lists the keys");
  });

  test("the loader reads the classic file through its own loader", () => {
    expect(loadMigratedOverrides(() => ({ "transcript.verbose.toggle": "ctrl+v" })).chords).toEqual({ "ctrl+v": "ctrl+o" });
  });
});
