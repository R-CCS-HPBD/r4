/**
 * Lane UX-S7 integration: the regions besides the Thread read the active
 * settings too: the Tasks side region (`tasks/controller.ts` passes
 * `activeGlyphOptions()` to `sideFrame`, which hands them to the panel)
 * and the Sessions page (`state/sessions.ts` `page`).
 */

import { afterEach, describe, expect, it } from "bun:test";
import { createRoot } from "solid-js";
import { SPINNER_FRAMES, STATE_GLYPHS, type Row, rowText } from "../../../r4-console-core/src/render/index";
import { type SessionView, type ViewState, sessionView } from "../../../r4-console-core/src/view/index";
import { MENU_POINTER, MENU_POINTER_ASCII } from "../../src/shell2/menu/render";
import { DEFAULT_A11Y, setActiveA11y } from "../../src/shell2/settings";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import type { Screen, ScreenInput } from "../../src/shell2/state/screen";
import { SessionsController } from "../../src/shell2/state/sessions";
import { type SideController, type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { initialSide, openSide, sideFrame } from "../../src/shell2/tasks/side";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import { NOW, scenario } from "../shell2-tasks/fixtures";

const T = Date.UTC(2026, 10, 27, 12, 0, 0);

afterEach(() => setActiveA11y());

function panelText(reducedMotion: boolean): string {
  const side = openSide(initialSide());
  const input = { state: scenario(), sid: "s1", width: 160, height: 30, now: NOW, spinnerFrame: 3 };
  return sideFrame(side, { ...input, reducedMotion }).panel.map(rowText).join("\n");
}

async function inboxPage(): Promise<string> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const sessions = new SessionsController({
    host: {
      request: (method, params, timeoutMs) => runtime.request(method, params, timeoutMs),
      sessionId: () => runtime.sessionId,
      view: () => runtime.view(),
      busy: () => runtime.busy(),
      queued: () => runtime.queued(),
    },
    now: () => T,
    onChange: () => undefined,
    toast: () => undefined,
  });
  await runtime.start();
  await settle();
  const blank: Row = { region: "thread", spans: [] };
  const screen = { header: [], thread: Array(10).fill(blank), live: [], dock: [], footer: [] } as unknown as Screen;
  return sessions.page(screen, 80, T, "").thread.map(rowText).join("\n");
}

describe("the Tasks side region", () => {
  it("spins by default and holds the static mark under reduced motion", () => {
    expect(panelText(false)).toContain(SPINNER_FRAMES[3] as string);
    const still = panelText(true);
    expect(SPINNER_FRAMES.some((frame) => still.includes(frame))).toBe(false);
    expect(still).toContain(STATE_GLYPHS.runningStatic);
  });
});

describe("the Sessions page", () => {
  it("draws the ASCII state set when ASCII is on", async () => {
    expect(await inboxPage()).toContain(` ${STATE_GLYPHS.waiting} `);
    setActiveA11y({ ...DEFAULT_A11Y, ascii: true });
    const text = await inboxPage();
    expect(text).not.toContain(STATE_GLYPHS.waiting);
    expect(text).toContain(" o ");
  });
});

/** The side controller as the app mounts it, over a fixed view (review of
 * lane UX-S7: the test above calls `sideFrame` with the option itself, so
 * it holds even when the controller passes none). */
function mountSide(state: ViewState) {
  return createRoot((dispose) => {
    const runtime: SideRuntime = {
      sessionId: "s1",
      view: () => sessionView(state, "s1") as SessionView,
      viewState: () => state,
      request: () => Promise.resolve(null),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const host = { runtime, toast: () => undefined, copy: () => undefined, version: () => 0 };
    const sides = createSideController({ ...host, width: () => 160, height: () => 30, now: () => NOW, spinnerFrame: () => 3 });
    return { sides, runtime, dispose };
  });
}

function baseInput(view: SessionView): ScreenInput {
  return { view, width: 160, height: 30, now: NOW, spinnerFrame: 3, nav: initialNav(), queued: [], exceptions: [] };
}

/** Open the list and move down it until `.` opens a verb menu. */
function openVerbMenu(sides: SideController): void {
  sides.globalKey("ctrl+t");
  for (let tries = 0; tries < 8 && !sides.side().menu; tries += 1) {
    sides.key(".");
    if (!sides.side().menu) sides.key("down");
  }
}

describe("the side controller reads the active settings (review)", () => {
  it("draws the static running mark in the panel under reduced motion", () => {
    setActiveA11y({ ...DEFAULT_A11Y, reducedMotion: true });
    const app = mountSide(scenario());
    app.sides.globalKey("ctrl+t");
    const text = app.sides.frame().panel.map(rowText).join("\n");
    app.dispose();
    expect(SPINNER_FRAMES.some((frame) => text.includes(frame))).toBe(false);
    expect(text).toContain(STATE_GLYPHS.runningStatic);
  });

  it("draws the ASCII menu pointer under ASCII", () => {
    setActiveA11y({ ...DEFAULT_A11Y, ascii: true });
    const app = mountSide(scenario());
    openVerbMenu(app.sides);
    expect(app.sides.side().menu).not.toBeNull();
    const dock = app.sides.screen(baseInput(app.runtime.view())).dock.map(rowText).join("\n");
    app.dispose();
    expect(dock).not.toContain(MENU_POINTER);
    expect(dock).toContain(` ${MENU_POINTER_ASCII} `);
  });
});
