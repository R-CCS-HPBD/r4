/**
 * A Turn as rows (plan section 2.5): the user line, the blocks in arrival
 * order, one footer line. No per-round cell, no bar, no per-notice time.
 */

import { blockDisplayKind, turnsOf } from "../view/selectors";
import type { Block, Turn, TurnUsage } from "../view/types";
import { blockLines, isExpandable } from "./blocks";
import { type RenderCtx, INDENT, expandLevel, glyph, lead, narrowed, shift } from "./context";
import { type ThreadItem, foldItems, foldSummary } from "./fold";
import { formatClock, formatCost, formatElapsed, formatTokens, plural } from "./format";
import { MARK, SEP, turnStatusKey } from "./glyphs";
import { wrapSpans } from "./inline";
import { safeData } from "./safe";
import { type Line, type Row, type Span, justify, line, pad, span, truncateSpans } from "./spans";

/** The user row shows the time when the gap to the previous turn is longer. */
export const TIME_GAP_MS = 5 * 60_000;

interface Placement {
  /** The block or fold the first row starts. */
  id?: string;
  expandable?: boolean;
  /** Blanks between the gutter and the content. Default: the block indent. */
  lead?: number;
}

/** Lines placed in the Thread: the gutter (the focus bar on a focused
 * block), the indent, then the content. */
export function placed(lines: readonly Line[], ctx: RenderCtx, at: Placement = {}): Row[] {
  const focused = at.id !== undefined && ctx.ui.focus === at.id;
  const before = pad(at.lead ?? INDENT - 1);
  const rows = lines.map((source, index): Row => {
    const gutter = focused && index === 0 ? span(MARK.focus, "bold") : span(" ");
    return { ...source, region: "thread", spans: source.spans.length > 0 ? [gutter, before, ...source.spans] : [] };
  });
  return rows.map((row, index) => (index === 0 ? startOf(row, at) : row));
}

function startOf(row: Row, at: Placement): Row {
  return at.id === undefined ? row : { ...row, id: at.id, expandable: at.expandable ?? false };
}

// ── user ────────────────────────────────────────────────────────────────────

function showsTime(turn: Turn, previous: Turn | undefined): boolean {
  if (!previous) return false;
  return turn.startedAt - (previous.endedAt ?? previous.startedAt) > TIME_GAP_MS;
}

/** `› fit the residuals [picks.csv]`, wrapped under the mark. */
export function userLines(source: Turn, ctx: RenderCtx, previous?: Turn): Line[] {
  const turn = safeData(source);
  const chips = (turn.attachments ?? []).map((name) => span(` [${name}]`, "dim"));
  if (turn.user === "" && chips.length === 0) return [];
  const sources = turn.user.split("\n");
  const rows = sources.flatMap((source, index) => {
    const tail = index === sources.length - 1 ? chips : [];
    return wrapSpans(line(span(source, "user"), ...tail).spans, ctx.avail);
  });
  const lines = rows.map((spans, index) => ({ spans: [span(index === 0 ? `${MARK.user} ` : "  ", "user"), ...spans] }));
  if (!showsTime(turn, previous)) return lines;
  const clock = [span(formatClock(turn.startedAt, ctx.ui.tzOffsetMin), "dim")];
  return [{ spans: justify((lines[0] as Line).spans, clock, ctx.avail + 2) }, ...lines.slice(1)];
}

// ── blocks ──────────────────────────────────────────────────────────────────

const LIMITED_KINDS = new Set(["text", "tool"]);

/** A remote session with limited detail shows text and tool blocks only. */
function visibleBlocks(turn: Turn, ctx: RenderCtx): Block[] {
  if (ctx.view.session.detail !== "limited") return turn.blocks;
  return turn.blocks.filter((block) => LIMITED_KINDS.has(blockDisplayKind(block)));
}

function limitedRows(ctx: RenderCtx): Row[] {
  if (ctx.view.session.detail !== "limited") return [];
  return placed([line(span(`${MARK.note} limited detail (remote)`, "dim"))], ctx);
}

function blockRows(block: Block, ctx: RenderCtx): Row[] {
  return placed(blockLines(block, ctx), ctx, { id: block.id, expandable: isExpandable(block) });
}

/** `✓ 9 tools · 3 reads · 2 searches`; open, the tool rows follow under it. */
function foldRows(item: ThreadItem & { fold: true }, ctx: RenderCtx): Row[] {
  const head = truncateSpans([lead(ctx, "done"), span(foldSummary(item.blocks))], ctx.avail);
  const rows = placed([{ spans: head }], ctx, { id: item.id, expandable: true });
  if (expandLevel(ctx, item.id) === 0) return rows;
  const inner = narrowed(ctx, 2);
  const tools = item.blocks.flatMap((block) =>
    placed(shift(blockLines(block, inner), 2), ctx, { id: block.id, expandable: isExpandable(block) }),
  );
  return [...rows, ...tools];
}

function itemRows(item: ThreadItem, ctx: RenderCtx): Row[] {
  return item.fold ? foldRows(item, ctx) : blockRows(item.block, ctx);
}

// ── footer ──────────────────────────────────────────────────────────────────

function toolsPart(turn: Turn): string {
  const tools = turn.blocks.filter((block) => blockDisplayKind(block) === "tool");
  if (tools.length === 0) return "";
  const failed = tools.filter((block) => block.state === "failed" || block.state === "blocked").length;
  const count = plural(tools.length, "tool", "tools");
  return failed > 0 ? `${count}, ${failed} failed` : count;
}

function usageParts(usage: TurnUsage | undefined): string[] {
  if (!usage) return [];
  return [
    formatTokens(usage.tokIn + usage.tokOut),
    usage.cost === undefined ? "" : formatCost(usage.cost),
    usage.cited ? `cited ${usage.cited}` : "",
  ];
}

function usageDetail(turn: Turn, ctx: RenderCtx): Line[] {
  if (!turn.usage || expandLevel(ctx, turnFooterId(turn)) === 0) return [];
  const text = `in ${formatTokens(turn.usage.tokIn)}${SEP}out ${formatTokens(turn.usage.tokOut)}`;
  return [{ spans: truncateSpans([span(`    ${text}`, "dim")], ctx.avail) }];
}

export function turnFooterId(turn: Pick<Turn, "id">): string {
  return `footer:${turn.id}`;
}

/** `└ ✓ 6.7s · 5 tools, 1 failed · 23.0k tok · $0.012 · cited 1`. Usage
 * belongs to the Turn. A running turn has no footer: the live line has it. */
export function turnFooterRow(turn: Turn, ctx: RenderCtx): Line[] {
  if (turn.status === "running") return [];
  const elapsed = formatElapsed((turn.endedAt ?? ctx.now) - turn.startedAt);
  const word = turn.status === "stopped" ? "stopped" : "";
  const parts = [word, elapsed, toolsPart(turn), ...usageParts(turn.usage)].filter((part) => part !== "");
  const spans: Span[] = [
    span(`${MARK.turnEnd} `, "dim"),
    glyph(ctx, turnStatusKey(turn.status)),
    span(` ${parts.join(SEP)}`, "dim"),
  ];
  return [{ spans: truncateSpans(spans, ctx.avail) }, ...usageDetail(turn, ctx)];
}

// ── turn, thread ────────────────────────────────────────────────────────────

/** Every row of one turn, in order. `previous` decides the time on the user row. */
export function turnRows(source: Turn, ctx: RenderCtx, previous?: Turn): Row[] {
  const turn = safeData(source);
  const closed = turn.status !== "running";
  const footer = turnFooterRow(turn, ctx);
  return [
    ...placed(userLines(turn, ctx, previous), ctx, { lead: 0 }),
    ...limitedRows(ctx),
    ...foldItems(visibleBlocks(turn, ctx), closed).flatMap((item) => itemRows(item, ctx)),
    ...placed(footer, ctx, { id: turnFooterId(turn), expandable: turn.usage !== undefined }),
  ];
}

const BLANK: Row = { region: "thread", spans: [] };

/** The turns of the thread on screen, one blank row between two turns. */
export function threadTurnRows(ctx: RenderCtx): Row[] {
  const turns = turnsOf(ctx.view, ctx.ui.taskId);
  return turns.flatMap((turn, index) => {
    const rows = turnRows(turn, ctx, turns[index - 1]);
    return index === 0 ? rows : [BLANK, ...rows];
  });
}
