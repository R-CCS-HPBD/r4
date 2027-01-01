/**
 * Infrastructure — endpoints, jobs, models. Tab / ↑↓ select; s/c/r act on
 * the selection after a confirmation, Enter (or l) opens a job's details.
 *
 * Layout (UX review 2026-12-30, tui-classic-rubric-08, decision D7): the
 * docked pane is about 44 columns at 120x40, and three lists side by side
 * left 14 columns each ("✔ fx-", "Mo"). The two lists are now stacked at
 * the pane's full width; the Models list sits beside them only when the
 * pane is wide enough, else it is one summary line. Counters, the key line
 * and the feedback wrap to the measured width instead of being cut.
 */

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { workspace, actions } from "../stores";
import { ModelsPanel } from "../components/models-panel";
import type { PanelListScroll } from "../components/panel-list";
import { palette, statusColor, statusIcon } from "../themes";
import { KeyTrap } from "../components/key-trap";
import { PaneFeedback } from "../components/pane-feedback";
import { claimKeys } from "../keymap/key-claims";
import { truncate } from "../lib/text";
import { paneInnerCols } from "../lib/pane-cols";
import { fitHints } from "../lib/fit-hints";
import { displayWidth } from "../lib/markdown-wrap";
import { PUBLIC_ENDPOINT_GLYPH, endpointLabel, endpointStateText } from "../lib/endpoint-label";
import {
  handleInfrastructureShortcut,
  infraAvailableActionsLine,
  openSelectedJobDetails,
  type InfraShortcutKey,
} from "../lib/space-shortcuts";
import { clampIndex, handleListKey } from "../lib/selectable-list";
import { sparkline } from "../lib/sparkline";
import type { KeyEvent } from "@opentui/core";
import type { UiEndpoint, UiJob } from "../types";
import { Panel } from "../ui/Panel";

/** The pane's inner width below which the Models list is a summary line. */
export const INFRA_WIDE_COLS = 100;
/** Columns of the Models list when it is shown beside the two lists. */
const MODELS_COLS = 36;
/** A list panel's own chrome: its left bar and one column of padding each side. */
const LIST_CHROME_COLS = 3;

function Line(props: { fg?: string; children: string }) {
  return (
    <box height={1} width="100%" overflow="hidden" flexShrink={0}>
      <text fg={props.fg ?? palette.fg}>{props.children}</text>
    </box>
  );
}

function Lines(props: { fg?: string; rows: string[]; backgroundColor?: string }) {
  return (
    <For each={props.rows}>
      {(row) => (
        <box height={1} width="100%" overflow="hidden" flexShrink={0} backgroundColor={props.backgroundColor}>
          <text fg={props.fg ?? palette.fg}>{row}</text>
        </box>
      )}
    </For>
  );
}

/** One Endpoints row. A configured public source (no model, no live state)
 * reads `◇ <source> · public · <host> · configured`, never "unknown"
 * (wave 82); a platform row reads `<icon> <model> · <status> · <tier>`. */
export function endpointRowText(ep: UiEndpoint, selected: boolean): string {
  const cursor = selected ? "▸" : " ";
  if (ep.isPublic) return `${cursor} ${PUBLIC_ENDPOINT_GLYPH} ${endpointLabel(ep)} · ${endpointStateText(ep)}`;
  return `${cursor} ${statusIcon(ep.status)} ${endpointLabel(ep)} · ${ep.status} · ${ep.tier}`;
}

/** One Jobs row: what it runs first, its state, then the FULL id (it was
 * always cut to 8; a narrow list wraps it, see listRowLines). */
export function jobRowText(job: UiJob, selected: boolean): string {
  return `${selected ? "▸" : " "} ${statusIcon(job.status)} ${job.type} · ${job.status} · ${job.id}`;
}

/** Cells before a row's first field: cursor, state icon and their spaces. */
const ROW_LEAD_COLS = 4;

/** A list row as the lines it needs in `cols` columns: its fields wrap
 * whole onto indented lines instead of being cut (at 100x30 the row lost
 * the job id, which the cancel question and the messages use). Only a
 * field wider than the row alone is cut. */
export function listRowLines(text: string, cols: number): string[] {
  if (displayWidth(text) <= cols) return [text];
  const lead = text.slice(0, ROW_LEAD_COLS);
  const fields = fitHints(text.slice(ROW_LEAD_COLS).split(" · "), cols - ROW_LEAD_COLS);
  return fields.map((row, i) => truncate(`${i === 0 ? lead : " ".repeat(ROW_LEAD_COLS)}${row}`, cols));
}

function endpointRowColor(ep: UiEndpoint): string {
  return ep.isPublic ? palette.fgDim : statusColor(ep.status);
}

/** The counters, as whole words that wrap (they were clipped into each
 * other: "Endpoin1   Job1"). */
export function infraCounters(load: number): string[] {
  return [
    `Endpoints ${workspace.endpoints.length}`,
    `Jobs ${workspace.jobs.length}`,
    `Models ${workspace.models.length}`,
    `Load ${load} active`,
  ];
}

/** Rows of the pane's fixed head for `cols` columns. */
export function infraHeadRows(cols: number, load: number): { intro: string[]; counters: string[]; keys: string[] } {
  return {
    intro: fitHints(["Endpoints and jobs on the platform", "Tab switches lists", "↑↓ selects"], cols),
    counters: fitHints(infraCounters(load), cols, "   "),
    keys: fitHints(infraAvailableActionsLine().split(" · "), cols),
  };
}

type InfraColumn = "endpoints" | "jobs";

const MODEL_PAGE_KEYS = new Map<string, 1 | -1>([
  ["pagedown", 1],
  ["pageup", -1],
]);

/** Panel chrome of a list column: the active one is accented and marked. */
function columnChrome(active: boolean, label: string) {
  if (!active) return { accent: palette.border, title: label, titleColor: palette.fgDim, tone: "base" as const };
  return { accent: palette.accent, title: `▸ ${label}`, titleColor: palette.accent, tone: "raised" as const };
}

/** A focused infrastructure pane keeps Tab for its list switch (plan H-6
 * `tab` claim; TUI audit r3). */
function infraListsOwnTab(listFocused: () => boolean): boolean {
  return workspace.paneFocus && workspace.paneView === "infrastructure" && listFocused();
}

export function InfrastructureRoute() {
  const load = () => (workspace.loadHistory.length > 0 ? workspace.loadHistory : [0]);
  const current = () => {
    const h = load();
    return h[h.length - 1] ?? 0;
  };

  const [column, setColumn] = createSignal<InfraColumn>("endpoints");
  const [selected, setSelected] = createSignal(0);
  const [listFocused, setListFocused] = createSignal(true);
  // The global Tab (pane focus toggle) runs first and took the key, so the
  // header's "Tab switches lists" never worked and the Jobs list was not
  // keyboard-reachable (TUI audit r3). A focused pane keeps Tab; Esc or a
  // click leave it, as in the research pane.
  onCleanup(claimKeys("infrastructure-lists", ["tab"], () => infraListsOwnTab(listFocused)));

  const activeList = createMemo(() =>
    column() === "endpoints" ? workspace.endpoints : workspace.jobs,
  );

  const syncSelection = (index: number) => {
    const list = activeList();
    const i = clampIndex(index, list.length);
    setSelected(i);
    const row = list[i];
    if (row) actions.selectObject(row.id);
  };

  const switchColumn = (next: InfraColumn) => {
    setColumn(next);
    setSelected(0);
    const list = next === "endpoints" ? workspace.endpoints : workspace.jobs;
    if (list[0]) actions.selectObject(list[0].id);
    else actions.selectObject(null);
  };

  onMount(() => {
    if (workspace.endpoints.length > 0) {
      switchColumn("endpoints");
    } else if (workspace.jobs.length > 0) {
      switchColumn("jobs");
    }
  });

  createEffect(() => {
    const list = activeList();
    if (list.length === 0) return;
    if (!list.some((r) => r.id === workspace.selectedObjectId)) {
      syncSelection(0);
    }
  });

  // The Models list has no trap of its own: this trap owns the pane's keys
  // and pages the list (PgUp/PgDn) — one key owner (TUI audit r2 #15).
  let modelsScroll: PanelListScroll | undefined;
  const pageModels = (name: string): boolean => {
    const direction = MODEL_PAGE_KEYS.get(name);
    if (!direction || !modelsScroll) return false;
    modelsScroll.page(direction);
    return true;
  };

  /** Tab (column) and PgUp/PgDn (models list): true when handled. */
  const handleLayoutKey = (name: string): boolean => {
    if (name !== "tab") return pageModels(name);
    switchColumn(column() === "endpoints" ? "jobs" : "endpoints");
    return true;
  };

  const handleKey = (event: KeyEvent) => {
    const name = event.name;
    if (handleLayoutKey(name)) {
      event.preventDefault();
      return;
    }
    if (name === "s" || name === "c" || name === "r" || name === "l") {
      if (handleInfrastructureShortcut(name as InfraShortcutKey)) {
        event.preventDefault();
        return;
      }
    }
    if (
      handleListKey(name, {
        selected: selected(),
        length: activeList().length,
        ctrl: Boolean(event.ctrl),
        onMove: (i) => {
          event.preventDefault();
          syncSelection(i);
        },
        // Enter on a job opens its details, as in the Work pane.
        onEnter: (i) => {
          event.preventDefault();
          syncSelection(i);
          openSelectedJobDetails();
        },
      })
    ) {
      /* handled */
    }
  };

  const cols = createMemo(() => paneInnerCols());
  const wide = createMemo(() => cols() >= INFRA_WIDE_COLS);
  const head = createMemo(() => infraHeadRows(cols(), current()));
  /** Columns a list row has: the pane, less the Models list beside it. */
  const rowCols = createMemo(() => (wide() ? cols() - MODELS_COLS - 2 : cols()) - LIST_CHROME_COLS);
  const chrome = (which: InfraColumn, label: string) => columnChrome(column() === which, label);
  const pick = (which: InfraColumn, index: number, id: string) => {
    setColumn(which);
    setListFocused(true);
    setSelected(index);
    actions.selectObject(id);
  };

  return (
    <box flexDirection="column" gap={0} width="100%" height="100%" overflow="hidden">
      <Lines fg={palette.fgDim} rows={head().intro} />
      <box height={1} flexShrink={0} />
      <Lines fg={palette.infrastructure} rows={head().counters} />
      <Show when={wide()}>
        {/* Wave G tier-1: sparkline of load history (one complete row). */}
        <Line fg={palette.fgDim}>{sparkline(load(), 26)}</Line>
      </Show>
      <box height={1} flexShrink={0} />
      <Lines fg={palette.accent} rows={head().keys} backgroundColor={palette.bgActive} />
      <PaneFeedback cols={cols()} />

      <box flexDirection="row" gap={2} marginTop={1} flexGrow={1} overflow="hidden">
        <box flexDirection="column" gap={1} flexGrow={1} overflow="hidden">
          <Panel
            flexDirection="column"
            gap={0}
            flexGrow={1}
            flexBasis={0}
            overflow="hidden"
            accent={chrome("endpoints", "Endpoints").accent}
            title={chrome("endpoints", "Endpoints").title}
            titleColor={chrome("endpoints", "Endpoints").titleColor}
            tone={chrome("endpoints", "Endpoints").tone}
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={workspace.endpoints}>
              {(ep: UiEndpoint, idx) => {
                const isSel = () => column() === "endpoints" && idx() === selected();
                return (
                  <box
                    flexDirection="column"
                    width="100%"
                    flexShrink={0}
                    onMouseDown={() => pick("endpoints", idx(), ep.id)}
                  >
                    <Lines
                      fg={isSel() ? palette.fgBright : endpointRowColor(ep)}
                      rows={listRowLines(endpointRowText(ep, isSel()), rowCols())}
                      backgroundColor={isSel() ? palette.bgActive : undefined}
                    />
                  </box>
                );
              }}
            </For>
            <Show when={workspace.endpoints.length === 0}>
              <Line fg={palette.fgDim}>None yet — /endpoint up</Line>
            </Show>
          </Panel>

          <Panel
            flexDirection="column"
            gap={0}
            flexGrow={1}
            flexBasis={0}
            overflow="hidden"
            accent={chrome("jobs", "Jobs").accent}
            title={chrome("jobs", "Jobs").title}
            titleColor={chrome("jobs", "Jobs").titleColor}
            tone={chrome("jobs", "Jobs").tone}
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={workspace.jobs}>
              {(job: UiJob, idx) => {
                const isSel = () => column() === "jobs" && idx() === selected();
                return (
                  <box
                    flexDirection="column"
                    width="100%"
                    flexShrink={0}
                    onMouseDown={() => pick("jobs", idx(), job.id)}
                  >
                    <Lines
                      fg={isSel() ? palette.fgBright : statusColor(job.status)}
                      rows={listRowLines(jobRowText(job, isSel()), rowCols())}
                      backgroundColor={isSel() ? palette.bgActive : undefined}
                    />
                  </box>
                );
              }}
            </For>
            <Show when={workspace.jobs.length === 0}>
              <Line fg={palette.fgDim}>No jobs reported</Line>
            </Show>
          </Panel>
        </box>

        <Show when={wide()}>
          <Panel
            flexDirection="column"
            gap={0}
            width={MODELS_COLS}
            flexShrink={0}
            overflow="hidden"
            title="Models"
            titleColor={palette.fgDim}
            paddingLeft={1}
            paddingRight={1}
          >
            <Line fg={palette.fgDim}>per source · ● ready ○ unavailable</Line>
            {/* One key owner (r2 #15): the list's own trap, mounted when the
                endpoint poll lands, took ↑↓ from the Endpoints/Jobs trap. */}
            <ModelsPanel keyboard={false} onScrollApi={(api) => (modelsScroll = api)} />
            <Line fg={palette.fgDim}>/models · /endpoint up</Line>
          </Panel>
        </Show>
      </box>
      <Show when={!wide()}>
        <Line fg={palette.fgDim}>{truncate(`Models ${workspace.models.length} · /models lists them`, cols())}</Line>
      </Show>

      {/* The trap is an input one cell wide: in a box of its own it cannot
          paint over the first cell of the pane's first row (" nfrastructure"). */}
      <box height={1} width={1} overflow="hidden" flexShrink={0}>
        <KeyTrap paneScoped focused={listFocused()} onKeyDown={handleKey} />
      </box>
    </box>
  );
}
