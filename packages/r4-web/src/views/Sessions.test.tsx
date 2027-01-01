// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type {
  CompanionSession,
  CompanionSessionArchive,
  CompanionSessionList,
} from "../companion/sessions";

declare const require: (id: string) => any;

const react = require("react") as typeof import("react");

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

interface EffectSlot {
  deps?: readonly unknown[];
  cleanup?: void | (() => void);
}

let slots: unknown[] = [];
let effects: EffectSlot[] = [];
let cursor = 0;

function useState<T>(initial: T | (() => T)) {
  const index = cursor++;
  if (!(index in slots)) {
    slots[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  }
  const setState = (next: T | ((previous: T) => T)) => {
    slots[index] = typeof next === "function"
      ? (next as (previous: T) => T)(slots[index] as T)
      : next;
  };
  return [slots[index] as T, setState] as const;
}

function useRef<T>(initial: T) {
  const index = cursor++;
  slots[index] ??= { current: initial };
  return slots[index] as { current: T };
}

function depsChanged(previous: readonly unknown[] | undefined, next: readonly unknown[] | undefined) {
  return !previous || !next || previous.length !== next.length
    || previous.some((value, index) => !Object.is(value, next[index]));
}

function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  const index = cursor++;
  const previous = effects[index];
  if (!previous || depsChanged(previous.deps, deps)) {
    previous?.cleanup?.();
    effects[index] = { deps, cleanup: effect() };
  }
}

const listCompanionSessionsMock = mock(async (): Promise<CompanionSessionList> => ({
  snapshots: [], count: 0,
}));
const getCompanionSessionMock = mock(async (_sessionId: string): Promise<CompanionSession> => {
  throw new Error("detail must not be requested by the list view");
});
const archiveCompanionSessionMock = mock(async (_sessionId: string): Promise<CompanionSessionArchive> => {
  throw new Error("archive must not be requested by the list view");
});
const pauseCompanionSessionVenueMock = mock(async (_sessionId: string) => ({ state: "paused" }));
const resumeCompanionSessionVenueMock = mock(async (_sessionId: string) => ({ state: "ongoing" }));
const confirmMock = mock((_message?: string): boolean => true);
const { formatTime } = require("../companion/format") as typeof import("../companion/format");

mock.module("react", () => ({ ...react, useState, useEffect, useRef }));
mock.module("../companion/sessions", () => ({
  listCompanionSessions: listCompanionSessionsMock,
  getCompanionSession: getCompanionSessionMock,
  archiveCompanionSession: archiveCompanionSessionMock,
  pauseCompanionSessionVenue: pauseCompanionSessionVenueMock,
  resumeCompanionSessionVenue: resumeCompanionSessionVenueMock,
}));
mock.module("../components/Shell", () => ({
  Shell: ({ title, children }: { title: string; children: ReactNode }) => react.createElement(
    "section", null, react.createElement("h1", null, title), children,
  ),
}));

const { Sessions } = await import("./Sessions");

const ROW: CompanionSession = {
  session_id: "session-1",
  name: "Investigation",
  updated_at: "2026-12-29T10:00:00Z",
  venue: "local",
  state: "ongoing",
  revision: 3,
};
const DETAIL: CompanionSession = {
  ...ROW,
  message_count: 2,
  messages: [{ role: "user", content: "server returned text" }],
};

function elements(value: unknown): TestElement[] {
  if (typeof value !== "object" || value === null || !("props" in value)) return [];
  const element = value as TestElement;
  if (typeof element.type === "function") {
    return elements((element.type as (props: unknown) => unknown)(element.props));
  }
  const children = react.Children.toArray(element.props.children as ReactNode);
  return [element, ...children.flatMap(elements)];
}

function text(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(text).join("");
  if (typeof value !== "object" || value === null || !("props" in value)) return "";
  const element = value as TestElement;
  if (typeof element.type === "function") {
    return text((element.type as (props: unknown) => unknown)(element.props));
  }
  return text(element.props.children);
}

function render(): TestElement[] {
  cursor = 0;
  return elements(Sessions());
}

function renderedText(): string {
  cursor = 0;
  return text(Sessions());
}

function find(label: string): TestElement {
  const found = render().find(({ props }) => props["aria-label"] === label);
  if (!found) throw new Error(`no element ${label}`);
  return found;
}

/** A button by the words on it; the last one, so a dialog's button wins over the page's. */
function button(label: string): TestElement {
  const found = render()
    .filter(({ type, props }) => type === "button" && props.children === label)
    .at(-1);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

function dialog(): TestElement | undefined {
  return render().find(({ props }) => props.role === "alertdialog");
}

function headers(): string[] {
  return render().filter(({ type }) => type === "th").map(({ props }) => text(props.children));
}

function alertText(): string {
  const alert = render().find(({ props }) => props.role === "alert");
  return alert ? text(alert.props.children) : "";
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

const click = (label: string) => find(label).props.onClick() as Promise<void>;

beforeEach(() => {
  slots = [];
  effects = [];
  cursor = 0;
  listCompanionSessionsMock.mockClear();
  getCompanionSessionMock.mockClear();
  archiveCompanionSessionMock.mockClear();
  confirmMock.mockClear();
  listCompanionSessionsMock.mockImplementation(async () => ({ snapshots: [ROW], count: 1 }));
  getCompanionSessionMock.mockImplementation(async () => DETAIL);
  archiveCompanionSessionMock.mockImplementation(async (sessionId: string) => ({
    session_id: sessionId, archived: true,
  }));
  confirmMock.mockImplementation(() => true);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { confirm: confirmMock },
  });
});

describe("live Sessions view", () => {
  test("reads the exact selected session detail", async () => {
    renderedText();
    await flush();

    expect(renderedText()).toContain("Investigation");
    expect(getCompanionSessionMock).not.toHaveBeenCalled();

    await click("View session session-1");
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(getCompanionSessionMock).toHaveBeenCalledWith("session-1");
    expect(renderedText()).toContain("Session detail");
    expect(renderedText()).toContain("message_count");
    expect(renderedText()).toContain("server returned text");
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();

    find("Refresh sessions").props.onClick();
    renderedText();
    await flush();
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(renderedText()).toContain("server returned text");
  });

  test("reports detail failures without replacing the server list", async () => {
    getCompanionSessionMock.mockImplementation(async () => {
      throw new Error("detail denied by server");
    });
    renderedText();
    await flush();

    await click("View session session-1");
    expect(alertText()).toContain("The detail of this session could not be loaded.");
    expect(alertText()).toContain("detail denied by server");
    expect(renderedText()).toContain("Investigation");
    expect(renderedText()).toContain("session-1");
    expect(renderedText()).not.toContain("server returned text");
    expect(renderedText()).not.toContain("message_count");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(1);
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
  });

  test("loads and refreshes server session rows", async () => {
    const refreshedRow = {
      ...ROW,
      name: "Refreshed row",
      updated_at: "2026-12-29T11:00:00Z",
      revision: 4,
    };
    let resolveRefresh!: (value: CompanionSessionList) => void;
    listCompanionSessionsMock
      .mockImplementationOnce(async () => ({ snapshots: [ROW], count: 1 }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));

    expect(renderedText()).toContain("Loading sessions");
    await flush();
    expect(renderedText()).toContain("Investigation");
    expect(renderedText()).toContain("session-1");
    expect(renderedText()).toContain(formatTime("2026-12-29T10:00:00Z"));
    expect(renderedText()).not.toContain("2026-12-29T10:00:00Z");
    expect(renderedText()).toContain("local");
    expect(renderedText()).toContain("running");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(1);
    expect(getCompanionSessionMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();

    find("Refresh sessions").props.onClick();
    // The hook harness applies the reload effect after the first render.
    renderedText();
    expect(renderedText()).toContain("Refreshing…");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(getCompanionSessionMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();

    resolveRefresh({ snapshots: [refreshedRow], count: 1 });
    await flush();
    const markup = renderedText();
    expect(markup).toContain("Refreshed row");
    expect(markup).toContain(formatTime("2026-12-29T11:00:00Z"));
    expect(markup).toContain("4");
    expect(markup).not.toContain("Investigation");
    expect(markup).not.toContain(formatTime("2026-12-29T10:00:00Z"));
    expect(getCompanionSessionMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
  });

  test("shows the server empty state without fabricated rows", async () => {
    listCompanionSessionsMock.mockImplementation(async () => ({ snapshots: [], count: 0 }));
    renderedText();
    await flush();

    expect(renderedText()).toContain("No sessions yet. A session appears here once you start a chat with R4.");
    expect(renderedText()).not.toContain("returned by the server");
    expect(renderedText()).not.toContain("Investigation");
    expect(getCompanionSessionMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
  });

  test("reports list failures without fabricated rows or false success", async () => {
    listCompanionSessionsMock.mockImplementation(async () => {
      throw new Error("session service unavailable");
    });
    renderedText();
    await flush();

    expect(alertText()).toContain("The sessions could not be loaded.");
    expect(alertText()).toContain("session service unavailable");
    expect(renderedText()).not.toContain("No sessions yet");
    expect(renderedText()).not.toContain("Investigation");
    expect(renderedText()).not.toContain("Loading sessions");
    expect(getCompanionSessionMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
  });

  test("a failed list says why in one sentence and Retry asks again", async () => {
    listCompanionSessionsMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Companion session list request failed: 502 Bad Gateway"), { status: 502 });
    });
    renderedText();
    await flush();
    expect(alertText()).toContain("The sessions could not be loaded: the server is unreachable (502).");
    expect(renderedText()).not.toContain("Sessions unavailable");

    button("Retry").props.onClick();
    renderedText();
    await flush();
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(renderedText()).toContain("Investigation");
    expect(alertText()).toBe("");
  });

  test("Retry that fails again keeps the alert and its button; nothing is asked twice meanwhile", async () => {
    const down = async (): Promise<CompanionSessionList> => {
      throw Object.assign(new Error("HTTP 502"), { status: 502 });
    };
    listCompanionSessionsMock.mockImplementationOnce(down).mockImplementationOnce(down);
    renderedText();
    await flush();
    expect(alertText()).toBe("The sessions could not be loaded: the server is unreachable (502).Retry");

    button("Retry").props.onClick();
    renderedText();
    // Asking again: the same box, its button busy; not replaced by "Loading".
    const busy = button("Retrying…");
    expect(busy.props["aria-disabled"]).toBe(true);
    expect(busy.props.disabled).toBeUndefined();
    expect(busy.props.onClick).toBeUndefined();
    expect(alertText()).toContain("The sessions could not be loaded: the server is unreachable (502).");
    expect(renderedText()).not.toContain("Loading sessions");

    await flush();
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(alertText()).toBe("The sessions could not be loaded: the server is unreachable (502).Retry");
  });

  test("the list and the detail use words: Status, Site, dates with their zone", async () => {
    listCompanionSessionsMock.mockImplementation(async () => ({
      snapshots: [{ ...ROW, state: "ongoing", updated_at: 1798595513 as unknown as string }],
      count: 1,
    }));
    getCompanionSessionMock.mockImplementation(async () => ({
      ...DETAIL, state: "error", updated_at: 1798595513 as unknown as string,
    }));
    renderedText();
    await flush();

    expect(headers()).toEqual([
      "Name", "Session ID", "Status", "Site", "Updated", "Revision", "Archived", "Detail",
    ]);
    expect(renderedText()).toContain("running");
    expect(renderedText()).not.toContain("ongoing");
    expect(renderedText()).toContain(formatTime(1798595513));
    expect(renderedText()).not.toContain("1798595513");

    await click("View session session-1");
    const labels = render().filter(({ type }) => type === "dt").map(({ props }) => text(props.children));
    expect(labels).toEqual([
      "Name", "Session ID", "Status", "Site", "Updated", "Revision", "message_count", "messages",
    ]);
    const other = render().find(({ type }) => type === "summary");
    expect(text(other?.props.children)).toBe("Other fields");
    expect(renderedText()).toContain("failed");
    expect(renderedText()).not.toContain("1798595513");
  });

  test("archives only after the question is answered, and reports failure without false success", async () => {
    listCompanionSessionsMock
      .mockImplementationOnce(async () => ({ snapshots: [ROW], count: 1 }))
      .mockImplementationOnce(async () => ({ snapshots: [], count: 0 }));

    renderedText();
    await flush();
    await click("View session session-1");
    const beforeCancel = renderedText();
    expect(dialog()).toBeUndefined();

    // The question names the session in full and says what will happen.
    await click("Archive session");
    expect(confirmMock).not.toHaveBeenCalled();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
    const question = dialog();
    expect(question?.props["aria-modal"]).toBe("true");
    const asked = text(question?.props.children);
    expect(asked).toContain('Archive session "Investigation" (session-1)?');
    expect(asked).toContain("it can no longer be continued, and this console cannot restore it");
    expect(asked).toContain("Its history is kept on the server.");
    expect(asked).not.toContain("destructive lifecycle action");

    // Cancel: nothing is sent, the page is as it was.
    button("Cancel").props.onClick();
    expect(dialog()).toBeUndefined();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();
    expect(renderedText()).toBe(beforeCancel);

    // Escape refuses too.
    await click("Archive session");
    dialog()?.props.onKeyDown({ key: "Escape", preventDefault: () => {} });
    expect(dialog()).toBeUndefined();
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();

    archiveCompanionSessionMock.mockImplementationOnce(async () => {
      throw new Error("archive denied by server");
    });
    await click("Archive session");
    await button("Archive session").props.onClick();
    await flush();
    expect(archiveCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(archiveCompanionSessionMock).toHaveBeenCalledWith("session-1");
    expect(alertText()).toContain("The session was not archived.");
    expect(alertText()).toContain("archive denied by server");
    expect(renderedText()).not.toContain("(session-1) archived.");
    expect(renderedText()).toContain("server returned text");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(1);
    expect(find("Archive session").props.disabled).toBe(false);

    archiveCompanionSessionMock.mockClear();
    let resolveArchive!: (value: CompanionSessionArchive) => void;
    archiveCompanionSessionMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveArchive = resolve;
    }));

    await click("Archive session");
    const pending = button("Archive session").props.onClick() as Promise<void> | undefined;
    await flush();
    expect(dialog()).toBeUndefined();
    expect(archiveCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(find("Archive session").props.disabled).toBe(true);
    expect(renderedText()).not.toContain("(session-1) archived.");

    // While it runs the control does not ask again.
    await click("Archive session");
    expect(dialog()).toBeUndefined();
    expect(archiveCompanionSessionMock).toHaveBeenCalledTimes(1);

    resolveArchive({ session_id: "session-1", archived: true });
    await pending;
    await flush();
    renderedText();
    await flush();

    // After success: the list is read again, the detail is closed, and one
    // line says what happened. No control is left that archives it again.
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    const notice = render().find(({ props }) => props.role === "status");
    expect(text(notice?.props.children)).toBe('Session "Investigation" (session-1) archived.');
    expect(notice?.props.tabIndex).toBe(-1);
    expect(() => find("Archive session")).toThrow();
    expect(renderedText()).not.toContain("Session detail");
    expect(renderedText()).not.toContain("server returned text");
    expect(renderedText()).toContain("Select a session to view its detail.");
  });
});
