/**
 * UX-S2: slash entry in the composer (plan §2.7): inline completion, and
 * an exactly typed command wins over the highlighted completion.
 */
import { slashEnter } from "../../src/shell2/composer/completion";
import { nearRow } from "../../src/shell2/composer/render";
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
  test("`/mode` runs `/mode` with its own row highlighted; the row the user moved to runs when they move (2026-12-31)", () => {
    const h = harness();
    h.type("/mode");
    expect(h.model.view().popup?.index).toBe(0);
    h.press("enter");
    expect(dispatched(h)).toEqual(["/mode"]);
    // Until 2026-12-31 `/models` was highlighted after Down and Enter ran
    // `/mode`: the highlight did not say what Enter runs.
    h.type("/mode");
    h.press("down");
    expect(h.model.view().popup?.index).toBe(1);
    h.press("enter");
    expect(dispatched(h)).toEqual(["/mode", "/models"]);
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

  test("Esc closed the popup: Enter runs no row; a name that is no command is not run either (2026-12-30)", () => {
    const h = harness();
    h.type("/sta");
    h.press("escape", "enter");
    expect(dispatched(h)).toEqual([]);
    expect(h.text()).toBe("/sta");
    expect(h.toasts).toEqual(["✗ no command /sta · / lists the commands, /help explains them"]);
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

  test("a line with arguments keeps them when the user moves to its own command's row (2026-12-31)", () => {
    // The frozen filter lists `/teamup run …` under `/teamup run <goal>`,
    // and the list says `↑↓ choose a row`: Down then Enter left the draft
    // `/teamup run ` and the goal was gone; Tab did the same.
    const base = listSlashPort(COMMANDS);
    const sub = (line: string) => COMMANDS.filter((row) => line.trim().slice(1).toLowerCase().startsWith(`${row.name} `) && row.name.includes(" "));
    const slash: SlashPort = { ...base, suggest: (line) => [...sub(line), ...base.suggest(line)] };
    const h = harness(slash);
    h.type("/teamup run fit the picks to a line");
    expect(h.model.view().popup?.rows.map((row) => row.label)).toEqual(["/teamup run"]);
    h.press("tab");
    expect(h.text()).toBe("/teamup run fit the picks to a line");
    h.press("down", "enter");
    expect(base.dispatched).toEqual(["/teamup run fit the picks to a line"]);
    expect(h.text()).toBe("");
    // A row that takes no arguments: the typed words still go with it.
    h.type("/teamup list mine");
    h.press("down", "enter");
    expect(base.dispatched.at(-1)).toBe("/teamup list mine");
    // Another command's row is still taken when the user moves to it.
    expect(slashEnter("/mode", 1, slash, true)).toEqual({ run: "/models" });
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
  test("S3: a typo runs nothing: neither the unrelated fuzzy row nor the typed name; the draft stays (2026-12-30)", () => {
    // Until 2026-12-30 the typed line ran, the dispatcher answered `Unknown
    // slash command: /hlep`, and the draft was gone.
    const slash = fuzzyPort([{ name: "sweep", help: "parameter sweeps", needsArgs: false }]);
    const h = harness(slash);
    h.type("/hlep");
    const popup = h.model.view().popup;
    expect(popup?.rows[0]?.label).toBe("/sweep");
    // No row is highlighted: Enter would run none.
    expect(popup?.index).toBe(-1);
    expect(popup?.mistyped).toBe(true);
    h.press("enter");
    expect(slash.dispatched).toEqual([]);
    expect(h.text()).toBe("/hlep");
    expect(h.toasts).toEqual(["✗ no command /hlep · / lists the commands, /help explains them"]);
  });

  test("a typo with a near command: Enter names it, Tab completes it, the next Enter runs it", () => {
    const base = fuzzyPort([
      { name: "workflows", help: "the workflows", needsArgs: false },
      { name: "files", help: "file transfer", needsArgs: true },
    ]);
    const slash = { ...base, nearest: (name: string) => (name === "workflws" ? "workflows" : undefined) };
    const h = harness(slash);
    h.type("/workflws");
    expect(h.model.view().popup?.index).toBe(-1);
    expect(h.lines().join("\n")).not.toContain("▸");
    expect(h.lines().join("\n")).toContain("not a command · Tab completes the first · ↑↓ choose · 2 near matches");
    expect(h.lines().join("\n")).not.toContain("Enter run");
    h.press("enter");
    expect(base.dispatched).toEqual([]);
    expect(h.text()).toBe("/workflws");
    expect(h.toasts).toEqual(["✗ no command /workflws · did you mean /workflows? tab completes it"]);
    h.press("tab");
    expect(h.text()).toBe("/workflows ");
    h.press("enter");
    expect(base.dispatched).toEqual(["/workflows"]);
  });

  test("the suggestion says `tab completes it` only when the first row is that command", () => {
    const base = fuzzyPort([{ name: "sweep", help: "", needsArgs: false }]);
    const h = harness({ ...base, nearest: () => "help" });
    h.type("/hlep");
    h.press("enter");
    expect(h.toasts).toEqual(["✗ no command /hlep · did you mean /help?"]);
  });

  test("a command with no row of its own (`/keys`): no row is highlighted, the list says Enter runs what is typed", () => {
    const slash = fuzzyPort([{ name: "keybindings", help: "", needsArgs: false }], ["keys"]);
    const h = harness(slash);
    h.type("/keys");
    expect(h.model.view().popup?.index).toBe(-1);
    expect(h.model.view().popup?.mistyped).toBeUndefined();
    expect(h.lines().join("\n")).toContain("Enter runs what is typed · ↑↓ choose a row");
    h.press("enter");
    expect(slash.dispatched).toEqual(["/keys"]);
  });

  test("an exact command with no row of its own is not the row that starts with it (`/q` is not `/quota`, 2026-12-31)", () => {
    // Until 2026-12-31 `/quota` was highlighted under `Enter run` and Enter quit the console.
    const slash = fuzzyPort([{ name: "quota", help: "usage", needsArgs: false }], ["q"]);
    const h = harness(slash);
    h.type("/q");
    expect(h.model.view().popup?.index).toBe(-1);
    expect(h.model.view().popup?.mistyped).toBeUndefined();
    expect(h.lines().join("\n")).not.toContain("▸");
    expect(h.lines().join("\n")).toContain("Enter runs what is typed · ↑↓ choose a row");
    h.press("enter");
    expect(slash.dispatched).toEqual(["/q"]);
    // The row is one key away.
    h.type("/q");
    h.press("down", "enter");
    expect(slash.dispatched).toEqual(["/q", "/quota"]);
  });

  test("`/session` is not `/sessions`; an exact sub-row's parent is not the sub-row (`/code`)", () => {
    const sessions = fuzzyPort([{ name: "sessions", help: "→ Sessions", needsArgs: false }], ["session"]);
    const h = harness(sessions);
    h.type("/session");
    expect(h.model.view().popup?.index).toBe(-1);
    h.press("enter");
    expect(sessions.dispatched).toEqual(["/session"]);
    const code = fuzzyPort([{ name: "code on", help: "", needsArgs: false }], ["code"]);
    const c = harness(code);
    c.type("/code");
    expect(c.model.view().popup?.index).toBe(-1);
    expect(c.lines().join("\n")).toContain("Enter runs what is typed");
  });

  test("the row that IS what was typed keeps the highlight: by name, or by alias", () => {
    const named = harness(fuzzyPort([{ name: "status", help: "", needsArgs: false }, { name: "statusline", help: "", needsArgs: false }], ["status"]));
    named.type("/status");
    expect(named.model.view().popup?.index).toBe(0);
    const alias = fuzzyPort([{ name: "help", help: "", needsArgs: false, aliases: ["h"] }], ["h"]);
    const a = harness(alias);
    a.type("/h");
    expect(a.model.view().popup?.index).toBe(0);
    // A start of a name that is no command of its own: the row runs.
    const start = fuzzyPort([{ name: "quota", help: "", needsArgs: false }]);
    const s = harness(start);
    s.type("/qu");
    expect(s.model.view().popup?.index).toBe(0);
    s.press("enter");
    expect(start.dispatched).toEqual(["/quota"]);
  });

  test("a path is prose, never a mistyped command", () => {
    const slash = fuzzyPort([{ name: "sweep", help: "", needsArgs: false }]);
    const h = harness(slash);
    h.type("/home/me/x.csv");
    h.press("enter");
    expect(slash.dispatched).toEqual(["/home/me/x.csv"]);
    expect(h.toasts).toEqual([]);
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
    // No row is highlighted for a typo: Down is the first row, Down again the second.
    h.press("down");
    expect(h.model.view().popup?.index).toBe(0);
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

  // 2026-12-24 (audit G36): the `@file` list counts its matches too.
  test("S8: `@file` rows keep their cap; the counter says how many more match", () => {
    const files = Array.from({ length: 40 }, (_, at) => `src/f${at}.ts`);
    const h = createComposerHarness({ files });
    h.type("see @src");
    expect(h.model.view().popup?.rows).toHaveLength(24);
    expect(h.lines(80)).toContain("     1 of 24 shown, 40 matches · ↑↓ · Tab or Enter completes");
  });
});

// 2026-12-25: found on the PTY journey of `/btw`.
test("bare /btw runs when typed in full; a part of it is completed for the question", () => {
  const row = { name: "btw", help: "side question", needsArgs: true, bareRuns: true as const };
  const port = { suggest: () => [row], isExact: (name: string) => name === "btw", hint: () => null } as unknown as Parameters<typeof slashEnter>[2];
  expect(slashEnter("/btw", 0, port)).toEqual({ run: "/btw" });
  expect(slashEnter("/bt", 0, port)).toEqual({ complete: "/btw " });
});

describe("the row under a list with no highlighted row, narrow (UX review 2026-12-30, persona-17)", () => {
  const text = (mistyped: boolean, width: number, total = 2): string =>
    nearRow({ kind: "slash", rows: [], index: -1, total, ...(mistyped ? { mistyped: true } : {}) }, width)
      .spans.map((one) => one.text)
      .join("");

  test("fewer words, never fewer keys: Tab and ↑↓ are named at every width down to 28", () => {
    // Until 2026-12-31 the row at 40 columns was `not a command · Tab completes the…`.
    expect(text(true, 100).trim()).toBe("not a command · Tab completes the first · ↑↓ choose · 2 near matches");
    expect(text(true, 60).trim()).toBe("not a command · Tab completes the first · ↑↓ choose");
    expect(text(true, 40).trim()).toBe("no command · Tab first · ↑↓ choose");
    for (let width = 28; width <= 100; width += 1) {
      const row = text(true, width);
      expect(row.length).toBeLessThanOrEqual(width);
      expect(row).toContain("Tab");
      expect(row).toContain("↑↓ choose");
      expect(row).not.toContain("…");
    }
  });

  test("the same for a typed command with no row: Enter and ↑↓ are named", () => {
    expect(text(false, 100).trim()).toBe("Enter runs what is typed · ↑↓ choose a row");
    for (let width = 28; width <= 100; width += 1) {
      const row = text(false, width);
      expect(row).toContain("Enter");
      expect(row).toContain("↑↓");
      expect(row).not.toContain("…");
    }
  });
});
