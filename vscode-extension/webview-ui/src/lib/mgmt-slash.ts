/**
 * M5 management slash-verb resolver — pure, port of the v3 canonical table
 * (packages/r4-tui-v3/src/commands/slash.ts). All three surfaces accept the
 * same verbs and produce the same card kind + argument bundle.
 *
 * Returns null when the verb should stay on the backend approval path
 * (mutations: run/cancel/approve, stop/start).
 */
import type { MgmtCardKind } from '@/types/protocol';

const WORKFLOW_CANONICAL: Record<string, MgmtCardKind | null> = {
  list: 'wf-list',
  ls: 'wf-list',
  '': 'wf-list',
  show: 'wf-show',
  describe: 'wf-show',
  info: 'wf-show',
  status: 'wf-run',
  state: 'wf-run',
  results: 'wf-results',
  output: 'wf-results',
  export: 'wf-export',
};

function resolveWorkflowVerb(verb: string, tokens: string[]): { kind: MgmtCardKind; arg?: string } | null {
  if (!(verb in WORKFLOW_CANONICAL)) return null;
  const kind = WORKFLOW_CANONICAL[verb];
  if (!kind || kind === 'wf-list') return { kind: kind ?? 'wf-list' };
  // A missing export name becomes a card argument error, never a model turn.
  if (kind === 'wf-export') return tokens[1] ? { kind, arg: tokens[1] } : { kind };
  const arg = tokens[1];
  return arg ? { kind, arg } : null;
}

function resolveLoopVerb(verb: string, tokens: string[]): { kind: MgmtCardKind; arg?: string } | null {
  if (verb === 'list' || verb === 'ls' || verb === '') return { kind: 'loop-list' };
  if (verb === 'status' || verb === 'show') {
    const arg = tokens[1];
    return arg ? { kind: 'loop-status', arg } : null;
  }
  return null;
}

/** Bare, status, show and detail are cards; anything else is a query, which
 * goes where a message goes (it used to be dropped for the status card). */
function resolveKnowledgeVerb(verb: string): { kind: MgmtCardKind } | null {
  if (verb === 'detail') return { kind: 'knowledge-detail' };
  return ['', 'status', 'show'].includes(verb) ? { kind: 'knowledge-status' } : null;
}

/** Resolve `/workflow …`, `/loop …`, `/session view`, `/knowledge …`,
 * `/graph [id]` text into a management card query, or null when the text
 * should go through normal chat/approval paths. */
export function resolveMgmtVerb(body: string): { kind: MgmtCardKind; arg?: string } | null {
  const m = body.trim().match(/^\/(workflow|loop|session|knowledge|graph)\b\s*(.*)$/i);
  if (!m) return null;
  const group = m[1].toLowerCase();
  const tokens = (m[2] ?? '').trim().split(/\s+/).filter(Boolean);
  const verb = (tokens[0] ?? '').toLowerCase();

  return VERB_RESOLVERS[group](verb, tokens);
}

type Resolver = (verb: string, tokens: string[]) => { kind: MgmtCardKind; arg?: string } | null;

const VERB_RESOLVERS: Record<string, Resolver> = {
  workflow: resolveWorkflowVerb,
  loop: resolveLoopVerb,
  session: (verb) => (verb === 'view' || !verb ? { kind: 'session-view' } : null),
  knowledge: resolveKnowledgeVerb,
  graph: (_verb, tokens) => (tokens[0] ? { kind: 'knowledge-graph', arg: tokens[0] } : { kind: 'knowledge-status' }),
};

// ── A2: webview slash autocomplete catalog ──────────────────────────────

export interface SlashSuggestion {
  /** Verb name without the leading slash. */
  name: string;
  /** One-line hint shown in the popup. */
  hint: string;
  /** Local verbs run in the webview; mgmt verbs summon cards. */
  runs: 'local' | 'mgmt';
}

/** Static catalog of slash verbs this surface actually handles. */
export const WEBVIEW_SLASH_SUGGESTIONS: readonly SlashSuggestion[] = [
  { name: 'undo', hint: 'restore the last prompt into the composer', runs: 'local' },
  { name: 'compact', hint: 'summarize older conversation (/compact [N])', runs: 'local' },
  { name: 'workflow', hint: 'list / show / status / results <name>', runs: 'mgmt' },
  { name: 'loop', hint: 'list / status <id> research loops', runs: 'mgmt' },
  { name: 'session', hint: 'view — current research session aggregate', runs: 'mgmt' },
  { name: 'knowledge', hint: 'status / detail, or <query> to search', runs: 'mgmt' },
  { name: 'graph', hint: '[id] — knowledge graph view or node focus', runs: 'mgmt' },
];

/**
 * Autocomplete matches for the fragment after `/`, while the prompt is a
 * bare slash prefix (leading whitespace OK, no space after the verb yet).
 * Empty fragment returns the full catalog.
 */
export function filterSlashSuggestions(text: string, live: readonly { name: string; hint: string }[] = []): SlashSuggestion[] {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('/') || trimmed.includes(' ')) return [];
  const fragment = trimmed.slice(1).toLowerCase();
  const all = withLiveCatalog(live);
  return fragment ? all.filter((s) => s.name.startsWith(fragment)) : all;
}

/** VP-2d: the bridge's catalog (and the host's verbs) next to this surface's
 * own verbs; a name both have keeps this surface's entry (it runs here). */
function withLiveCatalog(live: readonly { name: string; hint: string }[]): SlashSuggestion[] {
  const own = new Set(WEBVIEW_SLASH_SUGGESTIONS.map((s) => s.name));
  const extra = live.filter((c) => !own.has(c.name)).map((c) => ({ name: c.name, hint: c.hint, runs: 'local' as const }));
  return [...WEBVIEW_SLASH_SUGGESTIONS, ...extra];
}

/**
 * The line shown when a `/name` being typed matches no command (review
 * 2026-12-30: the list closed without a word). "" while there is a match,
 * or the text is not a bare `/name` (a pasted path such as /tmp/x.log is
 * not a command being typed). What Enter then does is said, and is true for
 * the backend: the bridge offers the nearest name, the acp program gets the
 * line as plain text. Silent while the line under the box already speaks
 * about this text (`noticeShown`: "Did you mean /x?"): one line at a time.
 */
export function slashNoMatchText(text: string, matches: number, backend: string, noticeShown = false): string {
  const trimmed = text.trimStart();
  if (noticeShown || matches > 0 || !/^\/[\w-]+$/.test(trimmed)) return '';
  const next = backend === 'bridge'
    ? 'Type / alone to see the list.'
    : 'Enter sends it to the agent as plain text; / alone shows the commands answered here.';
  return `No command matches ${trimmed}. ${next}`;
}

/** Every name the popup can offer: this surface's verbs and the live catalog. */
export function slashNames(live: readonly { name: string; hint: string }[] = []): string[] {
  return withLiveCatalog(live).map((s) => s.name);
}

/** Edit distance between two short names (insert, delete, substitute). */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, swap));
    }
    row = next;
  }
  return row[b.length];
}

/** How far `typed` is from `name`: 0 for a prefix, else the edit distance. */
function slashDistance(typed: string, name: string): number {
  return name.startsWith(typed) ? 0 : editDistance(typed, name);
}

/**
 * The catalog name nearest to a mistyped one, or null when nothing is near
 * (a prefix, or at most 2 edits and fewer than half the typed letters). It
 * is only ever offered ("did you mean"), never run in place of the text.
 */
export function nearestSlash(typed: string, names: readonly string[]): string | null {
  const want = typed.toLowerCase();
  if (!want) return null;
  const limit = Math.min(2, Math.floor((want.length - 1) / 2));
  let best: { name: string; distance: number } | null = null;
  for (const name of names) {
    const distance = slashDistance(want, name);
    if (distance <= limit && (!best || distance < best.distance)) best = { name, distance };
  }
  return best ? best.name : null;
}
