import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { configHome } from "../src/lib/config-home";
import { configRoot } from "../src/lib/config-root";
import { keymapConfigPath } from "../src/lib/keymap-config";
import { appendPromptHistory } from "../src/lib/prompt-history";
import { r4ConfigDir } from "../src/lib/r4-project-path";
import { statuslinePath } from "../src/lib/statusline";
import { flushTabsState, writeTabsState } from "../src/lib/tui-session-state";

/**
 * One config home for every console site (hunt item 49, 2026-11-23):
 * R4_CONFIG_HOME, else $XDG_CONFIG_HOME/r4, else ~/.config/r4. Before, the
 * keymap, statusline, prompt history and tab layout ignored XDG_CONFIG_HOME,
 * while the theme (R4_CONFIG_DIR) and project data ignored R4_CONFIG_HOME.
 * A sentinel HOME must stay empty whichever variable names the home.
 */

const NAMES = ["HOME", "R4_CONFIG_HOME", "XDG_CONFIG_HOME"] as const;
const saved: Record<string, string | undefined> = {};
let base = "";

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "r4-config-home-sites-"));
  for (const name of NAMES) saved[name] = process.env[name];
  process.env.HOME = join(base, "sentinel-home");
});

afterEach(() => {
  // Restore, never delete: the preload's scratch home must survive.
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  rmSync(base, { recursive: true, force: true });
});

function sitePaths(): string[] {
  return [keymapConfigPath(), statuslinePath(), configRoot(), r4ConfigDir()];
}

async function writeThroughSites(): Promise<void> {
  writeTabsState({ tabs: [{ title: "main", sessionId: "s-1" }], activeIndex: 0 }, 0);
  await flushTabsState();
  appendPromptHistory("config home probe");
}

async function expectSitesUnder(home: string): Promise<void> {
  for (const path of sitePaths()) expect(path.startsWith(home)).toBe(true);
  await writeThroughSites();
  expect(existsSync(join(home, "tui-session-state.json"))).toBe(true);
  expect(existsSync(join(home, "prompt-history.jsonl"))).toBe(true);
  expect(existsSync(process.env.HOME!)).toBe(false);
}

describe("configHome rule", () => {
  test("R4_CONFIG_HOME wins, then XDG_CONFIG_HOME/r4, then ~/.config/r4", () => {
    const env = { R4_CONFIG_HOME: "/a/r4home", XDG_CONFIG_HOME: "/x" };
    expect(configHome(env, "/h")).toBe("/a/r4home");
    expect(configHome({ XDG_CONFIG_HOME: "/x" }, "/h")).toBe(join("/x", "r4"));
    expect(configHome({ R4_CONFIG_HOME: " ", XDG_CONFIG_HOME: "" }, "/h")).toBe(
      join("/h", ".config", "r4"),
    );
  });

  test('a quoted "~" in R4_CONFIG_HOME names the home, as Python expanduser reads it', () => {
    // Review 2026-11-23: "~/x" was returned as is, so the console wrote a
    // literal "~" directory in its cwd while the bridge used <home>/x.
    expect(configHome({ R4_CONFIG_HOME: "~/r4x" }, "/h")).toBe(join("/h", "r4x"));
    expect(configHome({ R4_CONFIG_HOME: "~" }, "/h")).toBe("/h");
    expect(configHome({ R4_CONFIG_HOME: "/abs/~x" }, "/h")).toBe("/abs/~x");
  });
});

describe("every console site follows the one config home", () => {
  test("XDG_CONFIG_HOME alone moves every site; the sentinel HOME stays empty", async () => {
    process.env.R4_CONFIG_HOME = "";
    process.env.XDG_CONFIG_HOME = join(base, "xdg");
    await expectSitesUnder(join(base, "xdg", "r4"));
  });

  test("R4_CONFIG_HOME outranks XDG_CONFIG_HOME at every site", async () => {
    process.env.R4_CONFIG_HOME = join(base, "explicit");
    process.env.XDG_CONFIG_HOME = join(base, "xdg");
    await expectSitesUnder(join(base, "explicit"));
    expect(existsSync(join(base, "xdg")) ? readdirSync(join(base, "xdg")) : []).toEqual([]);
  });
});
