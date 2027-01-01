/**
 * Tool approval — bordered multi-line card, always fully visible (no fold,
 * no click-expand; same visual grammar as the agent question card).
 * ADR-104 D-3: the card offers what the companion's `options` allow — y once,
 * always this session, n reject with feedback, r/Esc reject — and the
 * companion remembers; nothing is auto-answered here.
 *
 * UX review 2026-12-30 (D1): the rows are a marked list (Enter answers the
 * marked row, which starts on "once"); "always this session" is never one
 * letter (`a` marks its row, Enter confirms); text typed at the card is
 * kept for the composer and answers nothing (components/approval-card-keys);
 * a command with rows not shown yet cannot be allowed before it is read.
 *
 * Keys are handled here AND via the global keymap (chat often keeps native
 * focus after Alt-Tab, so KeyTrap alone is not enough).
 */

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { t, fg } from "@opentui/core";
import { actions, activeTab } from "../stores";
import { respondToolApproval } from "../bridge/approval-bridge";
import { palette } from "../themes";
import { truncate } from "../lib/text";
import {
  APPROVAL_ROW_TEXT,
  approvalLegend,
  approvalRows,
  approvalRowsLegend,
  cardOptions,
  feedbackPrompt,
  type ApprovalLegendState,
  type ApprovalOption,
  type ApprovalRow,
} from "../lib/approval-options";
import { approvalGuardId, createApprovalCardKeys } from "./approval-card-keys";
import { chatContentWidth } from "../lib/term-width";
import { cardLineWidth, cardWrapWidth } from "../lib/card-width";
import { KeyTrap, keyTrapInsertChar } from "./key-trap";
import { CLAIM_RANK, claimKeys } from "../keymap/key-claims";
import { overlayCoversCard } from "../keymap/store-claims";
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import {
  APPROVAL_PREVIEW_MAX_ROWS,
  buildApprovalPreview,
  diffFitsBlock,
  diffPreviewRows,
  previewMarker,
  previewRead,
  wrapApprovalRows,
  type ApprovalPreviewRow,
  type PreviewRead,
} from "../lib/approval-preview";
import { Panel } from "../ui/Panel";
import { DiffBlock } from "../ui/DiffBlock";
import { ParallelDiffBlock, preferSideBySide } from "../ui/ParallelDiffBlock";
import { GUTTER_WIDTH } from "../ui/diff-chrome";
import { useTerminalDims } from "../lib/terminal-dims";
import {
  approvalCardRows,
  approvalNeedsTight,
  publishApprovalHintRoom,
  publishApprovalTight,
  tightCardFit,
  type TightCardFit,
} from "../lib/approval-fit";

/** Text cells of one diff line in the card's diff block: the unified block's
 * gutter + sign, or one side-by-side cell's number + sign columns. */
function diffBlockBudget(width: number, sideBySide: boolean): number {
  if (sideBySide) return Math.max(20, Math.floor((width - 1) / 2)) - 7;
  return width - GUTTER_WIDTH - 2;
}

export function ToolApprovalOverlay() {
  const pending = () => activeTab().toolApproval;
  // C1: reject-with-feedback stage — on "no" the overlay flips to a comment input;
  // Enter submits the rejection with the typed feedback queued as the next user
  // turn (deliverFeedback).
  // The global keymap runs first (round 2, 2026-10-17); since plan H-6 it
  // sees this card only through the claims below, never through the stage.
  const [feedbackMode, setFeedbackMode] = createSignal(false);
  const [feedbackText, setFeedbackText] = createSignal("");
  /** The keymap's approval verbs (y / a / n / Enter) land here. In the
   * feedback stage they yield: typed text is feedback, never an approval. */
  const keymapVerb = (key: string): boolean => {
    if (feedbackMode()) return false;
    return keys.onKey(key, key.length === 1 ? key : "");
  };
  /** The card takes keys: one waits, and no overlay with its own letters
   * (help's search, a palette, a picker) is drawn over it. Typed there,
   * y / a / n / Enter are that overlay's text, never an answer (D1). */
  const takesKeys = () => pending() != null && !overlayCoversCard();
  onCleanup(claimKeys("approval-card", ["approval"], takesKeys, { onKey: keymapVerb }));
  // The feedback stage owns Esc (one layer: back to the card) and typed text,
  // unless an overlay is drawn over it: there Esc closes the overlay, and
  // the note typed so far stays (help was discarding it, D3).
  const feedbackTakesKeys = () => feedbackMode() && !overlayCoversCard();
  onCleanup(
    claimKeys("approval-feedback", ["escape", "text"], feedbackTakesKeys, {
      rank: CLAIM_RANK.approvalFeedback,
      onKey: (key) => {
        if (key !== "escape") return false;
        setFeedbackMode(false);
        return true;
      },
    }),
  );
  createEffect(
    on(feedbackMode, (active) => {
      if (!active) setFeedbackText("");
    }),
  );
  const headings = new Map([
    [true, "Reject with feedback"],
    [false, "Tool approval required"],
  ]);

  const sideBySide = () => preferSideBySide(chatContentWidth(0));
  /** A diff the colored block would cut (too long, a line past its column,
   * control characters) goes in the scrolled rows instead, every line of it
   * (w3-py#1: the card showed 30 lines of a write and approved the rest). */
  const diffAsRows = createMemo(() => {
    const diff = pending()?.diff;
    return !!diff && !diffFitsBlock(diff, diffBlockBudget(chatContentWidth(0), sideBySide()));
  });
  /** Every row of the context block, wrapped to the card's real width —
   * nothing is cut (chat#1, 2026-10-21: the card showed 2 lines of a
   * command, each cut at the column, and "y" ran the hidden rest). */
  // Short terminal (item 5): the card's natural height vs the terminal.
  const dims = useTerminalDims();
  /** Text cells of one wrapped command row. Live: a card that waits through
   * a narrowing resize wraps again (the synced width of lib/term-width is
   * not reactive, and the command was cut at the new edge, still approvable). */
  const wrapWidth = createMemo(() => cardWrapWidth(dims().width));
  const basePieces = createMemo((): ApprovalPreviewRow[] => {
    const p = pending();
    if (!p) return [];
    const rows = buildApprovalPreview({ tool: p.tool, description: p.description });
    return wrapApprovalRows(diffAsRows() ? [...rows, ...diffPreviewRows(p.diff!)] : rows, wrapWidth());
  });
  const tight = createMemo(() => {
    const p = pending();
    if (!p) return false;
    return approvalNeedsTight(dims().height, naturalCardRows(p, approvalRows(cardOptions(p)).length, basePieces().length, diffAsRows()));
  });
  createEffect(() => publishApprovalTight(tight()));
  onCleanup(() => publishApprovalTight(false));
  /** Tight cards scroll the diff with the command rows (no inline block). */
  const pieces = createMemo((): ApprovalPreviewRow[] => {
    const diff = pending()?.diff;
    if (!tight() || !diff || diffAsRows()) return basePieces();
    return [...basePieces(), ...wrapApprovalRows(diffPreviewRows(diff), wrapWidth())];
  });
  /** Rows beyond the card's budget: shown in a scroll box + a marker row. */
  const hiddenRows = () => Math.max(0, pieces().length - APPROVAL_PREVIEW_MAX_ROWS);
  const scrolled = () => tight() || hiddenRows() > 0;
  /** How the tight card spends its rows (lib/approval-fit); null when the
   * card has its normal layout. */
  const fit = createMemo(() => tightFitOf(pending(), tight(), dims().height, pieces().length));
  /** The option rows stay while the card has room for them (always in the
   * normal layout; in the tight one while the command leaves them room). */
  const rowsShown = () => fit()?.rowsShown ?? true;
  /** The tight card leaves a row to the hint row under it, so the way to
   * help stays on screen (not in the feedback stage, which needs the rows
   * for its input). */
  const hintRoom = () => !feedbackMode() && (fit()?.hintRow ?? false);
  createEffect(() => publishApprovalHintRoom(hintRoom()));
  onCleanup(() => publishApprovalHintRoom(false));
  let previewScroll: ScrollBoxRenderable | undefined;
  /** What of a scrolled command has been on screen (rubric-13); null until
   * the scroll box is measured. */
  const [read, setRead] = createSignal<PreviewRead | null>(null);
  const measureRead = () => {
    if (!scrolled()) return;
    const next = measuredRead(previewScroll, pieces().length, read());
    if (next) setRead(next);
  };
  /** Rows never shown: none when the command is not scrolled; before the
   * first measurement, everything past the first row counts as unread. */
  const unread = (): number => (scrolled() ? unreadOf(read(), pieces().length) : 0);
  // The wheel scrolls the box without a key: measure on a short timer.
  onMount(() => {
    const timer = setInterval(measureRead, 150);
    onCleanup(() => clearInterval(timer));
  });
  const scrollPreview = (key: string): boolean => {
    if (!previewScroll || !scrolled()) return false;
    const step = scrollSteps(previewScroll.height, rowsShown());
    if (!(key in step)) return false;
    previewScroll.scrollBy(step[key]!);
    measureRead();
    return true;
  };
  const keys = createApprovalCardKeys({
    options: () => options(),
    unread,
    scrollPage: () => void scrollPreview("pagedown"),
    scrollKey: scrollPreview,
    openFeedback: () => setFeedbackMode(true),
    width: () => lineWidth(),
    rowsShown: () => rowsShown(),
  });
  onMount(() => onCleanup(keys.mount()));
  // A new (or closed) approval never inherits the previous card's stage,
  // marked row, hint or read state.
  createEffect(
    on(approvalGuardId, () => {
      setFeedbackMode(false);
      keys.reset();
      setRead(null);
    }),
  );
  // A resize that wraps the command into other rows: what was read is
  // counted in the old rows, so the read state starts again.
  createEffect(on(() => pieces().length, () => setRead(null), { defer: true }));
  /** Text cells of the card's one-line rows (live: a resize re-fits them). */
  const lineWidth = () => cardLineWidth(dims().width);
  const legendState = () => ({ width: lineWidth(), selected: keys.selected(), unread: unread(), total: pieces().length });
  const previewRow = (row: ApprovalPreviewRow) => (
    <box height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text children={t`${row.label ? fg(palette.fgDim)(row.label.padEnd(8)) : "        "}${row.text}`} />
    </box>
  );

  const submitReject = () => {
    // Read first: answering closes the card, and its reset effect clears the text.
    const feedback = feedbackText().trim();
    respondToolApproval("reject");
    if (feedback) deliverFeedback(feedback);
    setFeedbackMode(false);
    setFeedbackText("");
  };

  /** The typed feedback really goes to R4: queued as the next user message
   * behind the running turn (the old "Feedback queued for the assistant"
   * only parked it in the composer — nothing was sent; stabilization sweep
   * 2026-10-21, chat#8). With no turn running it waits in the composer, and
   * the notice says so. */
  const deliverFeedback = (feedback: string) => {
    if (activeTab().chatStreaming) {
      actions.sendChatMessage(feedback);
      actions.sendSystemNotice("rejected — your feedback is queued as your next message (sent when this turn ends)");
      return;
    }
    actions.setPendingChatDraft(feedback);
    actions.sendSystemNotice(
      `rejected — your feedback is in the composer, not sent yet (Enter sends it): ${truncate(feedback, chatContentWidth(10))}`,
    );
  };

  /** Feedback input keys: Enter submits the rejection, Esc leaves the stage.
   * Typed text (y/a included) is feedback — never an approval. */
  const handleFeedbackKey = (event: KeyEvent) => {
    if (!feedbackTakesKeys()) return;
    const name = String(event.name ?? "").toLowerCase();
    if (name === "return" || name === "enter") {
      event.preventDefault();
      submitReject();
      return;
    }
    if (name === "escape") {
      event.preventDefault();
      setFeedbackMode(false);
    }
  };

  /** The card's answers (the companion's `options`). */
  const options = (): ApprovalOption[] => {
    const p = pending();
    return p ? cardOptions(p) : [];
  };
  /** Asks waiting behind this card (shown after it is answered). */
  const queued = () => activeTab().toolApprovalQueue?.length ?? 0;

  const handleKey = (event: KeyEvent) => {
    // Under an overlay the key is the overlay's (its trap holds the focus).
    if (!takesKeys()) return;
    if (feedbackMode()) {
      // Leaving the stage clears the typed text (the feedbackMode effect).
      handleFeedbackKey(event);
      event.preventDefault();
      return;
    }
    const name = String(event.name ?? "").toLowerCase();
    if (keys.onKey(name || event.sequence || "", keyTrapInsertChar(event), Boolean(event.ctrl))) event.preventDefault();
  };

  return (
    <Show when={pending()}>
      {/* Bordered multi-line card (agent questions use the same form) — shown
          in full as soon as the approval arrives; nothing to expand. */}
      <Panel
        width="100%"
        accent={palette.statusWarn}
        flexDirection="column"
        gap={0}
        overflow="hidden"
        {...cardFlex(tight())}
        paddingLeft={1}
      >
        <box height={1} width="100%" overflow="hidden">
          <text fg={palette.statusWarn}>
            {`${headings.get(feedbackMode()) ?? "Tool approval required"}${queued() > 0 ? ` · ${queued()} more waiting` : ""}`}
          </text>
        </box>
        {/* ADR-092: which plan agent / team role asks (absent = the lead). */}
        <Show when={pending()!.agent}>
          <box height={1} width="100%" overflow="hidden">
            <text children={t`${fg(palette.fgDim)("agent".padEnd(8))}${pending()!.agent!}`} />
          </box>
        </Show>
        <Show when={pending()!.neverAuto}>
          <box height={1} width="100%" overflow="hidden">
            <text fg={palette.statusWarn}>never auto-approved — you answer this one each time</text>
          </box>
        </Show>
        {/* Fix 2026-10-30: a content fence asks about THIS call — no earlier
            yes or project rule answered it, and y approves this call only. */}
        <Show when={pending()!.fenceReason}>
          <box height={1} width="100%" overflow="hidden">
            <text fg={palette.statusWarn}>{`fenced: ${pending()!.fenceReason} — this call only`}</text>
          </box>
        </Show>
        {/* Full context block ($ cmd / path / args) — no truncation so users
            can actually read the thing they're approving. Past the row budget
            it scrolls in place, and the marker row says how much is below. */}
        <Show when={scrolled()} fallback={<For each={pieces()}>{previewRow}</For>}>
          {/* Tight: as tall as the command, or the rows the card has (≥1). */}
          <scrollbox
            ref={(el: ScrollBoxRenderable) => {
              previewScroll = el;
            }}
            {...previewFlex(fit())}
            minHeight={1}
            width="100%"
            scrollY
            overflow="hidden"
          >
            <For each={pieces()}>{previewRow}</For>
          </scrollbox>
          <Show when={!tight()}>
            <PreviewMarkerRow read={read()} total={pieces().length} width={lineWidth()} />
          </Show>
        </Show>
        {/* Server-computed change preview (opencode EditBody parity): the
            human approves the ACTUAL diff, side-by-side at ≥110 columns. */}
        <Show when={!feedbackMode() && !diffAsRows() && !tight() && pending()!.diff}>
          <Show
            when={sideBySide()}
            fallback={
              <DiffBlock
                content={pending()!.diff!}
                width={chatContentWidth(0)}
                filePath={pending()!.path}
              />
            }
          >
            <ParallelDiffBlock
              content={pending()!.diff!}
              width={chatContentWidth(0)}
              filePath={pending()!.path}
            />
          </Show>
        </Show>
        {/* The answers: a marked list (the mark is a glyph, not colour
            alone); every row names its key first. */}
        <Show when={!feedbackMode() && rowsShown()}>
          <ApprovalOptionRows options={options()} selected={keys.selected()} width={lineWidth()} onRow={keys.confirmRow} />
        </Show>
        {/* One pinned line under the rows: what the arrows and Enter do; on
            a card too short for the rows it names every answer key. A key
            that was not an answer replaces it with the hint (D1). */}
        <Show when={!feedbackMode()}>
          <CardLegendRow hint={keys.hint()} rowsShown={rowsShown()} options={options()} state={legendState()} />
        </Show>
        <KeyTrap focused={!feedbackMode() && takesKeys()} captureText onKeyDown={handleKey} onPaste={keys.onPaste} />
        {/* C1 — feedback stage replaces keys with a textarea */}
        <Show when={feedbackMode()}>
          <box height={1} width="100%" overflow="hidden" marginTop={1}>
            <text fg={palette.accent}>
              {feedbackPrompt(lineWidth())}
            </text>
          </box>
          <box height={1} width="100%" overflow="hidden">
            <input
              placeholder="feedback…"
              value={feedbackText()}
              width="100%"
              focused={feedbackTakesKeys()}
              onInput={setFeedbackText}
              onKeyDown={handleFeedbackKey}
              textColor={palette.fgBright}
              placeholderColor={palette.fgDim}
              backgroundColor={palette.msgUserBg}
            />
          </box>
        </Show>
      </Panel>
    </Show>
  );
}

type PendingApproval = {
  agent?: string;
  neverAuto?: boolean;
  fenceReason?: string;
  diff?: string;
};

/** Info rows above the command: agent, never-auto, fence. */
function extraInfoRows(p: PendingApproval): number {
  return (p.agent ? 1 : 0) + (p.neverAuto ? 1 : 0) + (p.fenceReason ? 1 : 0);
}

/** The card's natural height (lib/approval-fit) for this approval. */
function naturalCardRows(p: PendingApproval, rowCount: number, previewRows: number, diffAsRows: boolean): number {
  return approvalCardRows({
    extraRows: extraInfoRows(p),
    previewRows,
    previewCap: APPROVAL_PREVIEW_MAX_ROWS,
    diffRows: p.diff && !diffAsRows ? p.diff.split("\n").length + 2 : 0,
    rowCount,
  });
}

/** Card box: tight takes its rows and shrinks before it is cut; normal
 * keeps its rows. */
function cardFlex(tight: boolean) {
  return tight
    ? { padding: 0, marginBottom: 0, flexGrow: 0, flexBasis: "auto" as const, flexShrink: 1 }
    : { padding: 1, marginBottom: 1, flexGrow: 0, flexBasis: "auto" as const, flexShrink: 0 };
}

/** Preview scroll: tight is as tall as lib/approval-fit says and gives
 * rows back when the card has fewer; normal is capped. */
function previewFlex(fit: TightCardFit | null) {
  return fit
    ? { height: fit.previewRows, flexGrow: 0, flexBasis: "auto" as const, flexShrink: 1 }
    : { height: APPROVAL_PREVIEW_MAX_ROWS, flexGrow: 0, flexBasis: "auto" as const, flexShrink: 0 };
}

/** The tight card's row plan; null in the normal layout. */
function tightFitOf(
  p: (PendingApproval & Parameters<typeof cardOptions>[0]) | null | undefined,
  tight: boolean,
  termRows: number,
  commandRows: number,
): TightCardFit | null {
  if (!p || !tight) return null;
  return tightCardFit(termRows, approvalRows(cardOptions(p)).length, extraInfoRows(p), commandRows);
}

/** One measurement of the scroll box folded into the read state; null when
 * the box has no size yet or nothing changed. */
function measuredRead(box: ScrollBoxRenderable | undefined, total: number, prev: PreviewRead | null): PreviewRead | null {
  if (!box || box.height <= 0) return null;
  const next = previewRead(box.scrollTop, box.height, total, prev?.seen ?? 0);
  return prev && sameRead(prev, next) ? null : next;
}

function sameRead(a: PreviewRead, b: PreviewRead): boolean {
  return a.first === b.first && a.last === b.last && a.seen === b.seen && a.total === b.total;
}

/** Before the first measurement everything past the first row is unread. */
function unreadOf(read: PreviewRead | null, total: number): number {
  return read ? read.unread : Math.max(0, total - 1);
}

/** Scroll keys of the command rows: a page per PgUp / PgDn; the arrows
 * scroll by one row only when no option rows are there for them to mark. */
function scrollSteps(viewRows: number, rowsShown: boolean): Record<string, number> {
  const page = Math.max(1, Math.round(viewRows) - 1);
  const pages = { pageup: -page, pagedown: page };
  return rowsShown ? pages : { up: -1, down: 1, ...pages };
}

/** The marker under a scrolled command: where the view is, what is unread. */
function PreviewMarkerRow(props: { read: PreviewRead | null; total: number; width: number }) {
  const read = () => props.read ?? previewRead(0, APPROVAL_PREVIEW_MAX_ROWS, props.total);
  return (
    <box height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text fg={read().unread > 0 ? palette.statusWarn : palette.fgDim}>{truncate(previewMarker(read()), props.width)}</text>
    </box>
  );
}

/** The pinned line under the answers: the hint when a key was not an
 * answer, else the legend. */
function CardLegendRow(props: {
  hint: string | null;
  rowsShown: boolean;
  options: readonly ApprovalOption[];
  state: ApprovalLegendState;
}) {
  const loud = () => props.hint !== null || !props.rowsShown;
  return (
    <box height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text fg={loud() ? palette.statusWarn : palette.fgDim}>
        {truncate(props.hint ?? cardLegend(props.rowsShown, props.options, props.state), props.state.width)}
      </text>
    </box>
  );
}

/** The line under the answers: with the rows on screen, what the arrows
 * and Enter do; without them (a very short terminal), every answer key. */
function cardLegend(rowsShown: boolean, options: readonly ApprovalOption[], state: ApprovalLegendState): string {
  return rowsShown ? approvalRowsLegend(state) : approvalLegend(options, state);
}

/** The tight card's one-line key legend (item 5): every offered key, the
 * marked row when it is the standing grant, and the rows not shown yet. */
export function tightLegend(rows: number, options: readonly ApprovalOption[], unread = rows, width = 200): string {
  return approvalLegend(options, { width, unread, total: rows });
}

const ROW_COLOR: Record<ApprovalRow, () => string> = {
  once: () => palette.statusOk,
  always: () => palette.accent,
  feedback: () => palette.statusWarn,
  reject: () => palette.statusErr,
};

/** The answers as a marked list, only the offered ones; `>` marks the row
 * Enter answers, a click answers its row. */
function ApprovalOptionRows(props: {
  options: readonly ApprovalOption[];
  selected: ApprovalRow;
  width: number;
  onRow: (row: ApprovalRow) => void;
}) {
  return (
    <box flexDirection="column" width="100%" marginTop={1} flexShrink={0}>
      <For each={approvalRows(props.options)}>
        {(row) => (
          <box
            height={1}
            width="100%"
            overflow="hidden"
            backgroundColor={row === props.selected ? palette.bgHover : undefined}
            onMouseDown={() => props.onRow(row)}
          >
            <text fg={ROW_COLOR[row]()}>
              {truncate(`${row === props.selected ? ">" : " "} ${APPROVAL_ROW_TEXT[row]}`, props.width)}
            </text>
          </box>
        )}
      </For>
    </box>
  );
}
