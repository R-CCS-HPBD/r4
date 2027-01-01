// @ts-expect-error -- the test runner supplies bun:test without a package import.
import { describe, expect, test } from "bun:test";
import { fitView, frameSize, nodeAt, nodeBox, zoomAbout, ZOOM_MAX, ZOOM_MIN, type Frame, type GraphView } from "./graphFit";
import { OTHER_KIND_COLOR, TYPE_COLORS, type GraphNode } from "./knowledge";

function node(id: string, x: number, y: number, label = id, radius = 12): GraphNode {
  return { id, label, kind: "finding", x, y, vx: 0, vy: 0, radius, bornAt: 0 };
}

/** Whether every node, label included, is inside the frame under `view`. */
function allInside(nodes: GraphNode[], view: GraphView, frame: Frame): boolean {
  return nodes.every((item) => {
    const box = nodeBox(item, view.zoom);
    const left = view.panX + view.zoom * box.left;
    const right = view.panX + view.zoom * box.right;
    const top = view.panY + view.zoom * box.top;
    const bottom = view.panY + view.zoom * box.bottom;
    return left >= 0 && top >= 0 && right <= frame.width && bottom <= frame.height;
  });
}

/** Ten nodes pushed apart past an 800 x 500 frame, as the layout leaves them. */
const SPREAD = Array.from({ length: 10 }, (_, index) => {
  const angle = (2 * Math.PI * index) / 10;
  return node(`n${index}`, 400 + 420 * Math.cos(angle), 250 + 420 * Math.sin(angle), "rms 0.21 s over 39 s…");
});

describe("fitting the graph to its frame", () => {
  test("a layout wider and taller than the frame is shown whole, at every frame size", () => {
    for (const frame of [{ width: 800, height: 500 }, { width: 700, height: 434 }, { width: 341, height: 211 }]) {
      // Unfitted, nodes are outside: this is what the page used to show.
      expect(allInside(SPREAD, { zoom: 1, panX: 0, panY: 0 }, frame)).toBe(false);
      const view = fitView(SPREAD, frame);
      expect(allInside(SPREAD, view, frame)).toBe(true);
      expect(view.zoom).toBeLessThan(1);
    }
  });

  test("a graph that is off to one side is brought to the middle, not enlarged", () => {
    const far = [node("a", 2000, 1500), node("b", 2100, 1560)];
    const frame = { width: 800, height: 500 };
    const view = fitView(far, frame);
    expect(view.zoom).toBe(1);
    expect(allInside(far, view, frame)).toBe(true);
  });

  test("one node sits in the middle; no node leaves the view as it is", () => {
    const frame = { width: 800, height: 500 };
    const view = fitView([node("only", 90, 40, "only", 18)], frame);
    expect(view.zoom).toBe(1);
    expect(view.panX + 90).toBe(400);
    expect(fitView([], frame)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });

  test("a graph too large for the smallest zoom stops there", () => {
    const huge = [node("a", 0, 0), node("b", 100_000, 0)];
    expect(fitView(huge, { width: 800, height: 500 }).zoom).toBe(ZOOM_MIN);
  });
});

describe("labels", () => {
  test("take the same room on the screen at every zoom, so a zoomed-out graph leaves them room", () => {
    const item = node("a", 100, 100, "rms 0.21 s over 39 s…");
    const widthOnScreen = (zoom: number) => {
      const box = nodeBox(item, zoom);
      return (box.right - box.left) * zoom;
    };
    expect(widthOnScreen(0.25)).toBeCloseTo(widthOnScreen(1));
    expect(nodeBox(item, 0.25).bottom - item.y).toBeGreaterThan(nodeBox(item, 1).bottom - item.y);
  });
});

describe("zooming", () => {
  test("keeps the point under the pointer where it is", () => {
    const view = { zoom: 0.5, panX: 40, panY: 10 };
    const next = zoomAbout(view, 2, 300, 200);
    expect(next.zoom).toBe(1);
    // The world point at (300, 200) before is at (300, 200) after.
    const world = { x: (300 - view.panX) / view.zoom, y: (200 - view.panY) / view.zoom };
    expect(next.panX + next.zoom * world.x).toBeCloseTo(300);
    expect(next.panY + next.zoom * world.y).toBeCloseTo(200);
  });

  test("stops at the smallest and the largest zoom", () => {
    expect(zoomAbout({ zoom: 2.9, panX: 0, panY: 0 }, 5, 0, 0).zoom).toBe(ZOOM_MAX);
    expect(zoomAbout({ zoom: 0.11, panX: 0, panY: 0 }, 0.1, 0, 0).zoom).toBe(ZOOM_MIN);
  });
});

describe("the frame", () => {
  test("is as wide as the room it has, and never taller than 500", () => {
    expect(frameSize(341.6)).toEqual({ width: 341, height: 211 });
    expect(frameSize(1118)).toEqual({ width: 1118, height: 500 });
    expect(frameSize(0)).toEqual({ width: 200, height: 124 });
  });

  test("a press finds the node drawn under it, in a fitted view too", () => {
    const frame = { width: 400, height: 248 };
    const view = fitView(SPREAD, frame);
    const target = SPREAD[3];
    const at = { x: view.panX + view.zoom * target.x, y: view.panY + view.zoom * target.y };
    expect(nodeAt(SPREAD, view, at.x, at.y)?.id).toBe("n3");
    expect(nodeAt(SPREAD, view, frame.width / 2, frame.height / 2)).toBeUndefined();
    // Zoomed out, a node is a few pixels wide: a press 8 px beside it still finds it.
    expect(nodeAt(SPREAD, view, at.x + 8, at.y)?.id).toBe("n3");
  });
});

function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function labAxis(value: number): number {
  return value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;
}

/** `#rrggbb` in CIE L*a*b* (D65). */
function lab(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((at) => linear(Number.parseInt(hex.slice(at, at + 2), 16)));
  const x = labAxis((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = labAxis(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = labAxis((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** How far apart two colours look (CIE76): under about 20, two small dots are easily confused. */
function colourDistance(a: string, b: string): number {
  const [la, lb] = [lab(a), lab(b)];
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

describe("node colours", () => {
  test("no two kinds share a colour (Evidence and Paper did)", () => {
    const colours = Object.values(TYPE_COLORS);
    expect(new Set(colours).size).toBe(colours.length);
    expect(TYPE_COLORS.evidence).not.toBe(TYPE_COLORS.paper);
  });

  test("no two kinds are close enough to be taken for each other (Task and Result were two yellows)", () => {
    const colours = Object.entries({ ...TYPE_COLORS, "(other)": OTHER_KIND_COLOR });
    const close: string[] = [];
    colours.forEach(([kind, colour], index) => {
      for (const [other, otherColour] of colours.slice(index + 1)) {
        const distance = colourDistance(colour, otherColour);
        if (distance < 20) close.push(`${kind}/${other} ${distance.toFixed(1)}`);
      }
    });
    expect(close).toEqual([]);
    // The measure itself: the two yellows the legend showed are near, red and blue are far.
    expect(colourDistance("#f2c94c", "#fbbf24")).toBeLessThan(20);
    expect(colourDistance("#eb5757", "#38bdf8")).toBeGreaterThan(80);
  });
});
