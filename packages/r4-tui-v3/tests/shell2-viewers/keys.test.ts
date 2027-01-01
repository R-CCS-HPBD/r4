/** Lane UX-S6b, task ux-s6b-06: the keys of an open viewer. */

import { describe, expect, test } from "bun:test";
import { viewerKey } from "../../src/shell2/viewers/keys";
import type { ViewerState } from "../../src/shell2/viewers/types";

function state(scroll: number, follow = false): ViewerState {
  return {
    target: { kind: "log", sid: "s1", title: "job 7", jobId: "7" },
    load: { phase: "ready", content: { kind: "text", text: "x" } },
    scroll,
    follow,
  };
}

/** A state a scroll key gave: `moved` says the user scrolled (2026-12-24:
 * a live run's graph then no longer keeps its running step in view). */
function moved(scroll: number, follow = false): ViewerState {
  return { ...state(scroll, follow), moved: true };
}

/** 100 lines, 10 on screen: the last top is 90. */
const CTX = { page: 10, lines: 100 };

describe("viewerKey", () => {
  test("Esc closes", () => {
    expect(viewerKey(state(5), "escape", CTX)).toEqual({ state: null, used: true });
  });

  test("Up and Down move one line and stay in range", () => {
    expect(viewerKey(state(5), "up", CTX)).toEqual({ state: moved(4), used: true });
    expect(viewerKey(state(0), "up", CTX)).toEqual({ state: moved(0), used: true });
    expect(viewerKey(state(5), "down", CTX)).toEqual({ state: moved(6), used: true });
    expect(viewerKey(state(89), "down", CTX)).toEqual({ state: moved(90, true), used: true });
    expect(viewerKey(state(90), "down", CTX)).toEqual({ state: moved(90, true), used: true });
  });

  test("PgUp and PgDn move a page", () => {
    expect(viewerKey(state(50), "pageup", CTX)).toEqual({ state: moved(40), used: true });
    expect(viewerKey(state(5), "pageup", CTX)).toEqual({ state: moved(0), used: true });
    expect(viewerKey(state(50), "pagedown", CTX)).toEqual({ state: moved(60), used: true });
    expect(viewerKey(state(85), "pagedown", CTX)).toEqual({ state: moved(90, true), used: true });
  });

  test("Home goes to the top; End to the tail and follows", () => {
    expect(viewerKey(state(50, true), "home", CTX)).toEqual({ state: moved(0), used: true });
    expect(viewerKey(state(3), "end", CTX)).toEqual({ state: moved(90, true), used: true });
  });

  test("following counts from the tail: Up leaves the tail and stops following", () => {
    expect(viewerKey(state(0, true), "up", CTX)).toEqual({ state: moved(89), used: true });
  });

  test("a scroll out of range is clamped first", () => {
    expect(viewerKey(state(500), "up", CTX)).toEqual({ state: moved(89), used: true });
    expect(viewerKey(state(-4), "down", CTX)).toEqual({ state: moved(1), used: true });
  });

  test("a body shorter than the page cannot scroll; End still follows", () => {
    const short = { page: 10, lines: 3 };
    expect(viewerKey(state(0), "down", short)).toEqual({ state: moved(0, true), used: true });
    expect(viewerKey(state(0), "up", short)).toEqual({ state: moved(0), used: true });
    expect(viewerKey(state(0), "end", short)).toEqual({ state: moved(0, true), used: true });
  });

  test("a page below 1 counts as 1", () => {
    expect(viewerKey(state(5), "pagedown", { page: 0, lines: 100 })).toEqual({ state: moved(6), used: true });
  });

  test("2026-12-24: a scroll key counts from the top the frame chose (a live run's graph keeps its running step in view)", () => {
    // The frame drew from line 40 though `scroll` is 0: Down goes to 41, not to 1.
    expect(viewerKey(state(0), "down", { ...CTX, top: 40 })).toEqual({ state: moved(41), used: true });
    expect(viewerKey(state(0), "pageup", { ...CTX, top: 40 })).toEqual({ state: moved(30), used: true });
  });

  test("2026-12-24: Esc in a viewer opened from another goes back to it; the viewer is not closed", () => {
    const from = state(3);
    const now = { ...state(0), back: from };
    expect(viewerKey(now, "escape", CTX)).toEqual({ state: now, used: true, effect: "back" });
  });

  test("F5 reloads with the same state; any other key is not the viewer's", () => {
    const now = state(5);
    const reload = viewerKey(now, "f5", CTX);
    expect(reload).toEqual({ state: now, used: true, effect: "reload" });
    expect(reload.state).toBe(now);
    const other = viewerKey(now, "a", CTX);
    expect(other).toEqual({ state: now, used: false });
    expect(other.state).toBe(now);
    expect(viewerKey(now, "enter", CTX).used).toBe(false);
  });

  test("a chord named like an Object prototype member is not used", () => {
    const now = state(5);
    for (const chord of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(viewerKey(now, chord, CTX)).toEqual({ state: now, used: false });
    }
  });

  test("a moved state is a new object with every other field kept", () => {
    const now = state(5);
    const moved = viewerKey(now, "down", CTX).state;
    expect(moved).not.toBe(now);
    expect(moved?.target).toBe(now.target);
    expect(moved?.load).toBe(now.load);
  });
});

describe("the verb menu (2026-12-24)", () => {
  const VERBS = [
    { id: "copy", label: "copy job id" },
    { id: "reload", label: "read again" },
  ];
  const ctx = { ...CTX, verbs: VERBS };

  test("`.` opens it on the target's title; without a verb `.` is not the viewer's key", () => {
    const opened = viewerKey(state(5), ".", ctx);
    expect(opened.used).toBe(true);
    expect(opened.state?.menu?.title).toBe("job 7");
    expect(opened.state?.menu?.items.map((item) => item.id)).toEqual(["copy", "reload"]);
    expect(opened.state?.scroll).toBe(5);
    expect(viewerKey(state(5), ".", { ...ctx, verbsTitle: "run 7" }).state?.menu?.title).toBe("run 7");
    expect(viewerKey(state(5), ".", CTX)).toEqual({ state: state(5), used: false });
  });

  test("while it is open it has every key: arrows move, Enter and a letter run, Esc closes the menu only", () => {
    const open = viewerKey(state(5), ".", ctx).state!;
    const down = viewerKey(open, "down", ctx);
    expect(down.state?.menu?.selected).toBe(1);
    expect(down.state?.scroll).toBe(5);
    expect(viewerKey(down.state!, "enter", ctx)).toEqual({ state: state(5), used: true, effect: { verb: "reload" } });
    expect(viewerKey(open, "c", ctx)).toEqual({ state: state(5), used: true, effect: { verb: "copy" } });
    // Esc closes the menu, not the viewer; PgDn is the menu's too.
    expect(viewerKey(open, "escape", ctx)).toEqual({ state: state(5), used: true });
    // 2026-12-30 (rubric-28): F5 is the key the `read again` row names.
    expect(viewerKey(open, "f5", ctx)).toEqual({ state: state(5), used: true, effect: { verb: "reload" } });
    expect(viewerKey(open, "pagedown", ctx).state?.scroll).toBe(5);
  });

  test("Enter widens only where the viewer has a column beside the Thread", () => {
    expect(viewerKey(state(5), "enter", CTX)).toEqual({ state: state(5), used: false });
    expect(viewerKey(state(5), "enter", { ...CTX, zoomable: true })).toEqual({ state: { ...state(5), zoom: true }, used: true });
    expect(viewerKey({ ...state(5), zoom: true }, "enter", { ...CTX, zoomable: true }).state?.zoom).toBe(false);
    // A chord that names a property of Object is no key.
    expect(viewerKey(state(5), "constructor", ctx)).toEqual({ state: state(5), used: false });
  });
});
