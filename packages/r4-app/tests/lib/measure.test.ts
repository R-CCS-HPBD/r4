/** lib/measure.ts: the content box and the font's cell, read from the page
 * (UX review 2026-12-30, web-next-rubric-07 and -19). jsdom lays nothing
 * out, so the sizes are given to the elements by hand. */

import { afterEach, describe, expect, test } from "vitest";

import { PROBE_TEXT, boxWidth, cellWidth, contentWidth } from "../../src/lib/measure";

const made: HTMLElement[] = [];

function box(clientWidth: number, padding = "", className = ""): HTMLElement {
  const element = document.createElement("div");
  element.className = className;
  element.style.padding = padding;
  Object.defineProperty(element, "clientWidth", { value: clientWidth });
  document.body.appendChild(element);
  made.push(element);
  return element;
}

function probe(width: number, text = PROBE_TEXT): HTMLElement {
  const element = document.createElement("span");
  element.textContent = text;
  element.getBoundingClientRect = () => ({ width }) as DOMRect;
  made.push(element);
  return element;
}

afterEach(() => {
  for (const element of made.splice(0)) element.remove();
});

describe("measure", () => {
  test("contentWidth leaves the padding out", () => {
    expect(contentWidth(box(512))).toBe(512);
    expect(contentWidth(box(512, "4px 8px"))).toBe(496);
    expect(contentWidth(box(10, "0 8px"))).toBe(0);
  });

  test("boxWidth: the descendant that holds the rows, else the element", () => {
    const panel = box(512, "8px");
    const line = box(480, "4px 8px", "line");
    panel.appendChild(line);
    expect(boxWidth(panel, ".line")).toBe(464);
    expect(boxWidth(panel, ".absent")).toBe(496);
  });

  test("cellWidth: the probe's width over its length", () => {
    expect(PROBE_TEXT.length).toBeGreaterThanOrEqual(10);
    expect(cellWidth(probe(9.63 * PROBE_TEXT.length))).toBeCloseTo(9.63, 6);
    expect(cellWidth(probe(0))).toBeUndefined();
    expect(cellWidth(probe(50, ""))).toBeUndefined();
    expect(cellWidth(null)).toBeUndefined();
  });
});
