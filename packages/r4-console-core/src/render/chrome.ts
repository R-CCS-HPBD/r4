/**
 * The fixed rows around the Thread (plan section 2.2): header, live line,
 * composer, page footer, and the welcome of a new session. Three rows idle,
 * four while a turn runs.
 */

import { displayWidth } from "../lib/markdown-wrap";
import { openAsks, runningTurn, tasksOf, turnsOf } from "../view/selectors";
import { tableGet } from "../view/state";
import type { Ask, Block, Task, Turn } from "../view/types";
import { isExpandable } from "./blocks";
import { brandLines, idleRoom } from "./brand";
import { type RenderCtx, glyph, lead } from "./context";
import { formatAgo, formatLiveElapsed, formatTokens } from "./format";
import { MARK, SEP } from "./glyphs";
import { wrapSpans } from "./inline";
import { type Line, type Row, type Span, justify, line, pad, span, spansWidth, truncateSpans } from "./spans";
import { isLiveTask, taskLabel } from "./taskblock";

// ── header ──────────────────────────────────────────────────────────────────

const MAX_DEPTH = 16;

/** The Task and its ancestors, outermost first. */
export function taskChain(ctx: RenderCtx, taskId: string | undefined): Task[] {
  const chain: Task[] = [];
  let id = taskId;
  while (id !== undefined && chain.length < MAX_DEPTH) {
    const task = tableGet(ctx.view.tasks, id);
    if (!task) break;
    chain.unshift(task);
    id = task.parentId;
  }
  return chain;
}

/** `mnagaso@example`: who is signed in and the project they work in, as
 * every header starts (2026-12-14); the project alone without an account,
 * the account alone without a project. */
export function accountProject(account: string | undefined, project: string): string {
  const who = (account ?? "").trim();
  return who !== "" && project !== "" ? `${who}@${project}` : who || project;
}

function headerLeft(ctx: RenderCtx): string {
  const { project, title } = ctx.view.session;
  const chain = taskChain(ctx, ctx.ui.taskId);
  const session = [accountProject(ctx.ui.account, project), title || "new session"].filter((part) => part !== "");
  if (chain.length === 0) return session.join(SEP);
  return [...session, ...chain.map(taskLabel)].join(` ${MARK.crumb} `);
}

/** What runs and what waits in this session: the default header summary. */
export function sessionAttention(ctx: RenderCtx): { running: number; needsYou: number } {
  const turn = runningTurn(ctx.view) ? 1 : 0;
  const tasks = tasksOf(ctx.view).filter((task) => task.state === "running").length;
  return { running: turn + tasks, needsYou: openAsks(ctx.view).length };
}

const SESSION_WORD: Record<string, string> = { idle: "idle", working: "working", needs_you: "needs you", error: "error" };

function quietSpans(ctx: RenderCtx): Span[] {
  const state = ctx.view.session.state;
  return [span(SESSION_WORD[state] ?? state, state === "error" ? "failed" : "dim")];
}

function needsText(count: number): string {
  if (count === 0) return "";
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/** `2 running · 1 needs you` as spans; [] when nothing runs and nothing
 * waits. Every header prints its summary with this (a pane's header too). */
export function attentionSummary(counts: { running: number; needsYou: number }): Span[] {
  const { running, needsYou } = counts;
  const runs = running > 0 ? [span(`${running} running`)] : [];
  const needs = needsYou > 0 ? [span(needsText(needsYou), "needsYou")] : [];
  const between = runs.length + needs.length === 2 ? [span(SEP)] : [];
  return [...runs, ...between, ...needs];
}

function attentionSpans(ctx: RenderCtx): Span[] {
  const summary = attentionSummary(ctx.ui.attention ?? sessionAttention(ctx));
  return summary.length > 0 ? summary : quietSpans(ctx);
}

/** `example · fit residuals` and, at the right, `2 running · 1 needs you`.
 * The summary is never cut before the left side. */
export function headerRow(ctx: RenderCtx): Row {
  const left = [span(` ${headerLeft(ctx)}`, "bold")];
  return { region: "header", spans: justify(left, attentionSpans(ctx), ctx.width) };
}

// ── live line ───────────────────────────────────────────────────────────────

function activeBlock(turn: Turn): Block | undefined {
  return turn.blocks.findLast((block) => block.state === "running" || block.state === "waiting");
}

function taskOf(block: Block | undefined, ctx: RenderCtx): Task | undefined {
  const id = block?.ref?.taskId;
  return id === undefined ? undefined : tableGet(ctx.view.tasks, id);
}

const LIVE_WHAT: Record<string, (block: Block, ctx: RenderCtx) => string> = {
  tool: (block) => (block.tool ? `${block.tool.name} ${block.tool.primaryArg}`.trim() : block.summary),
  thinking: () => "thinking",
  text: () => "writing",
  task: (block, ctx) => {
    const task = taskOf(block, ctx);
    return task ? taskLabel(task) : block.summary;
  },
};

function liveWhat(block: Block | undefined, ctx: RenderCtx): string {
  const build = block && Object.hasOwn(LIVE_WHAT, block.kind) ? LIVE_WHAT[block.kind] : undefined;
  return (block && build ? build(block, ctx) : "") || "working";
}

function descendants(ctx: RenderCtx, root: Task): Task[] {
  const all = tasksOf(ctx.view);
  const inside = new Set([root.id]);
  for (let pass = 0; pass < MAX_DEPTH; pass += 1) {
    for (const task of all) if (task.parentId !== undefined && inside.has(task.parentId)) inside.add(task.id);
  }
  return all.filter((task) => task.id !== root.id && inside.has(task.id));
}

function runningCount(block: Block | undefined, ctx: RenderCtx): string {
  const task = taskOf(block, ctx);
  if (!task) return "";
  const count = descendants(ctx, task).filter((child) => child.state === "running").length;
  return count > 0 ? `${count} running` : "";
}

/** Did this turn start work that outlives it? Then Esc Esc stops the turn only. */
function hasLiveChildren(turn: Turn, ctx: RenderCtx): boolean {
  return turn.blocks.some((block) => {
    const task = taskOf(block, ctx);
    return task !== undefined && isLiveTask(task);
  });
}

interface LiveParts {
  what: string;
  count: string;
  elapsed: string;
  tokens: string;
  stop: string;
}

const STOP = "esc esc stop";
const STOP_TURN_ONLY = "esc esc stops this turn only";

/** `drop` 1 leaves out the tokens, 2 the count too, 3 shortens the stop hint. */
function liveText(parts: LiveParts, drop: number): string {
  const tokens = drop >= 1 ? "" : parts.tokens;
  const count = drop >= 2 ? "" : parts.count;
  const stop = drop >= 3 ? STOP : parts.stop;
  return [parts.what, count, parts.elapsed, tokens, stop].filter((part) => part !== "").join(SEP);
}

/** Under 60 columns the tokens go, then the count, then the label is cut.
 * The elapsed time and a stop hint always stay. */
function liveFit(parts: LiveParts, room: number, width: number): string {
  for (const drop of width < 60 ? [1, 2, 3] : [0, 1, 2, 3]) {
    const text = liveText(parts, drop);
    if (displayWidth(text) <= room) return text;
  }
  const tail = liveText({ ...parts, what: "" }, 3);
  const head = truncateSpans([span(parts.what)], Math.max(1, room - displayWidth(tail) - SEP.length));
  return `${head.map((s) => s.text).join("")}${SEP}${tail}`;
}

function newBelow(ctx: RenderCtx): Span[] {
  const count = ctx.ui.newBelow ?? 0;
  return count > 0 ? [span(`${count} new ${MARK.newBelow}`, "bold")] : [];
}

function waitingRow(block: Block, ctx: RenderCtx): Row {
  const ask = openAsks(ctx.view).find((candidate) => candidate.id === block.ref?.askId);
  const since = ask?.openedAt ?? block.startedAt;
  const text = `waiting for you${SEP}${formatLiveElapsed(ctx.now - since)}`;
  const left = [pad(1), lead(ctx, "needsYou"), span(text)];
  return { region: "live", spans: justify(left, newBelow(ctx), ctx.width) };
}

/** `⠋ read_file data/picks.csv · 7s · 4.1k tok · esc esc stop`: the one row
 * a running turn adds. An Ask that blocks the turn reads `? waiting for you`. */
export function liveLine(ctx: RenderCtx): Row[] {
  const turn = runningTurn(ctx.view, ctx.ui.taskId);
  if (!turn) return [];
  const active = activeBlock(turn);
  if (active?.state === "waiting") return [waitingRow(active, ctx)];
  const parts: LiveParts = {
    what: liveWhat(active, ctx),
    count: runningCount(active, ctx),
    elapsed: formatLiveElapsed(ctx.now - turn.startedAt),
    tokens: ctx.ui.liveTokens === undefined ? "" : formatTokens(ctx.ui.liveTokens),
    stop: hasLiveChildren(turn, ctx) ? STOP_TURN_ONLY : STOP,
  };
  const right = newBelow(ctx);
  const room = ctx.width - 3 - (right.length > 0 ? spansWidth(right) + 1 : 0);
  const left = [pad(1), lead(ctx, "running"), span(liveFit(parts, room, ctx.width))];
  return [{ region: "live", spans: justify(left, right, ctx.width) }];
}

// ── composer ────────────────────────────────────────────────────────────────

/** The composer grows to 8 rows. */
export const COMPOSER_MAX_ROWS = 8;
/** The placeholder never carries status. */
export const PLACEHOLDER = "Message R4…";

function readOnlyTask(ctx: RenderCtx): Task | undefined {
  const task = ctx.ui.taskId === undefined ? undefined : tableGet(ctx.view.tasks, ctx.ui.taskId);
  return task && !task.steerable ? task : undefined;
}

export function composerRows(ctx: RenderCtx): Row[] {
  const readOnly = readOnlyTask(ctx);
  if (readOnly) {
    const word = readOnly.kind === "step" ? "step" : "child";
    return [{ region: "composer", spans: [span(`   read-only ${word}${SEP}esc back`, "dim")] }];
  }
  const input = ctx.ui.input ?? "";
  if (input === "") return [{ region: "composer", spans: [span(` ${MARK.user} `), span(PLACEHOLDER, "dim")] }];
  const rows = input.split("\n").flatMap((source) => wrapSpans([span(source)], Math.max(8, ctx.width - 4)));
  return rows.slice(-COMPOSER_MAX_ROWS).map((spans, index) => ({
    region: "composer" as const,
    spans: [span(index === 0 ? ` ${MARK.user} ` : "   "), ...spans],
  }));
}

// ── page footer ─────────────────────────────────────────────────────────────

function hasTaskBlock(turn: Turn): boolean {
  return turn.blocks.some((block) => block.kind === "task");
}

/** The last word of the footer: `?` opens help from an empty composer. */
export const HELP_KEY = "? help";

/** The two or three keys valid now, when the client names none. */
export function defaultKeys(ctx: RenderCtx, card: Ask | undefined): string[] {
  if (card) return [`1-${card.options.length} or ↑↓ enter`];
  const last = turnsOf(ctx.view, ctx.ui.taskId).at(-1);
  if (!last) return ["^K sessions"];
  if (last.status === "failed") return [". retry", "edit", "details"];
  if (last.status !== "running") return [...detailKey(ctx), "^T tasks"];
  return hasTaskBlock(last) ? ["enter open", "^T tasks"] : [];
}

/** The key that opens every fold, named while the Thread has a block with
 * detail (a tool's call and result, a thought): QA 2026-12-14 found no way
 * to open a tool call, and the key was only on the help page. */
export const DETAIL_KEY = "^O detail";

function detailKey(ctx: RenderCtx): string[] {
  const turns = turnsOf(ctx.view, ctx.ui.taskId);
  return turns.some((turn) => turn.blocks.some(isExpandableDetail)) ? [DETAIL_KEY] : [];
}

/** A block Ctrl+O opens: one with a body or a call under the bar. A Task,
 * an Ask and an Artifact open their own page instead. */
function isExpandableDetail(block: Block): boolean {
  return !OWNED_KINDS.has(block.kind) && isExpandable(block);
}

const OWNED_KINDS: ReadonlySet<string> = new Set(["task", "ask", "artifact"]);

function exceptions(ctx: RenderCtx): string[] {
  const limited = ctx.view.session.detail === "limited" ? ["limited detail (remote)"] : [];
  return [...(ctx.ui.exceptions ?? []), ...limited];
}

function noticePreview(text: string): string {
  return truncateSpans([span(text)], 24).map((part) => part.text).join("");
}

function footerLefts(ctx: RenderCtx): string[] {
  const { model, mode, ctxPct } = ctx.view.session;
  const ctxText = `ctx ${Math.round(ctxPct)}%`;
  const withoutModel = `${mode}${SEP}${ctxText}`;
  const ordinary = [[model, mode, ctxText].filter((part) => part !== "").join(SEP), withoutModel, mode];
  if (!ctx.ui.toast) return ordinary;
  const preview = noticePreview(ctx.ui.toast);
  return [
    `${ctx.ui.toast}${SEP}${withoutModel}`,
    `${ctx.ui.toast}${SEP}${mode}`,
    `${preview}${SEP}${mode}`,
    `${preview}${SEP}${withoutModel}`,
  ];
}

/** Narrower than this, the `/statusline` segment is left out. */
const STATUSLINE_MIN = 4;

/** The user's `/statusline` output after the model, cut to what the
 * widest right side leaves; first of the lefts, so it goes before the
 * keys do. No segment while a toast shows, or with no statusline. */
function withStatusline(ctx: RenderCtx, lefts: string[], right: readonly Span[]): string[] {
  const status = ctx.ui.statusline ?? "";
  if (status === "" || ctx.ui.toast) return lefts;
  const first = lefts[0] ?? "";
  const room = ctx.width - displayWidth(first) - displayWidth(SEP) - spansWidth(right) - 2;
  if (room < STATUSLINE_MIN) return lefts;
  const cut = truncateSpans([span(status)], room)
    .map((part) => part.text)
    .join("");
  return [`${first}${SEP}${cut}`, ...lefts];
}

/** The last resort truncates only the notice: its mode tail stays intact. */
function toastFallback(ctx: RenderCtx, right: readonly Span[]): Span[] {
  const tail = `${SEP}${ctx.view.session.mode}`;
  const fittedRight = truncateSpans(right, ctx.width);
  const room = ctx.width - spansWidth(fittedRight) - displayWidth(tail) - 2;
  const preview = truncateSpans([span(ctx.ui.toast ?? "")], Math.max(0, room));
  return [span(" "), ...preview, span(tail)];
}

function footerRights(ctx: RenderCtx, card: Ask | undefined): Span[][] {
  const warn = exceptions(ctx).map((text) => span(text, "failed"));
  const keys = (ctx.ui.keys ?? defaultKeys(ctx, card)).map((text) => span(text, "dim"));
  const help = span(ctx.ui.help ?? HELP_KEY, "dim");
  const joinedBy = (parts: Span[]) => parts.flatMap((part, index) => (index === 0 ? [part] : [span(SEP, "dim"), part]));
  return [joinedBy([...warn, ...keys, help]), joinedBy([...warn, help]), joinedBy(warn)];
}

interface ToastLayout {
  left: string;
  right: Span[];
  rank: number;
  full: boolean;
}

function betterToastLayout(current: ToastLayout | undefined, full: boolean, rank: number): boolean {
  if (!current) return true;
  if (full !== current.full) return full;
  return rank < current.rank;
}

/** Fit a toast without losing its warning unnecessarily: preserve its full
 * text first, the focus's keys second, and optional model/ctx detail third. */
function toastRow(ctx: RenderCtx, lefts: readonly string[], rights: readonly Span[][]): Row | undefined {
  let best: ToastLayout | undefined;
  for (const [rank, right] of rights.entries()) {
    for (const left of lefts) {
      if (displayWidth(left) + spansWidth(right) + 2 > ctx.width) continue;
      const full = left.startsWith(ctx.ui.toast ?? "");
      if (betterToastLayout(best, full, rank)) best = { left, right, rank, full };
    }
  }
  return best ? { region: "footer", spans: justify([span(` ${best.left}`)], best.right, ctx.width) } : undefined;
}

/** The left and right sides to try, in order. While the composer has the
 * keys the left side is kept longest (the keys go first, then the model).
 * While something else has them (the client names its help key: a card, a
 * list, a viewer) its keys are what the user needs: the model goes first. */
function footerOrder(ctx: RenderCtx, lefts: readonly string[], rights: readonly Span[][]): Array<[string, Span[]]> {
  if (ctx.ui.help === undefined) return lefts.flatMap((left) => rights.map((right): [string, Span[]] => [left, right]));
  return rights.flatMap((right) => lefts.map((left): [string, Span[]] => [left, right]));
}

/** `glm-5.3 · chat · ctx 9%` and, at the right, exceptions, keys, `? help`.
 * Keys go first when the row is narrow, then the model (the other way
 * round while the composer does not have the keys: `footerOrder`); the
 * mode chip and an exception are never cut. */
export function pageFooterRow(ctx: RenderCtx, card?: Ask): Row {
  const rights = footerRights(ctx, card);
  const lefts = withStatusline(ctx, footerLefts(ctx), rights[0] ?? []);
  if (ctx.ui.toast) {
    const row = toastRow(ctx, lefts, rights);
    if (row) return row;
  }
  for (const [left, right] of footerOrder(ctx, lefts, rights)) {
    const fits = displayWidth(left) + spansWidth(right) + 2 <= ctx.width;
    if (fits) return { region: "footer", spans: justify([span(` ${left}`)], right, ctx.width) };
  }
  const right = rights[rights.length - 1] as Span[];
  const last = ctx.ui.toast ? toastFallback(ctx, right) : [span(` ${lefts[lefts.length - 1]}`)];
  return { region: "footer", spans: justify(last, right, ctx.width) };
}

// ── welcome ─────────────────────────────────────────────────────────────────

const WELCOME_KEYS = ["Type to chat", "/ commands", "^K sessions", "^T tasks", "? keys"].join(SEP);

function recentLines(ctx: RenderCtx): Line[] {
  const recent = ctx.ui.recent ?? [];
  if (recent.length === 0) return [];
  const titleWidth = Math.min(28, Math.max(...recent.map((item) => displayWidth(item.title))));
  const rows = recent.map((item) => {
    const title = truncateSpans([span(item.title)], titleWidth);
    const gap = pad(titleWidth - spansWidth(title) + 2);
    const left = [pad(2), glyph(ctx, item.state), span(" "), ...title, gap, span(item.detail, "dim")];
    const ago = item.at === undefined ? [] : [span(formatAgo(ctx.now - item.at), "dim")];
    return { spans: justify(left, ago, ctx.avail) };
  });
  const project = ctx.view.session.project;
  return [{ spans: [] }, line(span(project ? `Recent in ${project}` : "Recent", "bold")), ...rows];
}

/** The idle row that points a new user at the guided tour. */
export const TOUR_HINT = "New here? /tour";
/** The idle row of a console with no backend: what works, what does not. */
export const OFFLINE_WELCOME = "demo: no backend — /tour and /help work, chat is off";

function offlineLines(ctx: RenderCtx): Line[] {
  if (!ctx.ui.offline) return [];
  return wrapSpans([span(OFFLINE_WELCOME)], ctx.avail).map((spans) => ({ spans }));
}

/** `New here? /tour` with the brand, when the Thread has a row for it
 * beside the other `rows`. */
function tourLines(ctx: RenderCtx, rows: number): Line[] {
  if (ctx.ui.brand === undefined || rows + 1 > idleRoom(ctx)) return [];
  return [{ spans: truncateSpans([span(TOUR_HINT, "dim")], ctx.avail) }];
}

/** The only welcome: it is the thread of a session with no turn yet. With
 * `ui.brand` the R4 logo, the tagline and a `/tour` hint come when they
 * fit; the logo goes before the recent sessions do (`brand.ts`). */
export function welcomeLines(ctx: RenderCtx): Line[] {
  const { model, venue } = ctx.view.session;
  const via = venue ? `${model} via ${venue}` : model;
  const name = ["R4", via].filter((part) => part !== "").join(SEP);
  const keys = wrapSpans([span(WELCOME_KEYS, "dim")], ctx.avail).map((spans) => ({ spans }));
  const head = [{ spans: truncateSpans([span(name, "bold")], ctx.avail) }, ...keys, ...offlineLines(ctx)];
  const recent = recentLines(ctx);
  const below = [...head, ...tourLines(ctx, head.length + recent.length), ...recent];
  return [...brandLines(ctx, below.length), ...below];
}
