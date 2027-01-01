import { afterEach, describe, expect, test, vi } from "vitest";

import { SessionList } from "../../src/components/SessionList";
import { emptyViewState } from "../../src/core";
import { all, cleanup, click, mount, one, press } from "../dom";
import { Ops, T0, fold } from "../ops";

afterEach(cleanup);

function world() {
  return fold(
    new Ops("a", { title: "fit residuals" }).turn(10, "t1").ask(20, "q1", "write results/fit.md?"),
    new Ops("b", { title: "night compare" }).task(30, { id: "w1", kind: "workflow", title: "video", state: "running", startedAt: T0 + 30 }),
    new Ops("c", { title: "yield eval" }).turn(5, "t1").endTurn(6, "t1"),
  );
}

describe("SessionList", () => {
  test("groups with titles, rows with title, counts and question", () => {
    const { container } = mount(<SessionList state={world()} currentSid="c" onOpen={vi.fn()} />);
    const nav = one(container, "nav.r4-sessions");
    expect(nav.getAttribute("aria-label")).toBe("Conversations");
    const groups = all(nav, "section.r4-session-group");
    expect(groups.map((g) => g.getAttribute("data-group"))).toEqual(["needs", "working", "recent"]);
    expect(groups.map((g) => one(g, "h3").textContent)).toEqual(["Needs you", "Working", "Recent"]);
    const first = one(groups[0] as HTMLElement, "button.r4-session");
    expect(first.getAttribute("data-sid")).toBe("a");
    expect(one(first, ".r4-session-title").textContent).toBe("fit residuals");
    expect(one(first, ".r4-session-counts").textContent).toBe("1 running · 1 needs you");
    expect(one(first, ".r4-session-question").textContent).toBe("write results/fit.md?");
    const idle = one(groups[2] as HTMLElement, "button");
    expect(idle.querySelector(".r4-session-counts")).toBeNull();
    expect(idle.querySelector(".r4-session-question")).toBeNull();
  });

  test("the current session is marked", () => {
    const { container } = mount(<SessionList state={world()} currentSid="c" onOpen={vi.fn()} />);
    const current = one(container, 'button[data-sid="c"]');
    expect(current.className).toBe("r4-session r4-current");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(one(container, 'button[data-sid="a"]').hasAttribute("aria-current")).toBe(false);
  });

  test("a click opens the session", () => {
    const onOpen = vi.fn();
    const { container } = mount(<SessionList state={world()} onOpen={onOpen} />);
    click(one(container, 'button[data-sid="b"]'));
    expect(onOpen.mock.calls).toEqual([["b"]]);
  });

  test("arrows move the focus mark; Enter opens", () => {
    const onOpen = vi.fn();
    const { container } = mount(<SessionList state={world()} onOpen={onOpen} />);
    const nav = one(container, "nav.r4-sessions");
    expect(container.querySelector(".r4-focused")).toBeNull();
    expect(press(nav, "ArrowDown")).toBe(true);
    expect(press(nav, "ArrowDown")).toBe(true);
    expect(all(container, ".r4-focused").map((el) => el.getAttribute("data-sid"))).toEqual(["b"]);
    press(nav, "Enter");
    expect(onOpen.mock.calls).toEqual([["b"]]);
    expect(press(nav, "x")).toBe(false);
  });

  test("the filter narrows the rows", () => {
    const { container } = mount(<SessionList state={world()} filter="yield" onOpen={vi.fn()} />);
    expect(all(container, "button.r4-session").map((b) => b.getAttribute("data-sid"))).toEqual(["c"]);
  });

  test("no sessions", () => {
    const { container } = mount(<SessionList state={emptyViewState()} onOpen={vi.fn()} />);
    expect(one(container, "nav.r4-sessions p").textContent).toBe("No conversations yet");
    expect(container.querySelector("section")).toBeNull();
  });

  test("the cursor stays on its session when the list reorders", () => {
    const onOpen = vi.fn();
    const before = fold(new Ops("c").turn(5, "t1").endTurn(6, "t1"), new Ops("d").turn(7, "t1").endTurn(8, "t1"));
    const after = fold(new Ops("c").turn(5, "t1").endTurn(9, "t1"), new Ops("d").turn(7, "t1").endTurn(8, "t1"));
    const view = mount(<SessionList state={before} onOpen={onOpen} />);
    press(one(view.container, "nav.r4-sessions"), "End");
    expect(all(view.container, ".r4-focused").map((el) => el.getAttribute("data-sid"))).toEqual(["c"]);
    view.rerender(<SessionList state={after} onOpen={onOpen} />);
    expect(all(view.container, ".r4-focused").map((el) => el.getAttribute("data-sid"))).toEqual(["c"]);
    press(one(view.container, "nav.r4-sessions"), "Enter");
    expect(onOpen.mock.calls).toEqual([["c"]]);
  });

  test("a shrunken list marks the row Enter opens", () => {
    const onOpen = vi.fn();
    const view = mount(<SessionList state={world()} onOpen={onOpen} />);
    press(one(view.container, "nav.r4-sessions"), "End");
    view.rerender(<SessionList state={world()} filter="fit" onOpen={onOpen} />);
    expect(all(view.container, ".r4-focused").map((el) => el.getAttribute("data-sid"))).toEqual(["a"]);
    press(one(view.container, "nav.r4-sessions"), "Enter");
    expect(onOpen.mock.calls).toEqual([["a"]]);
  });

  test("Enter on a focused row button is left to that button", () => {
    const onOpen = vi.fn();
    const { container } = mount(<SessionList state={world()} onOpen={onOpen} />);
    expect(press(one(container, 'button[data-sid="c"]'), "Enter")).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
