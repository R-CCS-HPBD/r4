/**
 * The one key legend of a slash picker (UX review 2026-12-30,
 * tui-next-rubric-07, decision D8). The theme picker had two that named
 * the same keys differently: its title said `↑↓ previews · Enter keeps ·
 * Esc restores` and the row under the list `↑↓ scroll · … · Enter select ·
 * Esc cancel`. Now the title is a title, the legend is the bottom row, a
 * picker says what its own Enter and arrows do, and Esc is `close` here as
 * in the other overlays.
 */

export interface PickerLegendWords {
  /** What ↑↓ do. Default `scroll`. */
  move?: string;
  /** What Enter does. Default `select`. */
  enter?: string;
  /** What Esc leaves behind, after `Esc close` (`the theme stays as it was`). */
  esc?: string;
}

/** The legends for `range` (`1–13 of 13`), longest first. */
function legendVariants(range: string, words: PickerLegendWords): string[] {
  const move = `↑↓ ${words.move ?? "scroll"}`;
  const enter = `Enter ${words.enter ?? "select"}`;
  const close = words.esc ? `Esc close: ${words.esc}` : "Esc close";
  return [
    `${range} · ${move} · PgUp/PgDn · Home/End · ${enter} · ${close}`,
    `${range} · ${move} · PgUp/PgDn · Home/End · ${enter} · Esc close`,
    `${range} · ${move} · PgUp/PgDn · ${enter} · Esc close`,
    `${range} · ${move} · ${enter} · Esc close`,
    `${move} · ${enter} · Esc close`,
    "↑↓ · Enter · Esc close",
  ];
}

/** The first legend that fits `width` columns: a narrow picker drops
 * words, never Enter or Esc (decision D7). */
export function pickerLegend(range: string, width: number, words: PickerLegendWords = {}): string {
  const variants = legendVariants(range, words);
  return variants.find((text) => text.length <= width) ?? (variants[variants.length - 1] as string);
}
