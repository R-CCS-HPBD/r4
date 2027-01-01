/**
 * One frame of shell2 by region (lane UX-S1). The rows are the core's
 * `renderLines` rows: at the PTY sizes the frame must be the text golden of
 * the core, row for row, for the fx-rich recording folded by the runtime.
 */

import { describe, expect, it } from "bun:test";
import { renderText, rowText } from "../../../r4-console-core/src/render/index";
import { attention, taskSections } from "../../../r4-console-core/src/tasks/index";
import { initialNav, withToast } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { type ScreenInput, composeScreen, maxScroll, screenRows, threadUi } from "../../src/shell2/state/screen";
import { retainedAttention } from "../shell2-sessions/helpers";
import { approval } from "../../../r4-console-core/tests/render/fixtures";
import { FakeBridge, T0, clock, initResult, playRecording, recording } from "./helpers";

const NOW = T0 + 60_000;

async function richRuntime(): Promise<SessionRuntime> {
  const bridge = new FakeBridge();
  const time = clock();
  const runtime = new SessionRuntime({ bridge, now: time.now });
  await runtime.start();
  await playRecording(recording("fx-rich"), bridge, runtime, (ms) => (time.state.at = ms));
  return runtime;
}

async function runningRichRuntime(): Promise<SessionRuntime> {
  const bridge = new FakeBridge();
  const time = clock();
  const runtime = new SessionRuntime({ bridge, now: time.now });
  await runtime.start();
  const entries = recording("fx-rich");
  // Stop before the final reply and child inspection: the rich turn is still running.
  await playRecording(entries.slice(0, -3), bridge, runtime, (ms) => (time.state.at = ms));
  return runtime;
}

async function idleRuntime(): Promise<SessionRuntime> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T0 });
  await runtime.start();
  return runtime;
}

function input(runtime: Pick<SessionRuntime, "view">, over: Partial<ScreenInput> = {}): ScreenInput {
  return {
    view: runtime.view(),
    width: 80,
    height: 24,
    now: NOW,
    spinnerFrame: 0,
    nav: initialNav(),
    queued: [],
    exceptions: [],
    ...over,
  };
}

const textOf = (rows: ReturnType<typeof screenRows>): string[] => rows.map(rowText);

describe("composeScreen", () => {
  for (const [width, height] of [[80, 24], [120, 40], [180, 50]] as const) {
    it(`is renderLines row for row at ${width}x${height}`, async () => {
      const runtime = await richRuntime();
      const frame = input(runtime, { width, height });
      const rows = screenRows(composeScreen(frame));
      expect(rows).toHaveLength(height);
      expect(`${textOf(rows).join("\n")}\n`).toBe(renderText(frame.view, width, threadUi(frame)));
    });
  }

  it("idle: three rows of fixed chrome, the Thread takes the rest", async () => {
    const screen = composeScreen(input(await idleRuntime()));
    expect(screen.header).toHaveLength(1);
    expect(screen.live).toHaveLength(0);
    expect(screen.dock).toHaveLength(0);
    expect(screen.composer).toHaveLength(1);
    expect(screen.footer).toHaveLength(1);
    expect(screen.thread).toHaveLength(21);
    expect(rowText(screen.header[0]!)).toMatch(/^ example · fixture session\s+idle$/);
    expect(rowText(screen.composer[0]!)).toBe(" › Message R4…");
  });

  it("uses the same root-aware attention as Tasks over both retained sessions", () => {
    const { state, current } = retainedAttention();
    const expected = attention(state);
    const tasks = taskSections(state, { now: NOW, focusSid: current.session.id });
    expect(expected).toEqual({ running: 1, needsYou: 1 });
    expect(tasks.counts).toMatchObject({ running: expected.running, needs: expected.needsYou });
    const screen = composeScreen(input({ view: () => current }, { state }));
    expect(rowText(screen.header[0]!)).toMatch(/1 running · 1 needs you$/);
  });

  it("a toast replaces the left half of the footer until it is over", async () => {
    const runtime = await idleRuntime();
    const nav = withToast(initialNav(), "detail on: every fold open", NOW);
    expect(rowText(composeScreen(input(runtime, { nav })).footer[0]!)).toMatch(/^ detail on: every fold open/);
    expect(rowText(composeScreen(input(runtime, { nav, now: NOW + 2_000 })).footer[0]!)).toMatch(/^ fixture-model · chat/);
  });

  it("an exception is on the footer's right; a healthy bridge shows none", async () => {
    const runtime = await idleRuntime();
    expect(rowText(composeScreen(input(runtime)).footer[0]!)).not.toContain("bridge");
    expect(rowText(composeScreen(input(runtime, { exceptions: ["✗ bridge down"] })).footer[0]!)).toContain("✗ bridge down");
  });

  it("the queue is drawn by the core as dim dock rows; the composer row is a place holder", async () => {
    const screen = composeScreen(input(await idleRuntime(), { queued: ["the histogram"] }));
    expect(rowText(screen.composer[0]!)).toBe(" › Message R4…");
    expect(textOf(screen.dock).join("\n")).toContain("the histogram");
    expect(screenRows(screen)).toHaveLength(24);
  });

  it("a composer taller than one row takes its extra rows from the Thread", async () => {
    const runtime = await richRuntime();
    const one = composeScreen(input(runtime));
    const four = composeScreen(input(runtime, { composerRows: 4 }));
    expect(four.thread).toHaveLength(one.thread.length - 3);
    expect(four.composer).toHaveLength(1);
    expect(screenRows(four)).toHaveLength(21);
    // The tail stays on screen: the rows lost are the oldest.
    expect(textOf(four.thread)).toEqual(textOf(one.thread).slice(3));
    expect(textOf(four.footer)).toEqual(textOf(one.footer));
    expect(composeScreen(input(runtime, { composerRows: 0 })).thread).toHaveLength(one.thread.length);
  });

  it("Ctrl+O detail opens the thought of the canonical turn", async () => {
    const runtime = await richRuntime();
    const folded = textOf(screenRows(composeScreen(input(runtime, { height: 200 })))).join("\n");
    const open = textOf(screenRows(composeScreen(input(runtime, { height: 200, nav: { ...initialNav(), detail: true } })))).join("\n");
    expect(folded).not.toContain("then one fit per station.");
    expect(open).toContain("then one fit per station.");
  });

  it("after a failed turn the footer names the key this shell has", async () => {
    const bridge = new FakeBridge();
    const time = clock();
    const runtime = new SessionRuntime({ bridge, now: time.now });
    await runtime.start();
    await playRecording(recording("fx-fail"), bridge, runtime, (ms) => (time.state.at = ms));
    // 2026-12-24 (chat audit C3): what works from the composer, in order;
    // before, `^O details` alone, and no way named to retry or edit.
    const footer = rowText(composeScreen(input(runtime, { width: 120 })).footer[0]!);
    expect(footer).toEndWith("enter retry · tab thread · ^O detail · ? help");
    // The core's own `. retry · edit · details` is not a composer key.
    expect(footer).not.toContain(". retry");
  });

  // ── next-shell parity 2026-12-24, lane chrome ──────────────────────────
  it("G07, G27, G18: the runtime's facts reach the footer and the live line", async () => {
    const runtime = await idleRuntime();
    const plain = composeScreen(input(runtime, { width: 120 }));
    expect(plain.live).toHaveLength(0);
    const chrome = { ctxTokens: 12_345, modeNote: "(policy)", shell: { command: "make test", startedAt: NOW - 12_000 } };
    const screen = composeScreen(input(runtime, { width: 120, chrome }));
    expect(rowText(screen.footer[0]!)).toContain(" · 12.3k ");
    expect(rowText(screen.footer[0]!)).toContain("chat (policy)");
    expect(screen.live.map(rowText)).toEqual([" ⠋ ! make test · 12s · ^C stop"]);
    expect(screenRows(screen)).toHaveLength(24);
  });

  it("a toast longer than the footer row is shown whole above it; the frame keeps its height", async () => {
    const runtime = await richRuntime();
    const long = "✗ teamup.start failed: the gateway refused the request because the project fx-proj has no compute allocation; ask the project owner, then /teamup start again";
    const frame = input(runtime, { nav: withToast(initialNav(), long, NOW) });
    const screen = composeScreen(frame);
    const footer = screen.footer.map(rowText);
    expect(footer.length).toBeGreaterThan(2);
    expect(footer.slice(0, -1).join(" ").replace(/\s+/gu, " ").trim()).toBe(long);
    expect(footer.join("\n")).not.toContain("…");
    // The last row is the ordinary footer: the mode and the keys are not lost.
    expect(footer.at(-1)).toStartWith(" fixture-model · chat · ctx ");
    expect(footer.at(-1)).toEndWith("? help");
    expect(screenRows(screen)).toHaveLength(24);
    for (const row of screenRows(screen)) expect(rowText(row).length).toBeLessThanOrEqual(80);
    // The Thread gave the rows: its tail is still the tail.
    const plain = composeScreen(input(runtime));
    expect(textOf(screen.thread).at(-1)).toBe(textOf(plain.thread).at(-1));
    // A toast that fits stays on the footer row, as before.
    const short = composeScreen(input(runtime, { nav: withToast(initialNav(), "detail off", NOW) }));
    expect(short.footer).toHaveLength(1);
    expect(rowText(short.footer[0]!)).toStartWith(" detail off · ");
  });

  it("a toast of a page of text is three rows and an ellipsis, never more; a screen too short keeps the cut", async () => {
    const runtime = await idleRuntime();
    const page = Array.from({ length: 60 }, (_, at) => `word${at}`).join(" ");
    const tall = composeScreen(input(runtime, { nav: withToast(initialNav(), page, NOW) }));
    expect(tall.footer).toHaveLength(4);
    expect(rowText(tall.footer[2]!)).toEndWith("…");
    expect(screenRows(tall)).toHaveLength(24);
    const short = composeScreen(input(runtime, { height: 8, nav: withToast(initialNav(), page, NOW) }));
    expect(short.footer).toHaveLength(1);
    expect(screenRows(short)).toHaveLength(8);
  });

  it("a frame short only because the command list is open still shows a long toast whole (2026-12-31, rubric-10)", async () => {
    // 40x16 with the six-row list and its key row: the frame is 9 rows and
    // `no command /hlep · did you mean /help?` was cut before the suggestion.
    const runtime = await idleRuntime();
    const said = "✗ no command /hlep · did you mean /help? tab completes it";
    const frame = input(runtime, { width: 40, height: 16, composerRows: 8, nav: withToast(initialNav(), said, NOW) });
    const screen = composeScreen(frame);
    const footer = screen.footer.map(rowText);
    expect(footer.slice(0, -1).join(" ").replace(/\s+/gu, " ").trim()).toBe(said);
    expect(footer.at(-1)).toContain("? help");
    for (const row of screenRows(screen)) expect(rowText(row).length).toBeLessThanOrEqual(40);
    // A screen that is short itself keeps the cut, as before.
    const short = composeScreen(input(runtime, { width: 40, height: 9, nav: withToast(initialNav(), said, NOW) }));
    expect(short.footer).toHaveLength(1);
  });

  it("G12: warnings and errors not looked at yet are counted after the session's own exceptions", async () => {
    const runtime = await idleRuntime();
    let nav = withToast(initialNav(), "✗ job j1 failed", T0);
    nav = withToast({ ...nav, toast: "", sticky: false }, "fx warning", T0 + 1, "warning");
    nav = { ...nav, toast: "", sticky: false };
    const footer = rowText(composeScreen(input(runtime, { width: 120, nav, exceptions: ["sandbox off"] })).footer[0]!);
    // 2026-12-30 (rubric-14): the count names the command that lists them.
    expect(footer).toContain("sandbox off · /log: 2 notices · ");
    expect(rowText(composeScreen(input(runtime, { width: 120 })).footer[0]!)).not.toContain("notice");
  });

  it("G26: scrolled up with no turn running, the footer counts the rows below and names the key back", async () => {
    const runtime = await richRuntime();
    const frame = input(runtime, { height: 12 });
    expect(composeScreen(frame).live).toHaveLength(0);
    const most = maxScroll(frame);
    expect(most).toBeGreaterThan(3);
    const up = composeScreen({ ...frame, nav: { ...initialNav(), scroll: 3 } });
    expect(rowText(up.footer[0]!)).toEndWith(" 3 new ↓ · pgup pgdn scroll · ? help");
    expect(up.footer).toHaveLength(1);
    // At the tail, and in a Thread that fits, it says nothing.
    expect(rowText(composeScreen(frame).footer[0]!)).not.toContain("new ↓");
    expect(rowText(composeScreen(input(runtime, { height: 200, nav: { ...initialNav(), scroll: 3 } })).footer[0]!)).not.toContain("new ↓");
    // Whoever has the keys names its own; the count stays.
    const focused = composeScreen({ ...frame, keys: ["esc composer"], nav: { ...initialNav(), scroll: 3 } });
    expect(rowText(focused.footer[0]!)).toContain(" 3 new ↓ · esc composer");
  });

  it("a terminal smaller than the smallest layout is drawn as the smallest", async () => {
    const rows = screenRows(composeScreen(input(await idleRuntime(), { width: 3, height: 1 })));
    expect(rows).toHaveLength(4);
  });
});

describe("scrolling the Thread", () => {
  it("shows a window further back, the same size, and stops at the top", async () => {
    const runtime = await richRuntime();
    const tail = composeScreen(input(runtime));
    const most = maxScroll(input(runtime));
    expect(most).toBeGreaterThan(0);
    const up = composeScreen(input(runtime, { nav: { ...initialNav(), scroll: 5 } }));
    expect(up.thread).toHaveLength(tail.thread.length);
    expect(textOf(up.thread).slice(5)).toEqual(textOf(tail.thread).slice(0, -5));
    const top = composeScreen(input(runtime, { nav: { ...initialNav(), scroll: most } }));
    expect(rowText(top.thread[0]!)).toBe(" › fx rich");
    expect(textOf(top.thread)).toEqual(textOf(composeScreen(input(runtime, { nav: { ...initialNav(), scroll: most + 50 } })).thread));
  });

  it("a Thread that fits has nowhere to scroll", async () => {
    const runtime = await idleRuntime();
    expect(maxScroll(input(runtime))).toBe(0);
    const scrolledUp = composeScreen(input(runtime, { nav: { ...initialNav(), scroll: 9 } }));
    expect(textOf(scrolledUp.thread)).toEqual(textOf(composeScreen(input(runtime)).thread));
  });

  it("a running Thread shows the exact new-row count only while scrolled up", async () => {
    const runtime = await runningRichRuntime();
    const tail = composeScreen(input(runtime, { height: 16 }));
    expect(tail.live).toHaveLength(1);
    expect(rowText(tail.live[0]!)).not.toContain("new ↓");
    const up = composeScreen(input(runtime, { height: 16, nav: { ...initialNav(), scroll: 5 } }));
    expect(rowText(up.live[0]!)).toEndWith(" 5 new ↓");
  });

  it("a waiting Ask keeps the count while scrolled up and drops it at the tail", () => {
    const { view } = approval();
    const frame = input({ view: () => view }, { height: 8 });
    expect(maxScroll(frame)).toBeGreaterThan(0);
    expect(rowText(composeScreen(frame).live[0]!)).toContain("waiting for you");
    expect(rowText(composeScreen(frame).live[0]!)).not.toContain("new ↓");
    const up = composeScreen({ ...frame, nav: { ...initialNav(), scroll: 2 } });
    expect(rowText(up.live[0]!)).toEndWith(" 2 new ↓");
    const fitting = composeScreen(input({ view: () => view }, { height: 200, nav: { ...initialNav(), scroll: 2 } }));
    expect(rowText(fitting.live[0]!)).not.toContain("new ↓");
  });

  it("stale overscroll has maxScroll's count and window after the final dock and composer fit", async () => {
    const runtime = await runningRichRuntime();
    const frame = input(runtime, {
      height: 24,
      composerRows: 4,
      queued: ["one queued", "two queued"],
      dock: { mode: "none", stage: "choose", selected: 0, note: "", more: 0 },
    });
    const most = maxScroll(frame);
    expect(most).toBeGreaterThan(0);
    const top = composeScreen({ ...frame, nav: { ...initialNav(), scroll: most } });
    const beyond = composeScreen({ ...frame, nav: { ...initialNav(), scroll: most + 50 } });
    expect(rowText(beyond.live[0]!)).toEndWith(` ${most} new ↓`);
    expect(textOf(beyond.thread)).toEqual(textOf(top.thread));
  });

  it("a running Thread that fits has no new-row pill for stale scroll", async () => {
    const runtime = await runningRichRuntime();
    const frame = input(runtime, { height: 200, nav: { ...initialNav(), scroll: 9 } });
    const screen = composeScreen(frame);
    expect(maxScroll(frame)).toBe(0);
    expect(screen.live).toHaveLength(1);
    expect(rowText(screen.live[0]!)).not.toContain("new ↓");
  });
});
