/**
 * Style names of the core renderer → terminal attributes. A style is a
 * name, not a colour (packages/r4-console-core/src/render/spans.ts): this
 * table is the terminal's reading of it, on the console's theme palette.
 * No row depends on colour: every state has a glyph and a word already.
 */

import { StyledText, type TextChunk, bold, dim, fg, italic, link, underline } from "@opentui/core";
import { type Row, type Span, type Style, asciiRow } from "../../../../r4-console-core/src/render/index";
import { type CodeTokenKind, tokenizeLine } from "../../lib/code-highlight";
import { palette, themeEpoch } from "../../themes";
import { activeA11y } from "../settings/active";

interface Look {
  /** A palette key, read at paint time so `/theme` applies. */
  color: keyof typeof palette;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const PLAIN: Look = { color: "fg" };

/** A palette colour a `/theme` switch repaints: read inside JSX or an
 * effect, it is asked again when the theme changes (audit C-7, 2026-12-25;
 * the classic shell remounts its tree, here the draft must stay). */
export function themed(key: keyof typeof palette): string {
  themeEpoch();
  return palette[key];
}

export const STYLE_LOOKS: Readonly<Record<Style, Look>> = {
  bold: { color: "fgBright", bold: true },
  dim: { color: "fgDim" },
  italic: { color: "fg", italic: true },
  code: { color: "mdCode" },
  link: { color: "accent2", underline: true },
  heading: { color: "mdHeading", bold: true },
  user: { color: "fgBright", bold: true },
  border: { color: "fgDim" },
  // The R4 logo of the idle welcome: NO_COLOR keeps only the bold.
  brand: { color: "accent", bold: true },
  running: { color: "accent" },
  needsYou: { color: "statusWarn", bold: true },
  done: { color: "statusOk" },
  failed: { color: "statusErr" },
  blocked: { color: "statusWarn" },
  stopped: { color: "fgDim" },
  waiting: { color: "fgDim" },
  // The lines of a unified diff (parity rows G01, G04, G05, G38;
  // 2026-12-24): the classic diff colours. Each line starts with its own
  // mark (`+`, `-`, `@@`), so NO_COLOR loses nothing.
  diffAdd: { color: "diffAdd" },
  diffDel: { color: "diffDel" },
  diffHunk: { color: "diffHunk" },
};

/** The parts of a code line (parity rows G03 and G04, 2026-12-24): the
 * colours of the classic shell's code blocks (`components/chat.tsx`
 * `TOOL_CODE_TOKEN_FG`), from its own synchronous tokenizer. */
const TOKEN_LOOKS: Readonly<Record<CodeTokenKind, Look>> = {
  keyword: { color: "mdHeading" },
  string: { color: "statusOk" },
  comment: { color: "fgDim" },
  number: { color: "knowledge" },
  default: { color: "mdCode" },
};

export function lookOf(style: Style | undefined): Look {
  return style !== undefined && Object.hasOwn(STYLE_LOOKS, style) ? STYLE_LOOKS[style] : PLAIN;
}

const ATTRIBUTES: ReadonlyArray<[keyof Look, (chunk: string | TextChunk) => TextChunk]> = [
  ["bold", bold],
  ["dim", dim],
  ["italic", italic],
  ["underline", underline],
];

function plainChunk(chunk: string | TextChunk): TextChunk {
  return typeof chunk === "string" ? { __isChunk: true, text: chunk } : chunk;
}

function painted(text: string, look: Look): TextChunk {
  let chunk: string | TextChunk = text;
  for (const [flag, apply] of ATTRIBUTES) if (look[flag]) chunk = apply(chunk);
  // NO_COLOR (lane UX-S7): attributes only, the text keeps the terminal's colour.
  return activeA11y().color ? fg(themed(look.color))(chunk) : plainChunk(chunk);
}

/** An address a terminal may be handed as a hyperlink: http or https, no
 * blank and no control character. Anything else stays text. */
const LINKABLE = /^https?:\/\/[^\s\u0000-\u001f\u007f]+$/;

/** A span with a target is a terminal hyperlink (OSC 8; parity row G02,
 * 2026-12-24): a terminal that knows it opens the address on a click, any
 * other one shows the text, which holds the address too. */
function chunkOf(span: Span): TextChunk {
  const chunk = painted(span.text, lookOf(span.style));
  return span.href !== undefined && LINKABLE.test(span.href) ? link(span.href)(chunk) : chunk;
}

/** A code span of a row that names its language, token by token. */
function codeChunks(span: Span, lang: string): TextChunk[] {
  return tokenizeLine(span.text, lang)
    .filter((token) => token.text !== "")
    .map((token) => painted(token.text, TOKEN_LOOKS[token.kind]));
}

/** One row as styled text. The code of a row with a language (a fence, a
 * tool's command) is coloured here, at paint time: the core's rows stay
 * free of any one client's tokenizer. NO_COLOR skips it. The ASCII set is
 * applied here too (2026-12-25): every row of every pane is painted here. */
export function rowStyledText(source: Pick<Row, "spans" | "lang"> & Partial<Pick<Row, "region">>): StyledText {
  const row = activeA11y().ascii ? asciiRow(source) : source;
  const lang = activeA11y().color ? row.lang : undefined;
  const spans = row.spans.filter((span) => span.text !== "");
  return new StyledText(spans.flatMap((span) => (lang && span.style === "code" ? codeChunks(span, lang) : [chunkOf(span)])));
}
