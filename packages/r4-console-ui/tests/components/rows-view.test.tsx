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

  test("a row the mount cannot act on is no button (web-next-persona-25)", () => {
    const onActivate = vi.fn();
    const { container } = mount(<RowsView rows={rows} onActivate={onActivate} canActivate={(id) => id !== "t1/think"} />);
    const think = all(container, "[data-row]")[0] as HTMLElement;
    expect(think.hasAttribute("role")).toBe(false);
    expect(think.hasAttribute("tabindex")).toBe(false);
    expect(think.className).toBe("r4-row r4-region-thread");
    click(think);
    press(think, "Enter");
    press(think, " ");
    expect(onActivate).not.toHaveBeenCalled();
    expect(think.textContent).toBe("   ∴ thought 0.9s");
  });

  test("canActivate true keeps the button", () => {
    const onActivate = vi.fn();
    const { container } = mount(<RowsView rows={rows} onActivate={onActivate} canActivate={() => true} />);
    const think = all(container, "[data-row]")[0] as HTMLElement;
    expect(think.getAttribute("role")).toBe("button");
    expect(think.className).toContain("r4-expandable");
    click(think);
    expect(onActivate.mock.calls).toEqual([["t1/think"]]);
  });

  describe("the focus stays on the row the user activated (web-next-persona-25)", () => {
    const file: Row = { region: "thread", id: "file", expandable: true, spans: [{ text: "▤ report.md" }] };
    const closed: Row[] = [{ region: "thread", id: "fold", expandable: true, spans: [{ text: "▸ 2 steps" }] }, file];
    const opened: Row[] = [
      { region: "thread", id: "tool", expandable: true, spans: [{ text: "● file_write" }] },
      { region: "thread", spans: [{ text: "│ # Report" }] },
      { region: "thread", spans: [{ text: "│ body" }] },
      file,
    ];
    const focused = () => (document.activeElement as HTMLElement | null)?.dataset.id;

    test("rows put above the activated row do not take the focus from it", () => {
      const onActivate = vi.fn();
      const mounted = mount(<RowsView rows={closed} onActivate={onActivate} />);
      const row = one(mounted.container, '[data-id="file"]') as HTMLElement;
      row.focus();
      press(row, "Enter");
      expect(onActivate.mock.calls).toEqual([["file"]]);
      mounted.rerender(<RowsView rows={opened} onActivate={onActivate} />);
      expect(focused()).toBe("file");
      expect(document.activeElement?.textContent).toBe("▤ report.md");
      // The second press reaches the same row; closing keeps the focus too.
      press(document.activeElement as HTMLElement, " ");
      expect(onActivate.mock.calls).toEqual([["file"], ["file"]]);
      mounted.rerender(<RowsView rows={closed} onActivate={onActivate} />);
      expect(focused()).toBe("file");
    });

    test("a focus that went elsewhere is not taken back", () => {
      const onActivate = vi.fn();
      const other = document.createElement("button");
      document.body.append(other);
      const mounted = mount(<RowsView rows={closed} onActivate={onActivate} />);
      const row = one(mounted.container, '[data-id="file"]') as HTMLElement;
      row.focus();
      press(row, "Enter");
      other.focus();
      mounted.rerender(<RowsView rows={opened} onActivate={onActivate} />);
      expect(document.activeElement).toBe(other);
      // Nor after the reader left the row for the page itself.
      (document.activeElement as HTMLElement).blur();
      mounted.rerender(<RowsView rows={closed} onActivate={onActivate} />);
      expect(document.activeElement).toBe(document.body);
      other.remove();
    });

    test("the row that got the focus back is scrolled into view, and only then", () => {
      // jsdom has no scrollIntoView: the calls are recorded here.
      const scrolled: Array<[string | undefined, unknown]> = [];
      const proto = HTMLElement.prototype as { scrollIntoView?: (options?: unknown) => void };
      const before = proto.scrollIntoView;
      proto.scrollIntoView = function scrollIntoView(this: HTMLElement, options?: unknown) {
        scrolled.push([this.dataset.id, options]);
      };
      try {
        const onActivate = vi.fn();
        const mounted = mount(<RowsView rows={closed} onActivate={onActivate} />);
        const row = one(mounted.container, '[data-id="file"]') as HTMLElement;
        row.focus();
        press(row, "Enter");
        expect(scrolled).toEqual([]);
        // The opened content pushed the row down: it is brought back, by the nearest edge.
        mounted.rerender(<RowsView rows={opened} onActivate={onActivate} />);
        expect(scrolled).toEqual([["file", { block: "nearest", inline: "nearest" }]]);
        // A render that leaves the focus where it is moves nothing (the reader may have scrolled).
        mounted.rerender(<RowsView rows={[...opened, { region: "thread", spans: [{ text: "more" }] }]} onActivate={onActivate} />);
        expect(scrolled).toHaveLength(1);
      } finally {
        proto.scrollIntoView = before;
      }
    });

    test("a row activated without the focus (a script, a test's click) takes none", () => {
      const onActivate = vi.fn();
      const mounted = mount(<RowsView rows={closed} onActivate={onActivate} />);
      click(one(mounted.container, '[data-id="file"]'));
      mounted.rerender(<RowsView rows={opened} onActivate={onActivate} />);
      expect(document.activeElement).toBe(document.body);
    });
  });
});
