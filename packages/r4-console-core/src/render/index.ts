/** @r4/console-core/render: the transcript renderer and its row-text builders. */

export * from "./glyphs";
export * from "./spans";
export * from "./format";
export { parseInline, plainInline, wrapSpans, wrapUnder } from "./inline";
export { type MarkdownWidths, barLines, fenceSegments, markdownLines, softWrap } from "./markdown";
export {
  type RecentSession,
  type RenderCtx,
  type ThreadUi,
  INDENT,
  PROSE_MAX,
  expandLevel,
  lastActivity,
  makeCtx,
} from "./context";
export { type BlockBuilder, DETAIL_LINES, blockLines, isExpandable, toolDecision, toolRow } from "./blocks";
export { PEEK_BLOCKS, isLiveTask, isRunTask, taskLabel, taskLines } from "./taskblock";
export { type ThreadItem, FOLD_OVER, foldItems, foldSummary, isFoldable } from "./fold";
export { TIME_GAP_MS, placed, threadTurnRows, turnFooterId, turnFooterRow, turnRows, userLines } from "./turn";
export {
  COMPOSER_MAX_ROWS,
  PLACEHOLDER,
  composerRows,
  defaultKeys,
  headerRow,
  liveLine,
  pageFooterRow,
  sessionAttention,
  taskChain,
  welcomeLines,
} from "./chrome";
export {
  type AskOptionRow,
  CARD_MAX_WIDTH,
  CARD_MIN_ROWS,
  QUEUED_MAX,
  askCard,
  askOptions,
  dockAsk,
  dockRows,
  queuedRows,
  showsCard,
} from "./dock";
export { safeData, safeText } from "./safe";
export { renderLines, renderText, threadRows } from "./lines";
