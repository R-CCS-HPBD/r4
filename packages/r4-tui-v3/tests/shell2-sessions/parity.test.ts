/**
 * The Sessions inbox rows of the parity wave (2026-12-24; audit compute
 * IC-19..IC-27, slash A5): each test fails on the code before it.
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../src/shell2/sessions/render-kit";
import {
  DETAIL_ROWS_MAX,
  LIST_LIMIT,
  LIST_LIMIT_MAX,
  LIST_TIMEOUT_MS,
  MORE_HINT,
  REFUSE_CHILD,
  REFUSE_LOCAL,
  REFUSE_NOT_ON_SCREEN,
  REFUSE_ON_SERVER,
  REFUSE_REMOTE_ONLY,
  SessionsFeed,
  applyInboxKey,
  entryFacts,
  exportDocument,
  exportFrontMatter,
  inboxFooterKeys,
  inboxLines,
  inboxRows,
  listFacts,
  listParams,
  parseSessionList,
  queryOf,
  renameRefusal,
  verbHints,
  verbRefusal,
  verbsFor,
  wrapParts,
} from "../../src/shell2/sessions/index";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import {
  CHILD_ELSEWHERE,
  NEW_WITH_VENUE,
  NONE_LEFT,
  ONLY_SESSION,
  RUN_ON_SERVER,
  SERVER_UNAVAILABLE,
  SessionsController,
  type SessionsOptions,
} from "../../src/shell2/state/sessions";
import { FakeBridge, initResult, settle } from "../shell2/helpers";
import { DAY, T0, entry, live, row } from "./helpers";

type Rec = Record<string, unknown>;

const open = { open: true, selectedId: "", filter: "", rename: null };

describe("IC-20: the server's own filters are asked of the server", () => {
  it("queryOf: an exact word is the server's; a word being typed is not", () => {
    expect(queryOf("")).toEqual({});
    expect(queryOf("fit")).toEqual({});
    expect(queryOf("archived")).toEqual({ archived: true });
    expect(queryOf("state:completed venue:frontend fit")).toEqual({ state: "completed", venue: "frontend" });
    expect(queryOf("state:comp venue:fro")).toEqual({});
    expect(queryOf("state:error state:stopped")).toEqual({});
    expect(queryOf("children")).toEqual({ children: true });
  });

  it("listParams: an unset filter is left out (an older bridge sees the old request)", () => {
    expect(listParams({}, 50)).toEqual({ limit: 50 });
    expect(listParams({ state: "error", venue: "frontend", archived: true }, 100)).toEqual({ limit: 100, state: "error", venue: "frontend", include_archived: true });
    expect(listParams({ children: true }, 50)).toEqual({ limit: 50, session_kind: "subagent" });
  });

  function feedRig(count: (limit: number) => number = () => 0) {
    const calls: Rec[] = [];
    const feed = new SessionsFeed({
      request: async (_method, params) => {
        calls.push(params ?? {});
        const rows = count(Number(params?.limit));
        return { sessions: Array.from({ length: rows }, (_, n) => ({ id: `fx-${n}`, name: `session ${n}`, archived_at: params?.include_archived ? "2026-12-01T00:00:00Z" : "" })) };
      },
      parse: parseSessionList,
      facts: listFacts,
      now: () => T0,
    });
    return { feed, calls };
  }

  it("a changed query is asked at once, even within the quiet time of a good list", async () => {
    const { feed, calls } = feedRig(() => 2);
    await feed.refresh();
    await feed.refresh();
    expect(calls).toEqual([{ limit: LIST_LIMIT }]);
    expect(feed.setQuery({ archived: true })).toBe(true);
    expect(feed.setQuery({ archived: true })).toBe(false);
    await feed.refresh();
    expect(calls.at(-1)).toEqual({ limit: LIST_LIMIT, include_archived: true });
    expect(feed.entries().every((one) => one.archived)).toBe(true);
  });

  it("the archived word lists archived sessions (it could never match)", async () => {
    const { feed } = feedRig(() => 3);
    feed.setQuery(queryOf("archived"));
    await feed.refresh();
    const rows = inboxRows({ entries: feed.entries(), live: [], currentId: "", filter: "archived" });
    expect(rows.map((one) => one.id)).toEqual(["fx-0", "fx-1", "fx-2"]);
  });

  it("a full list offers more, LIST_LIMIT at a time, up to the cap", async () => {
    const { feed, calls } = feedRig((limit) => Math.min(limit, 120));
    await feed.refresh();
    expect(feed.full()).toBe(true);
    expect(await feed.more()).toBe(true);
    expect(calls.at(-1)).toEqual({ limit: LIST_LIMIT * 2 });
    expect(await feed.more()).toBe(true);
    expect(feed.entries()).toHaveLength(120);
    expect(feed.full()).toBe(false);
    expect(await feed.more()).toBe(false);
    expect(calls).toHaveLength(3);
    expect(LIST_LIMIT_MAX).toBeGreaterThan(LIST_LIMIT);
  });

  it("the reducer answers `more` only on the last row of a list that may hold more", () => {
    const rows = [row("a"), row("b")];
    const last = { ...open, selectedId: "b" };
    expect(applyInboxKey(last, "down", rows, { more: true }).effect).toEqual({ kind: "more" });
    expect(applyInboxKey(last, "pagedown", rows, { more: true }).effect).toEqual({ kind: "more" });
    expect(applyInboxKey(last, "down", rows).effect).toBeUndefined();
    expect(applyInboxKey({ ...open, selectedId: "a" }, "down", rows, { more: true }).effect).toBeUndefined();
  });

  it("the page says so under the last row", () => {
    const lines = inboxLines({ rows: [row("a")], state: open, width: 80, height: 8, now: T0, more: true }).map(rowText);
    expect(lines.join("\n")).toContain(MORE_HINT);
    expect(inboxLines({ rows: [row("a")], state: open, width: 80, height: 8, now: T0 }).map(rowText).join("\n")).not.toContain(MORE_HINT);
  });
});

describe("IC-19: the selected session's facts, and the pinned word", () => {
  const full = entry("1a2b3c4d5e6f", { model: "fx-model", venue: "frontend", state: "ongoing", sync: "mirrored", turns: 12, createdAt: T0 - 2 * DAY, pinned: true });

  it("entryFacts: id8, model, venue, state, sync, turns, created, flags; what is unknown is left out", () => {
    expect(entryFacts(full, { now: T0 })).toEqual(["1a2b3c4d", "fx-model", "frontend", "ongoing", "mirrored", "12 turns", "created 2d ago", "pinned"]);
    expect(entryFacts(entry("fx-9", { model: "", venue: "", state: "", turns: 0 }), { now: T0 })).toEqual(["fx-9"]);
  });

  it("wrapParts never cuts a part", () => {
    expect(wrapParts(["aaaa", "bbbb", "cccc"], 11)).toEqual(["aaaa · bbbb", "cccc"]);
    expect(wrapParts(["a-very-long-part"], 5)).toEqual(["a-very-long-part"]);
    expect(wrapParts([], 10)).toEqual([]);
  });

  it("the detail stands above the prompt, whole, at every width; the page keeps its height", () => {
    const detail = entryFacts(full, { now: T0 });
    for (const [width, rows] of [[44, 3], [80, 2], [120, 1], [180, 1]] as const) {
      const lines = inboxLines({ rows: [row("1a2b3c4d5e6f")], state: open, width, height: 10, now: T0, detail }).map(rowText);
      expect(lines).toHaveLength(10);
      const shown = lines.slice(-1 - rows, -1).map((line) => line.trim());
      expect(shown.join(" · ")).toBe(detail.join(" · "));
      for (const line of shown) expect(line.length).toBeLessThanOrEqual(width);
      expect(rows).toBeLessThanOrEqual(DETAIL_ROWS_MAX);
    }
  });

  it("no rows: no detail row", () => {
    const lines = inboxLines({ rows: [], state: open, width: 80, height: 6, now: T0, detail: ["x"] }).map(rowText);
    expect(lines.join("\n")).not.toContain(" x");
  });

  it("a pinned entry says so in its row", () => {
    const rows = inboxRows({ entries: [entry("a", { pinned: true, turns: 5 }), entry("b")], live: [], currentId: "" });
    expect(rows.find((one) => one.id === "a")?.detail).toBe("pinned · 5 turns");
    expect(rows.find((one) => one.id === "b")?.detail).toBe("3 turns");
  });
});

describe("IC-21: what the reply says of the server's journal", () => {
  it("listFacts reads the count and the journal's state; an older reply says nothing", () => {
    expect(listFacts({ sessions: [{}, {}], remote_available: false, remote_reason: "connection refused\n", sync_mode: "Degraded" })).toEqual({
      count: 2,
      remote: { available: false, reason: "connection refused", mode: "degraded" },
    });
    expect(listFacts({ sessions: [] })).toEqual({ count: 0 });
    expect(listFacts(null)).toEqual({ count: 0 });
  });
});

describe("IC-23, IC-25: the verbs a row takes, and why one is refused", () => {
  const local = entry("a");
  const remote = entry("b", { venue: "frontend", state: "ongoing", sync: "mirrored" });
  const journal = entry("c", { venue: "frontend", sync: "remote-only" });

  it("a session only on the server is not pinned, archived, exported or renamed from here", () => {
    for (const verb of ["pin", "archive", "export"] as const) expect(verbRefusal(verb, { entry: journal, current: false })).toBe(REFUSE_REMOTE_ONLY);
    expect(renameRefusal(journal)).toBe(REFUSE_REMOTE_ONLY);
    expect(renameRefusal(local)).toBe("");
    // Its runtime is the server's: those verbs go through.
    expect(verbsFor({ entry: journal, current: false })).toEqual(["stop", "pause", "resume"]);
  });

  it("a local session has no remote runtime to stop, pause or resume", () => {
    for (const verb of ["stop", "pause", "resume"] as const) expect(verbRefusal(verb, { entry: local, current: false })).toBe(REFUSE_LOCAL);
    expect(verbsFor({ entry: local, current: false })).toEqual(["pin", "archive", "export"]);
  });

  it("run on the server: the session on screen, not yet there", () => {
    expect(verbRefusal("serve", { entry: local, current: true })).toBe("");
    expect(verbRefusal("serve", { entry: local, current: false })).toBe(REFUSE_NOT_ON_SCREEN);
    expect(verbRefusal("serve", { entry: remote, current: true })).toBe(REFUSE_ON_SERVER);
    // A new session the server does not list yet can still be moved.
    expect(verbRefusal("serve", { entry: undefined, current: true })).toBe("");
  });

  it("a sub-agent's session takes no verb", () => {
    const child = entry("k", { child: true, parent: "a" });
    expect(verbsFor({ entry: child, current: false })).toEqual([]);
    expect(renameRefusal(child)).toBe(REFUSE_CHILD);
    expect(verbHints({ entry: child, current: false })).toEqual(["no verb for this session", "esc back"]);
  });

  it("the menu's footer names only the verbs of the row", () => {
    expect(verbHints({ entry: local, current: true })).toEqual(["p pin", "a archive", "x export", "s run on server", "n rename", "esc back"]);
    expect(verbHints({ entry: { ...local, pinned: true }, current: false })[0]).toBe("p unpin");
    const hints = verbHints({ entry: remote, current: false });
    expect(hints).toEqual(["p pin", "a archive", "x export", "t stop remote", "z pause", "r resume", "n rename", "esc back"]);
  });
});

describe("IC-26: sub-agent sessions under the filter word `children`", () => {
  const reply = {
    sessions: [
      { id: "fx-k1", name: "planner", session_kind: "subagent", parent_session_id: "fx-1", agent_id: "agent-7", subagent_status: "Completed", updated_at: "2026-11-23T00:00:00Z" },
      { id: "fx-2", name: "a conversation" },
    ],
  };

  it("the list keeps the children when it asked for them, the conversations otherwise", () => {
    expect(parseSessionList(reply).map((one) => one.id)).toEqual(["fx-2"]);
    const kids = parseSessionList(reply, { children: true });
    expect(kids).toHaveLength(1);
    expect(kids[0]).toMatchObject({ id: "fx-k1", child: true, parent: "fx-1", agent: "agent-7", state: "completed" });
  });

  it("the rows say whose sub-agent each is; open sessions are not among them", () => {
    const kids = parseSessionList(reply, { children: true });
    const rows = inboxRows({ entries: kids, live: [live("fx-1")], currentId: "fx-1", filter: "children" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "fx-k1", child: true, group: "recent", detail: "sub-agent of fx-1 · agent-7 · completed" });
    // Without the word a child still in the list (the next read is out) is not shown.
    expect(inboxRows({ entries: kids, live: [], currentId: "" })).toEqual([]);
  });
});

describe("IC-27: an export has the classic front-matter", () => {
  it("the same keys in the same order; the reply's word over the row's", () => {
    const at = new Date(Date.UTC(2026, 11, 24, 9, 0, 0));
    const text = exportDocument("fx-2abcdefg", entry("fx-2abcdefg", { model: "row-model", project: "fx-project" }), { markdown: "# t\n", model: "fx-model", cost_usd: 0.5 }, at);
    expect(text).toBe(["---", "session_id: fx-2abcdefg", "project: fx-project", "model: fx-model", "cost_usd: 0.5000", "exported_at: 2026-12-24T09:00:00.000Z", "---", "# t", ""].join("\n"));
  });

  it("an unknown model or cost is `?`; a value from the wire never ends the block", () => {
    const text = exportFrontMatter({ sessionId: "s", project: "a\n---\nb: c", model: "", costUsd: null, exportedAt: "2026-12-24T09:00:00.000Z" });
    expect(text.split("\n")).toEqual(["---", "session_id: s", 'project: "a --- b: c"', "model: ?", "cost_usd: ?", "exported_at: 2026-12-24T09:00:00.000Z", "---", ""]);
  });
});

// ── the controller over a real runtime ──────────────────────────────────────

interface Rig {
  bridge: FakeBridge;
  runtime: SessionRuntime;
  sessions: SessionsController;
  toasts: string[];
  ran: string[];
  written: Array<[string, string]>;
}

const T = Date.UTC(2026, 11, 24, 12, 0, 0);

async function rig(extra: Partial<SessionsOptions> = {}): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const ran: string[] = [];
  const written: Array<[string, string]> = [];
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
    writeFile: (file, text) => void written.push([file, text]),
    command: (line) => void ran.push(line),
    openProjects: () => void ran.push("projects"),
    openTask: (id) => void ran.push(`task:${id}`),
    ...extra,
  });
  await runtime.start();
  await settle();
  return { bridge, runtime, sessions, toasts, ran, written };
}

function answer(bridge: FakeBridge, method: string, value: unknown): void {
  const found = bridge.requests.findLast((made) => made.method === method);
  expect(found).toBeDefined();
  found?.resolve(value);
}

const made = (bridge: FakeBridge, method: string): Rec[] => bridge.requests.filter((one) => one.method === method).map((one) => one.params);
const type = (sessions: SessionsController, text: string): void => {
  for (const ch of text) sessions.key(ch === " " ? "space" : ch);
};

const LISTED = [
  { id: "fx-1", name: "fixture session" },
  { id: "fx-2abcdefg", name: "older fit", model: "fx-model", venue: "frontend", state: "stopped", sync: "mirrored", turn_count: 4, created_at: "2026-12-22T12:00:00Z" },
  { id: "fx-3", name: "journal only", venue: "frontend", sync: "remote-only" },
];

async function listed(r: Rig, reply: Rec = {}): Promise<void> {
  r.sessions.open();
  answer(r.bridge, "list_sessions", { sessions: LISTED, remote_available: true, remote_reason: "", sync_mode: "mirrored", ...reply });
  await settle();
}

describe("the inbox controller (parity wave)", () => {
  it("IC-20: typing `archived` asks the server for the archived sessions; closing asks for the list again", async () => {
    const r = await rig();
    await listed(r);
    type(r.sessions, "archived");
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT, include_archived: true });
    answer(r.bridge, "list_sessions", { sessions: [{ id: "fx-9", name: "put away", archived_at: "2026-12-01T00:00:00Z" }] });
    await settle();
    expect(r.sessions.rows().map((one) => one.id)).toEqual(["fx-9"]);
    // The idle screen never lists what a filter word asked for.
    expect(r.sessions.recent()).toEqual([]);
    r.sessions.key("escape");
    r.sessions.key("escape");
    expect(r.sessions.isOpen()).toBe(false);
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT });
  });

  it("IC-20: a word still being typed sends nothing", async () => {
    const r = await rig();
    await listed(r);
    const before = made(r.bridge, "list_sessions").length;
    type(r.sessions, "state:sto");
    expect(made(r.bridge, "list_sessions")).toHaveLength(before);
    type(r.sessions, "pped");
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT, state: "stopped" });
  });

  it("IC-20: down on the last row of a full list asks for the next rows", async () => {
    const r = await rig();
    r.sessions.open();
    answer(r.bridge, "list_sessions", { sessions: Array.from({ length: LIST_LIMIT }, (_, n) => ({ id: `fx-n${n}`, name: `n ${n}` })) });
    await settle();
    r.sessions.key("end");
    r.sessions.key("down");
    await settle();
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT * 2 });
  });

  it("IC-19: the selected row's facts are on the page at 80, 120 and 180 columns", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("down");
    for (const width of [80, 120, 180]) {
      const base = { header: [], thread: Array.from({ length: 16 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [{ region: "composer", spans: [] }], footer: [{ region: "footer", spans: [] }] };
      const screen = r.sessions.page(base as never, width, T, "");
      const text = [...screen.thread, ...screen.composer].map((one) => rowText(one as never)).join("\n");
      expect(text).toContain("fx-2abcd · fx-model · frontend · stopped · mirrored · 4 turns · created 2d ago");
    }
  });

  it("IC-21: a journal that is down is said above the rows; a console with no server says nothing", async () => {
    const r = await rig();
    await listed(r, { remote_available: false, remote_reason: "connection refused", sync_mode: "degraded" });
    const base = { header: [], thread: Array.from({ length: 16 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [{ region: "composer", spans: [] }], footer: [{ region: "footer", spans: [] }] };
    const text = (): string => r.sessions.page(base as never, 100, T, "").thread.map((one) => rowText(one as never)).join("\n");
    expect(text()).toContain(`${SERVER_UNAVAILABLE}: connection refused`);
    r.sessions.key("f5");
    answer(r.bridge, "list_sessions", { sessions: LISTED, remote_available: false, remote_reason: "connection refused", sync_mode: "unwired" });
    await settle();
    expect(text()).not.toContain(SERVER_UNAVAILABLE);
  });

  it("IC-22: with the server's journal reachable ^N asks the venue; no initialize is sent here", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("ctrl+n");
    await settle();
    expect(r.ran).toEqual([NEW_WITH_VENUE]);
    expect(made(r.bridge, "initialize")).toEqual([]);
    expect(r.sessions.isOpen()).toBe(false);
  });

  it("IC-22: with no server, or a journal that is down, ^N starts here at once", async () => {
    const r = await rig();
    await listed(r, { remote_available: false, remote_reason: "connection refused" });
    r.sessions.key("ctrl+n");
    await settle();
    expect(r.ran).toEqual([]);
    expect(made(r.bridge, "initialize")).toEqual([{}]);
  });

  it("IC-22: a running turn refuses before the venue is asked", async () => {
    const r = await rig();
    await listed(r);
    r.runtime.submit("a long question");
    await r.sessions.startNew();
    expect(r.ran).toEqual([]);
    expect(r.toasts.at(-1)).toContain("a turn is running");
  });

  it("IC-23: `. r` resumes a remote session; `. s` moves the session on screen to the server", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("down");
    r.sessions.key(".");
    r.sessions.key("r");
    expect(made(r.bridge, "session.venue_resume")).toEqual([{ session_id: "fx-2abcdefg" }]);
    r.sessions.key("up");
    r.sessions.key(".");
    r.sessions.key("s");
    expect(r.ran).toEqual([RUN_ON_SERVER]);
    expect(r.sessions.isOpen()).toBe(false);
  });

  it("the `.` menu is drawn as every other menu: a verb a row, a pointer, enter run and esc close (2026-12-25)", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("down");
    r.sessions.key(".");
    const base = { header: [], thread: Array.from({ length: 16 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [{ region: "composer", spans: [] }], footer: [{ region: "footer", spans: [] }] };
    const drawn = (): string[] => {
      const screen = r.sessions.page(base as never, 80, T, "");
      return [...screen.thread, ...screen.footer].map((one) => rowText(one as never));
    };
    const at = drawn().indexOf(" . older fit");
    expect(drawn().slice(at, at + 8)).toEqual([" . older fit", " ▸ p pin", "   a archive", "   x export", "   t stop remote", "   z pause", "   r resume", "   n rename"]);
    expect(drawn().at(-1)).toContain("enter run · esc close");
    r.sessions.key("down");
    r.sessions.key("down");
    expect(drawn()).toContain(" ▸ x export");
    r.sessions.key("up");
    r.sessions.key("up");
    r.sessions.key("enter");
    expect(made(r.bridge, "session.pin")).toHaveLength(1);
    expect(r.sessions.inbox().menu).toBeUndefined();
  });

  it("the rename is in the menu; `.` closes it; a sub-agent's menu has nothing to run (2026-12-25)", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("down");
    r.sessions.key(".");
    r.sessions.key("n");
    expect(r.sessions.inbox()).toMatchObject({ rename: "older fit" });
    expect(r.sessions.inbox().menu).toBeUndefined();
    r.sessions.key("escape");
    r.sessions.key(".");
    r.sessions.key(".");
    expect(r.sessions.inbox().menu).toBeUndefined();
    expect(r.sessions.isOpen()).toBe(true);
    // With a filter typed `.` is the menu too; it is text when no row is left.
    for (const key of ["o", "l", "d", "."]) r.sessions.key(key);
    expect(r.sessions.inbox()).toMatchObject({ filter: "old", menu: true });
    for (const key of ["escape", "z", "."]) r.sessions.key(key);
    expect(r.sessions.inbox().filter).toBe("oldz.");
  });

  it("IC-25: a verb the row cannot take says why and asks the server nothing", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("end");
    r.sessions.key(".");
    r.sessions.key("p");
    expect(r.toasts.at(-1)).toBe(REFUSE_REMOTE_ONLY);
    expect(made(r.bridge, "session.pin")).toEqual([]);
    r.sessions.key("ctrl+r");
    expect(r.toasts.at(-1)).toBe(REFUSE_REMOTE_ONLY);
    expect(r.sessions.inbox().rename).toBeNull();
    r.sessions.key("home");
    r.sessions.key(".");
    r.sessions.key("t");
    expect(r.toasts.at(-1)).toBe(REFUSE_LOCAL);
    expect(made(r.bridge, "session.venue_stop")).toEqual([]);
  });

  it("IC-24: ^E shows the project list", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("ctrl+e");
    expect(r.ran).toEqual(["projects"]);
    expect(r.toasts).toEqual([]);
    expect(r.sessions.isOpen()).toBe(false);
  });

  it("IC-26: `children` lists sub-agent sessions; Enter reads the log of one of this session and shows its Task", async () => {
    const r = await rig();
    await listed(r);
    type(r.sessions, "children");
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT, session_kind: "subagent" });
    answer(r.bridge, "list_sessions", {
      sessions: [
        { id: "fx-k1", name: "planner", session_kind: "subagent", parent_session_id: "fx-1", agent_id: "agent-7" },
        { id: "fx-k2", name: "critic", session_kind: "subagent", parent_session_id: "fx-2abcdefg", agent_id: "agent-8" },
      ],
    });
    await settle();
    expect(r.sessions.rows().map((one) => one.id)).toEqual(["fx-k1", "fx-k2"]);
    r.sessions.key("enter");
    await settle();
    expect(made(r.bridge, "inspect_subagent")).toEqual([{ session_id: "fx-k1", after_id: 0, limit: 100 }]);
    answer(r.bridge, "inspect_subagent", { session: { id: "fx-k1", agent_id: "agent-7" }, session_id: "fx-k1", events: [], read_only: true });
    await settle();
    expect(r.ran).toEqual(["task:agent-7"]);
    expect(made(r.bridge, "load_session")).toEqual([]);
  });

  it("IC-26: a sub-agent of another session opens that session", async () => {
    const r = await rig();
    r.sessions.open();
    type(r.sessions, "children");
    // The first read (the conversations) was out when the word was typed:
    // its rows are not shown, and the children are asked for when it ends.
    answer(r.bridge, "list_sessions", { sessions: LISTED });
    await settle();
    expect(r.sessions.rows()).toEqual([]);
    expect(made(r.bridge, "list_sessions").at(-1)).toEqual({ limit: LIST_LIMIT, session_kind: "subagent" });
    answer(r.bridge, "list_sessions", { sessions: [{ id: "fx-k2", name: "critic", session_kind: "subagent", parent_session_id: "fx-2abcdefg", agent_id: "agent-8" }] });
    await settle();
    r.sessions.key("enter");
    await settle();
    expect(made(r.bridge, "load_session")).toEqual([{ session_id: "fx-2abcdefg" }]);
    answer(r.bridge, "load_session", initResult({ id: "fx-2abcdefg" }));
    await settle();
    expect(r.toasts.at(-1)).toBe(CHILD_ELSEWHERE);
    expect(made(r.bridge, "inspect_subagent")).toEqual([]);
  });

  it("IC-27: the export is written under its front-matter", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.key("down");
    r.sessions.key(".");
    r.sessions.key("x");
    answer(r.bridge, "export_session", { markdown: "# older fit\n", project: "fx-project" });
    await settle();
    await settle();
    expect(r.written).toHaveLength(1);
    expect(r.written[0]?.[1].split("\n").slice(0, 7)).toEqual(["---", "session_id: fx-2abcdefg", "project: fx-project", "model: fx-model", "cost_usd: ?", `exported_at: ${new Date(T).toISOString()}`, "---"]);
  });
});

describe("A5: the tab verbs are moves between sessions", () => {
  it("next and prev go round the inbox's rows", async () => {
    const r = await rig();
    await listed(r);
    r.sessions.close();
    void r.sessions.tab("next");
    expect(made(r.bridge, "load_session").at(-1)).toEqual({ session_id: "fx-2abcdefg" });
    answer(r.bridge, "load_session", initResult({ id: "fx-2abcdefg" }));
    await settle();
    void r.sessions.tab("prev");
    expect(made(r.bridge, "load_session").at(-1)).toEqual({ session_id: "fx-1" });
  });

  it("<n> is the n-th row; past the end says how many there are", async () => {
    const r = await rig();
    await listed(r);
    void r.sessions.tab("jump", 3);
    expect(made(r.bridge, "load_session").at(-1)).toEqual({ session_id: "fx-3" });
    const other = await rig();
    await listed(other);
    await other.sessions.tab("jump", 9);
    expect(other.toasts.at(-1)).toBe("there are 3 sessions: /tab 1..3");
    await other.sessions.tab("jump", 1);
    expect(other.toasts.at(-1)).toBe("that session is already on screen");
  });

  it("close and reopen go to the session left last; with none, they say so", async () => {
    const r = await rig();
    await listed(r);
    await r.sessions.tab("close");
    expect(r.toasts.at(-1)).toBe(NONE_LEFT);
    void r.sessions.tab("jump", 2);
    answer(r.bridge, "load_session", initResult({ id: "fx-2abcdefg" }));
    await settle();
    void r.sessions.tab("close");
    expect(made(r.bridge, "load_session").at(-1)).toEqual({ session_id: "fx-1" });
    answer(r.bridge, "load_session", initResult({ id: "fx-1" }));
    await settle();
    void r.sessions.tab("reopen");
    expect(made(r.bridge, "load_session").at(-1)).toEqual({ session_id: "fx-2abcdefg" });
  });

  it("one session: next says there is no other", async () => {
    const r = await rig();
    r.sessions.open();
    answer(r.bridge, "list_sessions", { sessions: [] });
    await settle();
    await r.sessions.tab("next");
    expect(r.toasts.at(-1)).toBe(ONLY_SESSION);
    expect(LIST_TIMEOUT_MS).toBeGreaterThan(0);
  });
});
