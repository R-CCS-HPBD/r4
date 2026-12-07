/**
 * Lane UX-S6c: shell2's slash port. A navigation verb is a route and never
 * reaches the frozen dispatcher or the message path, so it creates no
 * transcript row (acceptance of the lane); every other command goes to the
 * dispatcher as typed and its output is gathered.
 */
import { describe, expect, test } from "bun:test";

import { OutputCollector, type Route, type Shown, VERB_ROUTES, createCommandPort } from "../../src/shell2/commands";
import type { SlashBackend, SlashEntryLike } from "../../src/shell2/composer/slash-adapter";
import type { SlashOutcome } from "../../src/shell2/composer/types";

const CATALOG: SlashEntryLike[] = [
  { name: "teamup", help: "team-ups", takesArgs: true },
  { name: "tasks", help: "Open detail pane → tasks", takesArgs: false },
];

interface Fake {
  backend: SlashBackend;
  dispatched: string[];
  loads: () => number;
  reply: (line: string) => SlashOutcome;
  print: (text: string) => void;
}

function fakeBackend(reply: (line: string, print: (text: string) => void) => SlashOutcome, print: (text: string) => void): Fake {
  const dispatched: string[] = [];
  let loads = 0;
  const backend: SlashBackend = {
    loadCatalog: async () => {
      loads += 1;
      return CATALOG;
    },
    filter: (catalog, query) => catalog.filter((entry) => entry.name.startsWith(query.replace(/^\//u, ""))),
    exact: (catalog, name) => catalog.find((entry) => entry.name === name),
    needsArgs: () => false,
    manifestKnows: () => false,
    dispatch: async (line) => {
      dispatched.push(line);
      return reply(line, print);
    },
  };
  return { backend, dispatched, loads: () => loads, reply: (line) => reply(line, print), print };
}

function setup(reply: (line: string, print: (text: string) => void) => SlashOutcome = () => ({ kind: "handled" }), refusePages = true) {
  const shown: Shown[] = [];
  const routes: Route[] = [];
  const prose: string[] = [];
  const output = new OutputCollector((one) => shown.push(one));
  const fake = fakeBackend(reply, (text) => output.add(text));
  const port = createCommandPort({
    host: {
      route: (route) => {
        routes.push(route);
        return !(refusePages && route.kind === "page");
      },
      prose: (line) => {
        prose.push(line);
        return true;
      },
    },
    output,
    load: async () => fake.backend,
  });
  return { port, shown, routes, prose, fake };
}

describe("navigation verbs", () => {
  test("no navigation verb reaches the dispatcher or the message path", async () => {
    const s = setup(undefined, false);
    for (const verb of Object.keys(VERB_ROUTES)) {
      expect(await s.port.dispatch(`/${verb}`)).toEqual({ kind: "handled" });
    }
    expect(s.fake.dispatched).toEqual([]);
    expect(s.prose).toEqual([]);
    expect(s.routes).toHaveLength(Object.keys(VERB_ROUTES).length);
    expect(s.fake.loads()).toBe(0);
  });

  test("/tasks opens Tasks", async () => {
    const s = setup();
    await s.port.dispatch("/tasks");
    expect(s.routes).toEqual([{ kind: "tasks" }]);
  });

  test("a page that is not mounted lets the typed line through to the dispatcher", async () => {
    const s = setup();
    await s.port.dispatch("/settings");
    expect(s.routes).toEqual([{ kind: "page", page: "settings" }]);
    expect(s.fake.dispatched).toEqual(["/settings"]);
  });

  test("route verbs are exact before the catalog loads", () => {
    const s = setup();
    expect(s.port.isExact("Tasks")).toBe(true);
    expect(s.port.isExact("teamup")).toBe(false);
  });
});

describe("commands", () => {
  test("a command goes to the dispatcher as typed; one short line is a toast", async () => {
    const s = setup((_line, print) => {
      print("no team-ups");
      return { kind: "handled" };
    });
    await s.port.dispatch("/teamup list");
    expect(s.fake.dispatched).toEqual(["/teamup list"]);
    expect(s.shown).toEqual([{ kind: "toast", text: "no team-ups" }]);
    expect(s.prose).toEqual([]);
  });

  test("several lines are the output page, titled by the command", async () => {
    const s = setup((_line, print) => {
      print("paper-review  running");
      print("lit-scan      done");
      return { kind: "handled" };
    });
    await s.port.dispatch("/teamup list");
    expect(s.shown).toEqual([{ kind: "page", title: "/teamup list", lines: ["paper-review  running", "lit-scan      done"] }]);
  });

  test("an error the dispatcher printed is not toasted twice", async () => {
    const s = setup((line, print) => {
      print(`Unknown slash command: ${line}`);
      return { kind: "error", message: `Unknown slash command: ${line}` };
    });
    expect(await s.port.dispatch("/nope")).toEqual({ kind: "handled" });
    expect(s.shown).toEqual([{ kind: "toast", text: "Unknown slash command: /nope" }]);
  });

  test("an error it did not print goes back to the composer; an insert too", async () => {
    const error = setup(() => ({ kind: "error", message: "bad args" }));
    expect(await error.port.dispatch("/teamup run")).toEqual({ kind: "error", message: "bad args" });
    const insert = setup(() => ({ kind: "insert", text: "/teamup run " }));
    expect(await insert.port.dispatch("/teamup run")).toEqual({ kind: "insert", text: "/teamup run " });
  });

  test("a dispatcher that throws is named in the output, never a crash", async () => {
    const s = setup(() => {
      throw new Error("bridge exited");
    });
    expect(await s.port.dispatch("/teamup list")).toEqual({ kind: "handled" });
    expect(s.shown).toEqual([{ kind: "toast", text: "✗ /teamup list: bridge exited" }]);
  });

  test("a path is prose: the message path, not the dispatcher", async () => {
    const s = setup();
    expect(await s.port.dispatch("/home/me/data.csv has what columns?")).toEqual({ kind: "handled" });
    expect(s.prose).toEqual(["/home/me/data.csv has what columns?"]);
    expect(s.fake.dispatched).toEqual([]);
  });
});

describe("shell2 parity (lane L2, 2026-12-04)", () => {
  test("CN2: a /login token is in no output title and no error line", async () => {
    const page = setup((_line, print) => {
      print("signing in");
      print("done");
      return { kind: "handled" };
    });
    await page.port.dispatch("/login a.SECRET.c");
    expect(page.fake.dispatched).toEqual(["/login a.SECRET.c"]);
    expect(JSON.stringify(page.shown)).not.toContain("SECRET");
    expect((page.shown[0] as { title: string }).title.startsWith("/login ")).toBe(true);
    const failing = setup(() => {
      throw new Error("refused a.SECRET.c");
    });
    await failing.port.dispatch("/login a.SECRET.c");
    expect(JSON.stringify(failing.shown)).not.toContain("SECRET");
  });

  test("S4: an alias goes to the frozen dispatcher under its command's name", async () => {
    const s = setup();
    await s.port.dispatch("/model fixture-model");
    await s.port.dispatch("/kb status");
    await s.port.dispatch("/teamup list");
    expect(s.fake.dispatched).toEqual(["/models fixture-model", "/knowledge status", "/teamup list"]);
  });

  test("S4: a bare alias routes as its verb", async () => {
    const s = setup(undefined, false);
    await s.port.dispatch("/model");
    await s.port.dispatch("/models");
    expect(s.routes).toEqual([
      { kind: "page", page: "models" },
      { kind: "page", page: "models" },
    ]);
    expect(s.fake.dispatched).toEqual([]);
  });

  test("S7: /? is help, never prose", async () => {
    const s = setup();
    expect(await s.port.dispatch("/?")).toEqual({ kind: "handled" });
    await s.port.dispatch("/? theme");
    expect(s.routes).toEqual([{ kind: "help" }, { kind: "help", topic: "theme" }]);
    expect(s.prose).toEqual([]);
  });

  test("C5, S13: a route the host cannot run (no undo/rewind/resume member) lets the typed line through", async () => {
    const shown: Shown[] = [];
    const output = new OutputCollector((one) => shown.push(one));
    const fake = fakeBackend(() => ({ kind: "handled" }), () => undefined);
    const port = createCommandPort({
      host: { route: (route) => !["undo", "rewind", "resume"].includes(route.kind), prose: () => true },
      output,
      load: async () => fake.backend,
    });
    await port.dispatch("/undo");
    await port.dispatch("/rewind");
    await port.dispatch("/resume abc");
    expect(fake.dispatched).toEqual(["/undo", "/rewind", "/sessions resume abc"]);
  });

  test("S9: the port's hint is the frozen adapter's", async () => {
    const s = setup();
    expect(s.port.hint?.("/teamup ", 0)).toBeNull();
  });
});

describe("loading", () => {
  test("the catalog loads on the first `/`, not on mount; prime answers once it has", async () => {
    const s = setup();
    let primed = false;
    void s.port.prime?.().then(() => (primed = true));
    await Promise.resolve();
    expect(s.fake.loads()).toBe(0);
    expect(s.port.suggest("/")).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s.fake.loads()).toBe(1);
    expect(primed).toBe(true);
    expect(s.port.suggest("/te").map((one) => one.name)).toEqual(["teamup"]);
  });
});
