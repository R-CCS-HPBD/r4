// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type {
  CompanionSession,
  CompanionSessionArchive,
  CompanionSessionList,
} from "../companion/sessions";
import { PROJECT_SELECTION_CHANGE_EVENT } from "../companion/project";

declare const require: (id: string) => any;

/* The host has no web node_modules: supply the small React surface this view uses. */
const Fragment = Symbol("Fragment");
const react = {
  Fragment,
  Children: { toArray: (children: ReactNode) => Array.isArray(children) ? children.flat() : [children] },
  createElement: (type: unknown, props: Record<string, any> | null, ...children: unknown[]) => ({
    type, props: { ...(props ?? {}), children: children.length === 1 ? children[0] : children },
  }),
};
mock.module("react", () => react);
const jsxRuntime = {
  Fragment,
  jsx: (type: unknown, props: Record<string, any>) => ({ type, props: props ?? {} }),
  jsxs: (type: unknown, props: Record<string, any>) => ({ type, props: props ?? {} }),
};
mock.module("react/jsx-runtime", () => jsxRuntime);
mock.module("react/jsx-dev-runtime", () => ({ ...jsxRuntime, jsxDEV: jsxRuntime.jsx }));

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

function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  const index = cursor++;
  const previous = effects[index];
  const changed = !previous || !deps || !previous.deps
    || deps.length !== previous.deps.length
    || deps.some((value, position) => !Object.is(value, previous.deps?.[position]));
  if (changed) {
    previous?.cleanup?.();
    effects[index] = { deps, cleanup: effect() || undefined };
  }
}

function useRef<T>(initial: T) {
  const index = cursor++;
  if (!(index in slots)) slots[index] = { current: initial };
  return slots[index] as { current: T };
}

Object.assign(react, { useState, useEffect, useRef });

const listCompanionSessionsMock = mock(async (): Promise<CompanionSessionList> => ({
  snapshots: [], count: 0,
}));
const getCompanionSessionMock = mock(async (_sessionId: string): Promise<CompanionSession> => {
  throw new Error("detail must be selected explicitly");
});
const archiveCompanionSessionMock = mock(async (_sessionId: string): Promise<CompanionSessionArchive> => {
  throw new Error("archive must be selected explicitly");
});
const pauseCompanionSessionVenueMock = mock(async (_sessionId: string) => ({ state: "paused" }));
const resumeCompanionSessionVenueMock = mock(async (_sessionId: string) => ({ state: "ongoing" }));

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

function elements(value: unknown): TestElement[] {
  if (typeof value !== "object" || value === null || !("props" in value)) return [];
  const element = value as TestElement;
  if (typeof element.type === "function") {
    return elements((element.type as (props: unknown) => unknown)(element.props));
  }
  const children = react.Children.toArray(element.props.children as ReactNode)
    .filter((child) => child !== null && child !== undefined && typeof child !== "boolean");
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

function button(label: string): TestElement {
  const found = render().find(({ type, props }) => type === "button" && props.children === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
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

function click(label: string): Promise<void> {
  const control = find(label);
  if (control.props.disabled) throw new Error(`disabled control ${label}`);
  return control.props.onClick() as Promise<void>;
}

const RUNNING: CompanionSession = {
  session_id: "session-1",
  name: "Hosted investigation",
  venue: "frontend",
  state: "ongoing",
  server_extra: { retained: true },
};

beforeEach(() => {
  slots = [];
  effects = [];
  cursor = 0;
  listCompanionSessionsMock.mockClear();
  getCompanionSessionMock.mockClear();
  archiveCompanionSessionMock.mockClear();
  pauseCompanionSessionVenueMock.mockClear();
  resumeCompanionSessionVenueMock.mockClear();
  listCompanionSessionsMock.mockImplementation(async () => ({ snapshots: [RUNNING], count: 1 }));
  getCompanionSessionMock.mockImplementation(async () => RUNNING);
  archiveCompanionSessionMock.mockImplementation(async (sessionId: string) => ({
    session_id: sessionId, archived: true,
  }));
  pauseCompanionSessionVenueMock.mockImplementation(async () => ({ state: "paused" }));
  resumeCompanionSessionVenueMock.mockImplementation(async () => ({ state: "ongoing" }));
});

async function selectDetail(): Promise<void> {
  renderedText();
  await flush();
  await click("View session session-1");
  await flush();
}

function startArchiveConfirmation(): Promise<void> {
  const confirmation = render().filter(({ type, props }) => (
    type === "button" && props.children === "Archive session"
  )).at(-1);
  if (!confirmation) throw new Error("no archive confirmation button");
  return confirmation.props.onClick() as Promise<void>;
}

async function confirmArchive(): Promise<void> {
  await startArchiveConfirmation();
  await flush();
}

describe("Sessions venue controls", () => {
  test("offers only the helper-eligible action, never one for local, terminal, or state-less detail", async () => {
    await selectDetail();
    expect(find("Pause session venue").props.disabled).toBe(false);
    expect(render().some(({ props }) => props["aria-label"] === "Resume session venue")).toBe(false);

    for (const detail of [
      { ...RUNNING, venue: "local" },
      { ...RUNNING, state: "stopped" },
      { ...RUNNING, state: undefined },
    ]) {
      getCompanionSessionMock.mockImplementationOnce(async () => detail);
      await click("View session session-1");
      await flush();
      expect(render().some(({ props }) => props["aria-label"] === "Pause session venue")).toBe(false);
      expect(render().some(({ props }) => props["aria-label"] === "Resume session venue")).toBe(false);
    }
    expect(pauseCompanionSessionVenueMock).not.toHaveBeenCalled();
    expect(resumeCompanionSessionVenueMock).not.toHaveBeenCalled();
  });

  test("pause is disabled while pending, then reloads server detail and offers resume", async () => {
    let resolvePause!: (value: { state: string }) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePause = resolve;
    }));
    getCompanionSessionMock
      .mockImplementationOnce(async () => RUNNING)
      .mockImplementationOnce(async () => ({ ...RUNNING, state: "paused", revision: 4 }));
    await selectDetail();

    const pending = click("Pause session venue");
    expect(button("Pause venue").props.disabled).toBe(true);
    expect(button("Pause venue").props["aria-busy"]).toBe(true);
    expect(button("Archive session").props.disabled).toBe(true);
    expect(find("View session session-1").props.disabled).toBe(false);
    expect(pauseCompanionSessionVenueMock).toHaveBeenCalledWith("session-1");
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);

    resolvePause({ state: "paused" });
    await pending;
    await flush();
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(2);
    expect(renderedText()).toContain("paused");
    expect(renderedText()).toContain("server_extra");
    expect(button("Resume venue").props.disabled).toBe(false);
    expect(alertText()).toBe("");
  });

  test("resume reloads server detail instead of applying the response locally", async () => {
    getCompanionSessionMock
      .mockImplementationOnce(async () => ({ ...RUNNING, state: "paused" }))
      .mockImplementationOnce(async () => ({ ...RUNNING, state: "ongoing", revision: 5 }));
    await selectDetail();

    await click("Resume session venue");
    await flush();
    expect(resumeCompanionSessionVenueMock).toHaveBeenCalledWith("session-1");
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(2);
    expect(button("Pause venue").props.disabled).toBe(false);
    expect(renderedText()).toContain("running");
    expect(renderedText()).toContain("server_extra");
  });

  test("a failed action reports venue context and preserves the displayed server detail", async () => {
    pauseCompanionSessionVenueMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Companion session venue pause request failed: 409 Conflict"), {
        status: 409,
      });
    });
    await selectDetail();

    await click("Pause session venue");
    await flush();
    expect(alertText()).toContain("The venue could not be paused: the request was refused (409).");
    expect(alertText()).toContain("409");
    expect(renderedText()).toContain("running");
    expect(renderedText()).toContain("server_extra");
    expect(button("Pause venue").props.disabled).toBe(false);
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(resumeCompanionSessionVenueMock).not.toHaveBeenCalled();
  });

  test("a project switch clears pending and ignores the old success and refresh", async () => {
    let resolvePause!: (value: { state: string }) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePause = resolve;
    }));
    await selectDetail();
    const pending = click("Pause session venue");
    expect(find("View session session-1").props.disabled).toBe(false);

    globalThis.dispatchEvent(new Event(PROJECT_SELECTION_CHANGE_EVENT));
    await flush();
    expect(find("View session session-1").props.disabled).toBe(false);
    expect(renderedText()).toContain("Select a session to view its detail.");

    resolvePause({ state: "paused" });
    await pending;
    await flush();
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(find("View session session-1").props.disabled).toBe(false);
    expect(alertText()).toBe("");
  });

  test("a detail switch settles pending without refreshing or failing the new detail", async () => {
    let rejectPause!: (reason: Error) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectPause = reject;
    }));
    listCompanionSessionsMock.mockImplementation(async () => ({
      snapshots: [RUNNING, { ...RUNNING, session_id: "session-2", name: "Other" }], count: 2,
    }));
    getCompanionSessionMock
      .mockImplementationOnce(async () => RUNNING)
      .mockImplementationOnce(async () => ({ ...RUNNING, session_id: "session-2", state: "paused" }));
    await selectDetail();
    const pending = click("Pause session venue");

    expect(find("View session session-2").props.disabled).toBe(false);
    await click("View session session-2");
    await flush();
    expect(button("Resume venue").props.disabled).toBe(false);
    rejectPause(Object.assign(new Error("old request failed"), { status: 409 }));
    await pending;
    await flush();
    expect(alertText()).toBe("");
    expect(renderedText()).toContain("session-2");
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(2);
    expect(button("Resume venue").props.disabled).toBe(false);
  });
});

describe("Sessions archive with venue controls", () => {
  test("an archive failure preserves detail when an older venue request settles", async () => {
    let resolvePause!: (value: { state: string }) => void;
    let rejectArchive!: (reason: Error) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePause = resolve;
    }));
    archiveCompanionSessionMock.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectArchive = reject;
    }));
    await selectDetail();
    await click("Archive session");
    const pendingPause = click("Pause session venue");
    await confirmArchive();
    rejectArchive(Object.assign(new Error("archive refused"), { status: 409 }));
    await flush();
    expect(alertText()).toContain("The session was not archived");
    expect(renderedText()).toContain("running");

    resolvePause({ state: "paused" });
    await pendingPause;
    await flush();
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(renderedText()).toContain("running");
    expect(renderedText()).toContain("server_extra");
    expect(alertText()).toContain("The session was not archived");
  });

  test("archive start invalidates an older venue success before archive settles", async () => {
    let resolvePause!: (value: { state: string }) => void;
    let resolveArchive!: (value: CompanionSessionArchive) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePause = resolve;
    }));
    archiveCompanionSessionMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveArchive = resolve;
    }));
    await selectDetail();
    await click("Archive session");
    const pendingPause = click("Pause session venue");
    const pendingArchive = startArchiveConfirmation();
    await flush();
    expect(archiveCompanionSessionMock).toHaveBeenCalledWith("session-1");

    resolvePause({ state: "paused" });
    await pendingPause;
    await flush();
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);

    resolveArchive({ session_id: "session-1", archived: true });
    await pendingArchive;
    await flush();
    expect(renderedText()).toContain("Select a session to view its detail.");
    expect(renderedText()).toContain('Session "Hosted investigation" (session-1) archived.');
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
    expect(alertText()).toBe("");
  });

  test("a successful archive ignores a venue success that settles afterwards", async () => {
    let resolvePause!: (value: { state: string }) => void;
    pauseCompanionSessionVenueMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePause = resolve;
    }));
    await selectDetail();
    await click("Archive session");
    const pendingPause = click("Pause session venue");
    const pendingArchive = startArchiveConfirmation();
    await flush();
    expect(archiveCompanionSessionMock).toHaveBeenCalledWith("session-1");

    await pendingArchive;
    await flush();
    expect(renderedText()).toContain("Select a session to view its detail.");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);

    resolvePause({ state: "paused" });
    await pendingPause;
    await flush();
    expect(getCompanionSessionMock).toHaveBeenCalledTimes(1);
    expect(renderedText()).toContain("Select a session to view its detail.");
    expect(renderedText()).toContain('Session "Hosted investigation" (session-1) archived.');
    expect(alertText()).toBe("");
  });

  test("archive still asks for confirmation and reports success through the existing path", async () => {
    await selectDetail();
    await click("Archive session");
    expect(renderedText()).toContain('Archive session "Hosted investigation" (session-1)?');
    expect(archiveCompanionSessionMock).not.toHaveBeenCalled();

    await confirmArchive();
    expect(archiveCompanionSessionMock).toHaveBeenCalledWith("session-1");
    expect(renderedText()).toContain('Session "Hosted investigation" (session-1) archived.');
    expect(renderedText()).toContain("Select a session to view its detail.");
    expect(listCompanionSessionsMock).toHaveBeenCalledTimes(2);
  });
});
