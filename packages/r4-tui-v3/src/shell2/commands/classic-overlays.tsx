/**
 * The setup overlays of the classic shell, mounted unchanged in shell2
 * (plan 2026-11-24 UI-D2: "Palette, slash picker, connect wizard, venue
 * picker, remote source picker, web access, search-server offer, start
 * research, rewind, citation/context previews, tour, quit — mounted unchanged at
 * first; restyled after the flip"). Each opens on its classic store flag,
 * which the frozen dispatcher sets; each takes the keys through its own
 * focused input (`components/key-trap.tsx`). Quit is shell2's own (Ctrl+C
 * twice, `/quit`), so the quit dialog is not mounted.
 *
 * Plan 2026-12-04 (gaps CN1, CN4, J3, S14): the classic list overlay is
 * mounted too, for the kinds with no shell2 page (`sinks.ts`
 * `CLASSIC_LIST_KINDS`): `/connect` (guided login, add Ollama, add a public
 * endpoint, log out, refresh), `/source` (switch with a bridge reconnect,
 * `p`/`u` push and unpush, `h` recheck), `/changes`, `/governance`,
 * `/skills`, `/mcp` and `/job <id>`. Esc is the classic modal sweep.
 *
 * Gap S17: the palette shows the classic rows shell2 can run, in shell2's
 * words (`shell2PaletteRow`): a pane row names the page or the place it
 * opens; a row whose pane is gone, an infrastructure row (it acts on a
 * classic store shell2 never fills) and a removed key are not shown.
 *
 * 2026-12-30 (UX review, persona-08): the Workflows row opens the Workflows
 * page (it was one more `Open Tasks`), and the slash rows of the verbs
 * shell2 answers itself say where they go (`/workflows — Open detail pane →
 * work` was the classic text).
 *
 * This module imports the classic store and components: `overlays.tsx`
 * loads it only after the classic machinery is loaded (`classic.ts`).
 */

import { onCleanup } from "solid-js";
import { CitationPreviewOverlay } from "../../components/citation-preview-overlay";
import { CommandPaletteOverlay } from "../../components/command-palette";
import { ContextPopupOverlay } from "../../components/context-popup-overlay";
import { closeContextPopup, contextPopupOpen } from "../../lib/context-popup";
import { ConnectWizardOverlay } from "../../components/connect-wizard-overlay";
import { ListOverlay } from "../../components/list-overlay";
import { RemoteSourcePickerOverlay } from "../../components/remote-source-picker-overlay";
import { RewindOverlay } from "../../components/rewind-overlay";
import { SearchServerOfferOverlay } from "../../components/search-server-offer-overlay";
import { SlashPickerOverlay } from "../../components/slash-picker";
import { StartResearchOverlay } from "../../components/start-research-overlay";
import { TourWizardOverlay } from "../../components/tour-wizard";
import { VenuePickerOverlay } from "../../components/venue-picker-overlay";
import { WebAccessOverlay } from "../../components/web-access-overlay";
import { getCommands } from "../../commands";
import { loadSlashCatalog } from "../../commands/slash";
import { routedHelp } from "../composer/slash-adapter";
import { firstActionWords } from "../composer/slash-order";
import { actions, workspace } from "../../stores";
import type { Command } from "../../types";
import { REMOVED_KEYS } from "../keymap/removed";
import type { OverlayEntry } from "./overlays";
import { PANE_ROUTES, paneRoute, resolveRoute, routeWords } from "./routes";

/** Palette rows that open a pane, by row id (the `ui:goto-<pane>` rows are read from the id). */
const ROW_PANES: Readonly<Record<string, string>> = { "ui:terminal": "term", "ui:team-pane": "work" };
/** Palette rows that run a line of shell2 instead of opening a classic
 * pane: the classic Workflows row opened the Work pane, which is Tasks here. */
const ROW_LINES: Readonly<Record<string, string>> = { "ui:goto-workflows": "/workflows" };
/** Rows shell2 does not show: Esc closes an overlay; the research rows (its
 * tabs, the Knowledge space goal) and the infrastructure rows act on
 * classic panes and stores shell2 has not (review R8). The palette does not
 * list itself or the command list it already is (UX review 2026-12-30,
 * rubric-08: its first two rows were `Open command palette` and `Open slash
 * command surface`). */
const HIDDEN_ROWS: ReadonlySet<string> = new Set(["ui:close-overlay", "ui:command-palette", "ui:slash-bar"]);
const HIDDEN_PREFIXES: readonly string[] = ["infrastructure:", "research:"];
/** Rows whose classic title names a removed key. */
const RETITLED: Readonly<Record<string, string>> = { "ui:help": "Help (? or F1)", "ui:quit": "Quit (Ctrl+C twice, /quit)" };

function paneOfRow(id: string): string | undefined {
  if (Object.hasOwn(ROW_PANES, id)) return ROW_PANES[id];
  return id.startsWith("ui:goto-") ? id.slice("ui:goto-".length) : undefined;
}

function hiddenRow(id: string): boolean {
  return HIDDEN_ROWS.has(id) || HIDDEN_PREFIXES.some((prefix) => id.startsWith(prefix));
}

function titleOf(row: Command): string {
  return (Object.hasOwn(RETITLED, row.id) ? RETITLED[row.id] : undefined) ?? row.title;
}

/** A shortcut shell2 removed is not shown (its toast names the replacement). */
export function shell2Shortcut(shortcut: string | undefined): string | undefined {
  return shortcut !== undefined && Object.hasOwn(REMOVED_KEYS, shortcut.toLowerCase()) ? undefined : shortcut;
}

/** The id of a palette row with a `run` of its own. The palette runs a
 * `slash:` row by the row's `run` and any other by its id in the classic
 * registry, which holds the classic `run` (2026-12-31: Enter on `Open the
 * workflows (/workflows)` opened Tasks, the classic Work pane). */
function ownRunId(id: string): string {
  return `slash:${id}`;
}

/** A row that runs a line (`ROW_LINES`): named by where the line goes. */
function lineRow(row: Command, line: string): Command {
  const route = resolveRoute(line);
  const title = route ? `Open ${routeWords(route)}` : titleOf(row);
  return { ...row, id: ownRunId(row.id), title, shortcut: shell2Shortcut(row.shortcut), run: () => void actions.dispatchSlashFromChat(line) };
}

/** The classic registry's group of a row (`ui`): the palette prints it
 * after the title and no screen says what it is, so shell2's rows have
 * none (rubric-08). The palette searches titles and ids, not this. */
const NO_TAG = "";

/** One classic palette row as shell2 shows it; null: not shown. */
export function shell2PaletteRow(source: Command): Command | null {
  if (hiddenRow(source.id)) return null;
  const row = { ...source, namespace: NO_TAG };
  const line = Object.hasOwn(ROW_LINES, row.id) ? ROW_LINES[row.id] : undefined;
  if (line !== undefined) return lineRow(row, line);
  const pane = paneOfRow(row.id);
  const route = pane === undefined ? undefined : paneRoute(PANE_ROUTES, pane);
  if (route?.kind === "toast") return null;
  const title = route ? `Open ${routeWords(route)}` : titleOf(row);
  return { ...row, title, shortcut: shell2Shortcut(row.shortcut) };
}

/** shell2's rows of the classic list, one per title: several classic panes
 * open the same place here (five rows were `Open Tasks (^T)`; review R8). */
export function shell2PaletteRows(list: readonly Command[]): Command[] {
  const seen = new Set<string>();
  const rows: Command[] = [];
  for (const row of list.map(shell2PaletteRow)) {
    if (row === null || seen.has(row.title)) continue;
    seen.add(row.title);
    rows.push(row);
  }
  return withRunRow(rows);
}

/** The palette's row for the run form. The classic list has none (`/run`
 * is shell2's own verb, not in the classic catalog), so typing `run` in the
 * palette offered no way to start a workflow (2026-12-31, review of the UX
 * fix rubric-09). It reads as a slash row in the composer's words and
 * follows the Workflows row. Its id is a slash row's (see `ownRunId`). */
const RUN_ROW: Command = {
  id: "slash:run",
  namespace: NO_TAG,
  title: `/run — ${firstActionWords("run") ?? "start a workflow"}`,
  run: () => void actions.dispatchSlashFromChat("/run"),
};

function withRunRow(rows: Command[]): Command[] {
  if (rows.length === 0 || rows.some((row) => row.id === RUN_ROW.id)) return rows;
  const at = rows.findIndex((row) => row.id === ownRunId("ui:goto-workflows"));
  const place = at < 0 ? rows.length : at + 1;
  return [...rows.slice(0, place), RUN_ROW, ...rows.slice(place)];
}

/** Put shell2's rows in the classic registry list (in place: the palette
 * reads it through `getCommands()`); the result puts the classic rows back. */
export function adaptPalette(list: Command[]): () => void {
  const saved = [...list];
  const rows = shell2PaletteRows(saved);
  list.splice(0, list.length, ...rows);
  return () => void list.splice(0, list.length, ...saved);
}

/** The palette's slash rows read the catalog's help (`/name — help`). For
 * a first action (`/tour`, `/help`: the composer list's own words) and for
 * a verb shell2 answers itself the help is put in shell2's words, in place
 * (the palette reads the cached catalog); the result puts the texts back. */
export function adaptSlashHelp(entries: Array<{ name: string; help: string }>): () => void {
  const saved: Array<[entry: { help: string }, help: string]> = [];
  for (const entry of entries) {
    const help = firstActionWords(entry.name) ?? routedHelp(entry.name);
    if (help === undefined || help === entry.help) continue;
    saved.push([entry, entry.help]);
    entry.help = help;
  }
  return () => {
    for (const [entry, help] of saved) entry.help = help;
  };
}

/** The classic palette over shell2's rows, while it is open. */
function Shell2Palette() {
  onCleanup(adaptPalette(getCommands()));
  let restore: (() => void) | null = null;
  let closed = false;
  // Asked before the palette asks: its rows are built from the same list.
  void loadSlashCatalog().then((entries) => {
    if (!closed) restore = adaptSlashHelp(entries);
  });
  onCleanup(() => {
    closed = true;
    restore?.();
  });
  return <CommandPaletteOverlay />;
}

export const CLASSIC_OVERLAYS: readonly OverlayEntry[] = [
  { name: "palette", open: () => workspace.commandPaletteOpen, view: Shell2Palette },
  { name: "slash picker", open: () => workspace.slashPickerOpen, view: SlashPickerOverlay },
  { name: "venue picker", open: () => workspace.venuePickerOpen, view: VenuePickerOverlay },
  { name: "remote source picker", open: () => workspace.remoteSourcePickerOpen, view: RemoteSourcePickerOverlay },
  { name: "web access", open: () => Boolean(workspace.webAccessPrompt), view: WebAccessOverlay },
  { name: "search server offer", open: () => Boolean(workspace.searchServerOffer), view: SearchServerOfferOverlay },
  { name: "start research", open: () => Boolean(workspace.startResearch), view: StartResearchOverlay },
  { name: "connect wizard", open: () => Boolean(workspace.connectWizard), view: ConnectWizardOverlay },
  { name: "list overlay", open: () => workspace.listOverlay !== null, view: ListOverlay },
  { name: "rewind", open: () => workspace.rewindMenuOpen, view: RewindOverlay },
  { name: "citation preview", open: () => Boolean(workspace.citationPreview), view: CitationPreviewOverlay },
  { name: "context popup", open: contextPopupOpen, view: ContextPopupOverlay, close: closeContextPopup },
  { name: "tour", open: () => workspace.tourOpen, view: TourWizardOverlay },
];
