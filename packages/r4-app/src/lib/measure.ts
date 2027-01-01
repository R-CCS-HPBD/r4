/**
 * How many columns fit: the content box of an element and the width of one
 * character of the Thread's font, both read from the page. The core lays
 * every row out in a number of columns; when that number is derived from a
 * guessed character width, or from a box that still includes its padding,
 * the rows are wider than their box and their ends cannot be read
 * (UX review 2026-12-30, web-next-rubric-07 and -19).
 */

/** The text of the hidden probe element; its width / its length is one cell. */
export const PROBE_TEXT = "0".repeat(20);

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The width of `element`'s content box: `clientWidth` less its left and
 * right padding (computed style). Never below 0. */
export function contentWidth(element: Element): number {
  const style = getComputedStyle(element);
  return Math.max(0, element.clientWidth - px(style.paddingLeft) - px(style.paddingRight));
}

/** The content width to lay rows out in: of the first descendant of
 * `element` that matches `within` when one is given and found, else of
 * `element` itself. */
export function boxWidth(element: Element, within?: string): number {
  const inner = within === undefined ? null : element.querySelector(within);
  return contentWidth(inner ?? element);
}

/** The width in px of one character of the probe's font: the probe's
 * rendered width over the length of its text. Undefined when there is no
 * probe, no text, or no layout (width 0). */
export function cellWidth(probe: Element | null): number | undefined {
  const length = probe?.textContent?.length ?? 0;
  if (probe === null || length === 0) return undefined;
  const width = probe.getBoundingClientRect().width;
  return width > 0 ? width / length : undefined;
}
