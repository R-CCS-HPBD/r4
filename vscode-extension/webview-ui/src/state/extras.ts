/**
 * Per-session read-models of the bridge backend (ADR-103 VP-2b): the
 * queued messages, the session's changed files, its plan, and the passages
 * each turn cited. Pure; folded after the store's reducer chain.
 */

import type { ChangedFile, InboundEvent, PlanStepRow, SessionFilterState, ViewCitation } from '@/types/protocol';

export interface ExtrasSlice {
  queue: Record<string, string[]>;
  files: Record<string, ChangedFile[]>;
  plan: Record<string, PlanStepRow[]>;
  /** citations[sessionId][turnId] */
  citations: Record<string, Record<string, ViewCitation[]>>;
  /** The latest `@` candidates and the query they answer. */
  mentions: { query: string; items: string[] };
  /** `/changes` asked to open a dock panel; `seq` makes each ask distinct. */
  dockFocus: Record<string, { panel: string; seq: number }>;
  /** "bridge" once the bridge backend announced itself (it queues while streaming). */
  backend: string;
  /** VP-3a: the status-bar chips per session (`sbx:on`, the web-access label). */
  policy: Record<string, { sandboxChip: string; web: string }>;
  /** The session's server permission mode; an empty value is unavailable. */
  permissionMode: Record<string, string>;
  /** VP-4b: the armed-team chip per session ("" = not armed). */
  teamArmed: Record<string, string>;
  /** VP-2d: the live slash catalog (empty until the bridge sends it). */
  slashCatalog: { name: string; hint: string }[];
  /** VP-2c: the prompt each session is editing (its turn id). */
  rewind: Record<string, string>;
  /** VP-3b: the `remote:` chip per session and its state (ok/warn/error/info/dim). */
  venue: Record<string, { chip: string; state: string }>;
  /** VP-3a: the Sessions filters last sent to the server. */
  sessionFilter: SessionFilterState;
  /** A pane's own failure (Studio, System, Knowledge), said in that pane and
   * never as the chat's status (D4). `notHere`: a chat tab has no such pane. */
  paneErrors: Partial<Record<PaneId, PaneError>>;
  /** The first model inventory has arrived (loading ≠ empty, D4). */
  inventoryLoaded: boolean;
  /** What the platform answered: signed-out, expired, unreachable, no-model
   * or ready ("" until the first inventory). See `lib/status-text`. */
  platform: string;
  /** Sources that refused the saved sign-in while another one answered. */
  reauth: number;
  /** Where the last project create/switch was asked: the Chat top bar or Studio. */
  projectAsk: ProjectOrigin;
  /** That request failed: said where it was asked, the id handed back (D3). */
  projectFailure?: ProjectFailureNote;
  /** "R4: Show Help" asked for the overlay; each ask is a new number. */
  helpAsk: number;
}

export type PaneId = 'studio' | 'system' | 'knowledge';

export interface PaneError {
  message: string;
  notHere: boolean;
  /** An action failed, not a load: the pane's button reloads, and says so. */
  action: boolean;
}

export type ProjectOrigin = 'bar' | 'studio';

export interface ProjectFailureNote {
  origin: ProjectOrigin;
  action: 'create' | 'switch';
  projectId: string;
  message: string;
  /** Each failure is a new number (the same id can fail twice). */
  seq: number;
}

export const initialExtras: ExtrasSlice = {
  queue: {},
  files: {},
  plan: {},
  citations: {},
  mentions: { query: '', items: [] },
  dockFocus: {},
  backend: '',
  policy: {},
  permissionMode: {},
  venue: {},
  rewind: {},
  slashCatalog: [],
  teamArmed: {},
  sessionFilter: { state: '', venue: '', includeArchived: false },
  paneErrors: {},
  inventoryLoaded: false,
  platform: '',
  reauth: 0,
  projectAsk: 'bar',
  helpAsk: 0,
};

/** The pane loaded (or is being asked again): its error is over. */
function withoutPaneError(extras: ExtrasSlice, pane: PaneId): ExtrasSlice {
  if (!extras.paneErrors[pane]) return extras;
  const { [pane]: _gone, ...rest } = extras.paneErrors;
  return { ...extras, paneErrors: rest };
}

/** The inventory's platform state; a host that sends only `connected` (an
 * older one) is read as before. */
function platformOf(event: { platform?: unknown; connected?: unknown; endpoints?: unknown[] }): string {
  if (typeof event.platform === 'string' && event.platform) return event.platform;
  if (!event.connected) return 'signed-out';
  return (event.endpoints ?? []).length > 0 ? 'ready' : 'no-model';
}

/** Another program answers now: what the one before said about a session
 * (its chips, its queue, its todos and files, its command list) is not said
 * under the new name. The store drops that program's chats with it. */
function withBackend(extras: ExtrasSlice, backend: string): ExtrasSlice {
  if (extras.backend === backend) return extras;
  if (!extras.backend) return { ...extras, backend };
  return { ...extras, backend, policy: {}, permissionMode: {}, venue: {}, teamArmed: {}, queue: {}, slashCatalog: [], files: {}, plan: {}, citations: {}, dockFocus: {}, rewind: {} };
}

function withoutReplacedPermission(extras: ExtrasSlice, event: { replaced?: { from: string } }): ExtrasSlice {
  if (!event.replaced) return extras;
  const { [event.replaced.from]: _gone, ...permissionMode } = extras.permissionMode;
  return { ...extras, permissionMode };
}

function permissionModeValue(value: unknown): string {
  return typeof value === 'string' && ['ask_always', 'auto_safe', 'deny', 'trust'].includes(value) ? value : 'unknown';
}

function withoutProjectFailure(extras: ExtrasSlice): ExtrasSlice {
  if (!extras.projectFailure) return extras;
  const { projectFailure: _gone, ...rest } = extras;
  return rest;
}

type Handler = (extras: ExtrasSlice, event: any) => ExtrasSlice;

const HANDLERS: Record<string, Handler> = {
  queueState: (x, e) => ({ ...x, queue: { ...x.queue, [e.sessionId]: e.items } }),
  filesChanged: (x, e) => ({ ...x, files: { ...x.files, [e.sessionId]: e.files } }),
  planState: (x, e) => ({ ...x, plan: { ...x.plan, [e.sessionId]: e.steps } }),
  citations: (x, e) => {
    if (!e.turnId) return x;
    const bySession = { ...(x.citations[e.sessionId] ?? {}), [e.turnId]: e.citations };
    return { ...x, citations: { ...x.citations, [e.sessionId]: bySession } };
  },
  mentionCandidates: (x, e) => ({ ...x, mentions: { query: e.query, items: e.items } }),
  dockFocus: (x, e) => ({
    ...x,
    dockFocus: { ...x.dockFocus, [e.sessionId]: { panel: e.panel, seq: (x.dockFocus[e.sessionId]?.seq ?? 0) + 1 } },
  }),
  backendInfo: (x, e) => withBackend(x, e.backend),
  sessionFilterState: (x, e) => ({ ...x, sessionFilter: e.filter }),
  teamArmed: (x, e) => ({ ...x, teamArmed: { ...x.teamArmed, [e.sessionId]: e.label } }),
  slashCatalog: (x, e) => ({ ...x, slashCatalog: e.commands }),
  rewindPending: (x, e) => ({ ...x, rewind: { ...x.rewind, [e.sessionId]: e.turnId } }),
  truncateFrom: (x, e) => ({ ...x, rewind: { ...x.rewind, [e.sessionId]: '' } }),
  venueState: (x, e) => ({ ...x, venue: { ...x.venue, [e.sessionId]: { chip: e.chip, state: e.chipState } } }),
  paneError: (x, e) => ({
    ...x,
    paneErrors: { ...x.paneErrors, [e.pane]: { message: e.message, notHere: e.notHere === true, action: e.action === true } },
  }),
  'ui/projectAsk': (x, e) => ({ ...withoutProjectFailure(x), projectAsk: e.origin }),
  'ui/projectFailureSeen': (x) => withoutProjectFailure(x),
  projectFailed: (x, e) => ({
    ...x,
    projectFailure: { origin: x.projectAsk, action: e.action, projectId: e.projectId, message: e.message, seq: (x.projectFailure?.seq ?? 0) + 1 },
  }),
  'ui/paneRetry': (x, e) => withoutPaneError(x, e.pane),
  systemState: (x) => withoutPaneError(x, 'system'),
  studioState: (x) => withoutPaneError(x, 'studio'),
  knowledgeState: (x) => withoutPaneError(x, 'knowledge'),
  inventory: (x, e) => {
    const platform = platformOf(e);
    const reauth = typeof e.reauth === 'number' && e.reauth > 0 ? e.reauth : 0;
    if (x.inventoryLoaded && x.platform === platform && x.reauth === reauth) return x;
    return { ...x, inventoryLoaded: true, platform, reauth };
  },
  showHelp: (x) => ({ ...x, helpAsk: x.helpAsk + 1 }),
  policyState: (x, e) => ({ ...x, policy: { ...x.policy, [e.sessionId]: { sandboxChip: e.sandboxChip, web: e.web } } }),
  permissionModeChanged: (x, e) => ({ ...x, permissionMode: { ...x.permissionMode, [e.sessionId]: permissionModeValue(e.mode) } }),
  sessionSelected: (x, e) => withoutReplacedPermission(x, e),
};

/** The slice after one event; the same object when the event is not one of these. */
export function reduceExtras(extras: ExtrasSlice, event: InboundEvent | { type: string }): ExtrasSlice {
  const handler = HANDLERS[event.type];
  return handler ? handler(extras, event) : extras;
}

/** Plan glyphs, as the console draws todo status. */
export const PLAN_GLYPH: Record<string, string> = {
  completed: '✓',
  done: '✓',
  in_progress: '◐',
  running: '◐',
  pending: '○',
  todo: '○',
  failed: '✗',
  cancelled: '⊘',
  blocked: '⚠',
};

/** "3/5 done" for the plan header; null when there is no plan. */
export function planSummary(steps: PlanStepRow[] | undefined): string | null {
  if (!steps || steps.length === 0) return null;
  const done = steps.filter((s) => s.status === 'completed' || s.status === 'done').length;
  return `${done}/${steps.length} done`;
}
