/**
 * Where the knowledge graph is drawn in its frame: fitted, so every node and
 * its label is in view, until the person zooms or moves it.
 *
 * World coordinates are the layout's (knowledge.ts); a view maps them to the
 * frame: frame = pan + zoom * world.
 */

import type { GraphNode } from "./knowledge";

export interface GraphView {
  zoom: number;
  panX: number;
  panY: number;
}

export interface Frame {
  width: number;
  height: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 3;
const UNFITTED: GraphView = { zoom: 1, panX: 0, panY: 0 };

/**
 * How a node is drawn (views/graphDraw.ts). Its label keeps its size on the
 * screen whatever the zoom, so it stays readable in a small frame: in world
 * units the label grows as the view zooms out.
 */
export const LABEL_PX = 11;
export const LABEL_BASELINE_PX = 14;
const LABEL_DESCENT_PX = 4;
const GROWN = 1.2;
/** Half the width of one character of the label, generously. */
const HALF_CHAR_PX = 3.3;

/** The room a node takes at `zoom`, with its label and its size when selected. */
export function nodeBox(node: GraphNode, zoom: number): Box {
  const reach = Math.max(node.radius * GROWN, (node.label.length * HALF_CHAR_PX) / zoom);
  return {
    left: node.x - reach,
    right: node.x + reach,
    top: node.y - node.radius * GROWN,
    bottom: node.y + node.radius + (LABEL_BASELINE_PX + LABEL_DESCENT_PX) / zoom,
  };
}

function around(nodes: GraphNode[], zoom: number): Box {
  const boxes = nodes.map((node) => nodeBox(node, zoom));
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    top: Math.min(...boxes.map((box) => box.top)),
    right: Math.max(...boxes.map((box) => box.right)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
  };
}

function clampZoom(zoom: number): number {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
}

/** The largest zoom, at most 1, at which `box` fits the frame inside `margin`. */
function zoomFor(box: Box, frame: Frame, margin: number): number {
  const wide = Math.max(box.right - box.left, 1);
  const high = Math.max(box.bottom - box.top, 1);
  const room = { width: Math.max(frame.width - 2 * margin, 1), height: Math.max(frame.height - 2 * margin, 1) };
  return clampZoom(Math.min(room.width / wide, room.height / high, 1));
}

/**
 * The zoom at which the nodes with their labels fit. The labels take more of
 * the world the further out the view is, so the zoom is found in steps: each
 * step fits the boxes of the zoom before it, and they only shrink the zoom.
 */
function fittingZoom(nodes: GraphNode[], frame: Frame, margin: number): number {
  let zoom = 1;
  for (let step = 0; step < 12; step++) {
    const next = Math.min(zoom, zoomFor(around(nodes, zoom), frame, margin));
    if (zoom - next < 0.001) break;
    zoom = next;
  }
  return zoom;
}

/**
 * The view that shows every node inside the frame, centred, with `margin`
 * to its edges. Never enlarged past 1: a small graph is not blown up.
 */
export function fitView(nodes: GraphNode[], frame: Frame, margin = 16): GraphView {
  if (nodes.length === 0) return UNFITTED;
  const found = fittingZoom(nodes, frame, margin);
  // A little under a zoom found in steps: the last step's boxes are a hair too small.
  const zoom = found < 1 ? clampZoom(found * 0.98) : found;
  const box = around(nodes, zoom);
  return {
    zoom,
    panX: frame.width / 2 - (zoom * (box.left + box.right)) / 2,
    panY: frame.height / 2 - (zoom * (box.top + box.bottom)) / 2,
  };
}

/** Zoom by `factor`, keeping the point (x, y) of the frame where it is. */
export function zoomAbout(view: GraphView, factor: number, x: number, y: number): GraphView {
  const zoom = clampZoom(view.zoom * factor);
  const scale = zoom / view.zoom;
  return { zoom, panX: x - (x - view.panX) * scale, panY: y - (y - view.panY) * scale };
}

/** The frame for the room the page gives it: as wide as that, never taller than 500. */
export function frameSize(available: number): Frame {
  const width = Math.max(200, Math.floor(available));
  return { width, height: Math.min(500, Math.round(width * 0.62)) };
}

/** The node drawn at the point (x, y) of the frame, if any. A node zoomed
 * small is still found within 10 px of its middle. */
export function nodeAt(nodes: GraphNode[], view: GraphView, x: number, y: number): GraphNode | undefined {
  const worldX = (x - view.panX) / view.zoom;
  const worldY = (y - view.panY) / view.zoom;
  return nodes.find((node) => {
    const dx = worldX - node.x;
    const dy = worldY - node.y;
    const reach = Math.max(node.radius + 5, 10 / view.zoom);
    return dx * dx + dy * dy < reach * reach;
  });
}
