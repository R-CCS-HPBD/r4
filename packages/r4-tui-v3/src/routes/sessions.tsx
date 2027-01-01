/**
 * Wave D — /sessions pane view: server-side session records with pane-scoped
 * verbs (Tab in, Enter resumes, n new, r rename → seeds draft, d archive,
 * p pin, x export). Resume replays from the server, never client memory.
 *
 * P2/P3 (plan 2026-09-09): filter chips (s state / v venue / A archives,
 * riding the wire), venue glyph + state chip + sync badge per row, archived
 *  rows stay visible with dim styling until the next refetch, remote-only
 *  rows render with their badge and local-row actions disabled-with-reason
 *  (resume excepted — bridge pull-fallback lands remote-only rows first).
 */

import { For, Show } from "solid-js";
import { workspace, actions } from "../stores";
import { palette } from "../themes";
import { truncate } from "../lib/text";
import { paneInnerCols } from "../lib/pane-cols";
import { sessionRowCells } from "../lib/session-row";
import {
  exportSession,
  fetchSessions,
  pinSession,
} from "../bridge/session-bridge";
import { isRemoteOnly, venueFilterWord, venueGlyph, venueWord } from "../lib/session-filters";
import type { SessionRecord } from "../types";
import { isSubagentSession, openSessionRecord } from "../lib/subagent-navigation";
import { askArchiveSession, askStopRemoteSession } from "../lib/session-confirm";
import { PaneFeedback } from "../components/pane-feedback";
import { fitHints, packRows } from "../lib/fit-hints";

function stateChipColor(state: string | undefined): string {
  switch (state) {
    case "ongoing":
      return palette.statusOk;
    case "completed":
      return palette.statusInfo;
    case "error":
      return palette.statusErr;
    case "stopped":
      return palette.fgDim;
    default:
      return palette.fgDim;
  }
}

function syncBadgeColor(sync: SessionRecord["sync"]): string {
  switch (sync) {
    case "remote-only":
      return palette.statusWarn;
    case "degraded":
      return palette.statusErr;
    case "mirrored":
      return palette.fgDim;
    default:
      return palette.fgDim;
  }
}

/** Remote-only rows: resume is ALLOWED (bridge pull-fallback pulls the row
 *  into the local store server-side); rename/pin/archive/export still need a
 *  local row. Mentions resume honestly instead of implying a block. */
export function remoteOnlyReasonLine(): string {
  return "remote-only (server journal) — resume pulls from journal · rename/pin/archive/export need a local row";
}

interface Chip {
  label: string;
  fg: string;
  onMouseDown?: () => void;
}

/** Chips in as many rows as the pane's width needs (D7: wrap, never clip). */
function ChipRows(props: { chips: Chip[]; cols: number }) {
  const rows = () => packRows(props.chips.map((c) => c.label.length), props.cols, 2);
  return (
    <For each={rows()}>
      {(row) => (
        <box height={1} width="100%" overflow="hidden" flexDirection="row" gap={2} flexShrink={0}>
          <For each={row}>
            {(index) => (
              <text flexShrink={0} fg={props.chips[index]!.fg} onMouseDown={props.chips[index]!.onMouseDown}>
                {props.chips[index]!.label}
              </text>
            )}
          </For>
        </box>
      )}
    </For>
  );
}

/** The cursor row in words: id, model, venue, state, sync (wrapped, not
 * cut: "venue: local · …" lost the state at 120 columns). */
export function sessionSummaryParts(record: SessionRecord): string[] {
  return [
    `${record.id.slice(0, 8)} — ${record.model}`,
    `venue: ${venueWord(record.venue)}`,
    record.state ?? "",
    record.sync ?? "",
  ];
}

/** What the one-letter venue mark of a row stands for: the rows end in a
 *  bare "L" or "F" (UX review 2026-12-30, tui-classic-rubric-25). */
const VENUE_LEGEND = ["L = this machine", "F = server"];

/** The footer's key hints for the cursor row, one hint per part. */
export function sessionFooterHints(record: SessionRecord): string[] {
  if (isSubagentSession(record)) {
    return ["Tab in", "↵ inspect child read-only", "n new", "s state", "v venue", "A archives"];
  }
  if (isRemoteOnly(record)) return remoteOnlyReasonLine().split(/ — | · /);
  const hints = ["Tab in", "↵ resume", "n new", "r rename", "p pin", "d archive", "x export", "s state", "v venue", "A archives", ...VENUE_LEGEND];
  // `t` stops the remote runtime of a Server session: a keyed (and asked)
  // verb that only the mouse chip named (UX review 2026-12-30, persona-24).
  if (record.venue === "frontend") hints.splice(6, 0, "t stop remote");
  return hints;
}

/** The clickable verbs of a local row. */
function verbChips(record: SessionRecord): Chip[] {
  const chips: Chip[] = [
    { label: "↵ resume", fg: palette.statusOk, onMouseDown: () => void actions.tabOpenSession(record.id, record.name) },
    {
      label: "r rename",
      fg: palette.accent,
      onMouseDown: () => actions.setPendingChatDraft(`/sessions rename ${record.id.slice(0, 8)} `),
    },
    {
      label: record.pinned ? "p unpin" : "p pin",
      fg: palette.accent,
      onMouseDown: () => void pinSession(record.id, !record.pinned),
    },
    { label: "d archive", fg: palette.statusWarn, onMouseDown: () => askArchiveSession(record) },
    { label: "x export", fg: palette.fg, onMouseDown: () => void exportSession(record.id) },
  ];
  if (record.venue === "frontend") {
    chips.push({ label: "t stop remote", fg: palette.statusErr, onMouseDown: () => askStopRemoteSession(record) });
  }
  return chips;
}

export function SessionsRoute() {
  const selected = () => workspace.sessionsList[workspace.sessionsCursor];
  /** Selected row gated to local-usable rows (remote-only = no local verbs). */
  const selectedLocal = () => {
    const record = selected();
    return record && !isRemoteOnly(record) && !isSubagentSession(record) ? record : undefined;
  };
  const selectedChild = () => {
    const record = selected();
    return record && isSubagentSession(record) ? record : undefined;
  };
  const filters = () => workspace.sessionFilters;
  const remote = () => workspace.sessionsRemote;

  const cycleState = () => {
    actions.cycleSessionStateFilter();
    void fetchSessions({ includeChildren: true });
  };
  const cycleVenue = () => {
    actions.cycleSessionVenueFilter();
    void fetchSessions({ includeChildren: true });
  };
  const toggleArchives = () => {
    actions.toggleSessionArchived();
    void fetchSessions({ includeChildren: true });
  };
  const remoteChip = (): Chip[] => {
    if (remote().available === true) return [{ label: "remote: ok", fg: palette.fgDim }];
    if (remote().available !== false) return [];
    const why = remote().reason ? ` (${remote().reason})` : "";
    return [{ label: truncate(`remote: unavailable${why}`, 40), fg: palette.statusWarn }];
  };
  const chipFg = (active: boolean) => (active ? palette.accent : palette.fgDim);
  const filterChips = (): Chip[] => [
    { label: "[n] new", fg: palette.statusOk, onMouseDown: () => actions.openVenuePicker() },
    { label: `[s] state: ${filters().state}`, fg: chipFg(filters().state !== "all"), onMouseDown: cycleState },
    { label: `[v] venue: ${venueFilterWord(filters().venue)}`, fg: chipFg(filters().venue !== "all"), onMouseDown: cycleVenue },
    {
      label: `[A] archives: ${filters().includeArchived ? "on" : "off"}`,
      fg: chipFg(filters().includeArchived),
      onMouseDown: toggleArchives,
    },
    ...remoteChip(),
  ];

  return (
    <box flexDirection="column" overflow="hidden" flexGrow={1}>
      {/* Filter chips — each shows its key hint AND the active value
          (console honesty: chips always show the active filter). They wrap
          to the pane's width: "[A] archives" was cut off at 120 columns. */}
      <ChipRows chips={filterChips()} cols={paneInnerCols()} />
      <PaneFeedback cols={paneInnerCols()} />
      <Show
        when={workspace.sessionsList.length > 0}
        fallback={
          <box flexDirection="column" padding={1}>
            <text fg={palette.fgDim}>(no sessions match the active filters)</text>
            <text fg={palette.fgDim} marginTop={1}>
              start chatting — sessions persist server-side; n = new session (asks venue)
            </text>
          </box>
        }
      >
        <For each={workspace.sessionsList}>
          {(record, idx) => <SessionRow record={record} focused={idx() === workspace.sessionsCursor} />}
        </For>
      </Show>
      {/* Footer: verbs follow the same interaction grammar as pane rows. */}
      <Show when={selected()}>
        {(record) => (
          <box flexDirection="column" marginTop={1} paddingTop={1} overflow="hidden">
            <For each={fitHints(sessionSummaryParts(record()), paneInnerCols())}>
              {(row) => (
                <box height={1} width="100%" overflow="hidden">
                  <text fg={palette.accent2}>{row}</text>
                </box>
              )}
            </For>
            <For each={fitHints(sessionFooterHints(record()), paneInnerCols())}>
              {(row) => (
                <box height={1} width="100%" overflow="hidden">
                  <text fg={palette.fgDim}>{row}</text>
                </box>
              )}
            </For>
          </box>
        )}
      </Show>
      <Show when={selectedChild()}>
        {(record) => (
          <box flexDirection="row" marginTop={0} overflow="hidden">
            <text fg={palette.statusOk} onMouseDown={() => void openSessionRecord(record())}>
              ↵ inspect child (read-only)
            </text>
          </box>
        )}
      </Show>
      {/* Verb rows are clickable too (mouse grammar == keyboard grammar). */}
      <Show when={selectedLocal()}>{(record) => <ChipRows chips={verbChips(record())} cols={paneInnerCols()} />}</Show>
    </box>
  );
}

/** One session row; every cell is sized from the measured pane (D-2) and
 * never shrinks, so cells cannot paint over each other. */
function SessionRow(props: { record: SessionRecord; focused: boolean }) {
  const record = props.record;
  const remoteOnly = () => isRemoteOnly(record);
  const archived = () => Boolean(record.archived_at);
  const cells = () => sessionRowCells(record, paneInnerCols());
  const headFg = () => {
    if (props.focused) return palette.accent;
    return archived() || remoteOnly() ? palette.fgDim : palette.fg;
  };
  return (
    <box
      height={1}
      width="100%"
      overflow="hidden"
      flexDirection="row"
      gap={1}
      backgroundColor={props.focused ? palette.bgActive : undefined}
      onMouseDown={() => void openSessionRecord(record)}
    >
      <text flexShrink={0} fg={headFg()}>
        {cells().head}
      </text>
      <text flexShrink={0} fg={remoteOnly() ? palette.fgDim : palette.accent2}>
        {venueGlyph(record.venue)}
      </text>
      <Show when={cells().state}>
        <text flexShrink={0} fg={stateChipColor(record.state)}>
          {cells().state}
        </text>
      </Show>
      <Show when={cells().sync}>
        <text flexShrink={0} fg={syncBadgeColor(record.sync)}>
          {cells().sync}
        </text>
      </Show>
      <text flexShrink={0} fg={palette.fgDim}>
        {cells().date}
      </text>
    </box>
  );
}
