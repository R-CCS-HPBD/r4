/**
 * /tour — the full R4/UMRS function map.
 *
 * North-star flow intro is curated (short, stable). The function index is
 * BUILT FROM THE LIVE CATALOG (localSlashCommands) — the old hardcoded tour
 * went stale within weeks; a catalog-derived one can't.
 */

import { tourShell } from "./tour-shell";
import { tourChapterLines } from "./tour-steps";

interface SubEntry {
  name: string;
  help: string;
}

/** The catalog fields this pure renderer reads; keep UI command modules out of consumers. */
interface SlashCommandEntry {
  name: string;
  help: string;
  category: string;
  takesArgs: boolean;
  subs?: SubEntry[];
}

/** Core-flow narrative (F1–F4 from the 2026-09-15 core-flows plan). */
const CORE_FLOWS: string[] = [
  "— core flows (what r4/umrs is for) —",
  "  1. chat with registered endpoints — type a message; R4 answers via the active model",
  "  2. project-oriented knowledge build-up — every project owns a corpus + graph",
  "  3. agentic work control, local+remote — one Work view for runs/jobs/approvals",
  "  4. umrs workflow control — folded into the same Work view (executions + graph)",
  "",
];

const GROUP_TITLES: Array<{ category: string; title: string }> = [
  { category: "project", title: "project lifecycle (knowledge build)" },
  { category: "endpoint", title: "models · endpoints · operations" },
  { category: "companion", title: "session & science tools" },
  { category: "ui", title: "console · views · settings" },
];

interface TourMapOptions {
  entries: SlashCommandEntry[];
  projectSubs: SubEntry[];
  endpointSubs: SubEntry[];
}

const byName = (a: SlashCommandEntry, b: SlashCommandEntry) => a.name.localeCompare(b.name);

function groupByCategory(entries: SlashCommandEntry[]): Map<string, SlashCommandEntry[]> {
  const byCat = new Map<string, SlashCommandEntry[]>();
  for (const entry of entries) {
    const bucket = byCat.get(entry.category) ?? [];
    bucket.push(entry);
    byCat.set(entry.category, bucket);
  }
  return byCat;
}

/** The sub rows under one command: the project / endpoint families in
 * full, any other family as one line of names. */
function subLines(entry: SlashCommandEntry, opts: TourMapOptions): string[] {
  const family = entry.name === "project" ? opts.projectSubs : entry.name === "endpoint" ? opts.endpointSubs : null;
  if (family) return family.map((sub) => `    · ${sub.name} — ${sub.help}`);
  if (!entry.subs || entry.subs.length === 0) return [];
  return [`    · ${entry.subs.map((s) => s.name).join(" · ")}`];
}

/** One titled group; names already listed (`seen`) are not repeated. */
function groupLines(title: string, entries: SlashCommandEntry[], seen: Set<string>, opts: TourMapOptions): string[] {
  if (entries.length === 0) return [];
  const lines = [`— ${title} —`];
  for (const entry of entries.sort(byName)) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);
    lines.push(`  /${entry.name} — ${entry.help}`, ...subLines(entry, opts));
  }
  return lines;
}

/** Commands of a category without a titled group. */
function restLines(rest: SlashCommandEntry[]): string[] {
  if (rest.length === 0) return [];
  return ["— more —", ...rest.sort(byName).map((entry) => `  /${entry.name} — ${entry.help}`)];
}

/** The guided tour's chapters (2026-12-04): number, title, key, first step. */
function chapterLines(): string[] {
  return [
    "— guided tour: chapters (/tour opens it · /tour <chapter> or /tour <step number> jumps) —",
    ...tourChapterLines(),
    "",
  ];
}

const EVERYWHERE: string[] = [
  "",
  "— everywhere —",
  "  Esc back/stop · Tab pane focus · ctrl+g transcript → c copy, s save, k knowledge · ! shell · @ file",
  "  approvals: y allow (remembers for session) · p always (project) · n reject (+feedback)",
  "  /theme <name> recolors (13 palettes, live preview) · /work opens the Work view",
  "  quit: /quit or Ctrl+Q",
];

/** The same block in shell2 (`R4_TUI_SHELL=next`, 2026-12-04): it has no
 * panes to Tab through, no Ctrl+Q and no Work view. */
const EVERYWHERE_NEXT: string[] = [
  "",
  "— everywhere —",
  "  Esc Esc stop · ^T tasks · ^K sessions · ^G next Ask · quit: /quit or Ctrl+C twice",
  "  ? keys · /help commands · ^P palette",
];

function everywhereLines(): string[] {
  return tourShell() === "next" ? EVERYWHERE_NEXT : EVERYWHERE;
}

/** Build the full tour. Every catalog command appears exactly once. */
export function buildTourLines(opts: TourMapOptions): string[] {
  const lines: string[] = [...chapterLines(), ...CORE_FLOWS];
  const seen = new Set<string>();
  const byCat = groupByCategory(opts.entries);
  for (const { category, title } of GROUP_TITLES) {
    lines.push(...groupLines(title, byCat.get(category) ?? [], seen, opts));
    byCat.delete(category);
  }
  const rest = [...byCat.values()].flat().filter((e) => !seen.has(e.name));
  return [...lines, ...restLines(rest), ...everywhereLines()];
}
