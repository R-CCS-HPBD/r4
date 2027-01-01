/**
 * UX-S2: the composer's slash port over the frozen `commands/slash.ts`.
 * The adapter is tested on a stand-in backend, then on the real frozen
 * catalog (offline: local rows only, no bridge).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import {
  type SlashBackend,
  type SlashEntryLike,
  createComposerHarness,
  createSlashAdapter,
} from "../../src/shell2/composer";

const ROWS: SlashEntryLike[] = [
  { name: "status", help: "health", takesArgs: false },
  { name: "login", help: "sign in <token>", takesArgs: true },
  { name: "secret", help: "hidden row", takesArgs: false, hidden: true },
];

function fakeBackend(log: string[]): SlashBackend {
  return {
    loadCatalog: async () => ROWS,
    filter: (catalog, query) => catalog.filter((row) => row.name.startsWith(query.replace(/^\//, ""))),
    exact: (catalog, name) => catalog.find((row) => row.name === name),
    needsArgs: (entry) => entry.takesArgs,
    manifestKnows: (name) => name === "undo",
    dispatch: async (line) => {
      log.push(line);
      return { kind: "handled" };
    },
  };
}

describe("createSlashAdapter", () => {
  test("before the catalog is loaded there are no rows and nothing is exact", () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    expect(adapter.suggest("/st")).toEqual([]);
    expect(adapter.isExact("status")).toBe(false);
  });

  test("after prime: rows from the catalog filter, hidden rows left out, needsArgs from the backend", async () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    await adapter.prime?.();
    const bare = adapter.suggest("/");
    // 2026-12-30: a first action says what it is for; the navigation verbs
    // the catalog has no row for (`/run`, `/library`, …) are listed too.
    expect(bare.find((row) => row.name === "status")).toEqual({ name: "status", help: "sign-in, project, model and what is connected", needsArgs: false });
    // 2026-12-30 (rubric-11): bare `/login` runs: it prints how to sign in.
    expect(bare.find((row) => row.name === "login")).toEqual({ name: "login", help: "sign in <token>", needsArgs: false });
    expect(bare.some((row) => row.name === "secret")).toBe(false);
    expect(bare.map((row) => row.name)).toEqual(["run", "compute", "library", "status", "login", "new", "quit", "undo"]);
    expect(adapter.suggest("/st").map((row) => row.name)).toEqual(["status"]);
  });

  test("S18: routed verbs read where they go; a command keeps its help; aliases are carried", async () => {
    const rows: SlashEntryLike[] = [
      { name: "tasks", help: "Open detail pane → tasks", takesArgs: false },
      { name: "models", help: "interactive picker", takesArgs: true, aliases: ["model"] },
      { name: "teamup", help: "team-ups", takesArgs: true },
    ];
    const adapter = createSlashAdapter(async () => ({ ...fakeBackend([]), loadCatalog: async () => rows }));
    await adapter.prime?.();
    const shown = adapter.suggest("/");
    const row = (name: string) => shown.find((one) => one.name === name);
    // 2026-12-30: `/tasks` is a first action, said in a researcher's words.
    expect(row("tasks")?.help).toBe("what is running and what has run (^T)");
    // A bare verb that routes needs no arguments: Enter opens its page.
    expect(row("models")).toEqual({ name: "models", help: "→ the model list (/models)", needsArgs: false, aliases: ["model"] });
    expect(row("teamup")?.help).toBe("team-ups");
  });

  test("S9: the hint is the backend's argHint over the loaded catalog; none without one", async () => {
    const seen: Array<[number, string, number]> = [];
    const adapter = createSlashAdapter(async () => ({
      ...fakeBackend([]),
      argHint: (catalog, line, count) => {
        seen.push([catalog.length, line, count]);
        return line.startsWith("/login") ? "/login <JWT-or-onboarding-token> — Authenticate with JWT / onboarding token: /login <token>" : "/btw <question> — a side question";
      },
    }));
    expect(adapter.hint?.("/btw ", 0)).toBeNull();
    await adapter.prime?.();
    expect(adapter.hint?.("/btw ", 0)).toBe("/btw <question> — a side question");
    // The three catalog rows and the six navigation verbs it has no row for.
    expect(seen).toEqual([[9, "/btw ", 0]]);
    // 2026-12-30 (rubric-11): the frozen hint of `/login` is 86 columns and
    // was cut at 80; shell2 words it, shown when the frozen code shows one.
    const login = adapter.hint?.("/login ", 0) ?? "";
    expect(login).toBe("/login <token> — your login token; bare /login lists the ways to sign in");
    expect(login.length + 5).toBeLessThanOrEqual(80);
    const bare = createSlashAdapter(async () => fakeBackend([]));
    await bare.prime?.();
    expect(bare.hint?.("/login ", 0)).toBeNull();
  });

  test("exact: a catalog row, any case, or a manifest command without a row", async () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    await adapter.prime?.();
    expect(adapter.isExact("STATUS")).toBe(true);
    expect(adapter.isExact("undo")).toBe(true);
    expect(adapter.isExact("stat")).toBe(false);
  });

  test("dispatch passes the line through as typed, loading the backend once", async () => {
    const log: string[] = [];
    let loads = 0;
    const adapter = createSlashAdapter(async () => {
      loads += 1;
      return fakeBackend(log);
    });
    expect(await adapter.dispatch("/teamup list")).toEqual({ kind: "handled" });
    await adapter.dispatch("/login  eyJ.tok");
    await adapter.prime?.();
    expect(log).toEqual(["/teamup list", "/login  eyJ.tok"]);
    expect(loads).toBe(1);
  });
});

describe("the order of the rows (UX review 2026-12-30: persona-17, rubric-09)", () => {
  const CATALOG: SlashEntryLike[] = [
    { name: "acquisition", help: "Knowledge write mode", takesArgs: false },
    { name: "admin", help: "operator rows", takesArgs: true },
    { name: "bg", help: "background work", takesArgs: false },
    { name: "help", help: "Help overlay", takesArgs: false, aliases: ["h"] },
    { name: "statusline", help: "status bar command", takesArgs: false },
    { name: "sweep", help: "HPC sweep templates", takesArgs: false },
    { name: "tasks", help: "Open detail pane → tasks", takesArgs: false },
    { name: "tour", help: "Guided walkthrough", takesArgs: false },
    { name: "workflows", help: "Open detail pane → work", takesArgs: false },
  ];
  /** Fuzzy like the frozen filter: every letter of the query, in order; the
   * catalog's own order, so the adapter's order is what is tested. */
  const fuzzy = (catalog: SlashEntryLike[], query: string): SlashEntryLike[] => {
    const typed = query.replace(/^\//u, "").trim();
    const pattern = new RegExp(typed.split("").join(".*"), "u");
    return typed === "" ? catalog : catalog.filter((row) => pattern.test(`${row.name} ${row.help}`));
  };
  const primed = async () => {
    const adapter = createSlashAdapter(async () => ({ ...fakeBackend([]), loadCatalog: async () => CATALOG, filter: fuzzy, manifestKnows: () => false }));
    await adapter.prime?.();
    return adapter;
  };
  const names = (rows: Array<{ name: string }>): string[] => rows.map((row) => row.name);

  test("bare `/`: the first actions, then the rest by name, the operator rows last", async () => {
    const adapter = await primed();
    expect(names(adapter.suggest("/"))).toEqual([
      "run",
      "workflows",
      "tasks",
      "compute",
      "library",
      "status",
      "help",
      "tour",
      "bg",
      "new",
      "quit",
      "statusline",
      "sweep",
      "undo",
      "acquisition",
      "admin",
    ]);
    // In a researcher's words, not the classic pane text.
    expect(adapter.suggest("/")[0]?.help).toBe("start a workflow: pick one, fill in its form");
    expect(adapter.suggest("/")[1]?.help).not.toContain("detail pane");
  });

  test("`/statu` lists `/status` before `/statusline` (the old first row), and Enter runs `/status`", async () => {
    const adapter = await primed();
    expect(names(adapter.suggest("/statu")).slice(0, 2)).toEqual(["status", "statusline"]);
    const dispatched: string[] = [];
    const h = createComposerHarness({ ports: { slash: { ...adapter, dispatch: (line) => void dispatched.push(line) } } });
    h.type("/statu");
    expect(h.model.view().popup?.index).toBe(0);
    h.press("enter");
    expect(dispatched).toEqual(["/status"]);
  });

  test("a mistyped name lists the nearest command first, whatever the fuzzy order", async () => {
    const adapter = await primed();
    expect(adapter.suggest("/hlep")[0]?.name).toBe("help");
    expect(adapter.suggest("/workflws")[0]?.name).toBe("workflows");
    expect(adapter.nearest?.("hlep")).toBe("help");
    expect(adapter.nearest?.("workflws")).toBe("workflows");
    // A command is not "near" itself, and a far word is near nothing.
    expect(adapter.nearest?.("help")).toBeUndefined();
    expect(adapter.nearest?.("xyzzy")).toBeUndefined();
  });

  test("before the catalog is loaded nothing is near (nothing can be called unknown)", () => {
    const adapter = createSlashAdapter(async () => fakeBackend([]));
    expect(adapter.loaded()).toBe(false);
    expect(adapter.nearest?.("hlep")).toBeUndefined();
  });
});

describe("on the frozen slash.ts (offline catalog)", () => {
  const previous = process.env["R4_TUI_BACKEND"];
  beforeAll(() => {
    process.env["R4_TUI_BACKEND"] = "offline";
  });
  afterAll(() => {
    if (previous === undefined) delete process.env["R4_TUI_BACKEND"];
    else process.env["R4_TUI_BACKEND"] = previous;
  });

  test("the real catalog: exact names, sub rows, and rows that are NOT what was typed", async () => {
    const adapter = createSlashAdapter();
    await adapter.prime?.();
    expect(adapter.isExact("teamup")).toBe(true);
    expect(adapter.isExact("undo")).toBe(true);
    expect(adapter.isExact("not-a-command")).toBe(false);
    expect(adapter.suggest("/project st").map((row) => row.name)).toEqual(["project status"]);
    // The catalog lists only the parent for `/teamup list`: why the typed
    // line must win on Enter. `/undo` has a row of its own since 2026-12-30
    // (it listed `/bg` first).
    expect(adapter.suggest("/teamup list").map((row) => row.name)).toEqual(["teamup"]);
    expect(adapter.suggest("/undo")[0]?.name).toBe("undo");
    // The frozen argHintLineForInput, read-only: a hint for a command's arguments.
    expect(adapter.hint?.("/login ", 0) ?? "").toContain("/login");
  });

  test("the real catalog (2026-12-30): `/statu` → `/status`, `/hlep` → `/help`, `/auth` → `/login`, first actions first", async () => {
    const adapter = createSlashAdapter();
    await adapter.prime?.();
    expect(adapter.suggest("/statu")[0]?.name).toBe("status");
    expect(adapter.suggest("/hlep")[0]?.name).toBe("help");
    expect(adapter.suggest("/workflws")[0]?.name).toBe("workflows");
    // 2027-01-01: the classic Work pane's help names workflows; the row
    // shown here says `→ Tasks`, so the typo must not list it.
    expect(adapter.suggest("/workflws").map((row) => row.name)).not.toContain("work");
    expect(adapter.suggest("/wor").map((row) => row.name)).toContain("work");
    expect(adapter.nearest?.("auth")).toBe("login");
    expect(adapter.suggest("/").slice(0, 8).map((row) => row.name)).toEqual(["run", "workflows", "tasks", "compute", "library", "status", "help", "tour"]);
    const bare = adapter.suggest("/").map((row) => row.name);
    expect(bare.indexOf("acquisition")).toBeGreaterThan(bare.indexOf("theme"));
  });

  test("the real catalog (2026-12-31): a word with arguments means the name that starts with it, never a one-letter alias", async () => {
    const adapter = createSlashAdapter();
    await adapter.prime?.();
    // They said `/keys`, `/h` and `/h`.
    expect(adapter.nearest?.("sess")).toBe("sessions");
    expect(adapter.nearest?.("he")).toBe("help");
    expect(adapter.nearest?.("x")).toBeUndefined();
    expect(adapter.nearest?.("hlep")).toBe("help");
  });

  test("the real catalog (2026-12-31): `/q` quits, so `/quota` is not highlighted under it; `/session` is not `/sessions`", async () => {
    const real = createSlashAdapter();
    await real.prime?.();
    const dispatched: string[] = [];
    const slash = { suggest: real.suggest, isExact: real.isExact, dispatch: (line: string) => void dispatched.push(line) };
    for (const typed of ["/q", "/session", "/code", "/theme"]) {
      const h = createComposerHarness({ ports: { slash } });
      h.type(typed);
      const popup = h.model.view().popup;
      expect(popup?.rows[0]?.label).not.toBe(typed);
      expect(`${typed} ${popup?.index}`).toBe(`${typed} -1`);
      expect(h.lines().join("\n")).toContain("Enter runs what is typed");
      h.press("enter");
    }
    expect(dispatched).toEqual(["/q", "/session", "/code", "/theme"]);
    // The row that is the typed command keeps its highlight.
    const h = createComposerHarness({ ports: { slash } });
    h.type("/status");
    expect(h.model.view().popup?.index).toBe(0);
  });

  test("journey on the real catalog: typed `/teamup list` + Enter dispatches exactly `/teamup list`", async () => {
    const real = createSlashAdapter();
    await real.prime?.();
    const dispatched: string[] = [];
    // The catalog and the exact test are the frozen ones; only the dispatch
    // is recorded instead of run (running it belongs to the command lane).
    const h = createComposerHarness({
      ports: {
        slash: {
          suggest: real.suggest,
          isExact: real.isExact,
          dispatch: (line) => {
            dispatched.push(line);
          },
        },
      },
    });
    h.type("/teamup list");
    // The catalog's only row is the bare parent: after an exact command and
    // a space the list hides (shell2 parity S9); the typed line wins.
    expect(h.model.view().popup).toBeNull();
    h.press("enter");
    h.type("/undo");
    h.press("enter");
    expect(dispatched).toEqual(["/teamup list", "/undo"]);
    expect(h.sent).toEqual([]);
  });

  test("the real dispatcher answers an unknown command with an error the composer shows as a toast", async () => {
    const h = createComposerHarness({ ports: { slash: createSlashAdapter() } });
    h.type("/definitely-not-a-command-xyz");
    h.press("enter");
    for (let i = 0; i < 200 && h.toasts.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.toasts).toEqual(["Unknown slash command: /definitely-not-a-command-xyz"]);
  });
});

test("the frozen catalog's /btw runs bare; /project does not say so", async () => {
  const port = createSlashAdapter();
  await port.prime?.();
  const row = (name: string) => port.suggest(`/${name}`).find((one) => one.name === name);
  expect(row("btw")).toMatchObject({ needsArgs: true, bareRuns: true });
  expect(row("project")?.bareRuns).toBeUndefined();
});
