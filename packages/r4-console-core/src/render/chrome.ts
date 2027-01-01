/**
 * The fixed rows around the Thread (plan section 2.2): header, live line,
 * composer, page footer, and the welcome of a new session. Three rows idle,
 * four while a turn runs.
 */

import { displayWidth } from "../lib/markdown-wrap";
import { openAsks, runningTurn, tasksOf, turnsOf } from "../view/selectors";
import { tableGet } from "../view/state";
import type { Ask, Block, Task, Turn } from "../view/types";
import { arrowKeys } from "./ascii";
import { isExpandable } from "./blocks";
import { brandLines, idleRoom } from "./brand";
import { PLAN_AGENT_PREFIX } from "../tasks/project";
import { runAtGate } from "../tasks/verbs";
import { type RenderCtx, type ThreadUi, glyph, lead } from "./context";
import { formatAgo, formatLiveElapsed, formatTokens } from "./format";
import { MARK, SEP } from "./glyphs";
import { isIdleThread } from "./note";
import { wrapSpans } from "./inline";
import { type Line, type Row, type Span, jointed, justify, line, pad, span, spansWidth, truncateSpans } from "./spans";
import { isLiveTask, taskLabel } from "./taskblock";

/**
 * What the fixed rows show beside the view (2026-12-24, next-shell parity):
 * facts the view contract does not carry, which the client reads from the
 * bridge's replies (`ThreadUi.chrome`). Every field is optional; without
 * them the rows are as before.
 */
export interface ChromeFacts {
  /** Tokens the context holds now: `ctx 34% · 12.3k` when the footer has
   * room (audit G07). */
  ctxTokens?: number;
  /** After the mode: `(policy)` when the organisation's policy granted
   * autopilot (audit G27, classic `lib/mode-badge.ts`). */
  modeNote?: string;
  /** A `!cmd` runs in the user's shell: the live line is
   * `⠋ ! make test · 12s · ^C stop` (audit G18). The command is the masked
   * echo; `startedAt` is epoch ms. */
  shell?: { command: string; startedAt: number };
}

/**
 * `ThreadUi` with the facts. They ride on the UI state as one more
 * optional field, declared here and not in `context.ts`, because that file
 * is another lane's in the parity wave of 2026-12-24. After the merge the
 * field belongs in `ThreadUi` itself: move it there, and `ChromeUi` and
 * `chromeFacts` go.
 */
export type ChromeUi = ThreadUi & { chrome?: ChromeFacts };

/** The facts of this frame; none given: none shown. */
export function chromeFacts(ctx: RenderCtx): ChromeFacts {
  return (ctx.ui as ChromeUi).chrome ?? {};
}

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
  const gates = tasksOf(ctx.view).filter(runAtGate).length;
  return { running: turn + tasks, needsYou: openAsks(ctx.view).length + gates };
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

/** Before the steps of a run parked at a manual gate. */
const GATE_MARK = "? gate";

/** `2 running · 1 needs you` as spans; [] when nothing runs and nothing
 * waits. Every header prints its summary with this (a pane's header too). */
export function attentionSummary(counts: { running: number; needsYou: number }, progress = ""): Span[] {
  const { running, needsYou } = counts;
  const runs = running > 0 ? [span(`${running} running`)] : [];
  // A gate waits whether or not something else runs (2026-12-25).
  const steps = progress !== "" && (running > 0 || progress.startsWith(GATE_MARK)) ? [span(progress)] : [];
  const needs = needsYou > 0 ? [span(needsText(needsYou), "needsYou")] : [];
  return [runs, steps, needs].filter((part) => part.length > 0).flatMap((part, index) => (index === 0 ? part : [span(SEP), ...part]));
}

function newestOf(tasks: readonly Task[]): Task | undefined {
  return tasks.reduce<Task | undefined>((best, task) => (best === undefined || (task.startedAt ?? 0) >= (best.startedAt ?? 0) ? task : best), undefined);
}

/** `▶ 3/7`: the steps done of the newest running workflow run; "" when
 * none runs or it does not count them. Audit G30 (2026-12-24): the header
 * said `1 running` and not how far. A team-up's or a loop's iteration
 * count is not steps, so it is not shown under the run mark. A run parked
 * at a manual gate reads `? gate 3/7` and goes before any running one
 * (2026-12-25): nothing moves until it is answered. */
export function runProgress(ctx: RenderCtx): string {
  const counted = tasksOf(ctx.view).filter((task) => task.kind === "workflow" && (task.progress?.m ?? 0) > 0);
  const gated = newestOf(counted.filter(runAtGate));
  const shown = gated ?? newestOf(counted.filter((task) => task.state === "running"));
  if (!shown?.progress) return "";
  return `${gated ? GATE_MARK : MARK.run} ${shown.progress.n}/${shown.progress.m}`;
}

function attentionSpans(ctx: RenderCtx): Span[] {
  const summary = attentionSummary(ctx.ui.attention ?? sessionAttention(ctx), runProgress(ctx));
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

/** An agent's title in the live line is cut to this many columns. */
const AGENT_NAME_MAX = 24;
/** At most this many agents are named; the rest are `+N`. */
const AGENT_NAMES = 3;

/** The sub-agents of the session that run now, oldest first. An agent of a
 * plan run is not one: its run's own row counts it. */
function runningAgents(ctx: RenderCtx): Task[] {
  if (ctx.ui.taskId !== undefined) return [];
  return tasksOf(ctx.view)
    .filter((task) => task.kind === "agent" && task.state === "running" && !task.id.startsWith(PLAN_AGENT_PREFIX))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}

function agentName(task: Task): string {
  return truncateSpans([span(task.title.replace(/\s+/gu, " ").trim())], AGENT_NAME_MAX)
    .map((part) => part.text)
    .join("");
}

function agentsCount(agents: readonly Task[]): string {
  return agents.length === 0 ? "" : `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`;
}

/** `2 agents: check the residuals, fit the curve`: the sub-agents that run,
 * seen without opening Tasks (audit AGENT-5, 2026-12-25). The names are the
 * Tasks' own titles. */
function agentsNamed(agents: readonly Task[]): string {
  const names = agents.map(agentName).filter((name) => name !== "");
  const shown = names.slice(0, AGENT_NAMES).join(", ");
  if (shown === "") return agentsCount(agents);
  const more = agents.length - Math.min(names.length, AGENT_NAMES);
  return `${agentsCount(agents)}: ${shown}${more > 0 ? ` +${more}` : ""}`;
}

interface LiveParts {
  what: string;
  count: string;
  /** The running sub-agents with their names, and only counted. */
  agents: string;
  agentsShort: string;
  elapsed: string;
  /** `3 tools`: the tools this turn has finished (audit G24, 2026-12-24). */
  tools: string;
  tokens: string;
  stop: string;
}

const STOP = "esc esc stop";
const STOP_TURN_ONLY = "esc esc stops this turn only";
/** The most `liveText` leaves out. */
const DROP_ALL = 5;

function agentsText(parts: LiveParts, drop: number): string {
  if (drop >= 4 && parts.what !== "") return "";
  return drop >= 3 ? parts.agentsShort : parts.agents;
}

/** `drop` 1 leaves out the tokens, 2 the finished tools too, 3 the names of
 * the running agents (their count stays), 4 both counts (never the agents'
 * when they are the label), 5 shortens the stop hint. */
function liveText(parts: LiveParts, drop: number): string {
  const tokens = drop >= 1 ? "" : parts.tokens;
  const tools = drop >= 2 ? "" : parts.tools;
  const count = drop >= 4 ? "" : parts.count;
  const stop = drop >= DROP_ALL ? STOP : parts.stop;
  return [parts.what, count, agentsText(parts, drop), parts.elapsed, tools, tokens, stop].filter((part) => part !== "").join(SEP);
}

/** Under 60 columns the tokens, the finished tools and the agents' names
 * go, then the counts, then the label is cut. The elapsed time and a stop
 * hint always stay. */
function liveFit(parts: LiveParts, room: number, width: number): string {
  for (const drop of width < 60 ? [3, 4, DROP_ALL] : [0, 1, 2, 3, 4, DROP_ALL]) {
    const text = liveText(parts, drop);
    if (displayWidth(text) <= room) return text;
  }
  const tail = liveText({ ...parts, what: "" }, DROP_ALL);
  const head = truncateSpans([span(parts.what)], Math.max(1, room - displayWidth(tail) - SEP.length));
  return `${head.map((s) => s.text).join("")}${SEP}${tail}`;
}

function newBelow(ctx: RenderCtx): Span[] {
  const count = ctx.ui.newBelow ?? 0;
  return count > 0 ? [span(`${count} new ${MARK.newBelow}`, "bold")] : [];
}

/** `waiting for you · shell_exec · 12s`: the tool that waits for an
 * approval is named (audit G24: the classic line said `awaiting approval:
 * <tool>`); a question names none. The name goes when the row is narrow. */
function waitingRow(block: Block, ctx: RenderCtx): Row {
  const ask = openAsks(ctx.view).find((candidate) => candidate.id === block.ref?.askId);
  const since = ask?.openedAt ?? block.startedAt;
  const right = newBelow(ctx);
  const room = ctx.width - 3 - (right.length > 0 ? spansWidth(right) + 1 : 0);
  const parts = ["waiting for you", block.tool?.name ?? "", formatLiveElapsed(ctx.now - since)];
  const named = parts.filter((part) => part !== "").join(SEP);
  const text = displayWidth(named) <= room ? named : `${parts[0]}${SEP}${parts[2]}`;
  const left = [pad(1), lead(ctx, "needsYou"), span(text)];
  return { region: "live", spans: justify(left, right, ctx.width) };
}

/** `^C stop`: Ctrl+C stops a local `!cmd` before it does anything else. */
export const SHELL_STOP = "^C stop";

/** `⠋ ! make test · 12s · ^C stop`: a command of the user's own shell runs
 * (`ui.chrome.shell`, audit G18). The command is cut, never the stop key. */
function shellRow(ctx: RenderCtx, shell: NonNullable<ChromeFacts["shell"]>): Row {
  const right = newBelow(ctx);
  const tail = `${SEP}${formatLiveElapsed(ctx.now - shell.startedAt)}${SEP}${SHELL_STOP}`;
  const room = ctx.width - 3 - displayWidth(tail) - (right.length > 0 ? spansWidth(right) + 1 : 0);
  const command = truncateSpans([span(`! ${shell.command.split("\n")[0] ?? ""}`)], Math.max(3, room));
  const left = [pad(1), lead(ctx, "running"), ...command, span(tail)];
  return { region: "live", spans: justify(left, right, ctx.width) };
}

function finishedTools(turn: Turn): string {
  const count = turn.blocks.filter((block) => block.kind === "tool" && block.state !== "running" && block.state !== "waiting").length;
  if (count === 0) return "";
  return `${count} ${count === 1 ? "tool" : "tools"}`;
}

/** What runs, and the sub-agents beside it. When the block that runs IS an
 * agent, it is not named twice: alone it is the label, as before; among
 * others the label is the count and the names follow when they fit. */
function whatAndAgents(ctx: RenderCtx, active: Block | undefined): Pick<LiveParts, "what" | "count" | "agents" | "agentsShort"> {
  const agents = runningAgents(ctx);
  const own = taskOf(active, ctx);
  const inside = agents.some((task) => task.id === own?.id);
  const beside = { what: liveWhat(active, ctx), count: runningCount(active, ctx) };
  if (!inside) return { ...beside, agents: agentsNamed(agents), agentsShort: agentsCount(agents) };
  if (agents.length === 1) return { ...beside, agents: "", agentsShort: "" };
  return { what: "", count: "", agents: agentsNamed(agents), agentsShort: agentsCount(agents) };
}

function turnRow(ctx: RenderCtx, turn: Turn, active: Block | undefined): Row {
  const parts: LiveParts = {
    ...whatAndAgents(ctx, active),
    elapsed: formatLiveElapsed(ctx.now - turn.startedAt),
    tools: finishedTools(turn),
    tokens: ctx.ui.liveTokens === undefined ? "" : formatTokens(ctx.ui.liveTokens),
    stop: hasLiveChildren(turn, ctx) ? STOP_TURN_ONLY : STOP,
  };
  const right = newBelow(ctx);
  const room = ctx.width - 3 - (right.length > 0 ? spansWidth(right) + 1 : 0);
  const left = [pad(1), lead(ctx, "running"), span(liveFit(parts, room, ctx.width))];
  return { region: "live", spans: justify(left, right, ctx.width) };
}

/** The key that opens Tasks, in the row of agents that run by themselves. */
export const AGENTS_KEY = "^T tasks";

/** `⠋ 2 agents: check the residuals, fit the curve · 1m12s · ^T tasks`: no
 * turn runs, but sub-agents of an earlier one still do (AGENT-5,
 * 2026-12-25). The row goes when the last of them ends, so an idle session
 * has its three rows as before. */
function agentsRow(ctx: RenderCtx): Row[] {
  const agents = runningAgents(ctx);
  if (agents.length === 0) return [];
  const right = newBelow(ctx);
  const room = ctx.width - 3 - (right.length > 0 ? spansWidth(right) + 1 : 0);
  const since = agents.find((task) => task.startedAt !== undefined)?.startedAt;
  const tail = [since === undefined ? "" : formatLiveElapsed(ctx.now - since), AGENTS_KEY].filter((part) => part !== "").join(SEP);
  const text = [agentsNamed(agents), agentsCount(agents)].map((words) => `${words}${SEP}${tail}`).find((words) => displayWidth(words) <= room) ?? agentsCount(agents);
  return [{ region: "live", spans: justify([pad(1), lead(ctx, "running"), span(text)], right, ctx.width) }];
}

/** `⠋ read_file data/picks.csv · 7s · 2 tools · 4.1k tok · esc esc stop`:
 * the one row a running turn adds. An Ask that blocks the turn reads
 * `? waiting for you`. A local `!cmd` has the row while it runs, turn or
 * not: Ctrl+C stops it first. */
export function liveLine(ctx: RenderCtx): Row[] {
  const shell = ctx.ui.taskId === undefined ? chromeFacts(ctx).shell : undefined;
  if (shell) return [shellRow(ctx, shell)];
  const turn = runningTurn(ctx.view, ctx.ui.taskId);
  if (!turn) return agentsRow(ctx);
  const active = activeBlock(turn);
  return [active?.state === "waiting" ? waitingRow(active, ctx) : turnRow(ctx, turn, active)];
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
    spans: [index === 0 ? promptMark(input) : span("   "), ...spans],
  }));
}

/** The prompt glyph of a `!command` draft (audit G35, 2026-12-24): the
 * line runs in the user's shell, so the row says so before Enter. The
 * classic prompt turned to `!` and took the `!` out of the draft; here the
 * draft keeps its `!` (it is what makes the line a command), so the glyph
 * is the shell's own `$` and the row never reads `! !ls`. */
export const SHELL_MARK = "$";

/** ` › `, or ` $ ` in the running colour while the draft is a shell line. */
export function promptMark(input: string): Span {
  return input.startsWith("!") ? span(` ${SHELL_MARK} `, "running") : span(` ${MARK.user} `);
}

// ── page footer ─────────────────────────────────────────────────────────────

function hasTaskBlock(turn: Turn): boolean {
  return turn.blocks.some((block) => block.kind === "task");
}

/** The last word of the footer: `?` opens help from an empty composer. */
export const HELP_KEY = "? help";

/** The two or three keys valid now, when the client names none. */
export function defaultKeys(ctx: RenderCtx, card: Ask | undefined): string[] {
  if (card) return [`1-${card.options.length} or ${arrowKeys("↑↓", ctx.ui.ascii)} enter`];
  const last = turnsOf(ctx.view, ctx.ui.taskId).at(-1);
  if (!last || isIdleThread(ctx)) return [...detailKey(ctx), "^K sessions"];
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

/**
 * The footer's exceptions in the order they are shown, most severe first
 * (2026-12-24). The client hands them in as plain strings (`ui.exceptions`);
 * a string is matched by how it starts, or for a count (`3 notices`) by how
 * it ends. One that no rule names is drawn as a failure after the failures
 * listed here. A narrow footer shows the first and `+N` (`fitExceptions`);
 * the whole list is on `/status`.
 *
 * `failed`: something is broken, or armed, and the next message is affected.
 * `needsYou`: it works, but it is running out or half set up.
 * `dim`: a fact to keep in mind (a worktree in use, notices not read yet).
 */
export const EXCEPTION_ORDER: ReadonlyArray<{ starts?: string; ends?: string; style: Span["style"] }> = [
  { starts: "✗ bridge down", style: "failed" },
  { starts: "offline", style: "failed" },
  { starts: "gateway unreachable", style: "failed" },
  { starts: "umrs down", style: "failed" },
  { starts: "hpc down", style: "failed" },
  { starts: "signed out", style: "failed" },
  { starts: "venue failed", style: "failed" },
  { starts: "venue paused", style: "needsYou" },
  { starts: "lease ", style: "needsYou" },
  { starts: "sandbox unavailable", style: "failed" },
  { starts: "sandbox off", style: "failed" },
  { starts: "web: no search", style: "needsYou" },
  { starts: "web:", style: "failed" },
  { starts: "armed", style: "failed" },
  { starts: "workflow arm on", style: "failed" },
  { starts: "limited detail", style: "failed" },
  { starts: "wt:", style: "dim" },
  { starts: "coding", style: "dim" },
  { ends: " notices", style: "dim" },
  { ends: " notice", style: "dim" },
];

/** The first rule that is only a fact (`dim`): a string no rule names
 * ranks just before it, after every named failure. */
const UNNAMED_RANK = EXCEPTION_ORDER.findIndex((rule) => rule.style === "dim") - 0.5;

function ruleMatches(rule: (typeof EXCEPTION_ORDER)[number], text: string): boolean {
  return rule.starts !== undefined ? text.startsWith(rule.starts) : text.endsWith(rule.ends ?? "\u0000");
}

function exceptionRank(text: string): number {
  const at = EXCEPTION_ORDER.findIndex((rule) => ruleMatches(rule, text));
  return at === -1 ? UNNAMED_RANK : at;
}

function exceptionSpan(text: string): Span {
  return span(text, EXCEPTION_ORDER.find((rule) => ruleMatches(rule, text))?.style ?? "failed");
}

/** The exceptions of this frame, most severe first (a stable sort: two of
 * one rank keep the order the client gave). */
export function exceptions(ctx: RenderCtx): string[] {
  const limited = ctx.view.session.detail === "limited" ? ["limited detail (remote)"] : [];
  const ranked = [...(ctx.ui.exceptions ?? []), ...limited].map((text, index) => ({ text, index, rank: exceptionRank(text) }));
  return ranked.sort((a, b) => a.rank - b.rank || a.index - b.index).map((one) => one.text);
}

/** The exceptions as spans: all of them, or the most severe one and `+N`
 * for the rest (`collapsed`), which is what an 80-column footer has room
 * for. */
export function exceptionSpans(ctx: RenderCtx, collapsed: boolean): Span[] {
  const all = exceptions(ctx);
  if (!collapsed || all.length <= 1) return all.map(exceptionSpan);
  return [exceptionSpan(all[0] as string), span(`+${all.length - 1}`, "dim")];
}

function noticePreview(text: string): string {
  return truncateSpans([span(text)], 24).map((part) => part.text).join("");
}

/** `12.3k`: the context's tokens after its share (`ctx 34% · 12.3k`). */
function ctxTokensText(ctx: RenderCtx): string {
  const tokens = chromeFacts(ctx).ctxTokens;
  return tokens !== undefined && tokens > 0 ? formatTokens(tokens).replace(/ tok$/u, "") : "";
}

/** `autopilot (policy)`: the mode and who granted it (`chrome.modeNote`). */
function modeText(ctx: RenderCtx): string {
  const note = chromeFacts(ctx).modeNote ?? "";
  return note === "" ? ctx.view.session.mode : `${ctx.view.session.mode} ${note}`;
}

function footerLefts(ctx: RenderCtx): string[] {
  const { model, ctxPct } = ctx.view.session;
  const mode = modeText(ctx);
  const ctxText = `ctx ${Math.round(ctxPct)}%`;
  const withoutModel = `${mode}${SEP}${ctxText}`;
  // The last resort is the bare mode: its note goes before the mode is cut.
  const bare = mode === ctx.view.session.mode ? [] : [ctx.view.session.mode];
  const ordinary = [[model, mode, ctxText].filter((part) => part !== "").join(SEP), withoutModel, mode, ...bare];
  if (!ctx.ui.toast) return ordinary;
  const preview = noticePreview(ctx.ui.toast);
  return [
    `${ctx.ui.toast}${SEP}${withoutModel}`,
    `${ctx.ui.toast}${SEP}${mode}`,
    `${preview}${SEP}${mode}`,
    `${preview}${SEP}${withoutModel}`,
  ];
}

/** `glm-5.3 · chat · ctx 34% · 12.3k`: the context's tokens after its
 * share, only when the widest right side still fits beside them (audit
 * G07, 2026-12-24: "when there is room"). They are the first thing to go:
 * before a key, before the model. Not while a toast shows. */
function withCtxTokens(ctx: RenderCtx, lefts: string[], right: readonly Span[]): string[] {
  const tokens = ctxTokensText(ctx);
  const first = lefts[0] ?? "";
  if (tokens === "" || ctx.ui.toast || !first.includes("ctx ")) return lefts;
  const wide = `${first}${SEP}${tokens}`;
  return displayWidth(wide) + spansWidth(right) + 2 <= ctx.width ? [wide, ...lefts] : lefts;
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
  const tail = `${SEP}${modeText(ctx)}`;
  const fittedRight = truncateSpans(right, ctx.width);
  const room = ctx.width - spansWidth(fittedRight) - displayWidth(tail) - 2;
  const preview = truncateSpans([span(ctx.ui.toast ?? "")], Math.max(0, room));
  return [span(" "), ...preview, span(tail)];
}

/** `12 new ↓` on the footer while the Thread is scrolled up and no live
 * line is there to carry it (audit G26, 2026-12-24): the turn ended, or
 * none ran, and the tail is still below the screen. */
function idleBelow(ctx: RenderCtx): Span[] {
  return liveLine(ctx).length > 0 ? [] : newBelow(ctx);
}

/** The right sides to try, widest first: every exception, the keys and the
 * help key; then the most severe exception and `+N` (what 80 columns
 * hold); then without the keys; then the exceptions alone. */
function footerRights(ctx: RenderCtx, card: Ask | undefined): Span[][] {
  const below = idleBelow(ctx);
  const keys = (ctx.ui.keys ?? defaultKeys(ctx, card)).map((text) => span(text, "dim"));
  const help = span(ctx.ui.help ?? HELP_KEY, "dim");
  const joinedBy = (parts: Span[]) => parts.flatMap((part, index) => (index === 0 ? [part] : [span(SEP, "dim"), part]));
  const all = exceptionSpans(ctx, false);
  const first = exceptionSpans(ctx, true);
  const rights = [[...all, ...below, ...keys, help], [...first, ...below, ...keys, help], [...first, ...below, help], [...first, ...below], first];
  return rights.map(joinedBy);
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

/** A toast too long for the footer row is at most this many rows above it. */
export const TOAST_ROWS_MAX = 3;

/** The toast has a place on the footer row where none of it is cut. */
function toastFitsWhole(ctx: RenderCtx): boolean {
  const toast = ctx.ui.toast ?? "";
  const rights = footerRights(ctx, undefined);
  const narrowest = rights[rights.length - 1] ?? [];
  return footerLefts(ctx).some((left) => left.startsWith(toast) && displayWidth(left) + spansWidth(narrowest) + 2 <= ctx.width);
}

/**
 * The rows of a toast the footer row cannot hold whole (2026-12-24, left
 * by lane sessions: a command's one-line answer longer than the row was
 * cut with `…` and its end, often the part that says what to do, was
 * never shown). Wrapped at words to the row's width, at most
 * `TOAST_ROWS_MAX` rows; a longer one ends with `…` (the whole text is in
 * `/log`). None when the toast fits the footer row, and none without one.
 *
 * The client draws these rows above the footer row and gives
 * `pageFooterRow` a `ui` without the toast, so the row keeps the model,
 * the mode and the keys; a client that does not call this keeps the cut.
 */
export function toastOverflow(ctx: RenderCtx): Row[] {
  const toast = (ctx.ui.toast ?? "").replace(/\s+/gu, " ").trim();
  if (toast === "" || toastFitsWhole(ctx)) return [];
  const room = Math.max(1, ctx.width - 2);
  const wrapped = wrapSpans([span(toast)], room);
  const shown = wrapped.slice(0, TOAST_ROWS_MAX);
  if (wrapped.length > TOAST_ROWS_MAX) shown[TOAST_ROWS_MAX - 1] = truncateSpans([...(shown[TOAST_ROWS_MAX - 1] as Span[]), span(` ${MARK.more}`)], room);
  return shown.map((spans) => ({ region: "footer", spans: [pad(1), ...spans] }));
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
  const widest = rights[0] ?? [];
  const lefts = withStatusline(ctx, withCtxTokens(ctx, footerLefts(ctx), widest), widest);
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

/** The welcome's key line as the terminal has it. Another client names its
 * own keys in `ui.welcomeKeys` (UX review 2026-12-30, web-next-rubric-05
 * and web-next-persona-14: the web app drew this line, and none of `^K
 * sessions`, `^T tasks`, `? keys` was a key there). */
export const TERMINAL_WELCOME_KEYS: readonly string[] = ["Type to chat", "/ commands", "^K sessions", "^T tasks", "? keys"];

function welcomeKeyLines(ctx: RenderCtx): Line[] {
  const keys = ctx.ui.welcomeKeys ?? TERMINAL_WELCOME_KEYS;
  if (keys.length === 0) return [];
  return wrapSpans([span(keys.join(SEP), "dim")], ctx.avail).map((spans) => ({ spans }));
}

/** The title column of the recent sessions: as wide as the longest title,
 * at most what the details and the ages leave (2026-12-25: it stopped at 28
 * columns on every width), and never under 28. */
function recentTitleWidth(ctx: RenderCtx, recent: NonNullable<RenderCtx["ui"]["recent"]>): number {
  const widest = (texts: string[]): number => Math.max(...texts.map(displayWidth));
  const details = widest(recent.map((item) => item.detail));
  const ages = widest(recent.map((item) => (item.at === undefined ? "" : formatAgo(ctx.now - item.at))));
  const room = Math.max(28, ctx.avail - details - ages - 8);
  return Math.min(room, widest(recent.map((item) => item.title)));
}

function recentLines(ctx: RenderCtx): Line[] {
  const recent = ctx.ui.recent ?? [];
  if (recent.length === 0) return [];
  const titleWidth = recentTitleWidth(ctx, recent);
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

/** The only welcome: it is the thread of a session with no turn yet.
 * `under` rows (the session's notes) stand below it. With
 * `ui.brand` the R4 logo, the tagline and a `/tour` hint come when they
 * fit; the logo goes before the recent sessions do (`brand.ts`). */
export function welcomeLines(ctx: RenderCtx, under = 0): Line[] {
  const { model, venue } = ctx.view.session;
  const via = venue ? `${model} via ${venue}` : model;
  const name = ["R4", via].filter((part) => part !== "").join(SEP);
  const head = [{ spans: truncateSpans(jointed(name, "bold"), ctx.avail) }, ...welcomeKeyLines(ctx), ...offlineLines(ctx)];
  const recent = recentLines(ctx);
  const below = [...head, ...tourLines(ctx, head.length + recent.length + under), ...recent];
  return [...brandLines(ctx, below.length + under), ...below];
}
