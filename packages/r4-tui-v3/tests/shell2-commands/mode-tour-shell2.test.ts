/**
 * UX review 2026-12-30, the next shell: bare `/mode` printed nothing and
 * the tour did not say that it comes back after the command it offered
 * (persona-15); `/mode <name>` and Shift+Tab said different things, or
 * nothing (rubric-23). Every case fails on the code of 2026-12-29.
 */

import { describe, expect, test } from "bun:test";
import { migrateOverrides } from "../../src/shell2/keymap";
import { type Classic, type CommandHost, OutputCollector, type Shown, classicSinks, createCommandLayer, resolveRoute } from "../../src/shell2/commands";
import { LOCAL_TITLES, localLines } from "../../src/shell2/commands/local";
import { navigationRows } from "../../src/shell2/commands/routes";
import { spokenNotice } from "../../src/shell2/commands/sinks";
import { createTourFollow } from "../../src/shell2/commands/tour-follow";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("persona-15: bare /mode shows a result", () => {
  test("it is answered here; `/mode <name>` stays the frozen command's", () => {
    expect(resolveRoute("/mode")).toEqual({ kind: "local", command: "mode" });
    expect(resolveRoute("/mode ")).toEqual({ kind: "local", command: "mode" });
    expect(resolveRoute("/mode plan")).toBeNull();
    expect(resolveRoute("/mode write-plan on")).toBeNull();
  });

  test("its lines name the mode now, the three modes and how to change", async () => {
    const host = { request: async () => ({}), background: () => [], now: () => 0, mode: () => "plan" };
    const lines = await localLines("mode", host);
    expect(lines[0]).toBe("mode: plan");
    expect(lines.filter((line) => line.startsWith("›"))).toEqual(["› plan       read-only tools · a plan to accept or revise"]);
    expect(lines.at(-1)).toBe("shift+tab changes mode, or /mode <name>");
    // Offline neither the key nor `/mode <name>` works: neither is named.
    const offline = await localLines("mode", { ...host, offline: () => true });
    expect(offline.at(-1)).toBe("the mode cannot change while offline");
    expect(LOCAL_TITLES.mode).toBe("/mode");
    expect(navigationRows().some((row) => row.keys === "/mode")).toBe(true);
  });
});

function sinkHost() {
  const shown: Shown[] = [];
  const log: string[] = [];
  return {
    shown,
    log,
    sinks: {
      output: new OutputCollector((one) => shown.push(one)),
      route: () => undefined,
      toast: (text: string) => void log.push(`toast:${text}`),
      submit: () => undefined,
      setDraft: (text: string) => void log.push(`draft:${text}`),
    },
  };
}

describe("rubric-23: `/mode <name>` says the console's one line", () => {
  test("the server's mode line is said as the toast Shift+Tab gives; nothing is printed", () => {
    const h = sinkHost();
    const sinks = classicSinks(h.sinks);
    (sinks.sendSystemNotice as (text: string) => void)("mode → plan (read-only tools only; the first reply is a plan)");
    expect(h.log).toEqual(["toast:mode → plan · read-only tools · the first reply is a plan to accept or revise"]);
    expect(h.shown).toEqual([]);
  });

  test("any other notice is command output, as before", () => {
    const h = sinkHost();
    const sinks = classicSinks(h.sinks);
    (sinks.sendSystemNotice as (text: string) => void)("write_requires_plan → on");
    expect(h.log).toEqual([]);
    expect(h.shown).toEqual([{ kind: "toast", text: "write_requires_plan → on" }]);
    expect(spokenNotice("tour: command \"/mode\" is in the composer — press Enter to run it")).toBeUndefined();
  });
});

describe("persona-15: the tour says where it comes back", () => {
  const OFFER = 'tour: command "/mode" is in the composer — press Enter to run it';

  test("the hand-over names the step `/tour` comes back at, and the command's run says it again", () => {
    const tour = createTourFollow();
    const place = { index: 1, total: 43 };
    tour.bind(() => place);
    const h = sinkHost();
    const sinks = classicSinks(h.sinks, { tour });
    (sinks.setPendingChatDraft as (text: string) => void)("/mode");
    (sinks.sendSystemNotice as (text: string) => void)(OFFER);
    expect(h.log).toEqual(["draft:/mode", 'toast:tour: "/mode" is in the composer · enter runs it · /tour comes back at step 3 of 43']);
    expect(h.shown).toEqual([]);
    // The tour moved on when it closed.
    place.index = 2;
    expect(tour.ran("/mode")).toBe("/tour continues the tour (step 3 of 43)");
    expect(tour.ran("/mode")).toBeUndefined();
  });

  // Review of slice 3: the offer stayed pending, so a `/mode` typed much
  // later was still answered with the tour's remark.
  test("another line run first ends the reminder: the offered command typed later says nothing", () => {
    const tour = createTourFollow();
    tour.bind(() => ({ index: 2, total: 43 }));
    tour.drafted("/mode");
    tour.offered(OFFER);
    expect(tour.ran("/status")).toBeUndefined();
    expect(tour.ran("/mode")).toBeUndefined();
  });

  test("the last step comes back at itself; `/tour` typed first ends the reminder", () => {
    const tour = createTourFollow();
    tour.bind(() => ({ index: 42, total: 43 }));
    tour.drafted("/status ");
    expect(tour.offered(OFFER.replace("/mode", "/status"))).toContain("/tour comes back at step 43 of 43");
    expect(tour.ran("/tour")).toBeUndefined();
    expect(tour.ran("/status")).toBeUndefined();
  });

  test("without a place the words stay true", () => {
    const tour = createTourFollow();
    tour.drafted("/mode");
    expect(tour.offered(OFFER)).toBe('tour: "/mode" is in the composer · enter runs it · /tour comes back');
    expect(tour.ran("/mode")).toBe("/tour continues the tour");
  });

  test("the command layer says it after the offered command ran, after the command's own page", async () => {
    const toasts: string[] = [];
    const tour = createTourFollow();
    tour.bind(() => ({ index: 2, total: 43 }));
    tour.drafted("/mode");
    tour.offered(OFFER);
    const classic = { backend: { loadCatalog: async () => [], filter: () => [], exact: () => undefined, needsArgs: () => false, manifestKnows: () => false, dispatch: async () => ({ kind: "handled" as const }) }, closeOverlays: () => undefined, openPalette: () => undefined, release: () => undefined } as unknown as Classic;
    const host: CommandHost = {
      bridge: () => null,
      toast: (text) => void toasts.push(text),
      quit: () => undefined,
      openTasks: () => undefined,
      openSessions: () => undefined,
      submit: () => false,
      setDraft: () => undefined,
      viewKey: () => undefined,
      focus: () => "composer",
      project: () => "demo",
      onChange: () => undefined,
      loadClassic: async () => classic,
      loadOverlays: async () => [],
      overrides: migrateOverrides({}),
      mode: () => "chat",
      tour,
    };
    const layer = createCommandLayer(host);
    await layer.port.dispatch("/mode");
    await settle();
    expect(layer.pageOpen()).toBe(true);
    expect(toasts).toEqual(["/tour continues the tour (step 3 of 43)"]);
  });
});
