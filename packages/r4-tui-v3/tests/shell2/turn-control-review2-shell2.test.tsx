/**
 * Second review of the slice "turn control and modes" (UX review
 * 2026-12-30; rubric-22, rubric-23, persona-05), on the running shell:
 *
 * - in autopilot the pages lost their keys to the mark `tools run without
 *   asking` (at 40 columns every key of help, Sessions, Tasks and an
 *   output page; at 60 Sessions lost `enter open`);
 * - a stopped remote turn left `stopping the turn` under an idle header,
 *   and the line that says why text is back in the composer never came;
 * - the note under a plan asked for in chat mode was given on any
 *   mention of a plan.
 * Every case fails on the code before this review's repair.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { rowText } from "../../../r4-console-core/src/render/index";
import { Shell2App } from "../../src/shell2/app";
import { FOOTER_EXCEPTIONS } from "../../src/shell2/help/keys";
import { KEY } from "../../src/shell2/keys-vocab";
import { type PaneChrome, paneFooterRow } from "../../src/shell2/pane";
import { AUTOPILOT_MARK, AUTOPILOT_MARK_SHORT, asksForPlan } from "../../src/shell2/state/mode-notice";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, type PendingRequest, initResult, settle } from "./helpers";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(session: Record<string, unknown> = {}, size = { width: 80, height: 24 }) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult(session);
  let runtime: SessionRuntime | undefined;
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} onRuntime={(made) => (runtime = made)} />, { ...size, exitOnCtrlC: false });
  const frame = async (): Promise<string> => {
    await pause(40);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  await frame();
  const footer = async (): Promise<string> => (await frame()).split("\n").findLast((row) => row.trim() !== "") ?? "";
  return { setup, bridge, runtime: runtime as SessionRuntime, frame, footer, done: () => setup.renderer.destroy() };
}

type App = Awaited<ReturnType<typeof mount>>;

const sends = (bridge: FakeBridge): PendingRequest[] => bridge.requests.filter((made) => made.method === "send_message");

async function say(app: App, text: string): Promise<void> {
  await app.setup.mockInput.typeText(text);
  app.setup.mockInput.pressEnter();
  await app.frame();
}

/** The pages a key opens, and what closes each. */
const PAGES: ReadonlyArray<{ name: string; open: (app: App) => void }> = [
  { name: "help", open: (app) => app.setup.mockInput.pressKey("F1") },
  { name: "Sessions", open: (app) => app.setup.mockInput.pressKey("k", { ctrl: true }) },
  { name: "Tasks", open: (app) => app.setup.mockInput.pressKey("t", { ctrl: true }) },
];

/** The footer once it `is` so (a lone Esc is only read as one after the
 * terminal's own wait, which a busy machine stretches); the last one seen
 * when it never is. */
async function footerWhen(app: App, is: (footer: string) => boolean): Promise<string> {
  let footer = await app.footer();
  for (let tries = 0; tries < 50 && !is(footer); tries += 1) footer = await app.footer();
  return footer;
}

const onPage = (footer: string): boolean => footer.includes("esc ");

/** The footer of each page, and of the output page of bare `/mode`. */
async function pageFooters(app: App): Promise<Record<string, string>> {
  const footers: Record<string, string> = {};
  for (const page of PAGES) {
    page.open(app);
    footers[page.name] = await footerWhen(app, onPage);
    app.setup.mockInput.pressEscape();
    // The page is closed before the next key: the composer's footer is back.
    await footerWhen(app, (footer) => !onPage(footer));
  }
  await say(app, "/mode");
  footers.output = await app.footer();
  return footers;
}

/** The keys a footer row shows: what stands after the last run of blanks. */
const keysOf = (footer: string): string => footer.trimEnd().split(/ {2,}/u).at(-1) ?? "";

describe("rubric-23: in autopilot a page keeps its keys", () => {
  for (const width of [40, 60]) {
    it(`help, Sessions, Tasks and an output page at ${width} columns still say esc close`, async () => {
      const auto = await mount({ interaction_mode: "autopilot" }, { width, height: 24 });
      const footers = await pageFooters(auto);
      auto.done();
      for (const [name, footer] of Object.entries(footers)) {
        expect(`${name}: ${footer}`).toContain("esc close");
        expect(`${name}: ${footer}`).toContain("autopilot");
        expect(`${name}: ${footer}`).not.toContain(AUTOPILOT_MARK);
      }
    });
  }

  it("at 60 columns Sessions keeps `enter open`, as it has in chat", async () => {
    const auto = await mount({ interaction_mode: "autopilot" }, { width: 60, height: 24 });
    const chat = await mount({}, { width: 60, height: 24 });
    const [inAuto, inChat] = [await pageFooters(auto), await pageFooters(chat)];
    auto.done();
    chat.done();
    expect(inChat.Sessions).toContain("enter open");
    expect(inAuto.Sessions).toContain("enter open");
    // The mark is beside the keys where all of them fit, and never costs one.
    for (const name of Object.keys(inChat)) expect(`${name}: ${keysOf(inAuto[name] ?? "").replace(`${AUTOPILOT_MARK_SHORT} · `, "")}`).toBe(`${name}: ${keysOf(inChat[name] ?? "")}`);
    // 2026-12-30 (persona-20): Sessions names its help key too, so at 60
    // columns the mark yields to it, as on every page; the mode chip stays.
    expect(inAuto.Sessions).toMatch(/^ autopilot +enter open · \. actions · esc close · f1 help$/u);
    expect(inChat.Sessions).toMatch(/enter open · \. actions · esc close · f1 help$/u);
  });

  const chrome = (over: Partial<PaneChrome> = {}): PaneChrome => ({ project: "p", model: "glm-5.3", mode: "autopilot", ctxPct: 9, attention: { running: 0, needsYou: 0 }, exceptions: [AUTOPILOT_MARK], toast: "", ...over });
  const list = { keys: [KEY.open, KEY.actions, KEY.close], help: KEY.helpF1 };
  const row = (width: number, over: Partial<PaneChrome> = {}): string => rowText(paneFooterRow(list, chrome(over), width)).trimEnd();

  it("the pane footer: the long mark on a wide row, the short one under 90 columns, none where a key would go", () => {
    expect(row(110)).toMatch(/^ glm-5\.3 · autopilot · ctx 9% +tools run without asking · enter open · \. actions · esc close · f1 help$/u);
    expect(row(80)).toMatch(/^ autopilot · ctx 9% +no asking · enter open · \. actions · esc close · f1 help$/u);
    // The same keys as the row has with the mark off, and the mode stays.
    for (const width of [40, 50, 56]) expect(row(width)).toBe(row(width, { exceptions: [] }));
    expect(row(40)).toMatch(/^ autopilot · ctx 9% +esc close · f1 help$/u);
  });

  it("another exception never yields, and a toast does not bring the long mark back", () => {
    expect(row(60, { exceptions: ["offline: no bridge", AUTOPILOT_MARK] })).toMatch(/^ autopilot · ctx 9% +offline: no bridge · esc close · f1 help$/u);
    const toasted = row(40, { toast: "copied the task id" });
    expect(toasted).toContain("copied the task id · autopilot");
    expect(toasted).not.toContain("asking");
  });

  it("the help legend names the mark in both its forms", () => {
    const keys = FOOTER_EXCEPTIONS.rows.map((one) => one.keys).join("\n");
    expect(keys).toContain(AUTOPILOT_MARK_SHORT);
    expect(keys).toContain(AUTOPILOT_MARK);
  });
});

describe("rubric-22: a remote turn that is stopped", () => {
  /** A remote turn is open and one message waits behind it. */
  async function remoteWithQueue(): Promise<App> {
    const app = await mount();
    await say(app, "a long remote question");
    sends(app.bridge)[0]?.resolve({ remote: true, queued: true, state: { session: { id: app.runtime.sessionId, venue: "umrs" }, messages: [] } });
    await settle();
    await say(app, "queued behind it");
    expect(app.runtime.queued()).toEqual(["queued behind it"]);
    return app;
  }

  async function expectReturned(app: App): Promise<void> {
    const frame = await app.frame();
    expect(app.runtime.busy()).toBe(false);
    expect(frame).not.toContain("stopping the turn");
    expect(frame).toContain("stopped · your queued message is back in the composer");
    expect(frame).toContain("› queued behind it");
    expect(sends(app.bridge).map((made) => made.params.text)).toEqual(["a long remote question"]);
  }

  it("Esc Esc: the footer says the message is back, never `stopping the turn`", async () => {
    const app = await remoteWithQueue();
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    await expectReturned(app);
    app.done();
  });

  it("Ctrl+C: the same, and a second Ctrl+C a moment later leaves the returned message where it is", async () => {
    const app = await remoteWithQueue();
    app.setup.mockInput.pressCtrlC();
    await expectReturned(app);
    app.setup.mockInput.pressCtrlC();
    const frame = await app.frame();
    expect(frame).toContain("› queued behind it");
    expect(frame).toContain("the turn is already stopped · your text stays in the composer");
    app.done();
  });
});

describe("persona-05: the plan note is for a request, not for a mention", () => {
  it("a request for a plan, in the forms people use", () => {
    for (const text of ["plan my analysis", "Please plan the next experiment", "fx plan my analysis", "can you plan out the week", "give me a plan for the fit", "write a short plan", "come up with a step-by-step plan"]) expect(`${text}: ${asksForPlan(text)}`).toBe(`${text}: true`);
  });

  it("a mention of a plan is not a request", () => {
    for (const text of ["what is the plan for the seminar", "explain the Marshall plan", "is my plan the right one", "summarise the paper on plan recognition", "the planet model"]) expect(`${text}: ${asksForPlan(text)}`).toBe(`${text}: false`);
  });
});
