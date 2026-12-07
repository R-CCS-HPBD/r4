/**
 * The R4 logo of the idle welcome (shell2 parity, maintainer 2026-12-04:
 * "next tui doesn't have the nice R4 logo"). The art sits at the top of the
 * Thread of a session with no turn and goes with the welcome on the first
 * message: no title gate, no animation, no wave.
 *
 * `R4_LOGO` is the classic shell's block art (packages/r4-tui-v3
 * `src/lib/splash.ts` re-exports it from here); `R4_LOGO_ASCII` is its
 * pure-ASCII twin for `ascii` (`--ascii`, `NO_COLOR`, a CJK terminal that
 * draws `█` two cells wide). `brandLines` is the budget: the art is drawn
 * only when it fits, and it goes before any other welcome row.
 */

import { type RenderCtx } from "./context";
import { SEP } from "./glyphs";
import { type Line, span, truncateSpans } from "./spans";

/** The classic shell's block letters: 6 rows of 16 columns. */
export const R4_LOGO: readonly string[] = [
  "██████╗ ██╗  ██╗",
  "██╔══██╗██║  ██║",
  "██████╔╝███████║",
  "██╔══██╗╚════██║",
  "██║  ██║     ██║",
  "╚═╝  ╚═╝     ╚═╝",
];

/** The same letters in printable ASCII: 5 rows of 14 columns. */
export const R4_LOGO_ASCII: readonly string[] = [
  " ____  _  _   ",
  "|  _ \\| || |  ",
  "| |_) | || |_ ",
  "|  _ <|__   _|",
  "|_| \\_\\  |_|  ",
];

export const BRAND_TAGLINE = "Research Companion Console";

/** Rows of fixed chrome on the idle screen: header, composer, footer. */
const IDLE_CHROME = 3;
/** Under the art: the tagline row and a blank row. */
const UNDER_ART = 2;

/** Rows the idle Thread has: the height less the idle chrome; unbounded
 * when the height is not known. */
export function idleRoom(ctx: RenderCtx): number {
  return ctx.ui.height === undefined ? Number.POSITIVE_INFINITY : ctx.ui.height - IDLE_CHROME;
}

/** The art for these glyph options. */
export function logoArt(ascii: boolean | undefined): readonly string[] {
  return ascii ? R4_LOGO_ASCII : R4_LOGO;
}

/** `Research Companion Console · v0.3.0`. */
export function brandTagline(version: string): string {
  return version === "" ? BRAND_TAGLINE : `${BRAND_TAGLINE}${SEP}v${version}`;
}

/** The art's columns: its widest row. */
function artWidth(art: readonly string[]): number {
  return Math.max(...art.map((row) => [...row].length));
}

/** Whether the art and its two rows fit above `below` welcome rows: the
 * height is known, the Thread column is as wide as the art, and the Thread
 * room (`height − 3`) holds art + 2 + `below`. */
export function brandFits(ctx: RenderCtx, below: number): boolean {
  if (ctx.ui.height === undefined) return false;
  const art = logoArt(ctx.ui.ascii);
  if (ctx.avail < artWidth(art)) return false;
  return idleRoom(ctx) >= art.length + UNDER_ART + below;
}

/** The art, the dim tagline with the version, and a blank row; [] without
 * `ui.brand` or when they do not fit above `below` rows (the art goes
 * before the recent sessions do). */
export function brandLines(ctx: RenderCtx, below = 0): Line[] {
  const brand = ctx.ui.brand;
  if (brand === undefined || !brandFits(ctx, below)) return [];
  const art = logoArt(ctx.ui.ascii).map((row): Line => ({ spans: [span(row, "brand")] }));
  const tagline = truncateSpans([span(brandTagline(brand.version), "dim")], ctx.avail);
  return [...art, { spans: tagline }, { spans: [] }];
}
