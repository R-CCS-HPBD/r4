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

/** 100 lines, 10 on screen: the last top is 90. */
const CTX = { page: 10, lines: 100 };

describe("viewerKey", () => {
  test("Esc closes", () => {
    expect(viewerKey(state(5), "escape", CTX)).toEqual({ state: null, used: true });
  });

  test("Up and Down move one line and stay in range", () => {
    expect(viewerKey(state(5), "up", CTX)).toEqual({ state: state(4), used: true });
    expect(viewerKey(state(0), "up", CTX)).toEqual({ state: state(0), used: true });
    expect(viewerKey(state(5), "down", CTX)).toEqual({ state: state(6), used: true });
    expect(viewerKey(state(89), "down", CTX)).toEqual({ state: state(90, true), used: true });
    expect(viewerKey(state(90), "down", CTX)).toEqual({ state: state(90, true), used: true });
  });

  test("PgUp and PgDn move a page", () => {
    expect(viewerKey(state(50), "pageup", CTX)).toEqual({ state: state(40), used: true });
    expect(viewerKey(state(5), "pageup", CTX)).toEqual({ state: state(0), used: true });
    expect(viewerKey(state(50), "pagedown", CTX)).toEqual({ state: state(60), used: true });
    expect(viewerKey(state(85), "pagedown", CTX)).toEqual({ state: state(90, true), used: true });
  });

  test("Home goes to the top; End to the tail and follows", () => {
    expect(viewerKey(state(50, true), "home", CTX)).toEqual({ state: state(0), used: true });
    expect(viewerKey(state(3), "end", CTX)).toEqual({ state: state(90, true), used: true });
  });

  test("following counts from the tail: Up leaves the tail and stops following", () => {
    expect(viewerKey(state(0, true), "up", CTX)).toEqual({ state: state(89), used: true });
  });

  test("a scroll out of range is clamped first", () => {
    expect(viewerKey(state(500), "up", CTX)).toEqual({ state: state(89), used: true });
    expect(viewerKey(state(-4), "down", CTX)).toEqual({ state: state(1), used: true });
  });

  test("a body shorter than the page cannot scroll; End still follows", () => {
    const short = { page: 10, lines: 3 };
    expect(viewerKey(state(0), "down", short)).toEqual({ state: state(0, true), used: true });
    expect(viewerKey(state(0), "up", short)).toEqual({ state: state(0), used: true });
    expect(viewerKey(state(0), "end", short)).toEqual({ state: state(0, true), used: true });
  });

  test("a page below 1 counts as 1", () => {
    expect(viewerKey(state(5), "pagedown", { page: 0, lines: 100 })).toEqual({ state: state(6), used: true });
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
