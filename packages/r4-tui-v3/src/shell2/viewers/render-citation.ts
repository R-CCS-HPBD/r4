/**
 * The body of the citation viewer (lane UX-S6b, task ux-s6b-05): the
 * passage a citation names (`citation.open`), its source, and the text as
 * prose at the viewer's width (until 2026-12-14 capped at 100 columns,
 * plan section 2.2 "Text width"; QA: "need to use full width").
 * Pure. The fields are already clean (`clean.ts`).
 */

import { wrapProseLine } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { type Line, SEP, span, truncateSpans } from "../../../../r4-console-core/src/render/index";
import { KEY } from "../keys-vocab";
import type { CitationView } from "./types";
import { wrapLine } from "./wrap";

/** The body of a citation with no text. */
export const NO_PASSAGE = "the source returned no text";

/**
 * `citation` as display lines `width` columns wide (`w = Math.max(1, Math.floor(width))`).
 *
 * 1. `{ spans: truncateSpans([span(citation.title, "bold")], w) }`.
 * 2. `{ spans: truncateSpans([span(source, "dim")], w) }` where `source` is
 *    `"source " + citation.sourceId`, then `SEP + "artifact " + citation.artifactId`
 *    when `artifactId !== ""`, then `SEP + "chunks " + citation.chunks.join(", ")`
 *    when `chunks` is not empty.
 *    No `sourceId`: no such line. With `citation.unread`, the wrapped line
 *    `preview only: the full passage could not be read: <why> · f5 retry`.
 * 3. An empty line `{ spans: [] }`.
 * 4. The text: `citation.text` with one trailing `"\n"` dropped, split on
 *    `"\n"`; each source line that is `""` after `trim()` is one empty line
 *    `{ spans: [] }`; any other is cut with
 *    `wrapProseLine(source, w)` and each piece is
 *    `{ spans: [span(piece)] }`. When `citation.text.trim() === ""` the
 *    text is the one line `{ spans: [span(NO_PASSAGE, "dim")] }`.
 */
export function citationLines(citation: CitationView, width: number): Line[] {
  const w = Math.max(1, Math.floor(width));
  return [
    { spans: truncateSpans([span(citation.title, "bold")], w) },
    ...(citation.sourceId === "" ? [] : [{ spans: truncateSpans([span(sourceLine(citation), "dim")], w) }]),
    ...unreadLines(citation.unread, w),
    { spans: [] },
    ...passageLines(citation.text, w),
  ];
}

/** `preview only: …`: the passage itself could not be read (2026-12-25). */
function unreadLines(why: string | undefined, width: number): Line[] {
  if (why === undefined) return [];
  return wrapLine([span(`preview only: the full passage could not be read: ${why}${SEP}${KEY.retry}`, "failed")], width);
}

/** `source <id>`, then the artifact and the chunks when they are named. */
function sourceLine(citation: CitationView): string {
  let source = `source ${citation.sourceId}`;
  if (citation.artifactId !== "") source += `${SEP}artifact ${citation.artifactId}`;
  if (citation.chunks.length > 0) source += `${SEP}chunks ${citation.chunks.join(", ")}`;
  return source;
}

/** The passage as prose rows; blank source lines stay blank lines. */
function passageLines(text: string, width: number): Line[] {
  if (text.trim() === "") return [{ spans: [span(NO_PASSAGE, "dim")] }];
  const source = text.endsWith("\n") ? text.slice(0, -1) : text;
  return source
    .split("\n")
    .flatMap((line) =>
      line.trim() === "" ? [{ spans: [] }] : wrapProseLine(line, width).map((piece) => ({ spans: [span(piece)] })),
    );
}
