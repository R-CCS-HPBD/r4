/**
 * What a viewer may paint (lane UX-S6b; kept by the lane, not a worker
 * task). A job log, a tool's terminal output, a file of the workspace and a
 * citation are untrusted: an escape sequence in one reaches the terminal as
 * a live control (a window title, the clipboard through OSC 52, a cursor
 * move that paints over the chrome). Every text a viewer draws passes here
 * first, and nothing here keeps an ESC or any other control but the newline.
 *
 * Order: whole escape sequences are removed (OSC, DCS, APC, PM and SOS
 * strings up to their terminator; CSI with its parameters; a two-character
 * ESC sequence), then the core's `safeText` turns every control left into
 * its visible picture (␛ ␇ …) and a tab into four blanks.
 */

import { displayWidth, sliceColumns } from "../../../../r4-console-core/src/lib/markdown-wrap";
import { safeText } from "../../../../r4-console-core/src/render/index";

/** An OSC, DCS, SOS, PM or APC string: ESC ] P X ^ _ (or their C1 forms)
 * up to BEL, ST (ESC \ or 0x9c), or the end of the text when it is cut. */
const STRING_SEQ = /(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g;
/** CSI: ESC [ (or 0x9b), parameter and intermediate bytes, one final byte. */
const CSI_SEQ = /(?:\x1b\[|\x9b)[\x20-\x3f]*[\x40-\x7e]?/g;
/** Any other ESC sequence: ESC, intermediates, one final byte. */
const ESC_SEQ = /\x1b[\x20-\x2f]*[\x30-\x7e]?/g;

/** `raw` with no escape sequence and no control but `\n`. CR and CRLF are
 * newlines (`safeText`); use `terminalText` for output that redraws a line. */
export function cleanText(raw: string): string {
  const stripped = raw.replace(STRING_SEQ, "").replace(CSI_SEQ, "").replace(ESC_SEQ, "");
  return safeText(stripped, true);
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** What a terminal still shows of `shown` once its first `cols` columns
 * were painted over: counted in display columns, never in UTF-16 units
 * (review 2026-11-27: `slice` split a surrogate pair and dropped one wide
 * character per two narrow ones). A wide character cut in two leaves blanks. */
function pastColumns(shown: string, cols: number): string {
  const head = sliceColumns(shown, cols);
  const rest = shown.slice(head.length);
  const gap = cols - displayWidth(head);
  if (gap <= 0 || rest === "") return rest;
  const first = GRAPHEMES.segment(rest)[Symbol.iterator]().next().value?.segment ?? "";
  return " ".repeat(Math.max(0, displayWidth(first) - gap)) + rest.slice(first.length);
}

/** One line as a terminal leaves it after carriage returns: each CR starts
 * the line over and what follows overwrites it from the left. */
function overwrite(line: string): string {
  if (!line.includes("\r")) return line;
  let shown = "";
  for (const part of line.split("\r")) shown = part + pastColumns(shown, displayWidth(part));
  return shown;
}

/** Terminal output (a progress bar that redraws with `\r`) as the final
 * screen shows it, then cleaned like `cleanText`. CRLF is a newline. */
export function terminalText(raw: string): string {
  const unified = raw.replace(/\r\n/g, "\n");
  const stripped = unified.replace(STRING_SEQ, "").replace(CSI_SEQ, "").replace(ESC_SEQ, "");
  return cleanText(stripped.split("\n").map(overwrite).join("\n"));
}
