// @ts-expect-error -- the test runner supplies bun:test without a package import.
import { describe, expect, test } from "bun:test";
import type { GraphNode } from "../companion/knowledge";
import { drawGraph, type DrawState } from "./graphDraw";

function node(id: string, x: number, bornAt = 0): GraphNode {
  return { id, label: id, kind: "finding", x, y: 0, vx: 0, vy: 0, radius: 12, bornAt };
}

/** A canvas context that notes the width of each line it is asked to draw. */
function recorder() {
  const widths: number[] = [];
  const noop = () => undefined;
  const ctx = {
    lineWidth: 1,
    clearRect: noop, save: noop, restore: noop, translate: noop, scale: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, arc: noop, fill: noop, fillText: noop,
    stroke() { widths.push(this.lineWidth); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, widths };
}

function state(zoom: number, extra: Partial<DrawState> = {}): DrawState {
  return {
    nodes: [node("a", 0), node("b", 300)],
    edges: [{ source: "a", target: "b" }] as DrawState["edges"],
    hoveredId: null,
    selectedNode: null,
    view: { zoom, panX: 0, panY: 0 },
    now: 1000,
    ...extra,
  };
}

const CANVAS = { width: 800, height: 500 } as HTMLCanvasElement;

describe("lines of the graph", () => {
  test("an edge and a node outline stay 1 px on the screen at a narrow screen's zoom", () => {
    for (const zoom of [0.21, 0.53, 1, 2]) {
      const { ctx, widths } = recorder();
      drawGraph(ctx, CANVAS, state(zoom));
      // One edge, then the outline of each of the two nodes.
      expect(widths.map((width) => Number((width * zoom).toFixed(6)))).toEqual([1, 1, 1]);
    }
  });

  test("the highlighted edge, the selected node and the ring of a new node keep their widths too", () => {
    const zoom = 0.21;
    const { ctx, widths } = recorder();
    const nodes = [node("a", 0), node("b", 300, 900)];
    drawGraph(ctx, CANVAS, state(zoom, { nodes, selectedNode: nodes[0] }));
    // Edge to the selected node, the selected node, the other node, its ring.
    expect(widths.map((width) => Number((width * zoom).toFixed(6)))).toEqual([2, 2.5, 1, 2]);
  });
});
