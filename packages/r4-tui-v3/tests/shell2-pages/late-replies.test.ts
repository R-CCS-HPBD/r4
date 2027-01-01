/**
 * Pages and the replies that come late (2026-12-25): a run that started
 * does not take the next page or session away, an older definition or
 * detail never replaces the newer one, a beat does not stack reads, and a
 * revert runs in the folder that was listed.
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { PagesController } from "../../src/shell2/pages/controller";
import { Reads } from "../../src/shell2/pages/reads";
import type { PagesHost } from "../../src/shell2/pages/types";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { knownRoot, sessionRoot } from "../../src/shell2/viewers/workspace-root";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};

async function rig(extra: Partial<PagesHost> = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => 1_000 });
  const toasts: string[] = [];
  const host = {
    request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => runtime.request(method, params, timeoutMs),
    view: () => runtime.view(),
    bridge: () => runtime.status,
    exceptions: () => [],
    ...extra,
  } as PagesHost;
  const pages = new PagesController({ host, now: () => 1_000, onChange: () => undefined, toast: (text) => void toasts.push(text) });
  await runtime.start();
  await tick();
  const last = (method: string) => bridge.requests.findLast((made) => made.method === method)!;
  const answer = async (method: string, value: unknown): Promise<void> => {
    last(method).resolve(value);
    await tick();
  };
  const base = { header: [], thread: Array.from({ length: 24 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [{ region: "composer", spans: [] }], footer: [{ region: "footer", spans: [] }] };
  const frame = (): string => {
    const screen = pages.page(base as never, 120, "");
    return [...screen.header, ...screen.thread].map((row) => rowText(row)).join("\n");
  };
  return { bridge, runtime, pages, toasts, last, answer, frame };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const described = (name: string): unknown => ({ workflow_name: name, version: "1", description: "", parameter_schema: { type: "object", properties: { input: { type: "string" } } } });

/** `/run one`, filled and sent; its `workflow.run` is still out. */
async function sendRun(r: Rig): Promise<void> {
  r.pages.command("/run one");
  await r.answer("workflow_describe", described("one"));
  // 2026-12-30 (rubric-05): Enter reviews, the second Enter starts.
  for (const key of ["a", "enter", "enter"]) r.pages.key(key);
  await tick();
  expect(r.last("workflow.run")).toBeDefined();
}

describe("a run that starts late", () => {
  test("still on the way: its graph opens, as before", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => void opened.push(id) });
    await sendRun(r);
    await r.answer("workflow.run", { execution_id: "ex-1", status: "queued" });
    expect(opened).toEqual(["ex-1"]);
  });

  test("the user went on to another form: it stays, and a toast says the run started", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => void opened.push(id) });
    await sendRun(r);
    r.pages.command("/run two");
    await r.answer("workflow_describe", described("two"));
    await r.answer("workflow.run", { execution_id: "ex-1", status: "queued" });
    expect(opened).toEqual([]);
    expect(r.pages.isOpen()).toBe(true);
    expect(r.toasts.at(-1)).toContain("ex-1");
  });

  test("another session is on screen: nothing opens over it", async () => {
    const opened: string[] = [];
    const r = await rig({ openRun: (id) => void opened.push(id) });
    await sendRun(r);
    void r.runtime.request("load_session", { session_id: "fx-other" });
    await tick();
    await r.answer("load_session", initResult({ id: "fx-other" }));
    expect(r.runtime.sessionId).toBe("fx-other");
    await r.answer("workflow.run", { execution_id: "ex-1", status: "queued" });
    expect(opened).toEqual([]);
  });
});

describe("a page's older read", () => {
  const pkg = (name: string, version: string): unknown => ({ package: { name, version }, workflow_name: name, name, version, versions: [version], description: `TEXT OF ${name}@${version}`, steps: [] });

  test("a definition that answers after the next one was opened is dropped", async () => {
    const r = await rig();
    r.pages.openRoute("library", "fit@1.1.0");
    const first = r.last("workflow.package");
    r.pages.openRoute("library", "other@9.0.0");
    await r.answer("workflow.package", pkg("other", "9.0.0"));
    first.resolve(pkg("fit", "1.1.0"));
    await tick();
    expect(r.frame()).toContain("TEXT OF other@9.0.0");
    expect(r.frame()).not.toContain("TEXT OF fit@1.1.0");
  });

  test("a detail's late failure is not said on the next row's detail", async () => {
    const r = await rig();
    const open = (crumb: string, load: () => Promise<undefined>): void =>
      (r.pages as unknown as { openDetail(detail: unknown): void }).openDetail({ crumb, lines: () => [[{ text: `${crumb} row` }]], load });
    let fail: (error: Error) => void = () => undefined;
    open("A", () => new Promise((_resolve, reject) => (fail = reject)));
    r.pages.key("escape");
    open("B", async () => undefined);
    await tick();
    fail(new Error("A is gone"));
    await tick();
    expect(r.pages.errorOf("detail")).toBe("");
  });
});

describe("the reads of a beat", () => {
  test("/status asks each source once until it answers", async () => {
    const r = await rig();
    r.pages.command("/status");
    await tick();
    await r.answer("get_status", {});
    for (let beat = 0; beat < 5; beat += 1) {
      r.pages.tick();
      await tick();
      await r.answer("get_status", {});
    }
    for (const method of ["list_stoppable_endpoints", "get_resources"]) {
      expect(r.bridge.requests.filter((made) => made.method === method)).toHaveLength(1);
    }
  });

  test("an older answer that comes last is dropped; a failure is not an answer", async () => {
    const reads = new Reads();
    const got: unknown[] = [];
    const settleOf: Array<{ resolve(value: unknown): void; reject(error: Error): void }> = [];
    const ask = (): Promise<unknown> => new Promise((resolve, reject) => void settleOf.push({ resolve, reject }));
    const run = (again: boolean): void => reads.run("k", ask, (reply) => void got.push(reply), undefined, again);
    run(false);
    run(false);
    expect(settleOf).toHaveLength(1);
    run(true);
    settleOf[1]!.resolve("new");
    await tick();
    settleOf[0]!.resolve("old");
    await tick();
    expect(got).toEqual(["new"]);
    run(false);
    run(true);
    settleOf[3]!.reject(new Error("fx"));
    await tick();
    settleOf[2]!.resolve("kept");
    await tick();
    expect(got).toEqual(["new", "kept"]);
  });
});

describe("the folder of the Changes page", () => {
  function changesHost() {
    const reverted: string[] = [];
    const lookup = { fails: false };
    const root = () =>
      sessionRoot({
        request: async () => (lookup.fails ? Promise.reject(new Error("bridge request timed out")) : { current: "w", worktrees: [{ id: "w", path: "/fx/wt" }] }),
        launch: () => "/fx/main",
      });
    const host: Partial<PagesHost> = {
      gitChanges: async () => ({ root: knownRoot(await root()), changes: [{ path: "a.txt", status: "M" }] }),
      gitRevert: async (at, path) => (reverted.push(`${at}/${path}`), { ok: true }),
    };
    return { host, reverted, lookup };
  }

  async function openChanges(r: Rig): Promise<void> {
    r.pages.command("/changes");
    await tick();
    await r.answer("get_session_changes", { changes: [] });
  }

  test("a revert runs where the row was listed, though the folder cannot be read any more", async () => {
    const { host, reverted, lookup } = changesHost();
    const r = await rig(host);
    await openChanges(r);
    lookup.fails = true;
    r.pages.key(".");
    r.pages.key("enter");
    await tick();
    expect(reverted).toEqual(["/fx/wt/a.txt"]);
  });

  test("a folder that cannot be read lists no row of another checkout, and says why", async () => {
    const { host, lookup } = changesHost();
    lookup.fails = true;
    const r = await rig(host);
    await openChanges(r);
    expect(r.frame()).not.toContain("a.txt");
    expect(r.frame()).toContain("the session's folder is not known");
  });
});
