/**
 * The marks of a citation block the projection writes and the renderer and
 * the shell read (2026-12-24, next-shell parity, knowledge rows Ci1 to
 * Ci3). The view contract has no field for them, so they travel in the
 * block's `summary` and `body`:
 *
 *   summary  "<title>"                          the answer cited the passage
 *            "<title> (retrieved, not cited)"   it was shown and not cited
 *   body     "<preview, one line>"              optional
 *            "source: <source_id>"              optional
 *            "project: <project_id>"            optional
 */

/** What a citation row's summary ends with when the answer did not cite it. */
export const RETRIEVED_SUFFIX = " (retrieved, not cited)";

const HANDLE_LINE = /^(source|project): (.+)$/;

export interface CitationNotes {
  /** The passage's preview text; "" without one. */
  preview: string;
  /** The fallback handle of `citation.open`; "" without one. */
  sourceId: string;
  /** The project the passage belongs to; "" when the wire named none. */
  projectId: string;
}

export interface CitationWire {
  preview: string;
  sourceId: string;
  projectId: string;
}

/** The body of a citation block. */
export function citationBody(cite: CitationWire): string {
  const line = cite.preview.replace(/\s+/g, " ").trim();
  const handles = [cite.sourceId ? `source: ${cite.sourceId}` : "", cite.projectId ? `project: ${cite.projectId}` : ""];
  return [line, ...handles].filter((part) => part !== "").join("\n");
}

/** A citation block's body read back. */
export function citationNotes(body: string | undefined): CitationNotes {
  const lines = (body ?? "").split("\n").filter((source) => source.trim() !== "");
  const handles = new Map(lines.map((source) => HANDLE_LINE.exec(source)).filter((match) => match !== null).map((match) => [match[1], (match[2] ?? "").trim()]));
  return {
    preview: lines.filter((source) => !HANDLE_LINE.test(source)).join(" "),
    sourceId: handles.get("source") ?? "",
    projectId: handles.get("project") ?? "",
  };
}

export function isRetrievedSummary(summary: string): boolean {
  return summary.endsWith(RETRIEVED_SUFFIX);
}
