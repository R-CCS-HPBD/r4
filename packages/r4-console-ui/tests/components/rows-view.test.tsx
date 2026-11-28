import { afterEach, describe, expect, test, vi } from "vitest";

import { RowsView } from "../../src/components/RowsView";
import type { Row } from "../../src/core";
import { all, cleanup, click, mount, one, press } from "../dom";

afterEach(cleanup);

const rows: Row[] = [
  { region: "thread", id: "t1/think", expandable: true, spans: [{ text: "   " }, { text: "∴ thought 0.9s", style: "dim" }] },
  { region: "thread", spans: [{ text: "   see " }, { text: "docs", style: "link", href: "https://example.org/docs" }] },
  { region: "thread", spans: [{ text: "   " }, { text: "bad", style: "link", href: "javascript:alert(1)" }] },
  { region: "thread", lang: "python", spans: [{ text: "   │ x = 1", style: "code" }] },
  { region: "thread", spans: [] },
  { region: "thread", id: "t1/text", spans: [{ text: "   plain" }] },
];

describe("RowsView", () => {
  test("one element per row, text unchanged", () => {
    const { container } = mount(<RowsView rows={rows} />);
    const els = all(container, "[data-row]");
    expect(els.map((el) => el.textContent)).toEqual([
      "   ∴ thought 0.9s",
      "   see docs",
      "   bad",
      "   │ x = 1",
      "",
      "   plain",
    ]);
  });

  test("container role and label", () => {
    const { container } = mount(<RowsView rows={rows} />);
    const log = one(container, ".r4-rows");
    expect(log.getAttribute("role")).toBe("log");
    expect(log.getAttribute("aria-label")).toBe("Thread");
    const other = mount(<RowsView rows={[]} label="Screen" />);
    expect(one(other.container, ".r4-rows").getAttribute("aria-label")).toBe("Screen");
  });

  test("classes, data-id and data-lang", () => {
    const { container } = mount(<RowsView rows={rows} focusId="t1/think" />);
    const els = all(container, "[data-row]");
    expect(els[0]?.className).toBe("r4-row r4-region-thread r4-expandable r4-focused");
    expect(els[0]?.getAttribute("data-id")).toBe("t1/think");
    expect(els[1]?.hasAttribute("data-id")).toBe(false);
    expect(els[3]?.getAttribute("data-lang")).toBe("python");
    expect(els[0]?.querySelector("span.r4-s-dim")?.textContent).toBe("∴ thought 0.9s");
    expect(els[0]?.querySelector("span:not([class])")?.textContent).toBe("   ");
  });

  test("a safe link is an anchor that opens apart; an unsafe one is text", () => {
    const { container } = mount(<RowsView rows={rows} />);
    const anchors = all(container, "a");
    expect(anchors).toHaveLength(1);
    const link = anchors[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://example.org/docs");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.className).toBe("r4-s-link");
    expect(container.innerHTML).not.toContain("javascript:");
  });

  test("an expandable row activates on click, Enter and Space", () => {
    const onActivate = vi.fn();
    const { container } = mount(<RowsView rows={rows} onActivate={onActivate} />);
    const [think] = all(container, "[data-row]");
    expect(think?.getAttribute("role")).toBe("button");
    expect(think?.getAttribute("tabindex")).toBe("0");
    click(think as HTMLElement);
    press(think as HTMLElement, "Enter");
    press(think as HTMLElement, " ");
    expect(onActivate.mock.calls).toEqual([["t1/think"], ["t1/think"], ["t1/think"]]);
  });

  test("a row that is not expandable does not activate", () => {
    const onActivate = vi.fn();
    const { container } = mount(<RowsView rows={rows} onActivate={onActivate} />);
    const plain = all(container, "[data-row]")[5] as HTMLElement;
    expect(plain.hasAttribute("role")).toBe(false);
    click(plain);
    press(plain, "Enter");
    expect(onActivate).not.toHaveBeenCalled();
  });
});
