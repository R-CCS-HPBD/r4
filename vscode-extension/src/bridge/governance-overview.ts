/**
 * Read-only chat projection of the bridge's governance overview reply.
 * Pure and host-independent: no runtime imports, requests, or UI objects.
 */

export type OutputLine = { kind: "info" | "error"; text: string };

type Row = Record<string, unknown>;

type SectionSpec = {
  key: "ownership" | "quotas" | "audit";
  title: string;
  aliases: string[];
  fields: string[][];
};

type ProjectedSection = {
  readable: boolean;
  lines: OutputLine[];
};

const MAX_ROWS = 15;
const MAX_FIELD_LENGTH = 120;
const MAX_LINE_LENGTH = 400;

const SECTIONS: SectionSpec[] = [
  {
    key: "ownership",
    title: "Ownership",
    aliases: ["records", "entries", "ownership"],
    fields: [["resource_type", "type"], ["resource_id", "id"], ["owner_id", "owner"], ["tier"]],
  },
  {
    key: "quotas",
    title: "Quotas",
    aliases: ["quotas"],
    fields: [
      ["project_id"],
      ["resource_type", "type"],
      ["resource_id", "id"],
      ["tier"],
      ["max_count", "limit", "max"],
      ["warn_count"],
      ["current_count", "current"],
    ],
  },
  {
    key: "audit",
    title: "Recent audit",
    aliases: ["rows", "events"],
    fields: [["timestamp", "created_at", "ts"], ["actor", "user_id"], ["action", "event"], ["detail"]],
  },
];

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clip(text: string, maximum: number): string {
  return text.length > maximum ? `${text.slice(0, maximum - 1)}…` : text;
}

function fieldText(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);
  return clip(text.replace(/\s+/g, " ").trim(), MAX_FIELD_LENGTH);
}

function rowField(row: Row, names: string[]): string | null {
  for (const name of names) {
    const value = row[name];
    if (value !== undefined && value !== null) return `${name}=${fieldText(value)}`;
  }
  return null;
}

function rowLine(row: Row, fields: string[][]): OutputLine {
  const parts: string[] = [];
  for (const names of fields) {
    const part = rowField(row, names);
    if (part !== null) parts.push(part);
  }
  const text = parts.length > 0 ? parts.join(" · ") : "(no fields)";
  return { kind: "info", text: clip(`  ${text}`, MAX_LINE_LENGTH) };
}

function rowsFromSection(section: unknown, aliases: string[]): unknown[] | null {
  if (Array.isArray(section)) return section;
  if (!isRow(section)) return null;
  for (const alias of aliases) {
    const rows = section[alias];
    if (rows !== undefined && rows !== null) return Array.isArray(rows) ? rows : null;
  }
  return null;
}

function malformedSection(spec: SectionSpec): ProjectedSection {
  return {
    readable: false,
    lines: [{ kind: "error", text: `${spec.title}: malformed section` }],
  };
}

function projectSection(reply: Row, spec: SectionSpec): ProjectedSection {
  const section = reply[spec.key];
  if (isRow(section) && "error" in section) {
    if (typeof section.error !== "string") return malformedSection(spec);
    const detail = fieldText(section.error) || "unknown error";
    return { readable: true, lines: [{ kind: "error", text: `${spec.title}: ${detail}` }] };
  }
  const rows = rowsFromSection(section, spec.aliases);
  if (rows === null) return malformedSection(spec);
  if (rows.length === 0) {
    return { readable: true, lines: [{ kind: "info", text: `${spec.title}: empty` }] };
  }
  // Array.from materializes sparse holes so they cannot become undefined lines.
  const shown = Array.from(rows.slice(0, MAX_ROWS));
  if (!shown.every(isRow)) return malformedSection(spec);
  const heading = rows.length > MAX_ROWS
    ? `${spec.title} (showing first ${MAX_ROWS} of ${rows.length})`
    : `${spec.title} (${rows.length})`;
  return {
    readable: true,
    lines: [{ kind: "info", text: heading }, ...shown.map((row) => rowLine(row, spec.fields))],
  };
}

/** Project a bridge reply into bounded chat lines, or reject a wholly bad reply. */
export function governanceOverviewLines(reply: unknown): OutputLine[] {
  if (!isRow(reply)) throw new Error("governance overview: malformed reply (expected an object)");
  const sections = SECTIONS.map((spec) => projectSection(reply, spec));
  if (!sections.some((section) => section.readable)) {
    throw new Error("governance overview: malformed reply (no readable sections)");
  }
  return sections.flatMap((section) => section.lines);
}
