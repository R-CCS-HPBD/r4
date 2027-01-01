/**
 * One builder per block kind: the block grammar of plan section 2.5.
 *
 * A builder returns the lines of one block without the thread indent: the
 * folded row first, then the detail when the block is expanded. Failed and
 * blocked tools and errors wrap, they are never cut and never folded.
 */

import { askById, blockDisplayKind } from "../view/selectors";
import { citationNotes, isRetrievedSummary } from "../lib/citation-mark";
import { tableGet } from "../view/state";
import type { Ask, Block, ErrorKind, KnownBlockKind } from "../view/types";
import { type RenderCtx, expandLevel, glyph, lead, shift } from "./context";
import { diffLineStyle, diffStat, diffStatText, isDiffShaped } from "./diff";
import { formatElapsed, formatLiveElapsed } from "./format";
import { MARK, SEP, blockStateKey, stateGlyph } from "./glyphs";
import { wrapSpans, wrapUnder } from "./inline";
import { barLines, markdownLines } from "./markdown";
import { type Line, type Span, type Style, justify, line, quoted, span, spansWidth, truncateSpans } from "./spans";
import { safeData } from "./safe";
import { taskLines } from "./taskblock";
import { TEXT_CAPS, countLines, isCapped, moreLinesText, windowLines } from "./window";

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

/** Lines of a body that are not written for the reader (UX review
 * 2026-12-30, web-next-rubric-26): the instruction the agent adds to a
 * failed tool's result for the model (`[tool_contract:execution_error for
 * 'python_exec' case] Tool execution failed. Do not loop …`), and the count
 * of tool schemas a request carried. The first expand level leaves them
 * out; the second shows the whole body, as it is on the wire. */
const NOT_FOR_THE_READER = [/^\[tool_contract:/, /^\d+ tool schemas in request\b/];

function readerLines(body: string | undefined, level: number): string[] {
  const all = bodyLines(body);
  return level >= 2 ? all : all.filter((source) => !NOT_FOR_THE_READER.some((pattern) => pattern.test(source)));
}

/** How the lines of one bar section are drawn: the style of each line, and
 * the language a client may tokenise them by (`Line.lang`). */
interface BarLook {
  styleOf: (source: string) => Style;
  lang?: string;
}

const CODE_LOOK: BarLook = { styleOf: () => "code" };
const DIM_LOOK: BarLook = { styleOf: () => "dim" };
/** A unified diff: `+`, `-` and `@@` lines in their styles, the rest dim. */
const DIFF_LOOK: BarLook = { styleOf: (source) => diffLineStyle(source) ?? "dim" };

/** Lines under the bar: 20 at level 1 with `… N more lines`, all of them
 * at level 2. Long lines continue after `↪`. */
function barSection(all: string[], level: number, ctx: RenderCtx, look: BarLook): Line[] {
  if (all.length === 0) return [];
  const shown = level >= 2 ? all : all.slice(0, DETAIL_LINES);
  const rows = shift(shown.flatMap((source) => barLines(source, ctx.full - 2, look.styleOf(source), look.lang)), 2);
  const more = all.length - shown.length;
  return more > 0 ? [...rows, line(span(`  ${MARK.more} ${more} more lines`, "dim"))] : rows;
}

/** The language of a tool's call, by the tool's name: what a client
 * tokenises the arguments by (parity row G04, 2026-12-24). The core does
 * not tokenise. */
const CALL_LANG: [RegExp, string][] = [
  [/python|^py_/, "py"],
  [/node|javascript|^js_/, "js"],
  [/shell|bash|command|^exec/, "sh"],
];

function callLook(block: Block): BarLook {
  const name = (block.tool?.name ?? "").toLowerCase();
  const lang = CALL_LANG.find(([pattern]) => pattern.test(name))?.[1];
  return lang === undefined ? CODE_LOOK : { ...CODE_LOOK, lang };
}

/** `error: …`, `Traceback …`, `ValueError: …`. */
const ERROR_LINES = [/^\s*(?:error|traceback|exception|fatal)\b/i, /^\s*[A-Za-z_.]*(?:Error|Exception)\b/];

function isErrorLine(source: string): boolean {
  return ERROR_LINES.some((pattern) => pattern.test(source));
}

/** A result body (G04): a diff in diff styles; a line that names an error
 * in the failed style; everything else dim. */
function resultLook(body: string | undefined): BarLook {
  if (isDiffShaped(body ?? "")) return DIFF_LOOK;
  return { styleOf: (source) => (isErrorLine(source) ? "failed" : "dim") };
}

/** The detail of an expanded block under the bar: a tool's call (its
 * arguments text, as code; 2026-12-14), then the body, dim. */
export function barDetail(block: Block, ctx: RenderCtx): Line[] {
  const level = expandLevel(ctx, block.id);
  if (level === 0) return [];
  const call = barSection(bodyLines(block.tool?.args), level, ctx, callLook(block));
  const result = barSection(readerLines(block.body, level), level, ctx, block.tool ? resultLook(block.body) : DIM_LOOK);
  return [...call, ...result];
}

/** A body as dim wrapped prose, with no line cap. */
function proseDetail(block: Block, ctx: RenderCtx): Line[] {
  if (expandLevel(ctx, block.id) === 0) return [];
  const rows = bodyLines(block.body).flatMap((source) => wrapSpans([quoted(source, "dim")], ctx.avail - 2));
  return shift(rows.map((spans) => ({ spans })), 2);
}

// ── tool ────────────────────────────────────────────────────────────────────

function toolLabel(block: Block): Span[] {
  if (!block.tool) return [span(block.summary || "tool")];
  return line(span(block.tool.name), span(block.tool.primaryArg ? ` ${block.tool.primaryArg}` : "")).spans;
}

/** An Ask that ended without an answer: `dismissed` when the user closed
 * it, `expired` when it ran out or was answered elsewhere. */
function endWord(ask: Ask): string {
  return ask.dismissed === true ? "dismissed" : "expired";
}

function linkedAsk(block: Block, ctx: RenderCtx): Ask | undefined {
  return block.ref?.askId === undefined ? undefined : askById(ctx.view, block.ref.askId);
}

/** What the user decided about this tool: `approved once`, `rejected: "use
 * venv"`. Empty while the Ask is open or when the tool had none. */
export function toolDecision(block: Block, ctx: RenderCtx): string {
  const ask = linkedAsk(block, ctx);
  if (!ask || ask.state === "open") return "";
  if (ask.state === "expired") return endWord(ask);
  if (block.state === "ok") return block.summary || "approved";
  return ask.note ? `rejected: "${ask.note}"` : "rejected";
}

/** Did the user refuse this call: a tool that did not run and whose Ask
 * was answered. The turn footer counts it as `refused`, not as a failure
 * of the tool (UX review 2026-12-30, web-next-rubric-13). */
export function toolRefused(block: Block, ctx: RenderCtx): boolean {
  const ended = block.state === "failed" || block.state === "blocked";
  return ended && toolDecision(block, ctx).startsWith("rejected");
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
  const spans = [span(`${MARK.thinking} `), span(`thinking ${elapsed}`), quoted(`  ${lastLine(block.body)}`, "dim")];
  // G25 (2026-12-24): an open running thought shows its body as it streams.
  return [{ spans: truncateSpans(spans, ctx.avail) }, ...proseDetail(block, ctx)];
}

/** The markdown of a text block, a very long one through its row cap
 * (`window.ts`): head, `… N more lines`, tail. */
function cappedMarkdown(text: string, block: Block, ctx: RenderCtx): Line[] {
  const widths = { prose: ctx.avail, full: ctx.full };
  if (!isCapped(countLines(text), TEXT_CAPS)) return markdownLines(text, widths);
  const shown = windowLines(text.split("\n"), expandLevel(ctx, block.id), TEXT_CAPS);
  const head = markdownLines(shown.head.join("\n"), widths);
  if (shown.hidden === 0) return head;
  const tail = shown.tail.length > 0 ? markdownLines(shown.tail.join("\n"), widths) : [];
  return [...head, line(span(moreLinesText(shown.hidden), "dim")), ...tail];
}

function textLines(block: Block, ctx: RenderCtx): Line[] {
  const rows = cappedMarkdown(block.body ?? block.summary, block, ctx);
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

/** `31/125 tools`: how many tool schemas the request carried. A count for
 * a developer, not a part of the row (web-next-rubric-26). */
const TOOL_COUNT = /^\d+\/\d+ tools$/;

/** `· context: 3 passages · skills code`. A context that holds nothing a
 * reader is shown (the tool count alone, no body) has no row. */
function contextLines(block: Block, ctx: RenderCtx): Line[] {
  const parts = block.summary.split(SEP).filter((part) => part !== "" && !TOOL_COUNT.test(part));
  if (parts.length === 0 && readerLines(block.body, 1).length === 0) return [];
  return noteLines(parts.length > 0 ? `context: ${parts.join(SEP)}` : "context", block, ctx);
}

/** A notice in state `blocked` is a warning (parity row G14, 2026-12-24:
 * the ghost-update warning): the blocked glyph and style, wrapped, never
 * dim. */
function warningLines(block: Block, ctx: RenderCtx): Line[] {
  return wrapUnder([span(block.summary, "blocked")], ctx.avail, lead(ctx, "blocked"));
}

/** A notice, and any block of a kind this client does not know. */
function noticeLines(block: Block, ctx: RenderCtx): Line[] {
  if (block.kind === "notice" && block.state === "blocked") return warningLines(block, ctx);
  return noteLines(block.summary || block.kind, block, ctx);
}

/** One line of a to-do list (parity row G15, 2026-12-24). The projection
 * writes the agent's list as `[x] done`, `[>] in progress`, `[ ] pending`,
 * `[!] cancelled` lines (`project/todos.ts`); here each gets its glyph from
 * the state table, so the ASCII set applies. Any other line is dim prose. */
const TODO_LINE = /^\[([ x>!])\] (.*)$/;

type TodoMark = (ctx: RenderCtx) => Span;

const TODO_MARKS: Readonly<Record<string, [TodoMark, Style | undefined]>> = {
  x: [(ctx) => lead(ctx, "done"), "dim"],
  ">": [() => span(`${MARK.run} `, "running"), "bold"],
  " ": [(ctx) => span(`${stateGlyph("waiting", ctx.ui)} `, "dim"), undefined],
  "!": [(ctx) => lead(ctx, "failed"), "dim"],
};

function todoLine(source: string, ctx: RenderCtx): Line[] {
  const match = TODO_LINE.exec(source);
  const look = match ? TODO_MARKS[match[1] as string] : undefined;
  if (!match || !look) return wrapSpans([quoted(source, "dim")], ctx.avail - 2).map((spans) => ({ spans }));
  return wrapUnder([span(match[2] as string, look[1])], ctx.avail - 2, look[0](ctx));
}

/** `☑ plan 3/6 done · ▶ fit the residuals`; open, the checklist. */
function planLines(block: Block, ctx: RenderCtx): Line[] {
  const head = truncateSpans([span(`${MARK.plan} `), span("plan"), span(block.summary ? ` ${block.summary}` : "")], ctx.avail);
  if (expandLevel(ctx, block.id) === 0) return [{ spans: head }];
  return [{ spans: head }, ...shift(bodyLines(block.body).flatMap((source) => todoLine(source, ctx)), 2)];
}

// ── ask, artifact ───────────────────────────────────────────────────────────

function answerLabel(ask: Ask): string {
  if (ask.state === "expired") return endWord(ask);
  const option = ask.options.find((candidate) => candidate.id === ask.answer);
  return option?.label ?? ask.answer ?? "";
}

function askOptionLines(ask: Ask | undefined, block: Block, ctx: RenderCtx): Line[] {
  if (!ask || expandLevel(ctx, block.id) === 0) return [];
  return ask.options.flatMap((option, index) =>
    wrapUnder([quoted(option.label, "dim")], ctx.avail, span(`  ${index + 1} `, "dim")),
  );
}

/** `? Which velocity model? → 1-D ak135`. */
function askLines(block: Block, ctx: RenderCtx): Line[] {
  const ask = linkedAsk(block, ctx);
  const open = !ask || ask.state === "open";
  const answer = ask && !open ? [span(` ${MARK.answer} `, "bold"), span(answerLabel(ask), "bold")] : [];
  const mark = open ? lead(ctx, "needsYou") : span("? ", "dim");
  const head = wrapUnder([span(ask?.prompt ?? block.summary), ...answer], ctx.avail, mark);
  return [...head, ...askOptionLines(ask, block, ctx)];
}

/** A path cut at the left, so the file name stays: `…/render/blocks.ts`. */
export function cutPathLeft(path: string, width: number): string {
  const chars = Array.from(path);
  if (chars.length <= width) return path;
  return `${MARK.more}${chars.slice(chars.length - Math.max(1, width - 1)).join("")}`;
}

/** `▤ ` and the path, a cut's `…` in a span of its own (`ascii.ts`). */
function pathSpans(path: string): Span[] {
  const cut = path.startsWith(MARK.more);
  return line(span(`${MARK.artifact} `), span(cut ? MARK.more : ""), span(cut ? path.slice(MARK.more.length) : path)).spans;
}

/** The diff lines of an edit's preview: the `---` / `+++` file header is
 * left out, the row above names the file. */
function previewLines(body: string | undefined): string[] {
  return bodyLines(body).filter((source) => !source.startsWith("--- ") && !source.startsWith("+++ "));
}

/** The write tool cuts a long diff (`tools.py` `_format_diff`, 30 lines)
 * and says so in its last line: the counts are then of the part shown. */
const DIFF_CUT = /^…\[diff truncated, \d+ total lines\]$/m;

/** `· +12 −3` after the path; `· edited` for an edit that reported no
 * diff; `and more` when the tool cut the diff. */
function editTail(body: string): Span[] {
  const stat = diffStat(body);
  if (stat.added + stat.removed === 0) return [span(`${SEP}edited`, "dim")];
  const [added, removed] = diffStatText(stat).split(" ") as [string, string];
  const more = DIFF_CUT.test(body) ? [span(" and more", "dim")] : [];
  return [span(SEP, "dim"), span(added, "diffAdd"), span(" "), span(removed, "diffDel"), ...more];
}

/** `▤ src/fit.py · +12 −3`: one file the turn edited (parity row G01,
 * 2026-12-24). The block's `body` is the unified diff of the edit, as the
 * write tool reported it; open, it is drawn under the bar in diff styles.
 * Enter on the row opens the diff viewer (the artifact is of kind `diff`). */
function editLines(block: Block, title: string, ctx: RenderCtx): Line[] {
  const tail = editTail(block.body ?? "");
  const room = Math.max(8, ctx.avail - spansWidth(tail) - 2);
  const head: Line = { spans: [...pathSpans(cutPathLeft(title, room)), ...tail] };
  const level = expandLevel(ctx, block.id);
  return level === 0 ? [head] : [head, ...barSection(previewLines(block.body), level, ctx, DIFF_LOOK)];
}

/** `▤ [S1] picks.csv · citation`, or `· retrieved, not cited` for a
 * passage the turn was shown and the answer did not cite (knowledge row
 * Ci2, 2026-12-24). Open, the passage's preview follows under the bar. */
function citationLines(block: Block, title: string, ctx: RenderCtx): Line[] {
  const word = isRetrievedSummary(block.summary) ? "retrieved, not cited" : "citation";
  const head: Line = { spans: truncateSpans([span(`${MARK.artifact} `), span(title), span(`${SEP}${word}`, "dim")], ctx.avail) };
  const preview = citationNotes(block.body).preview;
  if (preview === "" || expandLevel(ctx, block.id) === 0) return [head];
  const rows = wrapUnder([quoted(preview, "dim")], ctx.avail - 2, span(`${MARK.bar} `, "border"));
  return [head, ...shift(rows, 2)];
}

/** `▤ fit_out/residuals.png · figure`. */
function artifactLines(block: Block, ctx: RenderCtx): Line[] {
  const id = block.ref?.artifactId;
  const artifact = id === undefined ? undefined : tableGet(ctx.view.artifacts, id);
  const title = artifact?.title ?? block.summary;
  if (artifact?.kind === "diff") return editLines(block, title, ctx);
  if (artifact?.kind === "citation") return citationLines(block, title, ctx);
  const kind = artifact ? `${SEP}${artifact.kind}` : "";
  return [{ spans: truncateSpans([span(`${MARK.artifact} `), span(title), span(kind, "dim")], ctx.avail) }];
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

const SESSION_IS_FINE = "R4 and your session are fine";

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

/** The lines under the head, always drawn (parity row G17, audit `chat.md`
 * section C item 10; 2026-12-24): the server's own recovery hint (the
 * block's `body`, and the registry remediation a client appends to it).
 * Until then the hint showed only when the block was opened. The line on
 * what the failure is not stays, after it. */
function hintLines(block: Block, ctx: RenderCtx): Line[] {
  const own = bodyLines(block.body).filter((source) => source.trim() !== "");
  const generic = block.error ? ERROR_HINT[block.error.kind] : undefined;
  const hints = generic ? [...own, generic] : own;
  return hints.flatMap((hint) => wrapUnder([span(hint, "dim")], ctx.avail, span("  ")));
}

/** `✗ model rate-limited (429) · retry in 17s`, never folded, never cut. */
function errorLines(block: Block, ctx: RenderCtx): Line[] {
  const mark = lead(ctx, "failed");
  const head = wrapUnder([span(errorHead(block, ctx), "failed")], ctx.avail, mark);
  return [...head, ...hintLines(block, ctx)];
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

/** Does Enter on this block show more? Text has no fold, but a very long
 * one is drawn through its row cap (`window.ts`). An error shows its hint
 * always, so it has nothing to open. */
export function isExpandable(block: Block): boolean {
  const kind = blockDisplayKind(block);
  if (ALWAYS_EXPANDABLE.has(kind)) return true;
  if (kind === "error") return false;
  if (kind === "text") return isCapped(countLines(block.body ?? block.summary), TEXT_CAPS);
  return bodyLines(block.body).length + bodyLines(block.tool?.args).length > 0;
}
