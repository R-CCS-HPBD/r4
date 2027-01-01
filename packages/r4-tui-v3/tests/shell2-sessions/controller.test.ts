/**
 * The Sessions inbox as the shell holds it (src/shell2/state/sessions.ts,
 * lane UX-S5 integration): effects of the keys, the sessions a switch
 * leaves behind, the title. A real runtime over the fake bridge.
 */

import { describe, expect, it } from "bun:test";
import { attention } from "../../../r4-console-core/src/tasks/index";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { NEW_STARTED, PROJECT_NOT_YET, SWITCHING, SWITCH_REFUSED, SessionsController } from "../../src/shell2/state/sessions";
import { TITLE_IDLE, TITLE_NEEDS_YOU, TITLE_WORKING } from "../../src/shell2/sessions/index";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import { retainedAttention } from "./helpers";

const T = Date.UTC(2026, 10, 27, 12, 0, 0);

interface Rig {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  sessions: SessionsController;
  toasts: string[];
}

async function rig(bridge: FakeBridge | null = new FakeBridge()): Promise<Rig> {
  if (bridge) bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const sessions = new SessionsController({
    host: {
      request: (method, params, timeoutMs) => runtime.request(method, params, timeoutMs),
      sessionId: () => runtime.sessionId,
      view: () => runtime.view(),
      viewState: () => runtime.viewState(),
      busy: () => runtime.busy(),
      queued: () => runtime.queued(),
    },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
  });
  await runtime.start();
  await settle();
  return { bridge: bridge as FakeBridge, runtime, sessions, toasts };
}

function answer(bridge: FakeBridge, method: string, value: unknown): void {
  const found = bridge.requests.findLast((made) => made.method === method);
  expect(found).toBeDefined();
  found?.resolve(value);
}

describe("SessionsController", () => {
  it("a closed page takes no key; Ctrl+K opens it and asks for the list", async () => {
    const { bridge, sessions } = await rig();
    expect(sessions.key("a")).toBe(false);
    sessions.open();
    expect(sessions.isOpen()).toBe(true);
    expect(bridge.requests.map((made) => made.method)).toEqual(["list_sessions"]);
    expect(sessions.key("a")).toBe(true);
    expect(sessions.inbox().filter).toBe("a");
  });

  it("^E closes the page with a toast that says why", async () => {
    const { sessions, toasts } = await rig();
    sessions.open();
    sessions.key("ctrl+e");
    expect(sessions.isOpen()).toBe(false);
    expect(toasts).toEqual([PROJECT_NOT_YET]);
  });

  it("^N starts a new session with initialize; the old one stays listed; the inbox closes (C4)", async () => {
    const { bridge, runtime, sessions, toasts } = await rig();
    sessions.open();
    sessions.key("ctrl+n");
    expect(sessions.isOpen()).toBe(true);
    const made = bridge.requests.findLast((one) => one.method === "initialize");
    expect(made?.params).toEqual({});
    made?.resolve(initResult({ id: "fx-new", name: "" }));
    await settle();
    await settle();
    expect(runtime.sessionId).toBe("fx-new");
    expect(sessions.isOpen()).toBe(false);
    expect(toasts).toEqual([NEW_STARTED]);
    expect(sessions.entries().map((entry) => entry.id)).toContain("fx-1");
  });

  it("^N that fails, or is refused mid-turn, leaves the inbox open with the reason", async () => {
    const { bridge, runtime, sessions, toasts } = await rig();
    sessions.open();
    sessions.key("ctrl+n");
    bridge.requests.findLast((one) => one.method === "initialize")?.reject(new Error("store unavailable"));
    await settle();
    expect(sessions.isOpen()).toBe(true);
    expect(toasts).toEqual(["could not start a new session: store unavailable"]);
    expect(runtime.sessionId).toBe("fx-1");
    runtime.submit("busy now");
    sessions.key("ctrl+n");
    expect(sessions.isOpen()).toBe(true);
    expect(toasts.at(-1)).toBe(SWITCH_REFUSED);
  });

  it("resume(id) sends load_session with that id (S13)", async () => {
    const { bridge, runtime, sessions } = await rig();
    const resumed = sessions.resume("fx-2");
    const made = bridge.requests.findLast((one) => one.method === "load_session");
    expect(made?.params).toEqual({ session_id: "fx-2" });
    made?.resolve(initResult({ id: "fx-2", name: "older fit" }));
    await resumed;
    expect(runtime.sessionId).toBe("fx-2");
  });

  it(". then p pins the selected session with session.pin; a pinned one is unpinned (C9)", async () => {
    const { bridge, sessions, toasts } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }, { id: "fx-3", name: "kept", pinned: true }] });
    await settle();
    // Pinned entries rank before the rest: fx-1 (open), fx-3, fx-2.
    sessions.key("down");
    sessions.key(".");
    sessions.key("p");
    const unpin = bridge.requests.findLast((one) => one.method === "session.unpin");
    expect(unpin?.params).toEqual({ session_id: "fx-3" });
    unpin?.resolve({ session_id: "fx-3", pinned: false });
    await settle();
    sessions.key("down");
    sessions.key(".");
    sessions.key("p");
    const pin = bridge.requests.findLast((one) => one.method === "session.pin");
    expect(pin?.params).toEqual({ session_id: "fx-2" });
    pin?.resolve({ session_id: "fx-2", pinned: true });
    await settle();
    expect(toasts.at(-1)).toBe("pinned fx-2");
  });

  it(". then x exports the session to a markdown file", async () => {
    const bridge = new FakeBridge();
    const written: [string, string][] = [];
    bridge.initResult = initResult();
    const runtime = new SessionRuntime({ bridge, now: () => T });
    const toasts: string[] = [];
    const sessions = new SessionsController({
      host: { request: (m, p, t) => runtime.request(m, p, t), sessionId: () => runtime.sessionId, view: () => runtime.view(), busy: () => runtime.busy(), queued: () => runtime.queued() },
      now: () => T,
      onChange: () => undefined,
      toast: (text) => toasts.push(text),
      writeFile: (file, text) => void written.push([file, text]),
    });
    await runtime.start();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2abcdefg", name: "older fit" }] });
    await settle();
    sessions.key("down");
    sessions.key(".");
    sessions.key("x");
    answer(bridge, "export_session", { markdown: "# older fit\n" });
    await settle();
    await settle();
    // 2026-12-24 (IC-27): under the classic front-matter; `parity.test.ts` has its fields.
    expect(written.map(([file]) => file)).toEqual(["r4-session-fx-2abcd.md"]);
    expect(written[0]?.[1].startsWith("---\nsession_id: fx-2abcdefg\n")).toBe(true);
    expect(written[0]?.[1].endsWith("---\n# older fit\n")).toBe(true);
    expect(toasts.at(-1)).toBe("exported → r4-session-fx-2abcd.md");
  });

  it("a session left by a switch stays in the inbox, named as it was on screen", async () => {
    const { bridge, runtime, sessions } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }] });
    await settle();
    sessions.key("down");
    sessions.key("enter");
    answer(bridge, "load_session", initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    expect(runtime.sessionId).toBe("fx-2");
    const left = sessions.entries().find((entry) => entry.id === "fx-1");
    expect(left?.title).toBe("fixture session");
    expect(left?.updatedAt).toBe(T);
    expect(sessions.rows().map((row) => [row.id, row.current])).toEqual([
      ["fx-2", true],
      ["fx-1", false],
    ]);
  });

  it("a failed switch is a toast; the session on screen stays", async () => {
    const { bridge, runtime, sessions, toasts } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }] });
    await settle();
    sessions.key("down");
    sessions.key("enter");
    bridge.requests.findLast((made) => made.method === "load_session")?.reject(new Error("session not found\nstack"));
    await settle();
    expect(toasts).toEqual(["could not open the session: session not found"]);
    expect(runtime.sessionId).toBe("fx-1");
  });

  it("offline: the list fails quietly at boot and with a toast when asked", async () => {
    const { sessions, toasts } = await rig(null);
    await sessions.refresh(false, true);
    expect(toasts).toEqual([]);
    await sessions.refresh(true);
    expect(toasts).toEqual(["sessions: not available offline"]);
  });

  it("the title follows the session's attention", async () => {
    const { bridge, runtime, sessions } = await rig();
    expect(sessions.title()).toBe(TITLE_IDLE);
    runtime.submit("go");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    await settle();
    expect(sessions.title()).toBe(TITLE_WORKING);
    answer(bridge, "send_message", { response: "" });
    await settle();
    expect(sessions.title()).toBe(TITLE_IDLE);
  });

  it("reads both retained sessions from the same frame and propagates a child Ask", () => {
    const { state, current } = retainedAttention();
    const sessions = new SessionsController({
      host: {
        request: () => Promise.reject(new Error("unused")),
        sessionId: () => current.session.id,
        view: () => current,
        viewState: () => state,
        busy: () => false,
        queued: () => [],
      },
      now: () => T,
      onChange: () => undefined,
      toast: () => undefined,
    });
    const counts = attention(state);
    expect(sessions.live().map((one) => [one.id, one.running, one.needsYou])).toEqual([
      ["current", 0, 0],
      ["retained", counts.running, counts.needsYou],
    ]);
    expect(sessions.rows().find((row) => row.id === "retained")).toMatchObject({
      group: "needsYou",
      counts: "1 running · 1 needs you",
      question: "reviewer › write results/fit.md?",
    });
    expect(sessions.title()).toBe(TITLE_NEEDS_YOU);
  });

  it("review: a rename of the session on screen shows in its inbox row", async () => {
    const { bridge, sessions, toasts } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-1", name: "fixture session" }] });
    await settle();
    sessions.key("ctrl+r");
    sessions.key("space");
    sessions.key("2");
    sessions.key("enter");
    answer(bridge, "session.rename", { session_id: "fx-1", name: "fixture session 2" });
    await settle();
    expect(toasts).toEqual(["renamed to fixture session 2"]);
    expect(sessions.rows()[0]?.title).toBe("fixture session 2");
  });

  it("review: a rename that failed earlier is not shown again as a list failure", async () => {
    const { bridge, sessions, toasts } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }] });
    await settle();
    sessions.key("down");
    sessions.key("ctrl+r");
    sessions.key("x");
    sessions.key("enter");
    bridge.requests.findLast((made) => made.method === "session.rename")?.reject(new Error("store down"));
    await settle();
    sessions.key("escape");
    // Within REFRESH_MIN_MS of the good list: nothing is sent, nothing failed.
    sessions.open();
    await settle();
    expect(toasts).toEqual(["rename failed: store down"]);
  });

  it("review: while a switch is on its way a second one is refused", async () => {
    const { bridge, sessions, toasts } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }, { id: "fx-3", name: "yield eval" }] });
    await settle();
    sessions.key("down");
    sessions.key("enter");
    expect(sessions.switching()).toBe(true);
    sessions.open();
    sessions.key("end");
    sessions.key("enter");
    expect(bridge.requests.filter((made) => made.method === "load_session")).toHaveLength(1);
    expect(toasts).toEqual([SWITCHING]);
    answer(bridge, "load_session", initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    expect(sessions.switching()).toBe(false);
  });

  it("review: an unlisted session renamed here keeps its new name once it is left", async () => {
    const { bridge, sessions } = await rig();
    sessions.open();
    answer(bridge, "list_sessions", { sessions: [{ id: "fx-2", name: "older fit" }] });
    await settle();
    sessions.key("ctrl+r");
    sessions.key("space");
    sessions.key("2");
    sessions.key("enter");
    answer(bridge, "session.rename", { session_id: "fx-1", name: "fixture session 2" });
    await settle();
    sessions.open();
    sessions.key("down");
    sessions.key("enter");
    answer(bridge, "load_session", initResult({ id: "fx-2", name: "older fit" }));
    await settle();
    expect(sessions.entries().find((entry) => entry.id === "fx-1")?.title).toBe("fixture session 2");
  });
});

