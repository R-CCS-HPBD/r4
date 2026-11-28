/**
 * The `?` help page (lane UX-S6c; plan 2026-11-24 UI-D2: "Help overlay —
 * rewritten as the `?` page"). The key table of section 2.7 and the keys of
 * what has the focus; the command output page uses the same text page.
 */

export { GLOBAL_KEYS, type HelpFocus, type KeyRow, type KeySection, PAGE_KEYS, helpSections } from "./keys";
export {
  CLOSE_KEYS,
  PAGE_FOOTER,
  type TextPage,
  helpLines,
  openPage,
  pageKey,
  pageRoom,
  pageScreen,
  textLines,
  wrapWords,
} from "./page";
