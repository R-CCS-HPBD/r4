/** The Sessions lane of shell2 (UX-S5): the inbox, the idle screen's recent
 * sessions, the terminal title. The seam is `./types`. */

export * from "./types";
export { clip, entryDetail, entryStateKey, isRemoteRunning, oneLine } from "./entry";
export { parseEntry, parseSessionList, parseTime } from "./records";
export { liveSession, liveSessions } from "./live";
export { type InboxSection, NEW_TITLE, inboxRows, inboxSections, questionLine } from "./inbox";
export { applyInboxKey, closeInbox, initialInbox, openInbox, selectedRow } from "./inbox-keys";
export {
  type InboxRenderInput,
  type RowLineOptions,
  FILTER_HINT,
  INBOX_MIN_WIDTH,
  ON_SCREEN,
  TITLE_MAX_WIDTH,
  TITLE_MIN_WIDTH,
  groupTitle,
  inboxFooterKeys,
  inboxLines,
  inboxPrompt,
  inboxRightText,
  inboxRowLine,
  inboxTitleWidth,
} from "./inbox-render";
export { type RecentOptions, recentSessions } from "./recent";
export { type TitleCounts, type TitleWriter, createTitleWriter, titleSequence, titleText } from "./title";
export { type FeedOptions, SessionsFeed, failureText } from "./feed";
