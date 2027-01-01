/**
 * Graph view — knowledge graph visualization.
 *
 * Mirrors r4-tui-v3 KnowledgeGraphViewer component. Provides an interactive
 * node-based visualization of the knowledge graph of the selected project
 * (the title bar's Project), drawn on a canvas that follows the page width.
 * The graph is fitted to its frame until the person zooms or moves it.
 */

import { useRef, useEffect, useState, useCallback, type MouseEvent, type RefObject, type WheelEvent } from "react";
import { describeFailure, type Failure } from "../companion/format";
import { fitView, frameSize, nodeAt, zoomAbout, type Frame, type GraphView } from "../companion/graphFit";
import { LoadError, Purpose } from "../components/LoadError";
import { Shell } from "../components/Shell";
import { useSelectedProject } from "../components/useSelectedProject";
import { setSelectedProject } from "../companion/project";
import {
  fetchProjectKnowledgeGraph,
  layoutKnowledgeNodes,
  mapKnowledgeEdges,
  mergeGraphNodes,
  presentTypes,
  typeColor,
  type GraphEdge,
  type GraphNode,
  type KnowledgeGraphPayload,
} from "../companion/knowledge";
import { drawGraph, physicsStep } from "./graphDraw";

/** The size the layout is seeded for; the view fits it to the frame on the page. */
const LAYOUT_W = 800;
const LAYOUT_H = 500;
const FIRST_FRAME: Frame = { width: LAYOUT_W, height: LAYOUT_H };

/** Live growth: poll cadence. */
const POLL_MS = 4000;

/** Fetch lifecycle for the knowledge graph. */
export type LoadState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "empty" }
  | { status: "error"; failure: Failure; retrying?: boolean };

/** What is shown while asking: after a failure and Retry, that failure, marked as asking again. */
export function retryState(state: LoadState, again: boolean): LoadState {
  if (again && state.status === "error") return { ...state, retrying: true };
  return { status: "loading" };
}

/** The line above the graph: what is drawn, or that nothing can be. */
function GraphSummary({ loadState, projectId, newCount, children }: {
  loadState: LoadState;
  projectId: string;
  newCount: number;
  children: React.ReactNode;
}) {
  if (loadState.status === "loading") return <>Loading project knowledge…</>;
  if (loadState.status === "error") return <span style={{ color: "#fca5a5" }}>Unavailable</span>;
  return (
    <>
      {children} · project {projectId}
      {newCount > 0 && <span style={styles.newBadge}>+{newCount} new</span>}
      <span style={styles.liveWrap} title={`Refreshing every ${POLL_MS / 1000}s`}>
        <span style={styles.liveDot} />
        live
      </span>
    </>
  );
}

/** What the frame says while there is no graph to draw: three different displays. */
export function GraphPlaceholder({ loadState, projectId, onRetry }: {
  loadState: LoadState;
  projectId: string;
  onRetry: () => void;
}) {
  if (loadState.status === "error") {
    return <LoadError failure={loadState.failure} onRetry={onRetry} retrying={loadState.retrying} />;
  }
  if (loadState.status === "empty") {
    return (
      <span>
        No knowledge in project “{projectId}” yet.<br />
        Feed files or run a research loop — nodes appear here as the graph builds.
      </span>
    );
  }
  return <span role="status">Loading…</span>;
}
/* ── Hooks ─────────────────────────────────────────────────────────────── */

/**
 * A link with `?project=<id>` selects that project for the console, once:
 * the title bar says which project is shown, and the address does not
 * override what the person picks afterwards.
 */
function useLinkedProject(): void {
  useEffect(() => {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get("project")?.trim();
    if (!linked) return;
    url.searchParams.delete("project");
    window.history.replaceState(window.history.state, "", url.toString());
    setSelectedProject(linked);
  }, []);
}

/** The graph of one project, kept live: polled, and moved by the layout. */
function useKnowledgeGraph(projectId: string) {
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [recentAdds, setRecentAdds] = useState<GraphNode[]>([]);
  /* Poll reads latest nodes without re-arming effects; startedRef marks the
     initial attempt so silent polls never mask a first-load error. */
  const nodesRef = useRef<GraphNode[]>([]);
  const startedRef = useRef(false);
  const shownProject = useRef(projectId);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  /* Project switch: full reset (declared before the polling effect so it
     runs first on the same commit) — no cross-project pulse artifacts. */
  useEffect(() => {
    shownProject.current = projectId;
    nodesRef.current = [];
    startedRef.current = false;
    setNodes([]);
    setEdges([]);
    setRecentAdds([]);
  }, [projectId]);

  /* Existing nodes keep physics positions and newcomers spawn with bornAt
     stamps driving the pulse ring, activity ticker, and '+N new' badge. */
  const show = useCallback((payload: KnowledgeGraphPayload, first: boolean) => {
    const seeded = layoutKnowledgeNodes(payload.nodes ?? [], LAYOUT_W, LAYOUT_H);
    const { merged, added } = mergeGraphNodes(nodesRef.current, seeded, Date.now());
    setNodes(merged);
    setEdges(mapKnowledgeEdges(payload.edges ?? []));
    if (!first && added.length > 0) {
      setRecentAdds((prev) => [...added, ...prev].slice(0, 4));
    }
    setLoadState(seeded.length === 0 ? { status: "empty" } : { status: "ready" });
  }, []);

  /* Live fetch — initial load honors empty/error; silent polls merge. An
     answer for a project that is no longer the selected one is dropped. */
  const load = useCallback(async (again: boolean) => {
    const first = !startedRef.current;
    startedRef.current = true;
    // A retry keeps the failure, and its Retry button, until the answer is here.
    if (first) setLoadState((state) => retryState(state, again));
    const stillShown = () => shownProject.current === projectId;
    try {
      const payload = await fetchProjectKnowledgeGraph(projectId);
      if (stillShown()) show(payload, first);
    } catch (error) {
      /* Silent poll failures keep the last good graph on screen. */
      if (first && stillShown()) {
        setLoadState({
          status: "error",
          failure: describeFailure("The knowledge graph could not be loaded", error),
        });
      }
    }
  }, [projectId, show]);

  /* Ask again after a failed first load: a second failure is shown too. */
  const retry = useCallback(() => {
    startedRef.current = false;
    void load(true);
  }, [load]);

  /* Initial fetch + live polling (paused while the tab is hidden). */
  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (!document.hidden) void load(false);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  /* Physics simulation */
  useEffect(() => {
    const interval = setInterval(() => setNodes(physicsStep), 30);
    return () => clearInterval(interval);
  }, []);

  return { nodes, edges, loadState, recentAdds, retry };
}

/** The frame follows the width the page gives it (companion/graphFit.ts). */
function useFrameSize(): { box: RefObject<HTMLDivElement | null>; frame: Frame } {
  const box = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<Frame>(FIRST_FRAME);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      // 2: the frame's own border.
      const next = frameSize(element.clientWidth - 2);
      setFrame((was) => (was.width === next.width && was.height === next.height ? was : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { box, frame };
}

interface Pointer {
  nodes: GraphNode[];
  view: GraphView;
  onSelect: (node: GraphNode | null) => void;
  onView: (view: GraphView) => void;
}

/** Where on the canvas an event happened, inside its border. */
function pointOf(event: MouseEvent<HTMLCanvasElement>): { x: number; y: number } {
  const canvas = event.currentTarget;
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left - canvas.clientLeft, y: event.clientY - rect.top - canvas.clientTop };
}

/** The wheel zooms where the pointer is; a press selects a node, or starts
 * moving the graph. Either ends the fitting until Fit is pressed. */
function useGraphPointer({ nodes, view, onSelect, onView }: Pointer) {
  const drag = useRef<{ x: number; y: number } | null>(null);
  const release = () => {
    drag.current = null;
  };
  return {
    onWheel: (event: WheelEvent<HTMLCanvasElement>) => {
      const at = pointOf(event);
      onView(zoomAbout(view, event.deltaY > 0 ? 0.9 : 1.1, at.x, at.y));
    },
    onMouseDown: (event: MouseEvent<HTMLCanvasElement>) => {
      const at = pointOf(event);
      const hit = nodeAt(nodes, view, at.x, at.y) ?? null;
      onSelect(hit);
      drag.current = hit ? null : { x: event.clientX, y: event.clientY };
    },
    onMouseMove: (event: MouseEvent<HTMLCanvasElement>) => {
      const from = drag.current;
      if (!from || (event.clientX === from.x && event.clientY === from.y)) return;
      drag.current = { x: event.clientX, y: event.clientY };
      onView({ ...view, panX: view.panX + event.clientX - from.x, panY: view.panY + event.clientY - from.y });
    },
    onMouseUp: release,
    onMouseLeave: release,
  };
}

/* ── Parts ─────────────────────────────────────────────────────────────── */

function ZoomControls({ view, frame, onView, onFit }: {
  view: GraphView;
  frame: Frame;
  onView: (view: GraphView) => void;
  onFit: () => void;
}) {
  const zoomBy = (factor: number) => onView(zoomAbout(view, factor, frame.width / 2, frame.height / 2));
  return (
    <div className="r4-graph-zoom" role="group" aria-label="Zoom">
      <button type="button" className="r4-action" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(0.8)}>
        −
      </button>
      <span style={styles.zoomLabel}>{Math.round(view.zoom * 100)}%</span>
      <button type="button" className="r4-action" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1.25)}>
        +
      </button>
      <button type="button" className="r4-action" title="Show the whole graph in the frame" onClick={onFit}>
        Fit
      </button>
    </div>
  );
}

/** The graph in words: the canvas itself says nothing to a screen reader. */
function NodeList({ nodes }: { nodes: GraphNode[] }) {
  if (nodes.length === 0) return null;
  return (
    <details className="r4-details">
      <summary>Nodes as a list</summary>
      <ul style={styles.nodeList}>
        {presentTypes(nodes).map((kind) => (
          <li key={kind}>
            <span style={styles.legendLabel}>{kind}</span>:{" "}
            {nodes.filter((node) => node.kind === kind).map((node) => node.label).join(", ")}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Node legend — only types actually present get a swatch, each with its name. */
function Legend({ nodes }: { nodes: GraphNode[] }) {
  return (
    <div style={styles.legend}>
      {presentTypes(nodes).map((kind) => (
        <div key={kind} style={styles.legendItem}>
          <span style={{ ...styles.legendDot, backgroundColor: typeColor(kind) }} />
          <span style={styles.legendLabel}>{kind}</span>
        </div>
      ))}
    </div>
  );
}

/** The nodes joined to `selected` by an edge. */
function connectedTo(selected: GraphNode, nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  return edges
    .filter((e) => e.source === selected.id || e.target === selected.id)
    .map((e) => nodes.find((n) => n.id === (e.source === selected.id ? e.target : e.source)))
    .filter(Boolean) as GraphNode[];
}

function NodeDetail({ node, connected }: { node: GraphNode; connected: GraphNode[] }) {
  return (
    <div style={styles.detailPanel}>
      <h3 style={styles.detailTitle}>{node.label}</h3>
      <div style={styles.detailRow}>
        <span style={styles.detailLabel}>Type:</span>
        <span style={{ color: typeColor(node.kind) }}>{node.kind}</span>
      </div>
      <div style={styles.detailRow}>
        <span style={styles.detailLabel}>ID:</span>
        <span style={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{node.id}</span>
      </div>
      {connected.length > 0 && (
        <>
          <div style={styles.detailSectionTitle}>Connections ({connected.length})</div>
          {connected.map((cn) => (
            <div key={cn.id} style={styles.connectionItem}>
              <span style={{ color: typeColor(cn.kind) }}>{cn.label}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Activity ticker — newest arrivals first, keeps the last few spawns visible. */
function Ticker({ adds }: { adds: GraphNode[] }) {
  if (adds.length === 0) return null;
  return (
    <div style={styles.ticker}>
      {adds.slice(0, 3).map((n) => (
        <span key={n.id} style={styles.tickerItem}>
          <span style={{ ...styles.legendDot, backgroundColor: typeColor(n.kind) }} />
          ＋ {n.label}
        </span>
      ))}
    </div>
  );
}

/* ── Main view ─────────────────────────────────────────────────────────── */

export function Graph() {
  const projectId = useSelectedProject();
  // After the line above: its listener is in place when the link selects.
  useLinkedProject();
  const { nodes, edges, loadState, recentAdds, retry } = useKnowledgeGraph(projectId);
  const { box, frame } = useFrameSize();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /* `null`: fitted to the frame. A view of the person's own once they zoom or move. */
  const [ownView, setOwnView] = useState<GraphView | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const view = ownView ?? fitView(nodes, frame);

  const select = (node: GraphNode | null) => {
    setSelectedNode(node);
    setHoveredId(node ? node.id : null);
  };

  /* Another project: its graph starts fitted, with nothing selected. */
  useEffect(() => {
    setOwnView(null);
    setSelectedNode(null);
    setHoveredId(null);
  }, [projectId]);

  /* Render canvas */
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    drawGraph(ctx, canvas, { nodes, edges, hoveredId, selectedNode, view, now: Date.now() });
  }, [nodes, edges, view.zoom, view.panX, view.panY, hoveredId, selectedNode, frame]);

  const pointer = useGraphPointer({ nodes, view, onSelect: select, onView: setOwnView });
  /* Nodes that arrived while this view was open (bornAt set by live polls). */
  const newCount = nodes.reduce((count, n) => count + (n.bornAt > 0 ? 1 : 0), 0);

  return (
    <Shell title="Graph">
      <Purpose>What your project knows: findings, data and methods, and how they connect.</Purpose>
      <div className="r4-graph-bar">
        <span style={styles.nodeCount}>
          <GraphSummary loadState={loadState} projectId={projectId} newCount={newCount}>
            {nodes.length} nodes · {edges.length} edges
          </GraphSummary>
        </span>
        <ZoomControls view={view} frame={frame} onView={setOwnView} onFit={() => setOwnView(null)} />
      </div>
      <Ticker adds={recentAdds} />

      <div className="r4-graph-layout">
        <div ref={box} className="r4-graph-frame">
          {loadState.status === "ready" ? (
            <canvas
              ref={canvasRef}
              width={frame.width}
              height={frame.height}
              className="r4-graph-canvas"
              role="img"
              aria-label={`Knowledge graph of project ${projectId}: ${nodes.length} nodes, ${edges.length} edges. The nodes are listed under the graph.`}
              {...pointer}
              onMouseEnter={() => setHoveredId(null)}
            />
          ) : (
            <div className="r4-graph-canvas r4-graph-empty" style={{ minHeight: frame.height }}>
              <GraphPlaceholder loadState={loadState} projectId={projectId} onRetry={retry} />
            </div>
          )}
          <NodeList nodes={nodes} />
        </div>
        <div className="r4-graph-side">
          <Legend nodes={nodes} />
          {selectedNode && (
            <NodeDetail node={selectedNode} connected={connectedTo(selectedNode, nodes, edges)} />
          )}
        </div>
      </div>
    </Shell>
  );
}

/* ── Styles ────────────────────────────────────────────────────────────── */

const styles: Record<string, React.CSSProperties> = {
  nodeCount: {
    fontSize: "0.8rem",
    color: "#94a3b8",
  },
  nodeList: {
    margin: "0.5rem 0 0",
    paddingLeft: "1.25rem",
    fontSize: "0.8rem",
    color: "#cbd5e1",
  },
  liveWrap: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.3rem",
    marginLeft: "0.75rem",
    color: "#34d399",
    fontSize: "0.7rem",
    textTransform: "uppercase" as const,
    letterSpacing: "0.08em",
  },
  liveDot: {
    width: "7px",
    height: "7px",
    borderRadius: "50%",
    backgroundColor: "#34d399",
    boxShadow: "0 0 6px #34d399",
  },
  newBadge: {
    marginLeft: "0.75rem",
    padding: "0.1rem 0.45rem",
    borderRadius: "999px",
    backgroundColor: "#064e3b",
    color: "#6ee7b7",
    fontWeight: 600,
  },
  ticker: {
    display: "flex",
    gap: "1rem",
    alignItems: "center",
    marginBottom: "0.5rem",
    fontSize: "0.72rem",
    color: "#6ee7b7",
    overflow: "hidden",
  },
  tickerItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.35rem",
    whiteSpace: "nowrap" as const,
  },
  zoomLabel: {
    fontSize: "0.75rem",
    color: "#94a3b8",
    minWidth: "3ch",
    textAlign: "center" as const,
  },
  legend: {
    display: "flex",
    flexDirection: "column" as const,
    gap: "0.375rem",
  },
  legendItem: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  legendDot: {
    width: "10px",
    height: "10px",
    borderRadius: "50%",
    flexShrink: 0,
  },
  legendLabel: {
    fontSize: "0.75rem",
    color: "#94a3b8",
    textTransform: "capitalize" as const,
  },
  detailPanel: {
    backgroundColor: "#1e293b",
    border: "1px solid #334155",
    borderRadius: "8px",
    padding: "1rem",
  },
  detailTitle: {
    fontSize: "0.875rem",
    fontWeight: 700,
    marginBottom: "0.5rem",
    color: "#f1f5f9",
  },
  detailRow: {
    display: "flex",
    gap: "0.5rem",
    marginBottom: "0.25rem",
    fontSize: "0.8rem",
  },
  detailLabel: {
    color: "#64748b",
    minWidth: "5ch",
  },
  detailSectionTitle: {
    fontSize: "0.7rem",
    color: "#64748b",
    textTransform: "uppercase" as const,
    letterSpacing: "0.05em",
    marginTop: "0.75rem",
    marginBottom: "0.375rem",
    borderTop: "1px solid #334155",
    paddingTop: "0.5rem",
  },
  connectionItem: {
    fontSize: "0.8rem",
    padding: "0.25rem 0",
    paddingLeft: "0.5rem",
    borderLeft: "2px solid #334155",
  },
};
