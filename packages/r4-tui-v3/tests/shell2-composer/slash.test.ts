/**
 * UX-S2: slash entry in the composer (plan §2.7): inline completion, and
 * an exactly typed command wins over the highlighted completion.
 */
import { describe, expect, test } from "bun:test";

import {
  type SlashPort,
  type SlashSuggestion,
  createComposerHarness,
  listSlashPort,
} from "../../src/shell2/composer";

const COMMANDS: SlashSuggestion[] = [
  { name: "login", help: "sign in <token>", needsArgs: true },
  { name: "mode", help: "show or set the mode", needsArgs: false },
  { name: "models", help: "list models", needsArgs: false },
  { name: "status", help: "health", needsArgs: false },
  { name: "teamup", help: "team-ups", needsArgs: false },
  { name: "teamup list", help: "list team-ups", needsArgs: false },
  { name: "teamup run", help: "run <name> <goal>", needsArgs: true },
];

function harness(slash?: SlashPort) {
  return createComposerHarness({ commands: COMMANDS, ports: slash ? { slash } : undefined });
}

function dispatched(h: ReturnType<typeof harness>): string[] {
  return (h.slash as ReturnType<typeof listSlashPort>).dispatched;
}

describe("journey: a typed command is dispatched exactly", () => {
  test("typed `/teamup list` + Enter dispatches `/teamup list`, and nothing is sent as a message", () => {
    const h = harness();
    h.type("/teamup list");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
    expect(h.sent).toEqual([]);
    expect(h.text()).toBe("");
  });

  test("the same while a turn runs: a command is never queued as a message", () => {
    const h = createComposerHarness({ commands: COMMANDS, state: { busy: true } });
    h.type("/teamup list");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
    expect(h.state.queued).toEqual([]);
  });
});

describe("exactly typed wins", () => {
  test("`/mode` runs `/mode` although `/models` is highlighted", () => {
    const h = harness();
    h.type("/mode");
    h.press("down");
    expect(h.model.view().popup?.index).toBe(1);
    h.press("enter");
    expect(dispatched(h)).toEqual(["/mode"]);
  });

  test("a command the catalog has no row for runs as typed, never the top fuzzy row", () => {
    // `/undo` has a handler and no row; a fuzzy row walk ran `/bg` for it.
    const base = listSlashPort([{ name: "bg", help: "background", needsArgs: false }]);
    const slash: SlashPort = { ...base, suggest: () => base.suggest("/bg"), isExact: (name) => name === "undo" };
    const h = harness(slash);
    h.type("/undo");
    h.press("enter");
    expect(base.dispatched).toEqual(["/undo"]);
  });

  test("a full line with arguments goes out verbatim, token untouched", () => {
    const h = harness();
    h.type("/login eyJhbGciOi.payload.sig");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/login eyJhbGciOi.payload.sig"]);
  });

  test("an unknown command is dispatched as typed (the dispatcher names it unknown)", () => {
    const h = harness();
    h.type("/zzz");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/zzz"]);
  });

  test("Esc closed the popup: Enter runs what was typed, not a row", () => {
    const h = harness();
    h.type("/sta");
    h.press("escape", "enter");
    expect(dispatched(h)).toEqual(["/sta"]);
  });

  test("R10: Esc on a lone `/` closes the menu and takes the `/`, so no `//word` follows", () => {
    const h = harness();
    h.type("/");
    h.press("escape");
    expect(h.text()).toBe("");
    expect(h.model.view().popup).toBeNull();
  });
});

describe("completion", () => {
  test("typing `/` lists the commands; the first row is highlighted", () => {
    const h = harness();
    h.type("/");
    const popup = h.model.view().popup;
    expect(popup?.kind).toBe("slash");
    expect(popup?.rows.map((row) => row.label)).toEqual(COMMANDS.map((c) => `/${c.name}`));
    // `…`: the command takes arguments (shell2 parity S8).
    expect(h.lines(80)[0]).toBe("   ▸ /login …  sign in <token>");
    expect(h.lines(80)[1]).toBe("     /mode  show or set the mode");
  });

  test("a prefix + Enter runs the highlighted command", () => {
    const h = harness();
    h.type("/sta");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/status"]);
  });

  test("Down picks another row; Up wraps", () => {
    const h = harness();
    h.type("/mo");
    h.press("down", "enter");
    expect(dispatched(h)).toEqual(["/models"]);
    h.type("/mo");
    h.press("up", "enter");
    expect(dispatched(h)).toEqual(["/models", "/models"]);
  });

  test("a command that needs arguments is completed into the draft, not run bare", () => {
    const h = harness();
    h.type("/log");
    h.press("enter");
    expect(h.text()).toBe("/login ");
    expect(dispatched(h)).toEqual([]);
  });

  test("Tab completes the highlighted row and offers its sub-commands", () => {
    const h = harness();
    h.type("/team");
    h.press("tab");
    expect(h.text()).toBe("/teamup ");
    // After an exact command and a space only its sub-commands stay (S9).
    expect(h.model.view().popup?.rows.map((row) => row.label)).toEqual(["/teamup list", "/teamup run"]);
  });

  test("a partial sub-command + Enter runs the row that continues it", () => {
    const h = harness();
    h.type("/teamup li");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
  });

  test("the popup shows a six-row window that follows the highlight", () => {
    const h = harness();
    h.type("/");
    for (let i = 0; i < 6; i += 1) h.press("down");
    const rows = h.lines(80).slice(0, -1);
    // Six rows, then the counter: seven commands do not fit the window.
    expect(rows).toHaveLength(7);
    expect(rows[5]).toBe("   ▸ /teamup run …  run <name> <goal>");
    expect(rows[0]).toContain("/mode");
    expect(rows[6]).toBe("     7 of 7 · ↑↓ PgUp/PgDn · Tab complete · Enter run");
  });

  test("a second line ends slash completion: it is a message", () => {
    const h = harness();
    h.type("/status\nmore");
    expect(h.model.view().popup).toBeNull();
  });

  test("`refresh` gives a draft typed before the catalog loaded its rows", () => {
    let loaded = false;
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = { ...base, suggest: (line) => (loaded ? base.suggest(line) : []) };
    const h = harness(slash);
    h.type("/sta");
    expect(h.model.view().popup).toBeNull();
    loaded = true;
    h.model.refresh();
    expect(h.model.view().popup?.rows).toHaveLength(1);
  });
});

describe("what the dispatcher answers", () => {
  test("an error is a toast, not a transcript row", () => {
    const slash = listSlashPort(COMMANDS, () => ({ kind: "error", message: "Unknown slash command: /zzz" }));
    const h = harness(slash);
    h.type("/zzz");
    h.press("enter");
    expect(h.toasts).toEqual(["Unknown slash command: /zzz"]);
    expect(h.sent).toEqual([]);
  });

  test("`insert` seeds the composer", () => {
    const slash = listSlashPort(COMMANDS, () => ({ kind: "insert", text: "/teamup run paper-review " }));
    const h = harness(slash);
    h.type("/teamup");
    h.press("enter");
    expect(h.text()).toBe("/teamup run paper-review ");
  });

  test("an async dispatcher that rejects is a toast", async () => {
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = { ...base, dispatch: () => Promise.reject(new Error("bridge unavailable")) };
    const h = harness(slash);
    h.type("/status");
    h.press("enter");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.toasts).toEqual(["bridge unavailable"]);
  });

  test("a dispatcher that throws is a toast, and the composer still works", () => {
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = {
      ...base,
      dispatch: () => {
        throw new Error("boom");
      },
    };
    const h = harness(slash);
    h.type("/status");
    h.press("enter");
    h.type("hello");
    h.press("enter");
    expect(h.toasts).toEqual(["boom"]);
    expect(h.sent).toEqual(["hello"]);
  });
});

/** A port whose rows are fuzzy, as the real catalog's are: `/hlep` lists
 * `/sweep` first (measured 2026-12-04). */
function fuzzyPort(rows: SlashSuggestion[], exact: readonly string[] = []) {
  const base = listSlashPort(rows);
  return { ...base, suggest: () => rows, isExact: (name: string) => exact.includes(name.toLowerCase()) };
}

describe("shell2 parity (lane L2, 2026-12-04)", () => {
  test("S3: a typo runs as typed, never the unrelated highlighted fuzzy row", () => {
    const slash = fuzzyPort([{ name: "sweep", help: "parameter sweeps", needsArgs: false }]);
    const h = harness(slash);
    h.type("/hlep");
    expect(h.model.view().popup?.rows[0]?.label).toBe("/sweep");
    h.press("enter");
    expect(slash.dispatched).toEqual(["/hlep"]);
  });

  test("S3: a row whose alias continues the typed text still runs", () => {
    const slash = fuzzyPort([{ name: "knowledge", help: "kg", needsArgs: false, aliases: ["kb"] }]);
    const h = harness(slash);
    h.type("/k");
    h.press("enter");
    expect(slash.dispatched).toEqual(["/knowledge"]);
  });

  test("S3: a fuzzy row the user moved to runs (they chose it)", () => {
    const slash = fuzzyPort([
      { name: "sweep", help: "", needsArgs: false },
      { name: "status", help: "", needsArgs: false },
    ]);
    const h = harness(slash);
    h.type("/hlep");
    h.press("down", "enter");
    expect(slash.dispatched).toEqual(["/status"]);
  });

  test("S9: Enter on an exact command that needs arguments puts `/name ` in the draft, runs nothing", () => {
    const h = harness();
    h.type("/login");
    h.press("enter");
    expect(h.text()).toBe("/login ");
    expect(dispatched(h)).toEqual([]);
  });

  test("S9: an exact command that needs none runs as typed", () => {
    const h = harness();
    h.type("/status");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/status"]);
  });

  test("S9: after an exact command and a space the popup hides; the argument hint row shows", () => {
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = { ...base, hint: (line) => (line.startsWith("/login ") ? "/login <token> — sign in" : null) };
    const h = harness(slash);
    h.type("/login ");
    expect(h.model.view().popup).toBeNull();
    expect(h.model.view().hint).toBe("/login <token> — sign in");
    expect(h.lines(80)[0]).toBe("     /login <token> — sign in");
    h.type("abc");
    expect(h.model.view().hint).toBe("/login <token> — sign in");
    h.press("ctrl+c");
    expect(h.model.view().hint).toBeNull();
  });

  const MANY: SlashSuggestion[] = Array.from({ length: 92 }, (_, at) => ({
    name: `cmd${String(at).padStart(2, "0")}`,
    help: "",
    needsArgs: at % 2 === 0,
  }));

  test("S8: the popup keeps every slash row (more than 24) and counts them", () => {
    const h = harness(listSlashPort(MANY));
    h.type("/");
    const popup = h.model.view().popup;
    expect(popup?.rows).toHaveLength(92);
    expect(popup?.total).toBe(92);
    expect(h.lines(80)[6]).toBe("     1 of 92 · ↑↓ PgUp/PgDn · Tab complete · Enter run");
  });

  test("S8: End, Home, PgDn, PgUp move the highlight; End reaches the last row", () => {
    const h = harness(listSlashPort(MANY));
    h.type("/");
    h.press("end");
    expect(h.model.view().popup?.index).toBe(91);
    expect(h.lines(80)[5]).toContain("/cmd91");
    expect(h.lines(80)[6]).toContain("92 of 92");
    h.press("pageup");
    expect(h.model.view().popup?.index).toBe(85);
    h.press("home");
    expect(h.model.view().popup?.index).toBe(0);
    h.press("pagedown");
    expect(h.model.view().popup?.index).toBe(6);
    h.press("enter");
    // The user moved to it: that row runs (completed here: it needs arguments).
    expect(h.text()).toBe("/cmd06 ");
  });

  test("S8: `@file` rows keep their cap; no counter for them", () => {
    const files = Array.from({ length: 40 }, (_, at) => `src/f${at}.ts`);
    const h = createComposerHarness({ files });
    h.type("see @src");
    expect(h.model.view().popup?.rows).toHaveLength(24);
    expect(h.lines(80).some((line) => line.includes(" of "))).toBe(false);
  });
});
