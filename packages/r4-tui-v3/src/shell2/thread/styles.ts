/**
 * Style names of the core renderer → terminal attributes. A style is a
 * name, not a colour (packages/r4-console-core/src/render/spans.ts): this
 * table is the terminal's reading of it, on the console's theme palette.
 * No row depends on colour: every state has a glyph and a word already.
 */

import { StyledText, type TextChunk, bold, dim, fg, italic, underline } from "@opentui/core";
import type { Row, Span, Style } from "../../../../r4-console-core/src/render/index";
import { palette } from "../../themes";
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

function chunkOf(span: Span): TextChunk {
  const look = lookOf(span.style);
  let chunk: string | TextChunk = span.text;
  for (const [flag, apply] of ATTRIBUTES) if (look[flag]) chunk = apply(chunk);
  // NO_COLOR (lane UX-S7): attributes only, the text keeps the terminal's colour.
  return activeA11y().color ? fg(palette[look.color])(chunk) : plainChunk(chunk);
}

/** One row as styled text. */
export function rowStyledText(row: Pick<Row, "spans">): StyledText {
  return new StyledText(row.spans.filter((span) => span.text !== "").map(chunkOf));
}
