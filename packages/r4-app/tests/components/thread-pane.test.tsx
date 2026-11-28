/** components/ThreadPane.tsx (task ux-w2-05). The parts are built by hand
 * so this test does not depend on lib/thread.ts. */

import { afterEach, describe, expect, test, vi } from "vitest";

import { ThreadPane, type ThreadPaneProps } from "../../src/components/ThreadPane";
import { LIMITED_NOTICE, type ThreadParts } from "../../src/types";
import type { Ask, Row } from "../../src/ui";
import { all, cleanup, click, mount, one } from "../helpers";

afterEach(cleanup);

const THREAD: Row[] = [
  { region: "thread", spans: [{ text: "› hello", style: "user" }] },
  { region: "thread", id: "b1", expandable: true, spans: [{ text: "▸ thinking" }] },
];
const LIVE: Row[] = [{ region: "live", spans: [{ text: "working · 3s" }] }];

const ASK: Ask = {
  id: "a1",
  sessionId: "s1",
  taskId: "k1",
  kind: "approval",
  prompt: "Run the tests?",
  options: [
    { id: "once", label: "Yes, once" },
    { id: "reject", label: "No" },
  ],
  allowNote: true,
  state: "open",
  openedAt: 0,
};

function parts(fields: Partial<ThreadParts> = {}): ThreadParts {
  return { loading: false, thread: THREAD, live: [], running: false, limited: false, crumbs: [], ...fields };
}

function pane(props: Partial<ThreadPaneProps> = {}) {
  const handlers = { onActivate: vi.fn(), onNavigate: vi.fn(), onStop: vi.fn(), send: vi.fn() };
  const mounted = mount(<ThreadPane sid="s1" parts={parts()} label="Conversation" {...handlers} {...props} />);
  return { ...mounted, ...handlers };
}

describe("ThreadPane", () => {
  test("a quiet Thread: the rows and an empty live region", () => {
    const { container } = pane();
    const section = one(container, "section.r4-app-thread");
    expect(section.getAttribute("aria-label")).toBe("Conversation");
    expect(section.hasAttribute("aria-busy")).toBe(false);
    const rows = all(one(section, ".r4-rows"), "[data-row]").map((el) => el.textContent);
    expect(rows).toEqual(["› hello", "▸ thinking"]);
    const live = one(section, ".r4-app-live");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe("");
    expect(all(section, ".r4-app-stop")).toHaveLength(0);
    expect(all(section, ".r4-app-crumbs")).toHaveLength(0);
    expect(all(section, ".r4-app-notice")).toHaveLength(0);
    expect(all(section, ".r4-app-loading")).toHaveLength(0);
    expect(all(section, ".r4-ask")).toHaveLength(0);
  });

  test("an expandable row activates", () => {
    const { container, onActivate } = pane();
    click(one(container, '[data-id="b1"]'));
    expect(onActivate).toHaveBeenCalledWith("b1");
  });

  test("running: the live line and a Stop button", () => {
    const { container, onStop } = pane({ parts: parts({ live: LIVE, running: true }) });
    const live = one(container, ".r4-app-live");
    expect(one(live, ".r4-rows").getAttribute("aria-label")).toBe("Live");
    expect(one(live, "[data-row]").textContent).toBe("working · 3s");
    const stop = one(live, "button.r4-app-stop");
    expect(stop.textContent).toBe("Stop");
    expect(stop.getAttribute("type")).toBe("button");
    click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  test("loading", () => {
    const { container } = pane({ parts: parts({ loading: true, thread: [] }) });
    const section = one(container, "section.r4-app-thread");
    expect(section.getAttribute("aria-busy")).toBe("true");
    expect(one(section, ".r4-app-loading").textContent).toBe("Loading…");
    expect(all(section, ".r4-app-thread > .r4-rows")).toHaveLength(0);
  });

  test("the notice", () => {
    const { container } = pane({ parts: parts({ limited: true, notice: LIMITED_NOTICE }) });
    const notice = one(container, ".r4-app-notice");
    expect(notice.textContent).toBe(LIMITED_NOTICE);
    expect(notice.getAttribute("role")).toBe("status");
  });

  test("the breadcrumb: buttons, then the current page", () => {
    const crumbs = [
      { label: "Notes", route: { page: "session" as const, sid: "s1" } },
      { label: "team", route: { page: "task" as const, sid: "s1", taskId: "root" } },
      { label: "checker", route: { page: "task" as const, sid: "s1", taskId: "leaf" } },
    ];
    const { container, onNavigate } = pane({ taskId: "leaf", parts: parts({ crumbs }) });
    const nav = one(container, "nav.r4-app-crumbs");
    expect(nav.getAttribute("aria-label")).toBe("Breadcrumb");
    const buttons = all(nav, "button.r4-app-crumb");
    expect(buttons.map((b) => b.textContent)).toEqual(["Notes", "team"]);
    const current = one(nav, "span.r4-app-crumb");
    expect(current.textContent).toBe("checker");
    expect(current.getAttribute("aria-current")).toBe("page");
    click(buttons[1] as HTMLElement);
    expect(onNavigate).toHaveBeenCalledWith({ page: "task", sid: "s1", taskId: "root" });
  });

  test("the Ask card answers through send", () => {
    const { container, send } = pane({ parts: parts({ ask: { ...ASK, taskId: undefined } }) });
    const card = one(container, "section.r4-ask");
    expect(one(card, ".r4-ask-title").textContent).toBe("Run the tests?");
    click(one(card, 'button[data-option="once"]'));
    expect(send).toHaveBeenCalledWith({ kind: "ask.answer", sid: "s1", askId: "a1", askKind: "approval", optionId: "once" });
  });

  test("a child's Ask in the parent's Thread names the child", () => {
    const { container } = pane({ parts: parts({ ask: ASK }), taskTitles: { k1: "explorer" } });
    expect(one(container, ".r4-ask-title").textContent).toBe("from explorer › Run the tests?");
  });

  test("the child's id when its title is unknown; no origin in the child's own Thread", () => {
    expect(one(pane({ parts: parts({ ask: ASK }) }).container, ".r4-ask-title").textContent).toBe("from k1 › Run the tests?");
    expect(one(pane({ taskId: "k1", parts: parts({ ask: ASK }) }).container, ".r4-ask-title").textContent).toBe("Run the tests?");
  });

  test("the card does not take the focus", () => {
    const { container } = pane({ parts: parts({ ask: ASK }) });
    expect(container.contains(document.activeElement)).toBe(false);
  });
});
