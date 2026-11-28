/**
 * The core's row helpers the Sessions lane draws with, under one import
 * path. Nothing is defined here: read the definitions in
 * packages/r4-console-core/src/render/{spans,glyphs,format}.ts and
 * packages/r4-console-core/src/lib/markdown-wrap.ts.
 *
 * - `span(text, style?)`, `pad(count)`: one span; `count` blanks.
 * - `spansWidth(spans)`, `displayWidth(text)`: terminal columns (a CJK
 *   character is two).
 * - `truncateSpans(spans, width)`: cut to `width` columns; a cut ends in `…`.
 * - `justify(left, right, width)`: `left`, blanks, then `right` ending at
 *   column `width`; the right side is never cut before the left.
 * - `rowText(row)`: the text of a row without trailing blanks.
 * - `stateGlyph(key, glyphOptions)`: `?`, `✓`, `✗`, `■`, `◦`, the spinner.
 * - `formatAgo(ms)`: `2h ago`; `formatLiveElapsed(ms)`: `21s`, `3m12s`.
 * - `MARK.focus` `▌`, `MARK.user` `›`, `MARK.crumb` `›`, `SEP` ` · `.
 */

export {
  type GlyphOptions,
  type Line,
  type RecentSession,
  type Row,
  type Span,
  type StateKey,
  type Style,
  MARK,
  SEP,
  formatAgo,
  formatLiveElapsed,
  justify,
  pad,
  rowText,
  span,
  spansText,
  spansWidth,
  stateGlyph,
  truncateSpans,
} from "../../../../r4-console-core/src/render/index";
export { displayWidth } from "../../../../r4-console-core/src/lib/markdown-wrap";
