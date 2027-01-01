/** components/ThreadPane.tsx (task ux-w2-05). The parts are built by hand
 * so this test does not depend on lib/thread.ts. */

import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ThreadPane, type ThreadPaneProps } from "../../src/components/ThreadPane";
import { ASK_AWAY_TEXT } from "../../src/lib/ask-focus";
import { EMPTY_TASK_THREAD, LIMITED_NOTICE, PHASE_TEXT, type ThreadParts } from "../../src/types";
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
  return { loading: false, phase: "ready", thread: THREAD, live: [], running: false, limited: false, crumbs: [], ...fields };
}

function pane(props: Partial<ThreadPaneProps> = {}) {
  const handlers = { onActivate: vi.fn(), onNavigate: vi.fn(), onStop: vi.fn(), send: vi.fn() };
  const mounted = mount(<ThreadPane sid="s1" parts={parts()} label="Conversation" {...handlers} {...props} />);
  return { ...mounted, ...handlers };
}

/** A pane to render again in place of a mounted one. */
function element(props: Partial<ThreadPaneProps>) {
  return <ThreadPane sid="s1" parts={parts()} label="Conversation" onNavigate={vi.fn()} send={vi.fn()} {...props} />;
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
    const { container } = pane({ parts: parts({ loading: true, phase: "loading", thread: [] }) });
    const section = one(container, "section.r4-app-thread");
    expect(section.getAttribute("aria-busy")).toBe("true");
    expect(one(section, ".r4-app-loading").textContent).toBe("Loading conversation…");
    expect(one(section, ".r4-app-loading").getAttribute("role")).toBe("status");
    expect(all(section, ".r4-app-thread > .r4-rows")).toHaveLength(0);
    expect(all(section, ".r4-app-state")).toHaveLength(0);
  });

  function waiting(phase: "retrying" | "failed" | "missing", props: Partial<ThreadPaneProps> = {}) {
    return pane({ parts: parts({ phase, thread: [] }), onReload: vi.fn(), ...props });
  }

  test.each([
    ["retrying", ["Retry now"]],
    ["failed", ["Retry now", "Back to conversations"]],
    ["missing", ["Back to conversations"]],
  ] as const)("a Thread that could not load says why, as an alert: %s (web-next-rubric-04)", (phase, buttons) => {
    const { container } = waiting(phase);
    const section = one(container, "section.r4-app-thread");
    expect(section.hasAttribute("aria-busy")).toBe(false);
    const state = one(section, ".r4-app-state");
    expect(state.getAttribute("role")).toBe("alert");
    expect(state.getAttribute("data-phase")).toBe(phase);
    expect(one(state, "p").textContent).toBe(PHASE_TEXT[phase]);
    expect(all(state, "button").map((button) => button.textContent)).toEqual(buttons);
    expect(all(section, ".r4-app-loading")).toHaveLength(0);
    expect(all(section, ".r4-app-thread > .r4-rows")).toHaveLength(0);
  });

  test("the three texts differ, and none is the loading text", () => {
    expect(new Set(Object.values(PHASE_TEXT)).size).toBe(4);
  });

  test("Retry now opens the stream again; Back to conversations goes home", () => {
    const onReload = vi.fn();
    const { container, onNavigate } = waiting("failed", { onReload });
    click(one(container, ".r4-app-state-retry"));
    expect(onReload).toHaveBeenCalledTimes(1);
    click(one(container, ".r4-app-state-back"));
    expect(onNavigate).toHaveBeenCalledWith({ page: "home" });
    expect(all(waiting("failed", { onReload: undefined }).container, ".r4-app-state-retry")).toHaveLength(0);
  });

  test("a running Thread whose Stop the server cannot serve offers no Stop (web-next-rubric-18)", () => {
    const { container } = pane({ parts: parts({ live: LIVE, running: true }), onStop: undefined });
    expect(one(container, ".r4-app-live [data-row]").textContent).toBe("working · 3s");
    expect(all(container, ".r4-app-stop")).toHaveLength(0);
  });

  test("a turn that failed at the model: send again, or open Model Services (web-next-rubric-25)", () => {
    const onRetryTurn = vi.fn();
    const retry = { turnId: "t1", text: "fit the picks" };
    const { container, onNavigate } = pane({ parts: parts({ retry }), onRetryTurn });
    const row = one(container, ".r4-app-turn-retry");
    expect(all(row, "button").map((button) => button.textContent)).toEqual(["Send the message again", "Model Services"]);
    click(one(row, ".r4-app-turn-retry-send"));
    expect(onRetryTurn).toHaveBeenCalledWith(retry);
    click(one(row, ".r4-app-turn-retry-models"));
    expect(onNavigate).toHaveBeenCalledWith({ page: "models" });
    expect(all(pane({ onRetryTurn }).container, ".r4-app-turn-retry")).toHaveLength(0);
    expect(all(pane({ parts: parts({ retry: { turnId: "t1", text: "x" } }) }).container, ".r4-app-turn-retry")).toHaveLength(0);
  });

  test("while the message is on its way the button says so and is marked unavailable (web-next-rubric-25)", () => {
    const { container } = pane({ parts: parts({ retry: { turnId: "t1", text: "fit the picks" } }), onRetryTurn: vi.fn(), retryPending: true });
    const button = one(container, ".r4-app-turn-retry-send") as HTMLButtonElement;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // Its words, and so its size, stay: the second click of a double click still lands on it.
    expect(button.textContent).toBe("Send the message again");
    expect(one(container, ".r4-app-turn-retry-status").textContent).toBe("Sending…");
    expect(one(container, ".r4-app-turn-retry-status").getAttribute("role")).toBe("status");
    // Not `disabled`: a click on a disabled button would drop the focus on the page.
    expect(button.disabled).toBe(false);
    expect(one(pane({ parts: parts({ retry: { turnId: "t1", text: "x" } }), onRetryTurn: vi.fn() }).container, ".r4-app-turn-retry-send").hasAttribute("aria-disabled")).toBe(false);
  });

  test("Retry now that goes away leaves the focus on the Thread, then hands it on when the Thread is on screen (web-next-rubric-04)", () => {
    const onLoaded = vi.fn();
    const props = { onReload: vi.fn(), onLoaded };
    const { container, rerender } = waiting("failed", props);
    const section = one(container, "section.r4-app-thread");
    expect(section.getAttribute("tabindex")).toBe("-1");
    const button = one(container, ".r4-app-state-retry") as HTMLButtonElement;
    button.focus();
    click(button);
    // Still offered (the stream did not change): the focus stays on it.
    expect(document.activeElement).toBe(button);
    rerender(element({ parts: parts({ phase: "loading", loading: true, thread: [] }), ...props }));
    expect(document.activeElement).toBe(section);
    expect(onLoaded).not.toHaveBeenCalled();
    rerender(element({ parts: parts(), ...props }));
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(section.hasAttribute("tabindex")).toBe(false);
  });

  test("a Thread that loads by itself, or while the user is elsewhere, moves no focus", () => {
    const onLoaded = vi.fn();
    const props = { onReload: vi.fn(), onLoaded };
    const { container, rerender } = waiting("retrying", props);
    rerender(element({ parts: parts(), ...props }));
    expect(onLoaded).not.toHaveBeenCalled();
    const again = waiting("failed", props);
    click(one(again.container, ".r4-app-state-retry"));
    const other = document.createElement("input");
    document.body.appendChild(other);
    other.focus();
    again.rerender(element({ parts: parts(), ...props }));
    other.remove();
    expect(onLoaded).not.toHaveBeenCalled();
    expect(container.isConnected).toBe(true);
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

  test("an Ask that opens takes the keyboard focus and is announced (web-next-rubric-08)", () => {
    const view = pane();
    const status = one(view.container, "p.r4-app-ask-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("");
    view.rerender(element({ parts: parts({ ask: ASK }) }));
    const card = one(view.container, "section.r4-ask");
    expect(document.activeElement).toBe(card);
    expect(status.isConnected).toBe(true);
    expect(status.textContent).toBe("Approval needed: Run the tests?. 1–2 answer · ↑ ↓ then Enter · Esc to refuse");
  });

  test("an Ask does not take the focus from a message being typed (D1)", () => {
    const box = document.createElement("textarea");
    document.body.appendChild(box);
    try {
      box.focus();
      box.value = "plot the residuals";
      const view = pane();
      view.rerender(element({ parts: parts({ ask: ASK }) }));
      expect(document.activeElement).toBe(box);
      expect(one(view.container, "p.r4-app-ask-status").textContent).toContain("Approval needed: Run the tests?");
    } finally {
      box.remove();
    }
  });

  test("an Ask does not take the focus right after a key pressed elsewhere, but does after a pause (D1)", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const box = document.createElement("textarea");
    document.body.appendChild(box);
    try {
      box.focus();
      const view = pane();
      act(() => {
        box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      clock.mockReturnValue(1_000_300);
      view.rerender(element({ parts: parts({ ask: ASK }) }));
      expect(document.activeElement).toBe(box);
      // The next Ask comes after a pause: the box is empty, nobody is typing.
      view.rerender(element({ parts: parts() }));
      clock.mockReturnValue(1_002_000);
      view.rerender(element({ parts: parts({ ask: { ...ASK, id: "a2" } }) }));
      expect(document.activeElement).toBe(one(view.container, "section.r4-ask"));
    } finally {
      box.remove();
      clock.mockRestore();
    }
  });

  test("a key pressed on a control that is no text field is not typing: the Ask it opens takes the focus (web-next-rubric-08)", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const row = document.createElement("button");
    document.body.appendChild(row);
    try {
      row.focus();
      const view = pane();
      // Enter on a sidebar row opens the conversation; its Ask draws 20 ms later.
      act(() => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      clock.mockReturnValue(1_000_020);
      view.rerender(element({ parts: parts({ ask: ASK }) }));
      expect(document.activeElement).toBe(one(view.container, "section.r4-ask"));
    } finally {
      row.remove();
      clock.mockRestore();
    }
  });

  test("an answered Ask gives the focus to the message box: what is typed next is not lost (web-next-rubric-08, D3)", () => {
    const box = document.createElement("textarea");
    box.className = "r4-composer-input";
    document.body.appendChild(box);
    try {
      // The page has the focus (a message was just sent, the box is empty).
      const view = pane();
      view.rerender(element({ parts: parts({ ask: ASK }) }));
      const card = one(view.container, "section.r4-ask");
      expect(document.activeElement).toBe(card);
      // The answer is sent and the Ask closes: the card goes away.
      view.rerender(element({ parts: parts() }));
      expect(all(view.container, "section.r4-ask")).toEqual([]);
      expect(document.activeElement).toBe(box);
      // A box that cannot be typed in is not given the focus.
      box.blur();
      box.disabled = true;
      view.rerender(element({ parts: parts({ ask: { ...ASK, id: "a2" } }) }));
      view.rerender(element({ parts: parts() }));
      expect(document.activeElement).toBe(document.body);
    } finally {
      box.remove();
    }
  });

  test("an answered Ask gives the focus back to the control the card took it from", () => {
    const box = document.createElement("textarea");
    box.className = "r4-composer-input";
    const row = document.createElement("button");
    document.body.append(row, box);
    try {
      row.focus();
      const view = pane();
      view.rerender(element({ parts: parts({ ask: ASK }) }));
      expect(document.activeElement).toBe(one(view.container, "section.r4-ask"));
      view.rerender(element({ parts: parts() }));
      expect(document.activeElement).toBe(row);
      // The focus is somewhere else when the next Ask closes: it stays there.
      view.rerender(element({ parts: parts({ ask: { ...ASK, id: "a2" } }) }));
      const other = document.createElement("button");
      document.body.appendChild(other);
      other.focus();
      view.rerender(element({ parts: parts() }));
      expect(document.activeElement).toBe(other);
      other.remove();
    } finally {
      row.remove();
      box.remove();
    }
  });

  test("a Thread that draws without an Ask leaves the focus alone", () => {
    const box = document.createElement("textarea");
    box.className = "r4-composer-input";
    document.body.appendChild(box);
    try {
      const view = pane();
      view.rerender(element({ parts: parts({ running: true }) }));
      expect(document.activeElement).toBe(document.body);
    } finally {
      box.remove();
    }
  });

  test("while a message is being typed a line under the card says how to answer it (web-next-rubric-08)", () => {
    const box = document.createElement("textarea");
    document.body.appendChild(box);
    try {
      box.focus();
      box.value = "draft";
      const view = pane({ parts: parts({ ask: ASK }) });
      expect(document.activeElement).toBe(box);
      expect(one(view.container, "p.r4-app-ask-away").textContent).toBe(ASK_AWAY_TEXT);
      // Once the card has the focus its keys line is true: the line goes.
      act(() => one(view.container, "section.r4-ask").focus());
      expect(all(view.container, "p.r4-app-ask-away")).toEqual([]);
      // No Ask, no line.
      act(() => box.focus());
      view.rerender(element({ parts: parts() }));
      expect(all(view.container, "p.r4-app-ask-away")).toEqual([]);
    } finally {
      box.remove();
    }
  });

  test("a child's Ask in the parent's Thread names the child", () => {
    const { container } = pane({ parts: parts({ ask: ASK }), taskTitles: { k1: "explorer" } });
    expect(one(container, ".r4-ask-title").textContent).toBe("from explorer › Run the tests?");
  });

  test("the child's id when its title is unknown; no origin in the child's own Thread", () => {
    expect(one(pane({ parts: parts({ ask: ASK }) }).container, ".r4-ask-title").textContent).toBe("from k1 › Run the tests?");
    expect(one(pane({ taskId: "k1", parts: parts({ ask: ASK }) }).container, ".r4-ask-title").textContent).toBe("Run the tests?");
  });

  test("a row the app cannot act on is no button (web-next-persona-25)", () => {
    const { container, onActivate } = pane({ canActivate: () => false });
    const row = one(container, '[data-id="b1"]');
    expect(row.hasAttribute("role")).toBe(false);
    expect(row.hasAttribute("tabindex")).toBe(false);
    click(row);
    expect(onActivate).not.toHaveBeenCalled();
  });

  test("an empty Task thread says so; a conversation and a loading Task do not (web-next-rubric-20)", () => {
    const empty = pane({ taskId: "wf1", parts: parts({ thread: [] }) });
    expect(one(empty.container, ".r4-app-empty").textContent).toBe(EMPTY_TASK_THREAD);
    expect(EMPTY_TASK_THREAD).toBe("Nothing recorded for this step yet.");
    expect(all(pane({ parts: parts({ thread: [] }) }).container, ".r4-app-empty")).toHaveLength(0);
    expect(all(pane({ taskId: "wf1", parts: parts({ thread: [], loading: true, phase: "loading" }) }).container, ".r4-app-empty")).toHaveLength(0);
    expect(all(pane({ taskId: "wf1", parts: parts({ thread: [], live: LIVE }) }).container, ".r4-app-empty")).toHaveLength(0);
    expect(all(pane({ taskId: "wf1" }).container, ".r4-app-empty")).toHaveLength(0);
  });

  test("a Task that waits for an answer shows its Ask card, not 'nothing recorded' (web-next-rubric-20)", () => {
    const { container } = pane({ taskId: "k1", parts: parts({ thread: [], ask: ASK }) });
    expect(all(container, ".r4-app-empty")).toHaveLength(0);
    expect(all(container, "section.r4-ask")).toHaveLength(1);
  });

  test("the breadcrumb and the run line are in the head that stays at the top (web-next-rubric-23)", () => {
    const run = { id: "exec-7", route: { page: "workflow" as const, executionId: "exec-7" } };
    const crumbs = [
      { label: "Notes", route: { page: "session" as const, sid: "s1" } },
      { label: "two_step", route: { page: "task" as const, sid: "s1", taskId: "wf1" } },
    ];
    const { container } = pane({ taskId: "wf1", parts: parts({ thread: [], run, crumbs }) });
    const head = one(container, "section.r4-app-thread > .r4-app-thread-head");
    expect(one(container, "section.r4-app-thread").firstElementChild).toBe(head);
    expect(all(head, ".r4-app-crumb")).toHaveLength(2);
    expect(all(head, ".r4-app-run")).toHaveLength(1);
    expect(all(pane().container, ".r4-app-thread-head")).toHaveLength(0);
  });

  test("the Thread keeps the head's height free at its top, so a focused row is not under it (web-next-rubric-23)", () => {
    // jsdom lays nothing out: the head's height is given by hand.
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(78);
    try {
      const crumbs = [
        { label: "Notes", route: { page: "session" as const, sid: "s1" } },
        { label: "explorer", route: { page: "task" as const, sid: "s1", taskId: "k1" } },
      ];
      const withHead = pane({ taskId: "k1", parts: parts({ crumbs }) });
      const section = one(withHead.container, "section.r4-app-thread") as HTMLElement;
      expect(section.style.scrollPaddingTop).toBe("78px");
      // The head went away (the session's Thread): no room is kept.
      withHead.rerender(<ThreadPane sid="s1" parts={parts()} label="Conversation" onNavigate={vi.fn()} onStop={vi.fn()} send={vi.fn()} />);
      expect(section.style.scrollPaddingTop).toBe("");
    } finally {
      height.mockRestore();
    }
  });

  test("a workflow run's Task names the run and leads to its outputs (web-next-rubric-20)", () => {
    const run = { id: "exec-7", route: { page: "workflow" as const, executionId: "exec-7" } };
    const { container, onNavigate } = pane({ taskId: "workflow:exec-7", parts: parts({ thread: [], run }) });
    expect(one(container, ".r4-app-run-id").textContent).toBe("Run exec-7");
    const open = one(container, "button.r4-app-run-open");
    expect(open.textContent).toBe("Open run and outputs");
    click(open);
    expect(onNavigate).toHaveBeenCalledWith({ page: "workflow", executionId: "exec-7" });
    expect(all(pane().container, ".r4-app-run")).toHaveLength(0);
  });
});

/** jsdom lays nothing out: the scroller's sizes are given by hand, and
 * `scrollTop` is a plain property the component writes. */
function scroller(container: HTMLElement, scrollHeight: number, clientHeight: number): HTMLElement {
  const section = one(container, "section.r4-app-thread");
  let height = scrollHeight;
  Object.defineProperty(section, "scrollHeight", { get: () => height, configurable: true });
  Object.defineProperty(section, "clientHeight", { value: clientHeight, configurable: true });
  (section as HTMLElement & { grow(to: number): void }).grow = (to) => {
    height = to;
  };
  return section;
}

function userScroll(section: HTMLElement, top: number): void {
  act(() => {
    section.scrollTop = top;
    section.dispatchEvent(new Event("scroll"));
  });
}

describe("ThreadPane follows new output (web-next-rubric-23)", () => {
  const more = (text: string): Row[] => [...THREAD, { region: "thread", spans: [{ text }] }];
  const handlers = { onActivate: vi.fn(), onNavigate: vi.fn(), onStop: vi.fn(), send: vi.fn() };
  const element = (fields: Partial<ThreadParts>, sid = "s1", followEpoch = 0) => (
    <ThreadPane sid={sid} parts={parts(fields)} label="Conversation" followEpoch={followEpoch} {...handlers} />
  );

  test("new rows keep the end in view", () => {
    const mounted = mount(element({}));
    const section = scroller(mounted.container, 1140, 776) as HTMLElement & { grow(to: number): void };
    expect(section.scrollTop).toBe(0);
    section.grow(1400);
    mounted.rerender(element({ thread: more("└ ✓ 4.2s") }));
    expect(section.scrollTop).toBe(1400);
    section.grow(1500);
    mounted.rerender(element({ thread: more("└ ✓ 4.2s"), live: LIVE }));
    expect(section.scrollTop).toBe(1500);
  });

  test("not after the reader scrolled up; again once they are back at the end", () => {
    const mounted = mount(element({}));
    const section = scroller(mounted.container, 1140, 776) as HTMLElement & { grow(to: number): void };
    userScroll(section, 100);
    section.grow(1400);
    mounted.rerender(element({ thread: more("one") }));
    expect(section.scrollTop).toBe(100);
    userScroll(section, 1400 - 776 - 10);
    section.grow(1600);
    mounted.rerender(element({ thread: more("two") }));
    expect(section.scrollTop).toBe(1600);
  });

  test("a block opened further up does not move the Thread", () => {
    const mounted = mount(element({}));
    const section = scroller(mounted.container, 1140, 776) as HTMLElement & { grow(to: number): void };
    section.scrollTop = 364;
    section.grow(1300);
    const opened: Row[] = [THREAD[0] as Row, { region: "thread", spans: [{ text: "  detail" }] }, THREAD[1] as Row];
    mounted.rerender(element({ thread: opened }));
    expect(section.scrollTop).toBe(364);
  });

  test("a message the reader sends brings the end back, wherever they were", () => {
    const mounted = mount(element({}));
    const section = scroller(mounted.container, 1140, 776) as HTMLElement & { grow(to: number): void };
    userScroll(section, 100);
    mounted.rerender(element({}, "s1", 1));
    expect(section.scrollTop).toBe(1140);
    section.grow(1300);
    mounted.rerender(element({ thread: more("› sent") }, "s1", 1));
    expect(section.scrollTop).toBe(1300);
  });

  test("another session starts at its end, whatever the reader did in the last", () => {
    const mounted = mount(element({}));
    const section = scroller(mounted.container, 1140, 776) as HTMLElement & { grow(to: number): void };
    userScroll(section, 0);
    section.grow(900);
    mounted.rerender(element({ thread: more("other") }, "s2"));
    expect(section.scrollTop).toBe(900);
  });
});
