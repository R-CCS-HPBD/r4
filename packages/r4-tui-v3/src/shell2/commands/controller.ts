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
import {
  type CatalogEntry,
  FOCUS_KEYS,
  GETTING_STARTED,
  type HelpFocus,
  type TextPage,
  WHERE_MOVED,
  catalogSection,
  helpPageLines,
  helpSections,
  openPage,
  pageKey,
  pageRoom,
  pageScreen,
  outputLines,
  topicLine,
  typesText,
} from "../help";
import type { Line } from "../sessions/render-kit";
import { SHELL_VERSION } from "../brand";
import { routedHelp } from "../composer/slash-adapter";
import { type MigratedOverrides, SHELL2_ACTIONS, loadMigratedOverrides, migrationToast, overrideTarget, removedKeyToast } from "../keymap";
import type { PaneChrome } from "../pane";
import type { Screen } from "../state/screen";
import type { Severity } from "../state/nav";
import { type Classic, type ClassicHost, type ClassicRail, OFFLINE_REFUSAL, loadClassic } from "./classic";
import { CommandOverlays, type OverlayEntry, openOverlays } from "./overlays";
import { overlayKeys } from "./overlay-footer";
import { OutputCollector, type Shown, burstDefer } from "./output";
import { createCommandPort } from "./port";
import type { SinkHost } from "./sinks";
import { type LocalCommand, type PageName, type Route, TAB_TOAST, type TabVerb, navigationRows, pageNotYet } from "./routes";
import type { BackgroundTask } from "./background";
import { TOUR_FOLLOW, type TourFollow } from "./tour-follow";
import { LOCAL_TITLES, localLines } from "./local";
import { activeAccount, activeCredential } from "../state/account";
import { failedMark } from "../settings/active";

export interface CommandHost {
  /** shell2's bridge client; null offline. */
  bridge(): ClassicRail | null;
  toast(text: string, severity?: Severity): void;
  quit(): void;
  openTasks(): void;
  /** Lane UX-S6b: the DAG of a workflow run; absent: Tasks open instead. */
  openGraph?(executionId: string): void;
  openSessions(): void;
  /** A message: a command hands one back as a turn, or a `/path …` line is prose. True: taken. */
  submit(text: string): boolean;
  /** A command's follow-up turn (`/retry`, `/code edit`, `/search`): a
   * relay, which never takes an armed team-up (review F5); absent: submit. */
  relay?(text: string): boolean;
  /** A command answered with a draft. */
  setDraft(text: string): void;
  /** A view key by name, as the composer hands it over (`ctrl+t`, …). */
  viewKey(chord: string): void;
  /** What has the keys under the layer (the help page's first section). */
  focus(): HelpFocus;
  /** The header's project. */
  project(): string;
  /** The session's chrome for the pane frame of the help and output page
   * (`../pane.ts`); absent: the project alone. */
  chrome?(): PaneChrome;
  /** Something on screen changed. */
  onChange(): void;
  /** Lane UX-S6a: show one of its pages; absent or false while it is not mounted. */
  openPage?(page: PageName, target?: string): boolean;
  /** Shell2 parity (2026-12-04, interface I5; the integrator wires them).
   * `/undo`, `/rewind` (and Esc Esc on an idle, empty composer),
   * `/resume <id>`: absent, the typed line goes to the frozen code. */
  undo?(): void;
  rewind?(): void;
  resume?(id: string): void;
  /** Ctrl+N, `/new`, `/tab new`; absent: Sessions open with a hint. */
  newSession?(): void;
  /** `/tab next|prev|<n>|close|reopen` (A5, 2026-12-24): a move between
   * sessions; absent: Sessions open with the tab hint. */
  tab?(verb: TabVerb, index?: number): void;
  /** `/teamup status <id>` (A24): Tasks with that team's row; absent: Tasks. */
  openTeam?(id: string): void;
  /** `/loops detail|status <id>` (LOOP-3): that loop's viewer; absent: the
   * frozen command prints its page (A9). */
  openLoop?(id: string): void;
  /** `/btw <question>`, bare `/btw` (2026-12-25): the side questions' page. */
  sideQuestion?(question: string): void;
  /** A page shows this project job's result (2026-12-25, `SinkHost`). */
  jobShown?(raw: unknown): boolean;
  /** The project's jobs are on screen (the Research page, the viewer of the
   * loop a run started): the classic `[project …]` lines that report them
   * again are dropped, they opened the output page over it. */
  jobsOnScreen?(): boolean;
  /** `/bg` (A13): this console's background work; absent: none. */
  background?(): readonly BackgroundTask[];
  /** The clock of `/bg`'s durations; absent: the system's. */
  now?(): number;
  /** The session's mode, for bare `/mode`; absent: not known. */
  mode?(): string;
  /** The tour's place (tests); absent: the process's (`TOUR_FOLLOW`). */
  tour?: TourFollow;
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
  /** Run a line for the page on screen (2026-12-25, the Research page's
   * actions): what the command prints as it starts is a toast, never the
   * output page over that page. */
  runForPage(line: string): Promise<unknown>;
  /** A page or a setup overlay has the keys: the composer is not focused. */
  hasKeys(): boolean;
  /** The text page (help, a command's output) is on screen. It is a pane
   * (`../pane.ts`): the frame under it has one composer row (`paneBase`). */
  pageOpen(): boolean;
  /** The keys the footer names while a setup overlay has them
   * (`overlay-footer.ts`); undefined: no overlay is open. */
  overlayKeys(): readonly string[] | undefined;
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
/** What Ctrl+N says while the host has no `newSession` (lane L3 adds it). */
export const NEW_SESSION_HINT = "^N starts a new session";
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

/** A route of an optional host member: false (the frozen code runs the
 * typed line) while the host does not have it. */
function optional(has: boolean, run: () => void): boolean {
  if (has) run();
  return has;
}

/** The help page's first line at `topic` (`/help teamup`); 0 without one. */
function topicTop(lines: readonly Line[], topic: string | undefined): number {
  return Math.max(0, topic ? topicLine(lines, topic) : 0);
}

export function createCommandLayer(host: CommandHost): CommandLayer {
  const [page, setPage] = createSignal<TextPage | null>(null);
  const [entries, setEntries] = createSignal<readonly OverlayEntry[]>([]);
  // The last frame's page room and width: a key scrolls by the room on screen.
  let room = 20;
  let width = 100;
  const overrides = host.overrides ?? loadMigratedOverrides();
  let classic: Classic | null = null;

  /** The output page on screen (the collector's own: help is another kind). */
  const outputOpen = (): boolean => page()?.kind === "output";
  /** An update of the page on screen keeps where it is scrolled; with the
   * page closed it shows nothing (a keyed notice never re-opens it). */
  const showPage = (shown: Extract<Shown, { kind: "page" }>): void => {
    const lines = outputLines(shown.lines, width);
    const current = page();
    if (!shown.keep) setPage(openPage("output", shown.title, lines));
    else if (current?.kind === "output") setPage({ ...current, lines });
  };
  /** Lines for a page on screen (`runForPage`) that run now. */
  let forPage = 0;
  /** The toast the running command's output made, for `afterTour`. */
  let saidLast = "";
  const repeatsJob = (shown: Shown): boolean => {
    const first = shown.kind === "toast" ? shown.text : shown.kind === "page" ? (shown.lines[0] ?? "") : "";
    return first.startsWith("[project ") && (host.jobsOnScreen?.() ?? false);
  };
  const show = (shown: Shown): void => {
    if (repeatsJob(shown)) return;
    if (shown.kind === "toast") host.toast((saidLast = shown.text));
    if (shown.kind === "page" && forPage > 0) host.toast(shown.lines[0] ?? "");
    else if (shown.kind === "page") showPage(shown);
    host.onChange();
  };
  // Late lines of one burst are one toast or page; a keyed notice follows
  // its page while it is open (audit slash.md E, 2026-12-24).
  const output = new OutputCollector(show, { pageOpen: outputOpen, defer: burstDefer });

  // The help page: the keys, where the verbs go, every catalog command.
  let catalog: readonly CatalogEntry[] = [];
  let catalogAsked = false;
  const helpText = (focus: HelpFocus): Line[] =>
    helpPageLines({
      version: SHELL_VERSION,
      sections: [...helpSections(focus), FOCUS_KEYS, GETTING_STARTED],
      commands: { title: "Commands that take you somewhere", rows: navigationRows() },
      catalog: catalogSection(catalog, routedHelp),
      last: [WHERE_MOVED],
      width,
    });
  const showHelp = (topic: string | undefined, focus: HelpFocus): void => {
    const lines = helpText(focus);
    setPage({ ...openPage("help", "Help", lines), top: topicTop(lines, topic) });
    host.onChange();
  };
  /** The catalog came: an open help page shows it, where it was. */
  const helpCatalog = (entries: readonly CatalogEntry[], topic: string | undefined, focus: HelpFocus): void => {
    catalog = entries;
    const current = page();
    if (current?.kind !== "help") return;
    const lines = helpText(focus);
    setPage({ ...current, lines, top: topic ? topicTop(lines, topic) : current.top });
    host.onChange();
  };
  const openHelp = (topic?: string): void => {
    const focus = host.focus();
    showHelp(topic, focus);
    if (catalogAsked) return;
    catalogAsked = true;
    void backend()
      .then((loaded) => loaded.loadCatalog())
      .then((entries) => helpCatalog(entries, topic, focus))
      .catch(() => (catalogAsked = false));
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

  const newSession = (): void => {
    if (host.newSession) return host.newSession();
    host.openSessions();
    host.toast(NEW_SESSION_HINT);
  };

  /** A classic tab verb: the host's move between sessions, else Sessions. */
  const tabMove = (verb: TabVerb, index: number | undefined): void => {
    if (host.tab) return host.tab(verb, index);
    host.openSessions();
    host.toast(TAB_TOAST);
  };

  /** A command shell2 answers itself: its lines are command output. */
  const runLocal = async (command: LocalCommand): Promise<void> => {
    const title = LOCAL_TITLES[command];
    const bridge = host.bridge();
    const request = (method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> =>
      bridge ? bridge.request(method, params, timeoutMs) : Promise.reject(new Error(OFFLINE_REFUSAL));
    output.begin(title);
    try {
      const lines = await localLines(command, { request, background: () => host.background?.() ?? [], now: host.now ?? Date.now, mode: () => host.mode?.() ?? "", offline: () => bridge === null, signIn: () => ({ credential: activeCredential(), account: activeAccount() }) });
      output.add(lines.join("\n"));
    } catch (error) {
      output.add(`${failedMark()} ${title}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      output.end();
    }
  };

  const ROUTES: Readonly<Record<Route["kind"], (route: Route) => boolean>> = {
    tasks: always(() => host.openTasks()),
    sessions: always(() => host.openSessions()),
    help: (one) => one.kind === "help" && always(() => openHelp(one.topic))(),
    palette: always(openPalette),
    quit: always(() => host.quit()),
    graph: (one) => one.kind === "graph" && always(() => (host.openGraph ? host.openGraph(one.id) : host.openTasks()))(),
    page: (one) => one.kind === "page" && (host.openPage?.(one.page, one.target) ?? false),
    toast: (one) => one.kind === "toast" && always(() => host.toast(one.text))(),
    "new-session": always(newSession),
    resume: (one) => one.kind === "resume" && optional(host.resume !== undefined, () => host.resume?.(one.id)),
    undo: () => optional(host.undo !== undefined, () => host.undo?.()),
    rewind: () => optional(host.rewind !== undefined, () => host.rewind?.()),
    tab: (one) => one.kind === "tab" && always(() => tabMove(one.verb, one.index))(),
    team: (one) => one.kind === "team" && always(() => (host.openTeam ? host.openTeam(one.id) : host.openTasks()))(),
    loop: (one) => one.kind === "loop" && optional(host.openLoop !== undefined, () => host.openLoop?.(one.id)),
    local: (one) => one.kind === "local" && always(() => void runLocal(one.command))(),
  };
  const route = (one: Route): boolean => ROUTES[one.kind](one);
  /** A route of the frozen code: a page that is not mounted says so. */
  const sayRoute = (one: Route): void => {
    if (!route(one) && one.kind === "page") host.toast(pageNotYet(one.page));
  };

  /** A6: the Ask a frozen command fetched (`/venue approvals|questions`)
   * is in the dock once its reply is projected, one task later. */
  const openAsk = (): void => void setTimeout(() => host.viewKey("ctrl+g"), 0);
  /** A classic tab is a session here (`tabCreate`): open it, or start one. */
  const openSession = (id: string): void => {
    if (id === "") return newSession();
    if (host.resume) host.resume(id);
    else host.openSessions();
  };

  const sinks: SinkHost = {
    output,
    route: sayRoute,
    toast: (text: string, severity?: Severity) => host.toast(text, severity),
    submit: (text: string) => void host.submit(text),
    relay: (text: string) => void (host.relay ? host.relay(text) : host.submit(text)),
    setDraft: (text: string) => host.setDraft(text),
    // A33: a palette row, a picker's Enter and the connect wizard run their
    // line as a typed one does (`port` is made below, before any call).
    dispatch: (line: string) => port.dispatch(line),
    openAsk,
    openSession,
    sideQuestion: (question: string) => host.sideQuestion?.(question),
    jobShown: (raw) => host.jobShown?.(raw) ?? false,
  };

  const typedPort: SlashPort = createCommandPort({ host: { route, prose: (line) => host.submit(line) }, output, load: backend });
  /** persona-15: the command the tour offered has run; say where the tour
   * is, after what the command itself said. */
  const afterTour = (line: string): void => {
    const said = (host.tour ?? TOUR_FOLLOW).ran(line);
    if (said !== undefined) host.toast(saidLast === "" ? said : `${saidLast} · ${said}`);
  };
  const port: SlashPort = {
    ...typedPort,
    dispatch: (line) => {
      saidLast = "";
      const result = typedPort.dispatch(line);
      void Promise.resolve(result).then(
        () => afterTour(line),
        () => undefined,
      );
      return result;
    },
  };
  const runForPage = async (line: string): Promise<unknown> => {
    forPage += 1;
    try {
      return await port.dispatch(line);
    } finally {
      forPage -= 1;
    }
  };
  const overlayOpen = (): boolean => openOverlays(entries()).length > 0;

  const pageChord = (current: TextPage, chord: string): KeyVerdict => {
    // A typed key over a command's output closes it and types on (`/usage`
    // over `/theme list`): the composer, focused again, takes the key.
    if (current.kind === "output" && typesText(chord)) {
      setPage(null);
      host.onChange();
      return "none";
    }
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

  /** Ctrl+/ and Ctrl+. (classic `slash.open`, `openCommandPalette("/")`,
   * whose seed is dropped): the palette; the draft stays. */
  const slashOpen = openPalette;
  const GLOBAL_RUNS: Readonly<Record<string, () => void>> = {
    "ctrl+p": openPalette,
    f1: () => openHelp(),
    "ctrl+n": newSession,
    // Alt+W: the newest workflow run's DAG (lane L5 picks it for "").
    "alt+w": () => void route({ kind: "graph", id: "" }),
    "ctrl+/": slashOpen,
    "ctrl+slash": slashOpen,
    "ctrl+.": slashOpen,
    "ctrl+period": slashOpen,
  };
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
    // A saved chord of an action wins over a removed key's toast.
    const target = overrideTarget(overrides, chord);
    if (target !== undefined) {
      runTarget(target);
      return "used";
    }
    const removed = removedKeyToast(chord);
    if (removed === undefined) return "none";
    host.toast(removed);
    return "used";
  };

  const keyboard = (key: ComposerKey): KeyVerdict => {
    const chord = chordOf(key);
    if (overlayOpen()) {
      if (chord !== OVERLAY_ESCAPE) return "overlay";
      // 2026-12-24 (audit slash.md E): an overlay in a step of its own (a
      // pending confirm) takes its Esc; the sweep closed the whole overlay.
      if (classic?.ownsEscape?.()) return "overlay";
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
    return pageScreen(base, current, host.project(), columns, toast, host.chrome?.());
  };

  const migrated = migrationToast(overrides);
  if (migrated !== "") queueMicrotask(() => host.toast(migrated));

  return {
    port,
    runForPage,
    hasKeys: () => page() !== null || overlayOpen(),
    pageOpen: () => page() !== null,
    overlayKeys: () => (overlayOpen() ? overlayKeys(classic?.ownsEscape?.() ?? false) : undefined),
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
