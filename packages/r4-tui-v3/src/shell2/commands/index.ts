/**
 * The command lane of shell2 (UX-S6c): slash and palette over the frozen
 * `commands/slash.ts`, the setup overlays mounted unchanged, the command
 * output page. See README.md.
 */

export { type CommandHost, type CommandLayer, type KeyVerdict, createCommandLayer } from "./controller";
export { type Classic, type ClassicHost, type ClassicRail, OFFLINE_RAIL, OFFLINE_REFUSAL, loadClassic } from "./classic";
export { type CommandPortOptions, type RouteHost, createCommandPort } from "./port";
export { OutputCollector, type Shown, TOAST_MAX, cardLines, errorCardLines, showText } from "./output";
export { type OverlayEntry, CommandOverlays, openOverlays } from "./overlays";
export { overlayFooter, overlayKeys } from "./overlay-footer";
export { type ActionsLike, type SinkHost, classicSinks, installSinks } from "./sinks";
export {
  LIST_ROUTES,
  PANE_ROUTES,
  type PageName,
  type Route,
  VERB_ROUTES,
  navigationRows,
  pageNotYet,
  paneRoute,
  resolveRoute,
  routeWords,
  splitCommand,
} from "./routes";
