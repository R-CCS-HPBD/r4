/** components/Sidebar.tsx (task ux-w2-04). Rows are built by hand here so
 * the component's test does not depend on lib/sidebar.ts. */

import { afterEach, describe, expect, test, vi } from "vitest";

import { Sidebar, type SidebarProps } from "../../src/components/Sidebar";
import type { SessionGroup, SessionRow } from "../../src/ui";
import { all, cleanup, click, mount, one, press, typeInto } from "../helpers";

afterEach(cleanup);

function row(sid: string, fields: Partial<SessionRow> = {}): SessionRow {
  return {
    sid,
    title: `title ${sid}`,
    project: "demo",
    group: "recent",
    running: 0,
    needsYou: 0,
    counts: "",
    lastAt: 0,
    current: false,
    ...fields,
  };
}

const GROUPS: SessionGroup[] = [
  { id: "needs", title: "Needs you", rows: [row("a", { group: "needs", needsYou: 1, counts: "1 needs you", question: "Run it?" })] },
  { id: "working", title: "Working", rows: [row("b", { group: "working", running: 2, counts: "2 running", current: true })] },
  { id: "recent", title: "Recent", rows: [row("c")] },
];

function sidebar(props: Partial<SidebarProps> = {}) {
  const handlers = { onFilter: vi.fn(), onOpen: vi.fn(), onNew: vi.fn(), onClose: vi.fn() };
  const mounted = mount(<Sidebar groups={GROUPS} filter="" open={false} {...handlers} {...props} />);
  return { ...mounted, ...handlers };
}

describe("Sidebar", () => {
  test("the aside, its head and the groups in order", () => {
    const { container } = sidebar();
    const aside = one(container, "aside.r4-app-sidebar");
    expect(aside.getAttribute("aria-label")).toBe("Sessions");
    expect(aside.dataset.open).toBe("false");
    expect(one(aside, ".r4-app-new").textContent).toBe("New chat");
    expect(one(aside, ".r4-app-new").getAttribute("type")).toBe("button");
    const filter = one(aside, "input.r4-app-filter") as HTMLInputElement;
    expect(filter.type).toBe("search");
    expect(filter.getAttribute("aria-label")).toBe("Filter sessions");
    expect(filter.placeholder).toBe("Filter");
    const groups = all(aside, "section.r4-session-group");
    expect(groups.map((g) => g.dataset.group)).toEqual(["needs", "working", "recent"]);
    expect(groups.map((g) => one(g, "h3").textContent)).toEqual(["Needs you", "Working", "Recent"]);
  });

  test("a row: title, counts and question; the current one is marked", () => {
    const { container } = sidebar();
    const a = one(container, 'button[data-sid="a"]');
    expect(a.className).toBe("r4-session");
    expect(a.getAttribute("type")).toBe("button");
    expect(one(a, ".r4-session-title").textContent).toBe("title a");
    expect(one(a, ".r4-session-counts").textContent).toBe("1 needs you");
    expect(one(a, ".r4-session-question").textContent).toBe("Run it?");
    expect(a.hasAttribute("aria-current")).toBe(false);
    const b = one(container, 'button[data-sid="b"]');
    expect(b.className).toBe("r4-session r4-current");
    expect(b.getAttribute("aria-current")).toBe("page");
    expect(all(b, ".r4-session-question")).toHaveLength(0);
    const c = one(container, 'button[data-sid="c"]');
    expect(all(c, ".r4-session-counts")).toHaveLength(0);
  });

  test("a click opens that session", () => {
    const { container, onOpen } = sidebar();
    click(one(container, 'button[data-sid="c"]'));
    expect(onOpen).toHaveBeenCalledWith("c");
  });

  test("New chat", () => {
    const { container, onNew } = sidebar();
    click(one(container, ".r4-app-new"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("typing in the filter reports the text", () => {
    const { container, onFilter } = sidebar({ filter: "ab" });
    const input = one(container, ".r4-app-filter") as HTMLInputElement;
    expect(input.value).toBe("ab");
    typeInto(input, "abc");
    expect(onFilter).toHaveBeenLastCalledWith("abc");
  });

  test("no groups: an empty note that depends on the filter", () => {
    expect(one(sidebar({ groups: [] }).container, ".r4-app-empty").textContent).toBe("No sessions yet");
    expect(one(sidebar({ groups: [], filter: " x " }).container, ".r4-app-empty").textContent).toBe("No match");
    expect(all(sidebar().container, ".r4-app-empty")).toHaveLength(0);
  });

  test("an error shows as a status line", () => {
    const { container } = sidebar({ error: "HTTP 502" });
    const line = one(container, ".r4-app-sidebar-error");
    expect(line.textContent).toBe("HTTP 502");
    expect(line.getAttribute("role")).toBe("status");
    expect(all(sidebar().container, ".r4-app-sidebar-error")).toHaveLength(0);
  });

  test("the drawer: data-open, and Escape closes it", () => {
    const { container, onClose } = sidebar({ open: true });
    const aside = one(container, "aside.r4-app-sidebar");
    expect(aside.dataset.open).toBe("true");
    expect(press(one(aside, ".r4-app-filter"), "a")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(press(one(aside, ".r4-app-filter"), "Escape")).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape does nothing while the drawer is closed", () => {
    const { container, onClose } = sidebar({ open: false });
    expect(press(one(container, "aside.r4-app-sidebar"), "Escape")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});
