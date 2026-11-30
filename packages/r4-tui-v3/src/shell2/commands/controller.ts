/**
 * The command layer of shell2 (lane UX-S6c): the slash port, the palette,
 * the setup overlays, the `?` help page, the command output page, the
 * removed-key toasts and the migrated key overrides, behind one object the
 * app mounts at one place.
 *
 * Who has the keys while this layer is open: a setup overlay (its own
 * input; Esc uses its close hook or the classic modal sweep), else the text page (help or
 * output: scroll, Esc closes). Ctrl+K, Ctrl+T, Ctrl+G, Ctrl+O and Ctrl+P
 * close the page and do their job, so they reach every layer (plan 2.7).
 */

import { type Component, createComponent, createSignal } from "solid-js";
import type { SlashBackend } from "../composer/slash-adapter";
import type { ComposerKey, SlashPort } from "../composer/types";
import { chordOf } from "../composer/keys";
import { type HelpFocus, type TextPage, helpLines, helpSections, openPage, pageKey, pageRoom, pageScreen, textLines } from "../help";
import { type MigratedOverrides, SHELL2_ACTIONS, loadMigratedOverrides, migrationToast, overrideTarget, removedKeyToast } from "../keymap";
import type { Screen } from "../state/screen";
import { type Classic, type ClassicHost, type ClassicRail, loadClassic } from "./classic";
import { CommandOverlays, type OverlayEntry, openOverlays } from "./overlays";
import { OutputCollector, type Shown } from "./output";
import { createCommandPort } from "./port";
import { type PageName, type Route, navigationRows, pageNotYet } from "./routes";

export interface CommandHost {
  /** shell2's bridge client; null offline. */
  bridge(): ClassicRail | null;
  toast(text: string): void;
  quit(): void;
  openTasks(): void;
  /** Lane UX-S6b: the DAG of a workflow run; absent: Tasks open instead. */
  openGraph?(executionId: string): void;
  openSessions(): void;
  /** A message: a command hands one back as a turn, or a `/path …` line is prose. True: taken. */
  submit(text: string): boolean;
  /** A command answered with a draft. */
  setDraft(text: string): void;
  /** A view key by name, as the composer hands it over (`ctrl+t`, …). */
  viewKey(chord: string): void;
  /** What has the keys under the layer (the help page's first section). */
  focus(): HelpFocus;
  /** The header's project. */
  project(): string;
  /** Something on screen changed. */
  onChange(): void;
  /** Lane UX-S6a: show one of its pages; absent or false while it is not mounted. */
  openPage?(page: PageName, target?: string): boolean;
  /** Tests replace the loaders and the overrides file. */
  loadClassic?(host: ClassicHost): Promise<Classic>;
  loadOverlays?(): Promise<readonly OverlayEntry[]>;
  overrides?: MigratedOverrides;
}

/** What the app does with a key the layer saw first. */
export type KeyVerdict = "used" | "overlay" | "none";

export interface CommandLayer {
  /** The composer's `SlashPort`. */
  port: SlashPort;
  /** A page or a setup overlay has the keys: the composer is not focused. */
  hasKeys(): boolean;
  /** A key, before the rest of the shell: "used" (prevent it), "overlay"
   * (the overlay's input takes it: stop here, do not prevent it), "none". */
  keyboard(key: ComposerKey): KeyVerdict;
  /** A view key by name (from the composer or the shell): Ctrl+P, F1, and
   * nothing else. True: used, stop there. */
  globalKey(chord: string): boolean;
  /** The frame, with the text page in place of the Thread when one is open. */
  screen(base: Screen, width: number, toast: string): Screen;
  /** The setup overlays, mounted over the shell. */
  Overlays: Component;
  /** Show a route (a typed verb, a pane of the frozen code). */
  route(route: Route): boolean;
}

const OVERLAY_ESCAPE = "escape";
/** View keys that close the page and then do their job. */
const THROUGH_PAGE: ReadonlySet<string> = new Set(["ctrl+t", "ctrl+g", "ctrl+o", "ctrl+p", "ctrl+k", "ctrl+c"]);

async function loadClassicOverlays(): Promise<readonly OverlayEntry[]> {
  return (await import("./classic-overlays")).CLASSIC_OVERLAYS;
}

/** A route runner that always shows. */
const always =
  (run: () => void) =>
  (): boolean => {
    run();
    return true;
  };

export function createCommandLayer(host: CommandHost): CommandLayer {
  const [page, setPage] = createSignal<TextPage | null>(null);
  const [entries, setEntries] = createSignal<readonly OverlayEntry[]>([]);
  // The last frame's page room and width: a key scrolls by the room on screen.
  let room = 20;
  let width = 100;
  const overrides = host.overrides ?? loadMigratedOverrides();
  let classic: Classic | null = null;

  const show = (shown: Shown): void => {
    if (shown.kind === "toast") host.toast(shown.text);
    if (shown.kind === "page") setPage(openPage("output", shown.title, textLines(shown.lines)));
    host.onChange();
  };
  const output = new OutputCollector(show);

  const openHelp = (): void => {
    const commands = { title: "Commands that take you somewhere", rows: navigationRows() };
    setPage(openPage("help", "Help", helpLines(helpSections(host.focus()), commands, width)));
    host.onChange();
  };

  const ready = async (): Promise<Classic> => {
    const loader = host.loadClassic ?? loadClassic;
    const made = await loader({ bridge: () => host.bridge(), sinks });
    if (!classic) {
      classic = made;
      void (host.loadOverlays ?? loadClassicOverlays)().then(setEntries, () => undefined);
    }
    return made;
  };
  const backend = async (): Promise<SlashBackend> => (await ready()).backend;

  const openPalette = (): void => {
    void ready().then((loaded) => {
      loaded.openPalette();
      host.onChange();
    });
  };

  const ROUTES: Readonly<Record<Route["kind"], (route: Route) => boolean>> = {
    tasks: always(() => host.openTasks()),
    sessions: always(() => host.openSessions()),
    help: always(openHelp),
    palette: always(openPalette),
    quit: always(() => host.quit()),
    graph: (one) => one.kind === "graph" && always(() => (host.openGraph ? host.openGraph(one.id) : host.openTasks()))(),
    page: (one) => one.kind === "page" && (host.openPage?.(one.page, one.target) ?? false),
    toast: (one) => one.kind === "toast" && always(() => host.toast(one.text))(),
  };
  const route = (one: Route): boolean => ROUTES[one.kind](one);
  /** A route of the frozen code: a page that is not mounted says so. */
  const sayRoute = (one: Route): void => {
    if (!route(one) && one.kind === "page") host.toast(pageNotYet(one.page));
  };

  const sinks = {
    output,
    route: sayRoute,
    toast: (text: string) => host.toast(text),
    submit: (text: string) => void host.submit(text),
    setDraft: (text: string) => host.setDraft(text),
  };

  const port = createCommandPort({ host: { route, prose: (line) => host.submit(line) }, output, load: backend });
  const overlayOpen = (): boolean => openOverlays(entries()).length > 0;

  const pageChord = (current: TextPage, chord: string): KeyVerdict => {
    if (!THROUGH_PAGE.has(chord)) {
      setPage(pageKey(current, chord, room));
      return "used";
    }
    setPage(null);
    // Ctrl+K opens Sessions; Ctrl+C counts on the layer below (twice quits
    // from the help page too, wave-4 join): both go on to the shell.
    if (chord === "ctrl+k" || chord === "ctrl+c") return "none";
    host.viewKey(chord);
    return "used";
  };

  const GLOBAL_RUNS: Readonly<Record<string, () => void>> = { "ctrl+p": openPalette, f1: openHelp };
  const globalKey = (chord: string): boolean => {
    const run = Object.hasOwn(GLOBAL_RUNS, chord) ? GLOBAL_RUNS[chord] : undefined;
    run?.();
    return run !== undefined;
  };

  /** A shell2 chord a saved chord stands for. Ctrl+K is no view key (the
   * shell opens Sessions before the view keys), so it is opened here. */
  const runTarget = (target: string): void => {
    if (target === SHELL2_ACTIONS.sessions) host.openSessions();
    else host.viewKey(target);
  };

  /** No page, no overlay: Ctrl+P and F1 from whatever has the keys (the
   * Tasks list and the Ask card included), a removed key, or a saved chord
   * of an action. */
  const freeChord = (chord: string): KeyVerdict => {
    if (globalKey(chord)) return "used";
    const removed = removedKeyToast(chord);
    if (removed !== undefined) {
      host.toast(removed);
      return "used";
    }
    const target = overrideTarget(overrides, chord);
    if (target === undefined) return "none";
    runTarget(target);
    return "used";
  };

  const keyboard = (key: ComposerKey): KeyVerdict => {
    const chord = chordOf(key);
    if (overlayOpen()) {
      if (chord !== OVERLAY_ESCAPE) return "overlay";
      const current = entries().filter((entry) => entry.open()).at(-1);
      if (current?.close) current.close();
      else classic?.closeOverlays();
      return "used";
    }
    const current = page();
    return current ? pageChord(current, chord) : freeChord(chord);
  };

  const screen = (base: Screen, columns: number, toast: string): Screen => {
    width = columns;
    const current = page();
    if (!current) return base;
    room = pageRoom(base);
    return pageScreen(base, current, host.project(), columns, toast);
  };

  const migrated = migrationToast(overrides);
  if (migrated !== "") queueMicrotask(() => host.toast(migrated));

  return {
    port,
    hasKeys: () => page() !== null || overlayOpen(),
    keyboard,
    globalKey,
    screen,
    Overlays: () =>
      createComponent(CommandOverlays, {
        get entries() {
          return entries();
        },
      }),
    route,
  };
}
