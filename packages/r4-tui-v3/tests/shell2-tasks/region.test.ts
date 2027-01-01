/** Lane L4 2026-12-04 (plans P1, P2): a page beside the chat, and who has
 * the keys between the side column and the composer. */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { rowText } from "../../../r4-console-core/src/render/index";
import { ASIDE_FROM, asideCols, asideRows, pageAside } from "../../src/shell2/tasks/aside";
import { type RegionList, createRegionFocus } from "../../src/shell2/tasks/region";
import type { Screen } from "../../src/shell2/state/screen";

describe("pageAside and asideCols", () => {
  test("pickers and documents are beside the chat from 120 columns; Settings and the run form never", () => {
    expect(ASIDE_FROM).toBe(120);
    expect(pageAside({ kind: "doc", page: "log" }, 119)).toBe(false);
    expect(pageAside({ kind: "doc", page: "log" }, 120)).toBe(true);
    expect(pageAside({ kind: "picker", page: "library" }, 180)).toBe(true);
    expect(pageAside({ kind: "picker", page: "settings" }, 180)).toBe(false);
    expect(pageAside({ kind: "form", page: "run" }, 180)).toBe(false);
    expect(pageAside(undefined, 180)).toBe(false);
  });

  test("the classic pane widths: 38 % below 140, 45 % from 140", () => {
    // 2026-12-30 (rubric-06): never under 60 columns (it was 45 and 52).
    expect(asideCols(120)).toBe(60);
    expect(asideCols(139)).toBe(60);
    expect(asideCols(140)).toBe(63);
    expect(asideCols(180)).toBe(81);
  });
});

describe("asideRows", () => {
  const row = (region: "header" | "thread" | "composer", text: string) => ({ region, spans: [{ text }] });
  const pane: Screen = {
    header: [row("header", " › Log")],
    thread: [row("thread", "12:00 session started"), row("thread", "12:00 tool_call")],
    live: [],
    dock: [],
    composer: [row("composer", "   read-only")],
    footer: [],
  };

  test("header, body and prompt behind the border; padded to the height", () => {
    const rows = asideRows(pane, 6).map((one) => rowText(one));
    expect(rows).toEqual(["│ › Log", "│12:00 session started", "│12:00 tool_call", "│   read-only", "│", "│"]);
  });

  test("cut to the height; ASCII border", () => {
    const rows = asideRows(pane, 2, true).map((one) => rowText(one));
    expect(rows).toEqual(["| > Log", "|12:00 session started"]);
  });
});

/** A Tasks list with its focus as plain signals. */
function fakeList(): RegionList & { open: () => boolean; focused: () => boolean; set(open: boolean, focused: boolean): void } {
  const [open, setOpen] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  return {
    open,
    focused,
    set: (o, f) => {
      setOpen(o);
      setFocused(f);
    },
    hasKeys: () => open() && focused(),
    isOpen: open,
    blur: () => setFocused(false),
    focus: () => {
      if (open()) setFocused(true);
      return open();
    },
    key: (chord) => {
      if (chord === "ctrl+t") {
        setOpen(false);
        setFocused(false);
      }
    },
  };
}

function region(width = 120) {
  const list = fakeList();
  const [viewer, setViewer] = createSignal<string | null>(null);
  const [aside, setAside] = createSignal(false);
  let closed = 0;
  const focus = createRegionFocus({
    width: () => width,
    list,
    viewerOpen: () => viewer() !== null,
    viewerTarget: viewer,
    pageAside: aside,
    closePage: () => {
      closed += 1;
      setAside(false);
    },
  });
  return { focus, list, setViewer, setAside, closed: () => closed };
}

describe("createRegionFocus", () => {
  test("the Tasks list: Tab gives the keys away and back; the hint names the way back", () =>
    createRoot((dispose) => {
      const r = region();
      r.list.set(true, true);
      expect(r.focus.sideKeys()).toBe(true);
      expect(r.focus.hint()).toBeUndefined();
      expect(r.focus.blur()).toBe(true);
      expect(r.focus.sideKeys()).toBe(false);
      expect(r.focus.hint()).toBe("tab tasks");
      expect(r.focus.focus()).toBe(true);
      expect(r.focus.sideKeys()).toBe(true);
      // Esc on the composer closes a list without the keys.
      r.focus.blur();
      expect(r.focus.escape()).toBe(true);
      expect(r.list.open()).toBe(false);
      expect(r.focus.focus()).toBe(false);
      dispose();
    }));

  test("a viewer: blurred by Tab from 100 columns; a new target has the keys again", () =>
    createRoot((dispose) => {
      const r = region();
      r.setViewer("dag:1");
      expect(r.focus.sideKeys()).toBe(true);
      expect(r.focus.blur()).toBe(true);
      expect(r.focus.sideKeys()).toBe(false);
      expect(r.focus.hint()).toBe("tab pane");
      r.setViewer("dag:2");
      expect(r.focus.sideKeys()).toBe(true);
      dispose();
    }));

  test("under 100 columns a viewer is a page: it keeps the keys", () =>
    createRoot((dispose) => {
      const r = region(80);
      r.setViewer("log:1");
      expect(r.focus.blur()).toBe(false);
      expect(r.focus.sideKeys()).toBe(true);
      dispose();
    }));

  test("a page beside the chat: focused when opened, Tab blurs it, Esc on the composer closes it", () =>
    createRoot((dispose) => {
      const r = region(140);
      r.list.set(true, true);
      r.focus.pageOpened();
      r.setAside(true);
      expect(r.list.focused()).toBe(false);
      expect(r.focus.pageKeys(true)).toBe(true);
      expect(r.focus.sideKeys()).toBe(false);
      expect(r.focus.blur()).toBe(true);
      expect(r.focus.pageKeys(true)).toBe(false);
      expect(r.focus.hint()).toBe("tab pane");
      expect(r.focus.focus()).toBe(true);
      expect(r.focus.pageKeys(true)).toBe(true);
      r.focus.blur();
      expect(r.focus.escape()).toBe(true);
      expect(r.closed()).toBe(1);
      // A full-width page always has the keys.
      expect(r.focus.pageKeys(true)).toBe(true);
      expect(r.focus.pageKeys(false)).toBe(false);
      dispose();
    }));
});
