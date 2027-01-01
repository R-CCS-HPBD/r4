/**
 * A Turn as rows (plan section 2.5): the user line, the blocks in arrival
 * order, one footer line. No per-round cell, no bar, no per-notice time.
 */

import { blockDisplayKind, turnsOf } from "../view/selectors";
import type { Block, Turn, TurnUsage } from "../view/types";
import { blockLines, isExpandable, toolRefused } from "./blocks";
import { type RenderCtx, INDENT, expandLevel, glyph, lead, narrowed, shift } from "./context";
import { type ThreadItem, foldItems, foldSummary } from "./fold";
import { formatClock, formatClockSeconds, formatCost, formatElapsed, formatTokens, plural } from "./format";
import { type StateKey, MARK, SEP, turnStatusKey } from "./glyphs";
import { hasWork, isNoteTurn } from "./note";
import { wrapSpans } from "./inline";
import { safeData } from "./safe";
import { type Line, type Row, type Span, jointed, justify, line, pad, span, truncateSpans } from "./spans";
import { USER_CAPS, moreLinesText, windowLines } from "./window";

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

/** The user text as wrapped rows. A long paste goes through its row cap
 * (`window.ts`, audit `chat.md` section C item 12): the turn footer's
 * expand level opens it, as it opens the turn's other detail. */
function userRows(turn: Turn, chips: Span[], ctx: RenderCtx): Span[][] {
  const shown = windowLines(turn.user.split("\n"), expandLevel(ctx, turnFooterId(turn)), USER_CAPS);
  const wrap = (sources: string[]): Span[][] => sources.flatMap((source) => wrapSpans([span(source, "user")], ctx.avail));
  const more = shown.hidden > 0 ? [[span(moreLinesText(shown.hidden), "dim")]] : [];
  const rows = [...wrap(shown.head), ...more, ...wrap(shown.tail)];
  if (chips.length === 0) return rows;
  const last = rows.pop() ?? [];
  return [...rows, ...wrapSpans([...last, ...chips], ctx.avail)];
}

/** `› fit the residuals [picks.csv]`, wrapped under the mark. */
export function userLines(source: Turn, ctx: RenderCtx, previous?: Turn): Line[] {
  const turn = safeData(source);
  const chips = (turn.attachments ?? []).map((name) => span(` [${name}]`, "dim"));
  if (turn.user === "" && chips.length === 0) return [];
  const rows = userRows(turn, chips, ctx);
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
  const head = truncateSpans([lead(ctx, "done"), ...jointed(foldSummary(item.blocks))], ctx.avail);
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

/** How a tool that did not succeed is counted in the footer (UX review
 * 2026-12-30, web-next-rubric-13: `1 tool, 1 failed` under a tick was the
 * user's own "No", and a call policy blocked was a failure too). Each
 * count has its own name and the mark its row has. */
type Unsuccessful = "failed" | "blocked" | "refused";
const UNSUCCESSFUL: readonly Unsuccessful[] = ["failed", "blocked", "refused"];
const UNSUCCESSFUL_KEY: Readonly<Record<Unsuccessful, StateKey>> = { failed: "failed", blocked: "blocked", refused: "blocked" };

function unsuccessful(block: Block, ctx: RenderCtx): Unsuccessful | null {
  if (block.state !== "failed" && block.state !== "blocked") return null;
  return toolRefused(block, ctx) ? "refused" : block.state;
}

/** `5 tools`, then `, ✗ 1 failed`, `, ⊘ 1 blocked`, `, ⊘ 1 refused`. */
function toolsPart(turn: Turn, ctx: RenderCtx): Span[] {
  const tools = turn.blocks.filter((block) => blockDisplayKind(block) === "tool");
  if (tools.length === 0) return [];
  const counts: Record<Unsuccessful, number> = { failed: 0, blocked: 0, refused: 0 };
  for (const block of tools) {
    const name = unsuccessful(block, ctx);
    if (name !== null) counts[name] += 1;
  }
  const marked = UNSUCCESSFUL.filter((name) => counts[name] > 0).flatMap((name) => {
    const key = UNSUCCESSFUL_KEY[name];
    return [span(", ", "dim"), span(`${glyph(ctx, key).text} ${counts[name]} ${name}`, key)];
  });
  return [span(plural(tools.length, "tool", "tools"), "dim"), ...marked];
}

const dimPart = (text: string): Span[] => (text === "" ? [] : [span(text, "dim")]);

/** The footer's parts after the status mark, ` · ` between two. */
function footerParts(turn: Turn, ctx: RenderCtx, previous: Turn | undefined): Span[] {
  // A turn restored from history without message times starts and ends at
  // the load: it has no duration, and `0.0s` would be a false one (audit
  // `chat.md` section C item 2, 2026-12-24).
  const took = (turn.endedAt ?? ctx.now) - turn.startedAt;
  const parts = [
    dimPart(turn.status === "stopped" ? "stopped" : ""),
    dimPart(took > 0 ? formatElapsed(took) : ""),
    toolsPart(turn, ctx),
    ...usageParts(turn.usage).map(dimPart),
    dimPart(changedModel(turn, previous)),
  ].filter((part) => part.length > 0);
  return parts.flatMap((part) => [span(SEP, "dim"), ...part]).slice(1);
}

/** Only a positive, authoritative charge belongs beside the token count. */
function costPart(cost: number | undefined): string {
  return cost !== undefined && cost > 0 ? formatCost(cost) : "";
}

function usageParts(usage: TurnUsage | undefined): string[] {
  if (!usage) return [];
  return [formatTokens(usage.tokIn + usage.tokOut), costPart(usage.cost), usage.cited ? `cited ${usage.cited}` : ""];
}

/** `850ms` under a second, else `1.2s`: the classic `ttft` label. */
function formatTtft(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** `in 20.1k · out 2.9k · ttft 850ms · 3 rounds` (parity row G06). */
function usageLine(usage: TurnUsage | undefined): string {
  if (!usage) return "";
  const rounds = usage.rounds?.length ?? 0;
  return [
    `in ${formatTokens(usage.tokIn)}`,
    `out ${formatTokens(usage.tokOut)}`,
    usage.ttftMs === undefined ? "" : `ttft ${formatTtft(usage.ttftMs)}`,
    rounds > 1 ? `${rounds} rounds` : "",
  ]
    .filter((part) => part !== "")
    .join(SEP);
}

/** The model that answered a turn, when the projection knows it: the
 * `model: <name>` line it appends to the turn's context block at the end of
 * the turn (`project/turn.ts` `closeTurn`). The view contract has no
 * per-turn model field. */
export function turnModel(turn: Pick<Turn, "blocks">): string {
  const context = turn.blocks.find((block) => blockDisplayKind(block) === "context");
  return /^model: (.+)$/m.exec(context?.body ?? "")?.[1]?.trim() ?? "";
}

/** `started 11:14:02 · glm-5.3` (parity row G23): when the turn began and
 * which model answered it. A turn restored from history has no start of
 * its own and no line. */
function originLine(turn: Turn, ctx: RenderCtx): string {
  const timed = turn.endedAt === undefined || turn.endedAt > turn.startedAt;
  const started = timed ? `started ${formatClockSeconds(turn.startedAt, ctx.ui.tzOffsetMin)}` : "";
  return [started, turnModel(turn)].filter((part) => part !== "").join(SEP);
}

function usageDetail(turn: Turn, ctx: RenderCtx): Line[] {
  if (expandLevel(ctx, turnFooterId(turn)) === 0) return [];
  const texts = [usageLine(turn.usage), originLine(turn, ctx)].filter((text) => text !== "");
  return texts.map((text) => ({ spans: truncateSpans([span(`    ${text}`, "dim")], ctx.avail) }));
}

export function turnFooterId(turn: Pick<Turn, "id">): string {
  return `footer:${turn.id}`;
}

/** The model that answered, when it is not the model of the turn before
 * (parity row G23, 2026-12-24: the classic marks an answer another model
 * gave). A word in the footer, not a row: a switch the user made shows
 * once the same way. "" when either turn's model is not known. */
function changedModel(turn: Turn, previous: Turn | undefined): string {
  const model = turnModel(turn);
  const before = previous ? turnModel(previous) : "";
  return model !== "" && before !== "" && model !== before ? model : "";
}

/** What a message without a reply says in place of the tick. */
export const NO_REPLY = "no reply";

/** `└ ✓ 6.7s · 5 tools, ✗ 1 failed · 23.0k tok · $0.012 · cited 1`. Usage
 * belongs to the Turn. A running turn has no footer: the live line has it.
 * Nor has a note (`note.ts`, 2026-12-25), and a message nothing answered
 * (a turn the journal kept after it failed) reads `└ no reply`, untinted:
 * the record does not say that it succeeded. */
export function turnFooterRow(turn: Turn, ctx: RenderCtx, previous?: Turn): Line[] {
  if (turn.status === "running" || isNoteTurn(turn)) return [];
  if (turn.status === "done" && !hasWork(turn)) return [{ spans: truncateSpans([span(`${MARK.turnEnd} ${NO_REPLY}`, "dim")], ctx.avail) }, ...usageDetail(turn, ctx)];
  const spans: Span[] = [span(`${MARK.turnEnd} `, "dim"), glyph(ctx, turnStatusKey(turn.status)), span(" ", "dim"), ...footerParts(turn, ctx, previous)];
  return [{ spans: truncateSpans(spans, ctx.avail) }, ...usageDetail(turn, ctx)];
}

/** Does Enter on the footer show more: the usage and origin lines, or the
 * rest of a long user text. */
function footerOpens(turn: Turn, ctx: RenderCtx): boolean {
  const open: RenderCtx = { ...ctx, ui: { ...ctx.ui, expand: { ...ctx.ui.expand, [turnFooterId(turn)]: 1 } } };
  return usageDetail(turn, open).length > 0 || turn.user.split("\n").length > USER_CAPS.cap;
}

// ── turn, thread ────────────────────────────────────────────────────────────

/** Every row of one turn, in order. `previous` decides the time on the user row. */
export function turnRows(source: Turn, ctx: RenderCtx, previous?: Turn): Row[] {
  const turn = safeData(source);
  const closed = turn.status !== "running";
  const footer = turnFooterRow(turn, ctx, previous);
  return [
    ...placed(userLines(turn, ctx, previous), ctx, { lead: 0 }),
    ...limitedRows(ctx),
    ...foldItems(visibleBlocks(turn, ctx), closed).flatMap((item) => itemRows(item, ctx)),
    ...placed(footer, ctx, { id: turnFooterId(turn), expandable: footerOpens(turn, ctx) }),
  ];
}

export const BLANK: Row = { region: "thread", spans: [] };

/** The turns of the thread on screen, one blank row between two turns. */
export function threadTurnRows(ctx: RenderCtx): Row[] {
  const turns = turnsOf(ctx.view, ctx.ui.taskId);
  return turns.flatMap((turn, index) => {
    const rows = turnRows(turn, ctx, turns[index - 1]);
    return index === 0 ? rows : [BLANK, ...rows];
  });
}
