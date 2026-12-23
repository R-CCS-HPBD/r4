/**
 * One builder per block kind: the block grammar of plan section 2.5.
 *
 * A builder returns the lines of one block without the thread indent: the
 * folded row first, then the detail when the block is expanded. Failed and
 * blocked tools and errors wrap, they are never cut and never folded.
 */

import { askById, blockDisplayKind } from "../view/selectors";
import { tableGet } from "../view/state";
import type { Ask, Block, ErrorKind, KnownBlockKind } from "../view/types";
import { type RenderCtx, expandLevel, glyph, lead, shift } from "./context";
import { formatElapsed, formatLiveElapsed } from "./format";
import { MARK, SEP, blockStateKey } from "./glyphs";
import { wrapSpans, wrapUnder } from "./inline";
import { barLines, markdownLines } from "./markdown";
import { type Line, type Span, justify, line, span, spansWidth, truncateSpans } from "./spans";
import { safeData } from "./safe";
import { taskLines } from "./taskblock";

/** Lines of a tool's detail shown at the first expand level. */
export const DETAIL_LINES = 20;

export type BlockBuilder = (block: Block, ctx: RenderCtx) => Line[];

export function blockElapsed(block: Block, ctx: RenderCtx): string {
  if (block.endedAt !== undefined) return formatElapsed(block.endedAt - block.startedAt);
  return formatLiveElapsed(ctx.now - block.startedAt);
}

function bodyLines(body: string | undefined): string[] {
  const text = (body ?? "").replace(/\n+$/, "");
  return text === "" ? [] : text.split("\n");
}

/** Lines under the bar: 20 at level 1 with `… N more lines`, all of them
 * at level 2. Long lines continue after `↪`. */
function barSection(all: string[], level: number, ctx: RenderCtx, style: "code" | "dim"): Line[] {
  if (all.length === 0) return [];
  const shown = level >= 2 ? all : all.slice(0, DETAIL_LINES);
  const rows = shift(shown.flatMap((source) => barLines(source, ctx.full - 2, style)), 2);
  const more = all.length - shown.length;
  return more > 0 ? [...rows, line(span(`  ${MARK.more} ${more} more lines`, "dim"))] : rows;
}

/** The detail of an expanded block under the bar: a tool's call (its
 * arguments text, as code; 2026-12-14), then the body, dim. */
export function barDetail(block: Block, ctx: RenderCtx): Line[] {
  const level = expandLevel(ctx, block.id);
  if (level === 0) return [];
  return [...barSection(bodyLines(block.tool?.args), level, ctx, "code"), ...barSection(bodyLines(block.body), level, ctx, "dim")];
}

/** A body as dim wrapped prose, with no line cap. */
function proseDetail(block: Block, ctx: RenderCtx): Line[] {
  if (expandLevel(ctx, block.id) === 0) return [];
  const rows = bodyLines(block.body).flatMap((source) => wrapSpans([span(source, "dim")], ctx.avail - 2));
  return shift(rows.map((spans) => ({ spans })), 2);
}

// ── tool ────────────────────────────────────────────────────────────────────

function toolLabel(block: Block): Span[] {
  if (!block.tool) return [span(block.summary || "tool")];
  return line(span(block.tool.name), span(block.tool.primaryArg ? ` ${block.tool.primaryArg}` : "")).spans;
}

function linkedAsk(block: Block, ctx: RenderCtx): Ask | undefined {
  return block.ref?.askId === undefined ? undefined : askById(ctx.view, block.ref.askId);
}

/** What the user decided about this tool: `approved once`, `rejected: "use
 * venv"`. Empty while the Ask is open or when the tool had none. */
export function toolDecision(block: Block, ctx: RenderCtx): string {
  const ask = linkedAsk(block, ctx);
  if (!ask || ask.state === "open") return "";
  if (ask.state === "expired") return "expired";
  if (block.state === "ok") return block.summary || "approved";
  return ask.note ? `rejected: "${ask.note}"` : "rejected";
}

function toolLive(block: Block, ctx: RenderCtx): Line[] {
  const left = [glyph(ctx, "running"), span(" "), ...toolLabel(block)];
  return [{ spans: justify(left, [span(blockElapsed(block, ctx), "dim")], ctx.avail) }];
}

function toolWaiting(block: Block, ctx: RenderCtx): Line[] {
  return [{ spans: truncateSpans([glyph(ctx, "needsYou"), span(" "), ...toolLabel(block)], ctx.avail) }];
}

function resultSize(block: Block): string {
  const size = block.tool?.resultSize ?? "";
  return size !== "" && block.tool?.truncated ? `≥${size}` : size;
}

function toolDone(block: Block, ctx: RenderCtx): Line[] {
  const decided = toolDecision(block, ctx);
  const head = [glyph(ctx, "done"), span(" "), ...toolLabel(block), span(decided ? ` (${decided})` : "", "dim")];
  const tail = [resultSize(block), blockElapsed(block, ctx)].filter((part) => part !== "");
  const tailSpans = tail.map((part) => span(`${SEP}${part}`, "dim"));
  // The size and the time stay; a tail longer than half the row is cut too.
  const room = Math.max(ctx.avail - spansWidth(tailSpans), Math.floor(ctx.avail / 2));
  return [{ spans: truncateSpans([...truncateSpans(line(...head).spans, room), ...tailSpans], ctx.avail) }];
}

const FAILED_WORD: Record<string, string> = { failed: "failed", blocked: "blocked" };

/** `✗ python_exec fit.py — timeout after 120s`, wrapped, never cut. */
function toolFailed(block: Block, ctx: RenderCtx): Line[] {
  const key = blockStateKey(block.state);
  const decided = toolDecision(block, ctx);
  const why = decided ? ` (${decided})` : ` — ${block.summary || FAILED_WORD[block.state]}`;
  const spans = [...toolLabel(block), span(why, key)];
  return wrapUnder(spans, ctx.avail, lead(ctx, key));
}

function toolStopped(block: Block, ctx: RenderCtx): Line[] {
  const spans = [glyph(ctx, "stopped"), span(" "), ...toolLabel(block), span(`${SEP}stopped`, "dim")];
  return [{ spans: truncateSpans(spans, ctx.avail) }];
}

const TOOL_ROWS: Record<string, BlockBuilder> = {
  running: toolLive,
  waiting: toolWaiting,
  ok: toolDone,
  failed: toolFailed,
  blocked: toolFailed,
  stopped: toolStopped,
};

/** The row of a tool block in its state, then its detail when expanded. */
export function toolRow(source: Block, ctx: RenderCtx): Line[] {
  const block = safeData(source);
  const build = Object.hasOwn(TOOL_ROWS, block.state) ? (TOOL_ROWS[block.state] as BlockBuilder) : toolDone;
  return [...build(block, ctx), ...barDetail(block, ctx)];
}

// ── thinking, text, context, plan, notice ───────────────────────────────────

function lastLine(body: string | undefined): string {
  return bodyLines(body).findLast((source) => source.trim() !== "")?.trim() ?? "";
}

function thinkingLines(block: Block, ctx: RenderCtx): Line[] {
  const elapsed = blockElapsed(block, ctx);
  if (block.state !== "running") {
    return [line(span(`${MARK.thinking} thought ${elapsed}`, "dim")), ...proseDetail(block, ctx)];
  }
  const spans = [span(`${MARK.thinking} thinking ${elapsed}`), span(`  ${lastLine(block.body)}`, "dim")];
  return [{ spans: truncateSpans(spans, ctx.avail) }];
}

function textLines(block: Block, ctx: RenderCtx): Line[] {
  const rows = markdownLines(block.body ?? block.summary, { prose: ctx.avail, full: ctx.full });
  return block.state === "stopped" ? interrupted(rows, ctx) : rows;
}

/** `┄ interrupted` after the partial text, on its own row when the last
 * row has no room or is code. */
function interrupted(rows: Line[], ctx: RenderCtx): Line[] {
  const mark = span(`${MARK.interrupted} interrupted`, "dim");
  const last = rows[rows.length - 1];
  const fits = last !== undefined && last.lang === undefined && spansWidth(last.spans) + 1 + spansWidth([mark]) <= ctx.avail;
  if (!fits) return [...rows, { spans: [mark] }];
  return [...rows.slice(0, -1), { spans: [...last.spans, span(" "), mark] }];
}

function noteLines(text: string, block: Block, ctx: RenderCtx): Line[] {
  const head = wrapUnder([span(text, "dim")], ctx.avail, span(`${MARK.note} `, "dim"));
  return [...head, ...barDetail(block, ctx)];
}

function contextLines(block: Block, ctx: RenderCtx): Line[] {
  return noteLines(`context: ${block.summary}`, block, ctx);
}

/** A notice, and any block of a kind this client does not know. */
function noticeLines(block: Block, ctx: RenderCtx): Line[] {
  return noteLines(block.summary || block.kind, block, ctx);
}

function planLines(block: Block, ctx: RenderCtx): Line[] {
  const head = truncateSpans([span(`${MARK.plan} plan`), span(block.summary ? ` ${block.summary}` : "")], ctx.avail);
  return [{ spans: head }, ...proseDetail(block, ctx)];
}

// ── ask, artifact ───────────────────────────────────────────────────────────

function answerLabel(ask: Ask): string {
  if (ask.state === "expired") return "expired";
  const option = ask.options.find((candidate) => candidate.id === ask.answer);
  return option?.label ?? ask.answer ?? "";
}

function askOptionLines(ask: Ask | undefined, block: Block, ctx: RenderCtx): Line[] {
  if (!ask || expandLevel(ctx, block.id) === 0) return [];
  return ask.options.flatMap((option, index) =>
    wrapUnder([span(option.label, "dim")], ctx.avail, span(`  ${index + 1} `, "dim")),
  );
}

/** `? Which velocity model? → 1-D ak135`. */
function askLines(block: Block, ctx: RenderCtx): Line[] {
  const ask = linkedAsk(block, ctx);
  const open = !ask || ask.state === "open";
  const answer = ask && !open ? ` ${MARK.answer} ${answerLabel(ask)}` : "";
  const mark = open ? lead(ctx, "needsYou") : span("? ", "dim");
  const head = wrapUnder([span(ask?.prompt ?? block.summary), span(answer, "bold")], ctx.avail, mark);
  return [...head, ...askOptionLines(ask, block, ctx)];
}

/** `▤ fit_out/residuals.png · figure`. */
function artifactLines(block: Block, ctx: RenderCtx): Line[] {
  const id = block.ref?.artifactId;
  const artifact = id === undefined ? undefined : tableGet(ctx.view.artifacts, id);
  const title = artifact?.title ?? block.summary;
  const kind = artifact ? `${SEP}${artifact.kind}` : "";
  return [{ spans: truncateSpans([span(`${MARK.artifact} ${title}`), span(kind, "dim")], ctx.avail) }];
}

// ── error ───────────────────────────────────────────────────────────────────

/** Failures are named by type. Only `bridge_exit` may say the bridge failed. */
const ERROR_NAME: Record<ErrorKind, string> = {
  rate_limit: "model rate-limited",
  auth: "sign-in rejected",
  model: "model error",
  timeout: "model timed out",
  tool: "tool failed",
  policy: "blocked by policy",
  bridge_exit: "R4 bridge exited",
};

const SESSION_IS_FINE = "the bridge and your session are fine";

/** The second line: what the failure does not mean. */
const ERROR_HINT: Partial<Record<ErrorKind, string>> = {
  rate_limit: SESSION_IS_FINE,
  model: SESSION_IS_FINE,
  timeout: SESSION_IS_FINE,
};

function retryIn(block: Block, ctx: RenderCtx): string {
  const after = block.error?.retryAfterS;
  if (after === undefined) return "";
  const left = Math.ceil(after - (ctx.now - block.startedAt) / 1000);
  return left > 0 ? `${SEP}retry in ${left}s` : "";
}

function errorHead(block: Block, ctx: RenderCtx): string {
  const kind = block.error?.kind;
  const name = block.summary || (kind ? ERROR_NAME[kind] : "error");
  if (kind === "bridge_exit") return `${name} — enter restarts${SEP}/log details`;
  return `${name}${retryIn(block, ctx)}`;
}

/** `✗ model rate-limited (429) · retry in 17s`, never folded, never cut. */
function errorLines(block: Block, ctx: RenderCtx): Line[] {
  const mark = lead(ctx, "failed");
  const head = wrapUnder([span(errorHead(block, ctx), "failed")], ctx.avail, mark);
  const hint = block.error ? ERROR_HINT[block.error.kind] : undefined;
  const second = hint ? wrapUnder([span(hint, "dim")], ctx.avail, span("  ")) : [];
  return [...head, ...second, ...barDetail(block, ctx)];
}

// ── dispatch ────────────────────────────────────────────────────────────────

const BUILDERS: Record<KnownBlockKind, BlockBuilder> = {
  context: contextLines,
  thinking: thinkingLines,
  text: textLines,
  tool: toolRow,
  plan: planLines,
  task: (block, ctx) => taskLines(block, ctx, blockLines),
  ask: askLines,
  artifact: artifactLines,
  notice: noticeLines,
  error: errorLines,
};

/** The lines of one block. A kind this client does not know is a dim notice.
 * The block is made display-safe (safe.ts), whoever hands it in. */
export function blockLines(source: Block, ctx: RenderCtx): Line[] {
  const block = safeData(source);
  return BUILDERS[blockDisplayKind(block)](block, ctx);
}

const ALWAYS_EXPANDABLE = new Set<KnownBlockKind>(["task", "ask", "artifact"]);

/** Does Enter on this block show more? Text has no fold. */
export function isExpandable(block: Block): boolean {
  const kind = blockDisplayKind(block);
  if (ALWAYS_EXPANDABLE.has(kind)) return true;
  return kind !== "text" && bodyLines(block.body).length + bodyLines(block.tool?.args).length > 0;
}
