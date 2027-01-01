/**
 * How the knowledge graph moves and is drawn on its canvas. The view (zoom
 * and pan) comes from companion/graphFit.ts, which reads the sizes used here.
 */

import { LABEL_BASELINE_PX, LABEL_PX, type GraphView } from "../companion/graphFit";
import { typeColor, type GraphEdge, type GraphNode } from "../companion/knowledge";

/** How long the ring around a node that just arrived is drawn. */
export const PULSE_MS = 4500;

/** One step of the layout: nodes closer than 200 push each other apart. */
export function physicsStep(nodes: GraphNode[]): GraphNode[] {
  const next = nodes.map((n) => ({ ...n, x: n.x + n.vx, y: n.y + n.vy }));
  for (let i = 0; i < next.length; i++) {
    for (let j = i + 1; j < next.length; j++) {
      const dx = next[j].x - next[i].x;
      const dy = next[j].y - next[i].y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      if (dist >= 200) continue;
      const force = (200 - dist) * 0.005;
      next[i].vx -= (dx / dist) * force;
      next[i].vy -= (dy / dist) * force;
      next[j].vx += (dx / dist) * force;
      next[j].vy += (dy / dist) * force;
    }
  }
  return next.map((n) => ({ ...n, vx: n.vx * 0.95, vy: n.vy * 0.95 }));
}

export interface DrawState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  hoveredId: string | null;
  selectedNode: GraphNode | null;
  view: GraphView;
  now: number;
}

/**
 * A line width that keeps its size on the screen, as the labels do: drawn in
 * the graph's own units a 1 px edge is a fifth of a pixel at a 21% zoom.
 */
export function screenLine(px: number, zoom: number): number {
  return px / zoom;
}

function drawEdge(ctx: CanvasRenderingContext2D, edge: GraphEdge, state: DrawState): void {
  const src = state.nodes.find((n) => n.id === edge.source);
  const tgt = state.nodes.find((n) => n.id === edge.target);
  if (!src || !tgt) return;
  const hits = [edge.source, edge.target];
  const isHighlighted =
    (state.hoveredId && hits.includes(state.hoveredId)) ||
    (state.selectedNode && hits.includes(state.selectedNode.id));
  ctx.beginPath();
  ctx.moveTo(src.x, src.y);
  ctx.lineTo(tgt.x, tgt.y);
  ctx.strokeStyle = isHighlighted ? "rgba(56,189,248,0.8)" : "rgba(51,65,85,0.6)";
  ctx.lineWidth = screenLine(isHighlighted ? 2 : 1, state.view.zoom);
  ctx.stroke();
}

function isNodeDimmed(state: DrawState, node: GraphNode): boolean {
  if (!state.hoveredId || state.hoveredId === node.id) return false;
  return !state.edges.some(
    (e) =>
      [e.source, e.target].includes(state.hoveredId as string) &&
      [e.source, e.target].includes(node.id),
  );
}

/** Spawn pulse — expanding ring while the node is younger than PULSE_MS. */
function drawPulse(ctx: CanvasRenderingContext2D, node: GraphNode, color: string, state: DrawState): void {
  const { now } = state;
  if (node.bornAt <= 0) return;
  const progress = (now - node.bornAt) / PULSE_MS;
  if (progress < 0 || progress >= 1) return;
  ctx.save();
  ctx.globalAlpha = (1 - progress) * 0.75;
  ctx.beginPath();
  ctx.arc(node.x, node.y, node.radius + 4 + progress * 18, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = screenLine(2, state.view.zoom);
  ctx.stroke();
  ctx.restore();
}

function drawNode(ctx: CanvasRenderingContext2D, node: GraphNode, state: DrawState): void {
  const isHovered = state.hoveredId === node.id;
  const isSelected = state.selectedNode?.id === node.id;
  const isDimmed = isNodeDimmed(state, node);
  const color = typeColor(node.kind);

  ctx.beginPath();
  ctx.arc(node.x, node.y, node.radius * (isHovered || isSelected ? 1.2 : 1), 0, Math.PI * 2);
  ctx.fillStyle = isDimmed ? `${color}30` : color;
  ctx.fill();
  ctx.strokeStyle = isSelected ? "#ffffff" : `${color}80`;
  ctx.lineWidth = screenLine(isSelected ? 2.5 : 1, state.view.zoom);
  ctx.stroke();

  // The label keeps its size on the screen: readable when the view is zoomed out.
  const { zoom } = state.view;
  ctx.font = `${isHovered ? "bold " : ""}${(isDimmed ? LABEL_PX - 2 : LABEL_PX) / zoom}px -apple-system, sans-serif`;
  ctx.fillStyle = isDimmed ? `${color}40` : "#e2e8f0";
  ctx.textAlign = "center" as CanvasTextAlign;
  ctx.fillText(node.label, node.x, node.y + node.radius + LABEL_BASELINE_PX / zoom);
  drawPulse(ctx, node, color, state);
}

export function drawGraph(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, state: DrawState): void {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(state.view.panX, state.view.panY);
  ctx.scale(state.view.zoom, state.view.zoom);
  for (const edge of state.edges) drawEdge(ctx, edge, state);
  for (const node of state.nodes) drawNode(ctx, node, state);
  ctx.restore();
}
