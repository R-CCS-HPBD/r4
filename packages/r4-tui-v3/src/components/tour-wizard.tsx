/**
 * /tour wizard — a step-by-step walkthrough of the product, in chapters.
 * Enter hands the step's command to the composer (you run it — nothing
 * fires hidden), tour advances. CLI-only steps show their shell lines as
 * text. A step that needs a system demo workflow checks the workflow
 * catalog first and says so when the platform does not publish it.
 *
 * Every line is wrapped to the overlay's width (2026-12-04): the fixed
 * 92-column wrap cut the text, the command and the footer on an 80-column
 * terminal.
 *
 * 2027-01-01 (UX review 2026-12-30, tui-next-rubric-24): the box is placed
 * in the chat column (`tourColumn`), not across a docked side column; it
 * is at least 76 columns wide where the column has them, and the body is
 * wrapped once, by paragraph (`tourParagraphs`). The next shell's bare
 * `/tour` walks the short first-run tour (`lib/tour-steps.ts` FIRST_STEPS).
 */

import { For, Show, createEffect, createSignal, on } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import { workspace, actions } from "../stores";
import { umrsWorkflowActions, umrsWorkflowStore } from "../stores/umrs-workflow";
import { isOfflineBackend } from "../lib/console-mode";
import { palette } from "../themes";
import { truncate } from "../lib/text";
import { chatContentWidth } from "../lib/term-width";
import { KeyTrap } from "./key-trap";
import type { KeyEvent } from "@opentui/core";
import {
  DEMO_WORKFLOW_NOTES,
  demoWorkflowAvailability,
  tourChapterPosition,
  tourParagraphs,
  tourStepAt,
  tourStepCount,
  tourProgressBar,
  type DemoWorkflowAvailability,
  type TourStep,
} from "../lib/tour-steps";
import { tourColumn } from "../lib/tour-shell";
import { Floating } from "../ui/Floating";

/** The overlay takes 72% of its column, and at least `MIN_BOX` columns
 * where the column has them; 2 border + 2 padding columns. */
const WIDTH_SHARE = 0.72;
const MIN_BOX = 76;
const BOX_MARGIN = 2;
const CHROME_COLUMNS = 4;
const INDENT = "  ";

/** The box in a column of `columns`: its width, and its left edge. */
export function tourBox(columns: number): { width: number; left: number } {
  const most = Math.max(20, columns - BOX_MARGIN * 2);
  const width = Math.min(most, Math.max(Math.floor(columns * WIDTH_SHARE), MIN_BOX));
  return { width, left: Math.max(0, Math.floor((columns - width) / 2)) };
}

/** Greedy wrap of `parts` joined by `sep` into lines of at most `width`. */
function wrapParts(parts: string[], sep: string, width: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const part of parts) {
    const next = cur ? `${cur}${sep}${part}` : part;
    if (next.length <= width) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = part;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Wrap one line of text at word boundaries. */
function wrap(text: string, width: number): string[] {
  return wrapParts(text.split(" "), " ", width);
}

/** Wrap an indented row; continuation lines sit two columns further in. */
function wrapRow(text: string, width: number): string[] {
  if (text.length <= width - INDENT.length) return [`${INDENT}${text}`];
  const lines = wrap(text, width - INDENT.length * 2);
  return lines.map((line, i) => (i === 0 ? `${INDENT}${line}` : `${INDENT}${INDENT}${line}`));
}

/** What Enter hands over: a slash command, or (first-run tour) a question. */
function offerWords(offered: string): string {
  return offered.startsWith("/") ? "Enter = put command in composer" : "Enter = put this question in the composer";
}

function footerParts(step: TourStep, offered: string, last: boolean): string[] {
  if (offered) return [offerWords(offered), "n next", "b back", "s skip to end", "Esc quit"];
  if (last) return ["Enter/n = close tour", "b back", "Esc quit"];
  const keys = ["Enter/n next", "b back", "s skip to end", "Esc quit"];
  return step.shell ? ["run these in a shell", ...keys] : keys;
}

/** A block of one-row lines in one colour, without gaps between them. */
function Lines(props: { lines: string[]; fg: string; bg?: string; onMouseDown?: () => void }) {
  return (
    <For each={props.lines}>
      {(line) => (
        <box
          height={1}
          width="100%"
          overflow="hidden"
          backgroundColor={props.bg}
          onMouseDown={props.onMouseDown}
        >
          <text fg={props.fg}>{line}</text>
        </box>
      )}
    </For>
  );
}

export interface TourWizardProps {
  /** Reads the workflow catalog into the store (tests pass their own). */
  loadCatalog?: () => Promise<void>;
}

export function TourWizardOverlay(props: TourWizardProps = {}) {
  const index = () => workspace.tourStep;
  const step = () => tourStepAt(index());
  // Counted when read: `/tour hpc` changes the list while the tour is open.
  const count = () => tourStepCount();
  const dims = useTerminalDimensions();
  const box = () => tourBox(tourColumn(dims().width));
  const innerWidth = () => Math.max(20, box().width - CHROME_COLUMNS);

  const isLast = () => index() >= count() - 1;

  // The catalog is read once each time the tour opens; the demo steps then
  // know whether this platform publishes the workflow they name.
  const [catalogLoaded, setCatalogLoaded] = createSignal(false);
  const readCatalog = async () => {
    setCatalogLoaded(false);
    if (isOfflineBackend()) return;
    await (props.loadCatalog ?? umrsWorkflowActions.loadCatalog)();
    setCatalogLoaded(true);
  };
  createEffect(
    on(
      () => workspace.tourOpen,
      (open) => {
        if (open) void readCatalog();
      },
    ),
  );

  const availability = (): DemoWorkflowAvailability => {
    const name = step().requiresWorkflow;
    if (!name) return "available";
    return demoWorkflowAvailability(name, {
      offline: isOfflineBackend(),
      loaded: catalogLoaded(),
      error: catalogLoaded() ? umrsWorkflowStore.lastError : null,
      rows: umrsWorkflowStore.catalog,
    });
  };
  /** The command the step offers: none while the catalog says "missing". */
  const offered = () => (availability() === "missing" ? "" : (step().command ?? "").trim());

  /** n / →: the next step; on the last step it closes the tour, as the
   * footer says ("Enter/n = close tour"; n was a silent no-op there). */
  const next = () => {
    if (isLast()) actions.closeTour();
    else actions.setTourStep(index() + 1);
  };

  const emit = () => {
    const command = offered();
    // A step without a command has nothing to hand over: Enter advances
    // like n (it used to close the tour silently on step 1).
    if (!command) return next();
    // Prepend-era grammar: pending draft lands in the composer untouched
    // (a trailing space stays, so the user types the tail right away).
    actions.setPendingChatDraft(step().command ?? "");
    actions.sendSystemNotice(
      `tour: command "${truncate(command, chatContentWidth(10))}" is in the composer — press Enter to run it`,
    );
    if (!isLast()) actions.setTourStep(index() + 1);
    actions.closeTour();
  };

  const close = () => actions.closeTour();
  const back = () => actions.setTourStep(Math.max(index() - 1, 0));
  const skip = () => actions.setTourStep(count() - 1);
  const KEY_ACTIONS: Record<string, () => void> = {
    escape: close,
    q: close,
    return: emit,
    enter: emit,
    n: next,
    right: next,
    b: back,
    left: back,
    s: skip,
  };

  const handleKey = (event: KeyEvent) => {
    const run = KEY_ACTIONS[event.name ?? ""];
    if (!run) return;
    event.preventDefault();
    run();
  };

  // "step i of n" comes first: a narrow terminal cuts the chapter name last.
  const header = () => {
    const at = tourChapterPosition(index());
    const chapter = at.number > 0 ? `${at.number}. ${at.title}` : at.title;
    return truncate(`tour · step ${Math.min(index() + 1, count())} of ${count()} · ${chapter}`, innerWidth());
  };
  /** The chapter bar shows only when it fits beside the header. */
  const progress = () => {
    const bar = tourProgressBar(index());
    return header().length + bar.length + 1 <= innerWidth() ? bar : "";
  };
  const bodyLines = () => tourParagraphs(step().body).flatMap((line) => wrap(line, innerWidth()));
  const commandLines = () => (offered() ? wrapRow(step().command ?? "", innerWidth()) : []);
  const hintLines = () => {
    const hint = offered() ? step().commandHint : undefined;
    return hint ? wrapRow(`(${hint})`, innerWidth()) : [];
  };
  const shellLines = () => (step().shell ?? []).flatMap((line) => wrapRow(`$ ${line}`, innerWidth()));
  const noteLines = () => {
    const lines = step().since ? wrapRow(`(from ${step().since}: update r4 if the command is unknown)`, innerWidth()) : [];
    const state = availability();
    if (state === "available") return lines;
    return [...lines, ...wrapRow(`${step().requiresWorkflow}: ${DEMO_WORKFLOW_NOTES[state]}`, innerWidth())];
  };
  const actionRows = () => commandLines().length + shellLines().length + noteLines().length;
  const footerLines = () => wrapParts(footerParts(step(), offered(), isLast()), " · ", innerWidth());

  return (
    <Show when={workspace.tourOpen}>
      <Floating
        position="absolute"
        width={box().width}
        left={box().left}
        top="15%"
        flexDirection="column"
        padding={1}
        gap={1}
        overflow="hidden"
      >
        <box flexDirection="row" height={1} width="100%" overflow="hidden">
          <text fg={palette.accent}>{header()}</text>
          <box flexGrow={1} />
          <text fg={palette.fgDim}>{progress()}</text>
        </box>
        <box height={1} width="100%" overflow="hidden">
          <text fg={palette.fgBright}>{truncate(step().title, innerWidth())}</text>
        </box>
        <box flexDirection="column" width="100%" overflow="hidden">
          <Lines lines={bodyLines()} fg={palette.fg} />
        </box>
        <Show when={actionRows() > 0}>
          <box flexDirection="column" width="100%" overflow="hidden">
            <Lines lines={commandLines()} fg={palette.accent2} bg={palette.bgHover} onMouseDown={emit} />
            <Lines lines={hintLines()} fg={palette.fgDim} />
            <Lines lines={shellLines()} fg={palette.accent2} />
            <Lines lines={noteLines()} fg={palette.statusWarn} />
          </box>
        </Show>
        <box flexDirection="column" width="100%" overflow="hidden">
          <Lines lines={footerLines()} fg={palette.fgDim} />
        </box>
        <KeyTrap focused={true} captureText onKeyDown={handleKey} />
      </Floating>
    </Show>
  );
}
