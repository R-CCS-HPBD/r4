/**
 * The Sessions inbox acts on the row its menu or rename was opened on, and
 * archive and stop ask first; a filter typed while a list read fails is
 * still asked (2026-12-25).
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { SessionsFeed, applyInboxKey, initialInbox, openInbox } from "../../src/shell2/sessions/index";
import type { InboxRow, InboxState } from "../../src/shell2/sessions/index";
import { RENAME_GONE, SessionsController } from "../../src/shell2/state/sessions";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const T = Date.UTC(2026, 10, 27, 12, 0, 0);
const row = (id: string): InboxRow => ({ id, title: id, current: false }) as InboxRow;
const on = (id: string): InboxState => ({ ...openInbox(initialInbox()), selectedId: id });

describe("the row a menu or a rename was opened on", () => {
  test("is gone: the verb key reaches no other row", () => {
    const menu = applyInboxKey(on("b"), ".", [row("a"), row("b")]).state;
    const result = applyInboxKey(menu, "a", [row("a"), row("c")]);
    expect(result.effect).toEqual({ kind: "gone", what: "menu" });
    expect(result.state.menu).toBeUndefined();
  });

  test("is gone: the typed name is given to no other row", () => {
    const typing = applyInboxKey(applyInboxKey(on("b"), "ctrl+r", [row("a"), row("b")]).state, "x", [row("a"), row("b")]).state;
    expect(applyInboxKey(typing, "enter", [row("a")]).effect).toEqual({ kind: "gone", what: "rename" });
  });
});

async function rig(list: readonly Record<string, unknown>[]) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const sessions = new SessionsController({
    host: {
      request: (method, params, timeoutMs) => runtime.request(method, params, timeoutMs),
      sessionId: () => runtime.sessionId,
      view: () => runtime.view(),
      busy: () => runtime.busy(),
      queued: () => runtime.queued(),
    },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => void toasts.push(text),
  });
  await runtime.start();
  await settle();
  const listed = async (rows: readonly Record<string, unknown>[]): Promise<void> => {
    bridge.requests.findLast((made) => made.method === "list_sessions")!.resolve({ sessions: rows });
    await settle();
    await settle();
  };
  sessions.open();
  await listed(list);
  const base = { header: [], thread: Array.from({ length: 16 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [{ region: "composer", spans: [] }], footer: [{ region: "footer", spans: [] }] };
  const page = (): string => {
    const screen = sessions.page(base as never, 80, T, "");
    return [...screen.thread, ...screen.footer].map((one) => rowText(one)).join("\n");
  };
  return { bridge, sessions, toasts, listed, page };
}

const listedRow = (id: string): Record<string, unknown> => ({ session_id: id, id, name: `session ${id}`, updated_at: "2026-11-27T10:00:00Z", venue: "local" });

describe("archive on the page", () => {
  const asked = (bridge: FakeBridge): unknown[] => bridge.requests.filter((made) => made.method === "session.archive").map((made) => made.params);

  test("asks first: the question, its two answers and their keys are on screen; `n` keeps the session", async () => {
    const r = await rig([listedRow("fx-a"), listedRow("fx-b")]);
    for (const key of ["end", ".", "a"]) r.sessions.key(key);
    expect(asked(r.bridge)).toEqual([]);
    const asks = r.page().split("\n").map((line) => line.trim());
    expect(asks).toContain("archive this session?");
    expect(asks).toContain("▸ n no, leave it");
    expect(asks).toContain("a archive");
    expect(r.page()).toContain("enter run · esc close");
    r.sessions.key("n");
    expect(r.sessions.inbox().menu).toBeUndefined();
    for (const key of [".", "a", "a"]) r.sessions.key(key);
    expect(asked(r.bridge)).toEqual([{ session_id: r.sessions.inbox().selectedId }]);
  });

  // 2026-12-25: Down did nothing under the question, and Enter archived.
  test("Enter alone leaves the session; Down, Enter archives it", async () => {
    const r = await rig([listedRow("fx-a"), listedRow("fx-b")]);
    for (const key of ["end", ".", "a", "enter"]) r.sessions.key(key);
    expect(asked(r.bridge)).toEqual([]);
    expect(r.sessions.inbox()).toMatchObject({ open: true, rename: null });
    expect(r.sessions.inbox().menu).toBeUndefined();
    for (const key of [".", "a", "down"]) r.sessions.key(key);
    expect(r.page()).toContain("▸ a archive");
    r.sessions.key("enter");
    expect(asked(r.bridge)).toEqual([{ session_id: r.sessions.inbox().selectedId }]);
  });

  test("the row went while it asked: nothing is sent, and it says so", async () => {
    const r = await rig([listedRow("fx-a"), listedRow("fx-b")]);
    for (const key of ["end", ".", "a"]) r.sessions.key(key);
    const target = r.sessions.inbox().selectedId;
    void r.sessions.refresh(true);
    await settle();
    await r.listed([listedRow("fx-a"), listedRow("fx-b")].filter((one) => one.id !== target));
    r.sessions.key("a");
    expect(asked(r.bridge)).toEqual([]);
    expect(r.toasts.at(-1)).toBe("that changed: open the menu again");
    expect(RENAME_GONE).toContain("no longer listed");
  });
});

test("a filter typed while the list read is out is asked though that read failed", async () => {
  const made: Array<{ params: Record<string, unknown>; resolve(value: unknown): void; reject(error: Error): void }> = [];
  const feed = new SessionsFeed({
    request: (_method, params = {}) => new Promise((resolve, reject) => void made.push({ params, resolve, reject })),
    parse: () => [],
    now: () => T,
  });
  const read = feed.refresh(true);
  feed.setQuery({ archived: true });
  made[0]!.reject(new Error("bridge request timed out"));
  await settle();
  expect(made[1]?.params).toMatchObject({ include_archived: true });
  made[1]!.resolve({});
  await read;
  expect(feed.listError()).toBe("");
});
