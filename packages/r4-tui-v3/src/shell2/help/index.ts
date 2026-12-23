/**
 * The `?` help page (lane UX-S6c; plan 2026-11-24 UI-D2: "Help overlay —
 * rewritten as the `?` page"). The key table of section 2.7 and the keys of
 * what has the focus; the command output page uses the same text page.
 */

export {
  type CatalogEntry,
  FOCUS_KEYS,
  GETTING_STARTED,
  GLOBAL_KEYS,
  type HelpFocus,
  type KeyRow,
  type KeySection,
  PAGE_KEYS,
  WHERE_MOVED,
  catalogSection,
  helpSections,
} from "./keys";
export {
  CLOSE_KEYS,
  type HelpPageInput,
  PAGE_FOOTER,
  PAGE_FOOTER_KEYS,
  type TextPage,
  helpLines,
  helpPageLines,
  openPage,
  pageKey,
  pageRoom,
  pageScreen,
  outputLines,
  textLines,
  topicLine,
  typesText,
  versionLine,
  wrapWords,
} from "./page";
