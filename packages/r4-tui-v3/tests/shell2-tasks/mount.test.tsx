/**
 * Lane UX-S4 mounted in shell2 (headless): the task poll folds a team-up
 * into the session, Ctrl+T shows it as a page or a drawer, Enter enters a
 * child Thread and Esc comes back, and the wire still folds after the poll.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { Shell2App } from "../../src/shell2/app";
import type { ComposerEvents, ComposerProps } from "../../src/shell2/state/composer-seam";
import type { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult } from "../shell2/helpers";

type Rec = Record<string, unknown>;

const TEAM = { session_id: "t-1", name: "paper-review", status: "running", iteration: 1, max_iterations: 4, roles: ["pm", "se"] };
const AGENTS = {
  pm: { role: "pm", status: "running", current_task: "plan the review" },
  se: { role: "se", status: "idle", current_task: "watch the fit job" },
};

/** A bridge that answers the task poll; every other request waits. */
class PollBridge extends FakeBridge {
  loops: Rec[] = [];

  override request(method: string, params: Rec = {}): Promise<unknown> {
    const answers: Record<string, () => unknown> = {
      "teamup.list": () => ({ sessions: [TEAM], count: 1 }),
      "loops.list": () => ({ loops: this.loops }),
      "workflow.executions.list": () => ({ status: "ok", count: 0, executions: [], next_cursor: null }),
      "jobs.durable.list": () => ({ jobs: [], total: 0, next_cursor: null }),
      "team.runs": () => ({ runs: [], count: 0 }),
      "teamup.status": () => ({ ...TEAM, agents: AGENTS }),
      "loops.status": () => this.loops.find((loop) => loop.loop_id === params.loop_id),
    };
    const answer = answers[method];
    return answer ? Promise.resolve(answer()) : super.request(method, params);
  }
}

/** `count` running loops, `loop 000` first. */
function manyLoops(count: number): Rec[] {
  return Array.from({ length: count }, (_, n) => ({
    loop_id: `l${n}`,
    status: "running",
    current_iteration: 1,
    max_iterations: 9,
    research_goal: `loop ${String(n).padStart(3, "0")}`,
  }));
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (frame: string): string[] => frame.split("\n").map((row) => row.trimEnd());

async function mount(width: number, height: number, loops: Rec[] = []) {
  const bridge = new PollBridge();
  bridge.loops = loops;
  bridge.initResult = initResult();
  let runtime: SessionRuntime | undefined;
  const seen: ComposerProps[] = [];
  const drafts: string[] = [];
  const composer = (props: ComposerProps) => {
    seen.push(props);
    // The model the shell writes a draft into (`/` from the list, lane L4).
    props.onModel?.({ draft: () => drafts.at(-1) ?? "", setDraft: (text: string) => drafts.push(text), key: () => false } as never);
    return <text height={1}>{" ¶ composer"}</text>;
  };
  const setup = await testRender(
    () => <Shell2App bridge={bridge} onQuit={() => undefined} onRuntime={(made) => (runtime = made)} composer={composer as never} copy={() => undefined} />,
    { width, height, exitOnCtrlC: false },
  );
  const frame = async (): Promise<string[]> => {
    await pause(40);
    await setup.renderOnce();
    return rowsOf(setup.captureCharFrame());
  };
  await frame();
  const rt = runtime as SessionRuntime;
  expect(await rt.pollTasks()).toBeGreaterThan(0);
  const events = (): ComposerEvents => (seen[0] as ComposerProps).events;
  return { setup, bridge, runtime: rt, frame, events, drafts, props: () => seen[0] as ComposerProps, done: () => setup.renderer.destroy() };
}

describe("Tasks beside the composer: Tab, `/` and Esc (lane L4, plan P2/P3)", () => {
  it("Tab in the drawer gives the keys to the composer and the drawer stays; Tab on an empty composer gives them back", async () => {
    const app = await mount(120, 30);
    app.events().onGlobalKey?.("ctrl+t");
    let rows = await app.frame();
    expect(app.props().focused).toBe(false);
    expect(rows[29]).toContain("tab chat");
    app.setup.mockInput.pressTab();
    rows = await app.frame();
    expect(app.props().focused).toBe(true);
    expect(rows[1]).toMatch(/│ Tasks/u);
    expect(rows[29]).toContain("tab tasks");
    app.events().onFocusThread?.();
    rows = await app.frame();
    expect(app.props().focused).toBe(false);
    expect(rows[29]).toContain("tab chat");
    app.done();
  });

  it("`/` on an empty filter puts `/` in the composer, which gets the keys; the drawer stays", async () => {
    const app = await mount(120, 30);
    app.events().onGlobalKey?.("ctrl+t");
    await app.frame();
    app.setup.mockInput.pressKey("/");
    const rows = await app.frame();
    expect(app.drafts).toEqual(["/"]);
    expect(app.props().focused).toBe(true);
    expect(rows[1]).toMatch(/│ Tasks\s+type to filter$/u);
    app.done();
  });

  it("a typed filter keeps `/` as filter text; Esc on the composer closes a drawer without the keys", async () => {
    const app = await mount(120, 30);
    app.events().onGlobalKey?.("ctrl+t");
    await app.frame();
    app.setup.mockInput.pressKey("p");
    app.setup.mockInput.pressKey("/");
    let rows = await app.frame();
    expect(app.drafts).toEqual([]);
    expect(rows[1]).toContain("p/");
    app.setup.mockInput.pressTab();
    await app.frame();
    app.events().onEscape?.();
    rows = await app.frame();
    expect(rows[1] ?? "").not.toContain("│ Tasks");
    expect(app.props().focused).toBe(true);
    app.done();
  });

  it("at 80 columns Tab has no column to leave: `/` closes the page and types `/`", async () => {
    const app = await mount(80, 24);
    app.events().onGlobalKey?.("ctrl+t");
    await app.frame();
    app.setup.mockInput.pressKey("/");
    const rows = await app.frame();
    expect(app.drafts).toEqual(["/"]);
    expect(rows[0]).not.toContain("› Tasks");
    app.done();
  });
});

describe("Tasks mounted in shell2", () => {
  it("the poll folds the team-up; Ctrl+T at 80 columns is a page with the keys", async () => {
    const app = await mount(80, 24);
    // The poll left no request waiting; the Sessions lane (UX-S5) asks for
    // the session list once at boot (joined 2026-11-27).
    expect(app.bridge.requests.map((made) => made.method)).toEqual(["list_sessions"]);
    app.events().onGlobalKey?.("ctrl+t");
    const rows = await app.frame();
    // Lane ux (2026-12-04): the Tasks page is a pane, as every page.
    expect(rows[0]).toMatch(/^ example › Tasks +1 running$/u);
    expect(rows[1]).toBe(" RUNNING (1)");
    expect(rows[2]).toMatch(/paper-review/);
    expect(rows.join("\n")).toMatch(/⤷ pm/u);
    expect(rows[22]).toBe(" › type to filter");
    expect(app.props().focused).toBe(false);
    app.done();
  });

  it("a drawer of 40 at 120 columns; Enter enters the team-up, Esc comes back", async () => {
    const app = await mount(120, 30);
    app.events().onGlobalKey?.("ctrl+t");
    let rows = await app.frame();
    expect(rows[1]).toMatch(/│ Tasks\s+type to filter$/u);
    expect(rows[1]?.indexOf("│")).toBe(80);
    expect(rows[2]?.slice(80)).toBe("│ RUNNING (1)");
    // Lane L4 (plan P2): a drawer names Tab, which gives the keys to the composer.
    expect(rows[29]).toContain("enter open · tab chat · esc close");
    app.setup.mockInput.pressEnter();
    rows = await app.frame();
    expect(rows[0]).toContain("paper-review");
    expect(app.props().focused).toBe(true);
    expect(app.props().host.readOnly?.()).toBe("read-only child · esc back");
    app.events().onEscape?.();
    rows = await app.frame();
    expect(app.props().host.readOnly?.()).toBeNull();
    expect(rows[0]).not.toContain("paper-review");
    app.done();
  });

  it("the verb menu runs a bridge RPC and toasts when it answered", async () => {
    const app = await mount(80, 24);
    app.events().onGlobalKey?.("ctrl+t");
    await app.frame();
    app.setup.mockInput.pressKey(".");
    const menu = await app.frame();
    expect(menu.join("\n")).toContain(" . paper-review");
    app.setup.mockInput.pressKey("s");
    await app.frame();
    expect(app.bridge.last().method).toBe("teamup.cancel");
    expect(app.bridge.last().params).toEqual({ session_id: "t-1" });
    app.bridge.last().resolve({ ok: true });
    expect((await app.frame()).join("\n")).toContain("stopping the team-up");
    app.done();
  });

  it("200 nodes: the cursor walks to the last row and it is on screen; nothing is capped", async () => {
    const app = await mount(80, 24, manyLoops(200));
    app.events().onGlobalKey?.("ctrl+t");
    const first = await app.frame();
    expect(first.join("\n")).toContain("loop 000");
    expect(first.join("\n")).toContain("RUNNING (201)");
    expect(first[23]).toContain("enter open · . actions · esc close");
    // The team-up and its two roles come first: 202 rows below the cursor.
    for (let n = 0; n < 202; n += 1) app.setup.mockInput.pressArrow("down");
    const last = await app.frame();
    expect(last.join("\n")).toContain("loop 199");
    expect(last.join("\n")).not.toContain("loop 000");
    expect(last.find((row) => row.includes("loop 199"))).toMatch(/^ ▌/u);
    app.setup.mockInput.pressKey("pageup");
    expect((await app.frame()).join("\n")).not.toContain("loop 199");
    app.done();
  });

  it("the wire still folds after the poll injected its Tasks", async () => {
    const app = await mount(80, 24);
    app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t9" } } });
    app.bridge.deliver({ event: { type: "response_chunk", message: "after the poll", data: {} } });
    expect((await app.frame()).join("\n")).toContain("after the poll");
    app.done();
  });
});
