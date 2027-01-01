/**
 * The app end to end in jsdom (plan section 5 MVP): sign-in gate, deep
 * links, the op stream, the Ask card, the composer, New chat, the Task
 * panel and Sign out, over test doubles of fetch and EventSource.
 */

import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { App, EXAMPLE_REQUESTS } from "../../src/App";
import type { AppEnv } from "../../src/env";
import type { ApiFetch } from "../../src/types";
import type { EventSourceLike } from "../../src/ui";
import { Ops, T0, all, cleanup, click, mount, one, press, typeInto } from "../helpers";

vi.mock("../../src/models/ModelServicesPage", () => ({
  ModelServicesPage: ({ session }: { session: { project: string } }) => (
    <section aria-label="Model Services" data-project={session.project}>
      Model Services · {session.project}
      <input aria-label="Model scratch" defaultValue="" />
    </section>
  ),
}));

vi.mock("../../src/workflows/WorkflowWorkbenchPage", () => ({
  WorkflowWorkbenchPage: ({ session, executionId }: { session: { project: string }; executionId?: string }) => (
    <section aria-label="Workflow Workbench" data-project={session.project} data-execution={executionId ?? ""}>
      Workflow Workbench · {session.project}
    </section>
  ),
}));

afterEach(cleanup);

const HOSTED_SESSION = {
  user_id: "u-17",
  email: "ada@example.org",
  is_admin: false,
  project_id: "p-alpha",
  project_memberships: ["p-alpha"],
  membership_mode: "token",
  expires_at: null,
};

function hostedMembership(mode: "live" | "enforce", user = "u-17") {
  return { ...HOSTED_SESSION, user_id: user, membership_mode: mode, project_memberships: ["p-alpha", "p-beta"] };
}

function chooseProject(container: HTMLElement, project: string): void {
  const select = one(container, "select.r4-app-project") as HTMLSelectElement;
  act(() => {
    select.value = project;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

class FakeSource implements EventSourceLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown; lastEventId?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closed = false;
  closeCalls = 0;
  constructor(readonly url: string) {}
  close(): void {
    this.closeCalls += 1;
    this.closed = true;
    this.readyState = 2;
  }
  private readonly listeners: Record<string, ((event: { data: unknown }) => void)[]> = {};
  addEventListener(name: string, listener: (event: { data: unknown }) => void): void {
    (this.listeners[name] ??= []).push(listener);
  }
  /** The server's `event: end`: the session is gone, the stream is over. */
  end(): void {
    act(() => {
      for (const listener of this.listeners.end ?? []) listener({ data: "" });
    });
  }
  /** Deliver ops as the server would: one message per op. */
  emit(ops: readonly Record<string, unknown>[]): void {
    act(() => {
      this.readyState = 1;
      this.onopen?.({});
      for (const op of ops) this.onmessage?.({ data: JSON.stringify(op), lastEventId: `1:${String(op.seq)}` });
    });
  }
}

interface Harness {
  env: AppEnv;
  sources: FakeSource[];
  posts: { url: string; body: unknown; headers: Record<string, string>; signal?: AbortSignal }[];
  gets: string[];
  requests: { url: string; method: string; headers: Record<string, string>; signal?: AbortSignal }[];
  pushed: string[];
  assigned: string[];
  /** Pages opened in a new tab; `popups` false: the browser opens none. */
  opened: string[];
  popups: boolean;
  titles: string[];
  history(path: string): void;
}

function reply(status: number, body: unknown) {
  return Promise.resolve({ ok: status >= 200 && status <= 299, status, text: () => Promise.resolve(JSON.stringify(body)) });
}

/** GET /auth/session, GET the session list, POST /auth/logout. */
function apiFetch(h: Harness, signedIn: boolean, hosted: unknown): ApiFetch {
  return (url, init) => {
    h.requests.push({ url, method: init.method, headers: init.headers, signal: init.signal });
    if (init.method === "POST") {
      h.posts.push({ url, body: JSON.parse(init.body ?? "null"), headers: init.headers });
      return reply(204, {});
    }
    h.gets.push(url);
    if (url !== "/auth/session") {
      return reply(200, { snapshots: [{ session_id: "s-old", name: "Older work", state: "stopped", updated_at: 1 }], count: 1 });
    }
    return signedIn ? reply(200, hosted) : reply(401, { detail: "No session" });
  };
}

/** The Transport's POSTs; creating a session answers `s-new`. */
function commandFetch(h: Harness): AppEnv["commandFetch"] {
  return (url, init) => {
    h.requests.push({ url, method: init.method, headers: init.headers, signal: init.signal });
    h.posts.push({ url, body: JSON.parse(init.body), headers: init.headers, signal: init.signal });
    if (url.endsWith("/archive")) return reply(200, { session_id: url.split("/").at(-2), archived: true });
    return url === "/gw/companion/sessions" ? reply(201, { session_id: "s-new", name: "" }) : reply(200, { ok: true });
  };
}

function harness(path: string, signedIn = true, hosted: unknown = HOSTED_SESSION): Harness {
  const h: Harness = {
    env: undefined as unknown as AppEnv,
    sources: [],
    posts: [],
    gets: [],
    requests: [],
    pushed: [],
    assigned: [],
    opened: [],
    popups: true,
    titles: [],
    history: () => undefined,
  };
  let current = path;
  let popState: (() => void) | undefined;
  h.env = {
    fetch: apiFetch(h, signedIn, hosted),
    commandFetch: commandFetch(h),
    eventSource: (url) => {
      const source = new FakeSource(url);
      h.sources.push(source);
      return source;
    },
    base: "/app/next/",
    pathname: () => current,
    push: (next) => {
      current = next;
      h.pushed.push(next);
    },
    onPopState: (listener) => {
      popState = listener;
      return () => {
        popState = undefined;
      };
    },
    now: () => T0 + 60_000,
    setTitle: (title) => void h.titles.push(title),
    assign: (url) => void h.assigned.push(url),
    open: (url) => {
      if (h.popups) h.opened.push(url);
      return h.popups;
    },
  };
  h.history = (next) => {
    current = next;
    act(() => popState?.());
  };
  return h;
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

async function start(path: string, signedIn = true, hosted: unknown = HOSTED_SESSION) {
  const h = harness(path, signedIn, hosted);
  const mounted = mount(<App env={h.env} />);
  await settle();
  return { ...mounted, h };
}

function sessionOps(): Ops {
  return new Ops("s1", { title: "Notes" })
    .turn(10, "t1", "what is new?")
    .op(11, "block.add", { block: { id: "b1", turnId: "t1", kind: "text", state: "ok", startedAt: T0 + 11, summary: "Three things." } })
    .endTurn(20, "t1");
}

function liveSource(h: Harness, sid: string): FakeSource {
  const source = h.sources.filter((s) => !s.closed && s.url.startsWith(`/gw/companion/sessions/${sid}/events`)).at(-1);
  if (source === undefined) throw new Error(`no open stream for ${sid}`);
  return source;
}

function archiveResponse(h: Harness, response: () => ReturnType<ApiFetch>): void {
  const original = h.env.commandFetch;
  h.env.commandFetch = (url, init) => url.endsWith("/archive") ? response() : original(url, init);
}

/** Archive of a row: the button, then the question's own Archive. */
function confirmArchive(container: HTMLElement, sid: string): void {
  click(one(container, `button[data-archive-sid="${sid}"]`));
  click(one(container, `[data-ask-archive="${sid}"] .r4-session-ask-confirm`));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

type TestResponse = Awaited<ReturnType<ApiFetch>>;

describe("the web app", () => {
  test("signed out: a Sign in button that leaves for the sign-in page", async () => {
    const { container, h } = await start("/app/next/", false);
    const button = one(container, ".r4-app-signin");
    click(button);
    expect(h.assigned).toEqual(["/auth/web-login"]);
    expect(all(container, ".r4-app-bar")).toHaveLength(0);
  });

  test("home: the account bar and the listed sessions", async () => {
    const { container, h } = await start("/app/next/");
    expect(one(container, ".r4-app-user").textContent).toBe("ada@example.org");
    expect(one(container, ".r4-app-project").textContent).toBe("p-alpha");
    expect(one(container, 'button[data-sid="s-old"]').textContent).toContain("Older work");
    expect(h.gets).toContain("/gw/companion/sessions?limit=50");
    expect(h.sources).toHaveLength(0);
    expect(h.titles.at(-1)).toBe("R4");
  });

  test("an acknowledged archive hides listed and followed rows and navigates Home", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const before = h.gets.filter((url) => url.includes("/sessions?")).length;
    confirmArchive(container, "s1");
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/archive", body: {} });
    expect(h.posts.at(-1)?.headers["X-Project-ID"]).toBe("p-alpha");
    expect(all(container, 'button[data-sid="s1"]')).toHaveLength(0);
    expect(all(container, 'button[data-sid="s-old"]')).toHaveLength(1);
    expect(h.gets.filter((url) => url.includes("/sessions?")).length).toBeGreaterThan(before);
    expect(h.pushed.at(-1)).toBe("/app/next/");
    expect(one(container, ".r4-app-home")).toBeDefined();
  });

  test("an acknowledged archive hides a listed row without changing Home", async () => {
    const { container, h } = await start("/app/next/");
    archiveResponse(h, () => reply(200, { session_id: "s-old", archived: true }));
    confirmArchive(container, "s-old");
    await settle();
    expect(all(container, 'button[data-sid="s-old"]')).toHaveLength(0);
    expect(h.pushed).toEqual([]);
    expect(one(container, ".r4-app-home")).toBeDefined();
  });

  test("a refused or malformed archive keeps the row and route and reports an error", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    archiveResponse(h, () => reply(403, { detail: "Archive refused" }));
    confirmArchive(container, "s1");
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).toBe(
      "“Notes” was not archived and is still in the list. The server refused it. (Archive refused)",
    );
    expect(one(container, 'button[data-sid="s1"]')).toBeDefined();
    expect(one(container, ".r4-app-conversation")).toBeDefined();
    archiveResponse(h, () => reply(200, { session_id: "s1", archived: false }));
    confirmArchive(container, "s1");
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).toContain("the server did not confirm it");
    expect(one(container, 'button[data-sid="s1"]')).toBeDefined();
    expect(one(container, ".r4-app-conversation")).toBeDefined();
    expect(h.pushed).toEqual([]);
  });

  test("a late archive acknowledgement cannot mutate a replacement project Console", async () => {
    const { container, h } = await start("/app/next/s/s1", true, hostedMembership("live"));
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const pending = deferred<TestResponse>();
    archiveResponse(h, () => pending.promise);
    confirmArchive(container, "s1");
    await flush();
    chooseProject(container, "p-beta");
    await settle();
    pending.resolve(await reply(200, { session_id: "s1", archived: true }));
    await settle();
    expect((one(container, ".r4-app-project") as HTMLSelectElement).value).toBe("p-beta");
    expect(one(container, 'button[data-sid="s-old"]')).toBeDefined();
    expect(h.pushed).toEqual([]);
  });

  test("a late archive acknowledgement after unmount has no effect", async () => {
    const { container, h, unmount } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const pending = deferred<TestResponse>();
    archiveResponse(h, () => pending.promise);
    confirmArchive(container, "s1");
    await flush();
    unmount();
    pending.resolve(await reply(200, { session_id: "s1", archived: true }));
    await flush();
    expect(h.pushed).toEqual([]);
  });

  test("a deep link opens the session's stream and draws its Thread", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const text = one(container, ".r4-app-thread").textContent ?? "";
    expect(text).toContain("what is new?");
    expect(text).toContain("Three things.");
    expect(h.titles.at(-1)).toBe("Notes · R4");
  });

  test("an Ask shows its card; a click answers on the approval route", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "run it").ask(40, "approval:a1", "Run the tests?").list);
    await settle();
    expect(one(container, ".r4-ask-title").textContent).toBe("Run the tests?");
    expect(h.titles.at(-1)).toBe("(1) Notes · R4");
    click(one(container, 'button[data-option="once"]'));
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/approvals/a1/decision", body: { decision: "once" } });
    expect(h.posts.at(-1)?.headers["X-Project-ID"]).toBe("p-alpha");
  });

  test("the composer sends a message to the session's queue", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const input = one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
    typeInto(input, "and then?");
    press(input, "Enter");
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/queue", body: { action: "append", content: "and then?" } });
  });

  test("Stop is shown while a turn runs and stops the venue turn", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "long job").list);
    await settle();
    click(one(container, ".r4-app-stop"));
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/venue/stop", body: {} });
  });

  test("a message queued behind a running turn is sent when that turn ends", async () => {
    const { container, h } = await start("/app/next/s/s1");
    const ops = sessionOps().turn(30, "t2", "long job");
    liveSource(h, "s1").emit(ops.list);
    await settle();
    const input = one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
    typeInto(input, "next please");
    press(input, "Enter");
    await settle();
    expect(h.posts.filter((p) => p.url.includes("/queue"))).toEqual([]);
    liveSource(h, "s1").emit(ops.endTurn(40, "t2").list.slice(-1));
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/queue", body: { action: "append", content: "next please" } });
  });

  test("a message queued behind a running turn brings the Thread to its end, and again when it is sent (web-next-rubric-23)", async () => {
    const { container, h } = await start("/app/next/s/s1");
    const ops = sessionOps().turn(30, "t2", "long job");
    liveSource(h, "s1").emit(ops.list);
    await settle();
    const section = one(container, "main section.r4-app-thread");
    Object.defineProperty(section, "scrollHeight", { value: 1400, configurable: true });
    Object.defineProperty(section, "clientHeight", { value: 700, configurable: true });
    const scrollUp = () =>
      act(() => {
        section.scrollTop = 100;
        section.dispatchEvent(new Event("scroll"));
      });
    scrollUp();
    const input = one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
    typeInto(input, "next please");
    press(input, "Enter");
    await settle();
    expect(all(container, ".r4-queued li")).toHaveLength(1);
    expect(section.scrollTop).toBe(1400);

    scrollUp();
    liveSource(h, "s1").emit(ops.endTurn(40, "t2").list.slice(-1));
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ body: { action: "append", content: "next please" } });
    expect(section.scrollTop).toBe(1400);
  });

  test("a message queued in one session is never sent to the next session opened", async () => {
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "long job").list);
    await settle();
    const input = one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
    typeInto(input, "for s1 only");
    press(input, "Enter");
    await settle();
    expect(one(container, ".r4-queued").textContent).toContain("for s1 only");
    click(one(container, 'button[data-sid="s-old"]'));
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-old"]);
    expect(h.posts.filter((p) => p.url.includes("/queue"))).toEqual([]);
    expect(all(container, ".r4-queued")).toHaveLength(0);
  });

  test("a block opened in one session stays closed in the next, even under the same block id", async () => {
    const tool = (sid: string) =>
      new Ops(sid, { title: sid })
        .turn(10, "t1", "look")
        .op(11, "block.add", {
          block: { id: "t1:tool:c1", turnId: "t1", kind: "tool", state: "ok", startedAt: T0 + 11, summary: "read", body: `body of ${sid}` },
        })
        .endTurn(20, "t1").list;
    const { container, h } = await start("/app/next/s/s1");
    liveSource(h, "s1").emit(tool("s1"));
    await settle();
    click(one(container, '.r4-app-thread [data-id="t1:tool:c1"]'));
    await settle();
    expect(one(container, ".r4-app-thread").textContent).toContain("body of s1");
    click(one(container, 'button[data-sid="s-old"]'));
    await settle();
    liveSource(h, "s-old").emit(tool("s-old"));
    await settle();
    expect(one(container, ".r4-app-thread").textContent).toContain("read");
    expect(one(container, ".r4-app-thread").textContent).not.toContain("body of s-old");
  });

  test("New chat creates a session, opens it and starts its venue", async () => {
    const { container, h } = await start("/app/next/");
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    expect(h.posts.map((p) => p.url)).toEqual(["/gw/companion/sessions", "/gw/companion/sessions/s-new/venue/start"]);
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
    expect(liveSource(h, "s-new").url).toBe("/gw/companion/sessions/s-new/events");
  });

  test("a sidebar click moves to that session's deep link", async () => {
    const { container, h } = await start("/app/next/");
    click(one(container, 'button[data-sid="s-old"]'));
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-old"]);
    expect(liveSource(h, "s-old")).toBeDefined();
  });

  test("a Task deep link opens the Activity panel with the Task's Thread and breadcrumb", async () => {
    const { container, h } = await start("/app/next/s/s1/t/k1");
    liveSource(h, "s1").emit(
      sessionOps().task(30, { id: "k1", kind: "agent", title: "explorer", state: "running", steerable: false, startedAt: T0 + 30 }).list,
    );
    await settle();
    const panel = one(container, "aside.r4-app-panel");
    expect(one(panel, ".r4-tasks").textContent).toContain("explorer");
    const crumbs = all(panel, ".r4-app-crumb").map((el) => el.textContent);
    expect(crumbs).toEqual(["Notes", "explorer"]);
    click(one(panel, "button.r4-app-crumb"));
    expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
  });

  describe("the Activity panel can always be closed (web-next-rubric-06)", () => {
    const explorer = { id: "k1", kind: "agent", title: "explorer", state: "running", steerable: false, startedAt: T0 + 30 };

    async function conversation(narrow: boolean, path = "/app/next/s/s1", more: (ops: Ops) => Ops = (ops) => ops) {
      const h = harness(path);
      h.env.narrow = () => narrow;
      const mounted = mount(<App env={h.env} />);
      await settle();
      liveSource(h, "s1").emit(more(sessionOps().task(30, explorer)).list);
      await settle();
      const app = one(mounted.container, ".r4-app");
      const isOpen = () => app.getAttribute("data-panel") === "open";
      const openActivity = () => click(one(mounted.container, "button.r4-app-activity"));
      return { ...mounted, h, isOpen, openActivity };
    }

    test("the Close button brings the conversation back and returns the focus", async () => {
      const { container, isOpen, openActivity } = await conversation(false);
      expect(isOpen()).toBe(false);
      openActivity();
      expect(isOpen()).toBe(true);
      const panel = one(container, "aside.r4-app-panel");
      expect(one(panel, ".r4-app-panel-title").textContent).toBe("Activity");
      const close = one(panel, "button.r4-app-panel-close");
      expect(close.textContent).toBe("Close activity");
      expect(document.activeElement).toBe(close);
      click(close);
      expect(isOpen()).toBe(false);
      expect(all(container, "aside.r4-app-panel")).toHaveLength(0);
      expect(one(container, "textarea.r4-composer-input")).toBeDefined();
      expect(document.activeElement).toBe(one(container, "button.r4-app-activity"));
    });

    test("Escape anywhere in the panel closes it; in the tree it first clears a filter", async () => {
      const { container, isOpen, openActivity } = await conversation(false);
      openActivity();
      press(one(container, "button.r4-app-panel-close"), "Escape");
      expect(isOpen()).toBe(false);

      openActivity();
      const tree = one(container, ".r4-tasks");
      for (const key of ["e", "x"]) press(tree, key);
      expect(one(container, ".r4-tasks-filter-text").textContent).toBe("ex");
      press(tree, "Escape");
      expect(isOpen()).toBe(true);
      expect(one(container, ".r4-tasks-filter-text").textContent).toBe("type to filter");
      press(one(container, ".r4-tasks"), "Escape");
      expect(isOpen()).toBe(false);

      openActivity();
      press(one(container, ".r4-tasks"), "ArrowLeft");
      expect(isOpen()).toBe(false);
    });

    test("Close on a Task's Thread goes back to the session", async () => {
      const { container, h, isOpen } = await conversation(false, "/app/next/s/s1/t/k1");
      expect(isOpen()).toBe(true);
      click(one(container, "button.r4-app-panel-close"));
      expect(isOpen()).toBe(false);
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
    });

    test("wide: the session breadcrumb leaves the Task and keeps the tree beside the conversation", async () => {
      const { container, h, isOpen } = await conversation(false, "/app/next/s/s1/t/k1");
      click(one(container, "aside button.r4-app-crumb"));
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
      expect(isOpen()).toBe(true);
      expect(all(container, "aside .r4-app-thread")).toHaveLength(0);
    });

    test("narrow: the panel says Back to conversation, and going to the session closes it", async () => {
      const { container, h, isOpen, openActivity } = await conversation(true);
      openActivity();
      expect(one(container, "button.r4-app-panel-close").textContent).toBe("Back to conversation");

      // A Task, then the first breadcrumb: what the review could not get out of.
      click(one(container, '.r4-task-row[data-key="task:s1:k1"]'));
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1/t/k1");
      expect(isOpen()).toBe(true);
      click(one(container, "aside button.r4-app-crumb"));
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
      expect(isOpen()).toBe(false);
      expect(one(container, "textarea.r4-composer-input")).toBeDefined();

      // The same session picked again in the drawer (no route change).
      openActivity();
      expect(isOpen()).toBe(true);
      click(one(container, ".r4-app-menu"));
      click(one(container, '.r4-app-sidebar button[data-sid="s1"]'));
      expect(isOpen()).toBe(false);

      // Back and forward.
      h.history("/app/next/s/s1/t/k1");
      expect(isOpen()).toBe(true);
      h.history("/app/next/s/s1");
      expect(isOpen()).toBe(false);
    });

    test("narrow: Escape closes the panel also when the page itself has the focus", async () => {
      // A deep link to a Task: nothing in the panel has the focus.
      const { container, h, isOpen } = await conversation(true, "/app/next/s/s1/t/k1");
      expect(isOpen()).toBe(true);
      expect(document.activeElement).toBe(document.body);
      expect(press(document.body, "Escape")).toBe(true);
      expect(isOpen()).toBe(false);
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
      expect(one(container, "textarea.r4-composer-input")).toBeDefined();
      // With the panel closed the key is nobody's.
      expect(press(document.body, "Escape")).toBe(false);
      expect(h.pushed).toHaveLength(1);
    });

    test("narrow: under an open drawer the panel stays; Escape on the page closes the drawer first", async () => {
      const { container, h, isOpen } = await conversation(true, "/app/next/s/s1/t/k1");
      const app = one(container, ".r4-app");
      click(one(container, ".r4-app-menu"));
      expect(app.getAttribute("data-drawer")).toBe("open");
      // A click on a group heading of the drawer: the page has the focus.
      expect(document.activeElement).toBe(document.body);
      expect(press(document.body, "Escape")).toBe(true);
      expect(app.getAttribute("data-drawer")).toBe("closed");
      expect(isOpen()).toBe(true);
      expect(h.pushed).toHaveLength(0);
      // The panel is on top now: the next Escape is its own.
      expect(press(document.body, "Escape")).toBe(true);
      expect(isOpen()).toBe(false);
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1");
    });

    test("wide: Escape on the page closes an open drawer and nothing else", async () => {
      const { container, isOpen } = await conversation(false, "/app/next/s/s1/t/k1");
      const app = one(container, ".r4-app");
      click(one(container, ".r4-app-menu"));
      expect(press(document.body, "Escape")).toBe(true);
      expect(app.getAttribute("data-drawer")).toBe("closed");
      expect(press(document.body, "Escape")).toBe(false);
      expect(isOpen()).toBe(true);
    });

    test("narrow: Escape on a control outside the panel is that control's", async () => {
      const { container, isOpen, openActivity } = await conversation(true);
      openActivity();
      press(one(container, ".r4-app-menu"), "Escape");
      expect(isOpen()).toBe(true);
    });

    test("wide: Escape on the page leaves the panel beside the conversation", async () => {
      const { isOpen } = await conversation(false, "/app/next/s/s1/t/k1");
      press(document.body, "Escape");
      expect(isOpen()).toBe(true);
    });

    test("the panel follows a resize: the Close button's words and the Escape rule", async () => {
      const h = harness("/app/next/s/s1/t/k1");
      let narrow = false;
      let changed: (() => void) | undefined;
      h.env.narrow = () => narrow;
      h.env.onNarrowChange = (listener) => {
        changed = listener;
        return () => {
          changed = undefined;
        };
      };
      const mounted = mount(<App env={h.env} />);
      await settle();
      liveSource(h, "s1").emit(sessionOps().task(30, explorer).list);
      await settle();
      const close = () => one(mounted.container, "button.r4-app-panel-close").textContent;
      expect(close()).toBe("Close activity");
      narrow = true;
      act(() => changed?.());
      expect(close()).toBe("Back to conversation");
      press(document.body, "Escape");
      expect(one(mounted.container, ".r4-app").getAttribute("data-panel")).toBe("closed");
      mounted.unmount();
      expect(changed).toBeUndefined();
    });

    test("Escape on an Ask card in the panel is the card's key, not the panel's", async () => {
      const withAsk = (ops: Ops) => ops.ask(40, "a1", "Run it?", { taskId: "k1" });
      const { container, isOpen } = await conversation(false, "/app/next/s/s1/t/k1", withAsk);
      const card = one(container, "aside section.r4-ask");
      expect(press(card, "Escape")).toBe(true);
      expect(isOpen()).toBe(true);
      expect(all(container, "aside .r4-ask-confirm")).toHaveLength(1);
    });
  });

  describe("Thread rows that do something, and only those, are buttons (web-next-persona-25)", () => {
    const add = (id: string, kind: string, extra: Record<string, unknown>) => ({
      block: { id, turnId: "t1", kind, state: "ok", startedAt: T0 + 12, summary: id, ...extra },
    });

    function runOps(): Ops {
      return new Ops("s1", { title: "Notes" })
        .turn(10, "t1", "run it")
        .task(11, { id: "wf1", kind: "workflow", title: "two_step", state: "running", steerable: false, startedAt: T0 + 11, external: { runId: "exec-7" } })
        .op(12, "block.add", add("b-run", "task", { ref: { taskId: "wf1" } }))
        .op(13, "block.add", add("b-write", "tool", { tool: { name: "file_write", primaryArg: "out/report.md", args: "path: out/report.md" }, body: "# Report body" }))
        .op(14, "artifact.add", { artifact: { id: "f1", kind: "file", title: "out/report.md", ref: "out/report.md" } })
        .op(15, "block.add", add("b-file", "artifact", { ref: { artifactId: "f1" } }))
        .op(16, "artifact.add", { artifact: { id: "f2", kind: "figure", title: "out/fig.png", ref: "out/fig.png" } })
        .op(17, "block.add", add("b-orphan", "artifact", { ref: { artifactId: "f2" } }))
        .endTurn(20, "t1");
    }

    test("a workflow row opens its Task thread, which leads to the run and its outputs", async () => {
      const { container, h } = await start("/app/next/s/s1");
      liveSource(h, "s1").emit(runOps().list);
      await settle();
      const row = one(container, 'main [data-id="b-run"]');
      expect(row.getAttribute("role")).toBe("button");
      press(row, "Enter");
      expect(h.pushed.at(-1)).toBe("/app/next/s/s1/t/wf1");
      const panel = one(container, "aside.r4-app-panel");
      expect(one(panel, ".r4-app-run-id").textContent).toBe("Run exec-7");
      expect(one(panel, ".r4-app-empty").textContent).toBe("Nothing recorded for this step yet.");
      click(one(panel, "button.r4-app-run-open"));
      await settle();
      expect(h.pushed.at(-1)).toBe("/app/next/workflows/exec-7");
      expect(one(container, '[aria-label="Workflow Workbench"]').getAttribute("data-execution")).toBe("exec-7");
    });

    test("a file row opens the tool call that wrote it; a file nothing wrote is plain text", async () => {
      const { container, h } = await start("/app/next/s/s1");
      liveSource(h, "s1").emit(runOps().list);
      await settle();
      const orphan = one(container, 'main [data-id="b-orphan"]');
      expect(orphan.hasAttribute("role")).toBe(false);
      expect(orphan.hasAttribute("tabindex")).toBe(false);
      expect(orphan.className).not.toContain("r4-expandable");

      const file = one(container, 'main [data-id="b-file"]');
      expect(file.getAttribute("role")).toBe("button");
      expect(one(container, "main .r4-app-thread").textContent).not.toContain("# Report body");
      click(file);
      expect(one(container, "main .r4-app-thread").textContent).toContain("# Report body");
      click(one(container, 'main [data-id="b-file"]'));
      expect(one(container, "main .r4-app-thread").textContent).not.toContain("# Report body");
    });

    test("a file row opened by key keeps the focus, so the next press folds it back", async () => {
      const { container, h } = await start("/app/next/s/s1");
      liveSource(h, "s1").emit(runOps().list);
      await settle();
      const thread = one(container, "main .r4-app-thread");
      const focusedId = () => (document.activeElement as HTMLElement | null)?.dataset.id;
      (one(container, 'main [data-id="b-file"]') as HTMLElement).focus();
      press(document.activeElement as HTMLElement, "Enter");
      expect(thread.textContent).toContain("# Report body");
      expect(focusedId()).toBe("b-file");
      expect(document.activeElement?.getAttribute("role")).toBe("button");
      press(document.activeElement as HTMLElement, "Enter");
      expect(thread.textContent).not.toContain("# Report body");
      expect(focusedId()).toBe("b-file");
    });
  });

  test("Model Services and Workflows are real routes in the Workspace sidebar", async () => {
    const { container, h } = await start("/app/next/models");
    expect(one(container, '[aria-label="Model Services"]').dataset.project).toBe("p-alpha");
    expect(one(container, 'button[data-service="models"]').getAttribute("aria-current")).toBe("page");
    click(one(container, 'button[data-service="workflows"]'));
    await settle();
    expect(h.pushed).toEqual(["/app/next/workflows"]);
    expect(one(container, '[aria-label="Workflow Workbench"]').getAttribute("data-execution")).toBe("");
  });

  test("workflow execution deep link, back navigation and mobile drawer", async () => {
    const { container, h } = await start("/app/next/workflows/wf%2Fone%20two");
    expect(one(container, '[aria-label="Workflow Workbench"]').getAttribute("data-execution")).toBe("wf/one two");
    expect(one(container, 'button[data-service="workflows"]').getAttribute("aria-current")).toBe("page");
    click(one(container, ".r4-app-menu"));
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("open");
    click(one(container, 'button[data-service="models"]'));
    await settle();
    expect(h.pushed.at(-1)).toBe("/app/next/models");
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("closed");
    expect(one(container, '[aria-label="Model Services"]')).toBeDefined();
    h.history("/app/next/workflows/wf%2Fone%20two");
    await settle();
    expect(one(container, '[aria-label="Workflow Workbench"]').getAttribute("data-execution")).toBe("wf/one two");
    expect(h.pushed).toEqual(["/app/next/models"]);
  });

  test("project selection rekeys the page and every later request; illegal membership is ignored", async () => {
    const { container, h } = await start("/app/next/models", true, hostedMembership("live"));
    expect(one(container, ".r4-app-membership").textContent).toBe("Projects: your memberships and your sign-in");
    typeInto(one(container, ".r4-app-filter") as HTMLInputElement, "old filter");
    typeInto(one(container, '[aria-label="Model scratch"]') as HTMLInputElement, "old draft");
    const before = h.requests.length;
    chooseProject(container, "outside-membership");
    await settle();
    expect(h.requests).toHaveLength(before);
    expect(one(container, '[aria-label="Model Services"]').dataset.project).toBe("p-alpha");
    chooseProject(container, "p-beta");
    await settle();
    expect(one(container, '[aria-label="Model Services"]').dataset.project).toBe("p-beta");
    expect((one(container, ".r4-app-filter") as HTMLInputElement).value).toBe("");
    expect((one(container, '[aria-label="Model scratch"]') as HTMLInputElement).value).toBe("");
    expect(one(container, ".r4-app-user").textContent).toBe("ada@example.org");
    expect(h.requests.filter((request) => request.url === "/auth/session")).toHaveLength(1);
    for (const request of h.requests.slice(before)) expect(request.headers["X-Project-ID"]).toBe("p-beta");
  });

  test("project switch closes the old stream once and never reuses its project on new commands", async () => {
    const { container, h } = await start("/app/next/s/s1", true, hostedMembership("enforce"));
    const older = liveSource(h, "s1");
    const before = h.requests.length;
    chooseProject(container, "p-beta");
    await settle();
    expect(older.closeCalls).toBe(1);
    const newer = liveSource(h, "s1");
    expect(newer).not.toBe(older);
    for (const request of h.requests.slice(before)) expect(request.headers["X-Project-ID"]).toBe("p-beta");
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    expect(h.posts.at(-2)?.url).toBe("/gw/companion/sessions");
    expect(h.posts.slice(-2).every((post) => post.headers["X-Project-ID"] === "p-beta")).toBe(true);
    cleanup();
    expect(older.closeCalls).toBe(1);
    expect(newer.closeCalls).toBe(1);
  });

  test("an older session-list completion cannot commit after project switch", async () => {
    const h = harness("/app/next/models", true, hostedMembership("live"));
    const original = h.env.fetch;
    let deferFirst = true;
    let resolveOld: ((value: unknown) => void) | undefined;
    const oldList = new Promise((resolve) => {
      resolveOld = resolve;
    });
    h.env.fetch = (url, init) => {
      if (url.includes("/sessions?") && deferFirst) {
        deferFirst = false;
        h.requests.push({ url, method: init.method, headers: init.headers, signal: init.signal });
        return oldList as ReturnType<ApiFetch>;
      }
      return original(url, init);
    };
    const { container } = mount(<App env={h.env} />);
    await settle();
    chooseProject(container, "p-beta");
    await settle();
    expect(one(container, 'button[data-sid="s-old"]')).toBeDefined();
    resolveOld?.({ ok: true, status: 200, text: () => Promise.resolve('{"snapshots":[{"session_id":"alpha-only","name":"Old project"}]}') });
    await settle();
    expect(all(container, 'button[data-sid="alpha-only"]')).toHaveLength(0);
    const switchedAt = h.requests.findIndex((request) => request.headers["X-Project-ID"] === "p-beta");
    expect(switchedAt).toBeGreaterThanOrEqual(0);
    for (const request of h.requests.slice(switchedAt)) expect(request.headers["X-Project-ID"]).toBe("p-beta");
  });

  test("an older create completion cannot navigate or start a venue after switch", async () => {
    const h = harness("/app/next/", true, hostedMembership("enforce"));
    const original = h.env.commandFetch;
    let resolveCreate: ((value: unknown) => void) | undefined;
    const pendingCreate = new Promise((resolve) => {
      resolveCreate = resolve;
    });
    h.env.commandFetch = (url, init) => {
      if (url === "/gw/companion/sessions") return pendingCreate as ReturnType<AppEnv["commandFetch"]>;
      return original(url, init);
    };
    const { container } = mount(<App env={h.env} />);
    await settle();
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    chooseProject(container, "p-beta");
    await settle();
    resolveCreate?.({ ok: true, status: 201, text: () => Promise.resolve('{"session_id":"old-project-session"}') });
    await settle();
    expect(h.pushed).toEqual([]);
    expect(h.posts.some((post) => post.url.endsWith("/venue/start"))).toBe(false);
    expect(one(container, ".r4-app-home")).toBeDefined();
  });

  test("logout while pending immediately closes resources, clears timers but does not claim signed out", async () => {
    vi.useFakeTimers();
    try {
      const h = harness("/app/next/s/s1");
      const original = h.env.fetch;
      let resolveLogout: ((value: unknown) => void) | undefined;
      const pendingLogout = new Promise((resolve) => {
        resolveLogout = resolve;
      });
      h.env.fetch = (url, init) => (url === "/auth/logout" ? (pendingLogout as ReturnType<ApiFetch>) : original(url, init));
      const { container } = mount(<App env={h.env} />);
      await flush();
      const source = liveSource(h, "s1");
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      click(one(container, ".r4-app-logout"));
      expect(source.closeCalls).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(one(container, ".r4-app-gate").getAttribute("data-status")).toBe("signing-out");
      expect(all(container, ".r4-app-signin")).toHaveLength(0);
      resolveLogout?.({ ok: true, status: 204, text: () => Promise.resolve("") });
      await flush();
      expect(one(container, ".r4-app-gate").getAttribute("data-status")).toBe("signed-out");
      expect(one(container, ".r4-app-signin")).toBeDefined();
      expect(source.closeCalls).toBe(1);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  test("Sign out ends the session and shows the gate", async () => {
    const { container, h } = await start("/app/next/");
    click(one(container, ".r4-app-logout"));
    await settle();
    expect(h.posts.at(-1)?.url).toBe("/auth/logout");
    expect(all(container, ".r4-app-signin")).toHaveLength(1);
  });

  test("a refused sign-out never claims the user is signed out", async () => {
    const { container, h } = await start("/app/next/");
    const signedIn = h.env.fetch;
    h.env.fetch = (url, init) => (url === "/auth/logout" ? reply(500, { detail: "boom" }) : signedIn(url, init));
    click(one(container, ".r4-app-logout"));
    await settle();
    expect(one(container, ".r4-app-gate").getAttribute("data-status")).toBe("error");
    expect(one(container, '.r4-app-gate [role="alert"]').textContent).toContain("may still be signed in");
  });

  test("an unknown path says so on the home page", async () => {
    const { container } = await start("/app/next/nowhere");
    expect(one(container, ".r4-app-home").textContent).toContain("No page at /app/next/nowhere");
  });
});

/** The Transport's POSTs whose URL ends in `suffix` get `response()`. */
function commandResponse(h: Harness, suffix: string, response: () => ReturnType<ApiFetch>): () => void {
  const original = h.env.commandFetch;
  h.env.commandFetch = (url, init) => {
    if (!url.endsWith(suffix)) return original(url, init);
    h.posts.push({ url, body: JSON.parse(init.body), headers: init.headers, signal: init.signal });
    return response();
  };
  return () => {
    h.env.commandFetch = original;
  };
}

/** The stream ends as the browser reports a refusal (404, 401, 5xx:
 * `readyState` 2) or a connection it retries by itself (`readyState` 0). */
function streamError(source: FakeSource, readyState: 0 | 2): void {
  act(() => {
    source.readyState = readyState;
    source.onerror?.({});
  });
}

function composerOf(container: HTMLElement): HTMLTextAreaElement {
  return one(container, "textarea.r4-composer-input") as HTMLTextAreaElement;
}

async function openSession(path = "/app/next/s/s1", ops: Ops = sessionOps()) {
  const started = await start(path);
  liveSource(started.h, "s1").emit(ops.list);
  await settle();
  return started;
}

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = composerOf(container);
  typeInto(input, text);
  press(input, "Enter");
  await settle();
}

describe("a command that did not go through is never silent and loses nothing (UX review 2026-12-30)", () => {
  test("a send the server answered 500 for: the text is back in the composer, an alert says so, Retry sends it (web-next-rubric-01)", async () => {
    const { container, h } = await openSession();
    const restore = commandResponse(h, "/queue", () => reply(500, { detail: "boom" }));
    await typeAndSend(container, "status again please");
    expect(composerOf(container).value).toBe("status again please");
    const alert = one(container, ".r4-app-composer .r4-app-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(one(alert, ".r4-app-alert-text").textContent).toBe(
      "Your message was not sent: the server answered an error. Retry in a moment.",
    );
    expect(one(alert, ".r4-app-alert-detail").textContent).toContain("HTTP 500: boom");
    expect(all(alert, ".r4-app-alert-unsent")).toHaveLength(0);
    restore();
    const before = h.posts.length;
    const retry = one(alert, ".r4-app-alert-retry") as HTMLButtonElement;
    retry.focus();
    click(retry);
    // Retry takes itself away: the focus goes to the message box, not to the page.
    expect(document.activeElement).toBe(composerOf(container));
    await settle();
    expect(h.posts).toHaveLength(before + 1);
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/queue", body: { content: "status again please" } });
    expect(composerOf(container).value).toBe("");
    expect(all(container, ".r4-app-alert")).toHaveLength(0);
  });

  test("a Retry that fails again brings the text and the alert back", async () => {
    const { container, h } = await openSession();
    commandResponse(h, "/queue", () => reply(502, {}));
    await typeAndSend(container, "is the report ready?");
    click(one(container, ".r4-app-alert-retry"));
    await settle();
    expect(composerOf(container).value).toBe("is the report ready?");
    expect(one(container, ".r4-app-alert-detail").textContent).toContain("HTTP 502");
  });

  test("a network error is reported too", async () => {
    const { container, h } = await openSession();
    commandResponse(h, "/queue", () => Promise.reject(new Error("Failed to fetch")));
    await typeAndSend(container, "hello");
    expect(composerOf(container).value).toBe("hello");
    expect(one(container, ".r4-app-alert-text").textContent).toBe(
      "Your message was not sent: the server could not be reached. Check your connection, then retry.",
    );
  });

  test("what the user typed while the send was failing is not overwritten: the alert keeps the unsent message and puts it back", async () => {
    const { container, h } = await openSession();
    const pending = deferred<TestResponse>();
    commandResponse(h, "/queue", () => pending.promise);
    await typeAndSend(container, "first thought");
    typeInto(composerOf(container), "second thought");
    pending.resolve(await reply(500, {}));
    await settle();
    expect(composerOf(container).value).toBe("second thought");
    const alert = one(container, ".r4-app-alert");
    expect(one(alert, ".r4-app-alert-unsent").textContent).toBe("Not sent: first thought");
    expect(all(alert, ".r4-app-alert-dismiss")).toHaveLength(0);
    const putBack = one(alert, ".r4-app-alert-putback") as HTMLButtonElement;
    putBack.focus();
    click(putBack);
    expect(document.activeElement).toBe(composerOf(container));
    expect(composerOf(container).value).toBe("first thought\nsecond thought");
    expect(all(container, ".r4-app-alert-unsent")).toHaveLength(0);
    const dismiss = one(container, ".r4-app-alert-dismiss") as HTMLButtonElement;
    dismiss.focus();
    click(dismiss);
    expect(document.activeElement).toBe(composerOf(container));
    expect(all(container, ".r4-app-alert")).toHaveLength(0);
    expect(composerOf(container).value).toBe("first thought\nsecond thought");
  });

  test("a queued message that fails when it is sent later comes back too", async () => {
    const { container, h } = await openSession("/app/next/s/s1", sessionOps().turn(30, "t2", "long job"));
    commandResponse(h, "/queue", () => reply(500, {}));
    await typeAndSend(container, "next please");
    expect(all(container, ".r4-app-alert")).toHaveLength(0);
    liveSource(h, "s1").emit([{ v: 1, sid: "s1", seq: 6, at: T0 + 50, op: "turn.close", turnId: "t2", status: "done" }]);
    await settle();
    expect(composerOf(container).value).toBe("next please");
    expect(one(container, ".r4-app-alert-text").textContent).toContain("Your message was not sent");
  });

  test.each([{ detail: "Not authenticated" }, { error: "Unauthorized" }])(
    "a 401 says the sign-in ended, keeps the text and offers Sign in where the user is (web-next-rubric-02): %o",
    async (body) => {
      const { container, h } = await openSession();
      const restore = commandResponse(h, "/queue", () => reply(401, body));
      expect(all(container, ".r4-app-auth-ended")).toHaveLength(0);
      await typeAndSend(container, "are you there?");
      expect(composerOf(container).value).toBe("are you there?");
      const alert = one(container, ".r4-app-composer .r4-app-alert");
      expect(one(alert, ".r4-app-alert-text").textContent).toContain("your sign-in ended. Sign in again to continue.");
      expect(all(alert, ".r4-app-alert-retry")).toHaveLength(0);
      // The account bar stops saying how long the sign-in lasts.
      expect(one(container, ".r4-app-bar .r4-app-expiry").textContent).toBe("sign-in ended");
      expect(one(container, ".r4-app-bar .r4-app-auth-ended").getAttribute("role")).toBe("alert");
      // The message is unsent: Sign in opens in a new tab, this page (and the text) stays.
      expect(one(alert, ".r4-app-alert-text").textContent).toContain("Sign in opens in a new tab: your message stays here");
      expect(one(container, ".r4-app-bar .r4-app-auth-ended").textContent).toContain("Sign in opens in a new tab");
      click(one(alert, ".r4-app-alert-signin"));
      expect(h.opened).toEqual(["/auth/web-login"]);
      click(one(container, ".r4-app-bar button.r4-app-signin"));
      expect(h.opened).toEqual(["/auth/web-login", "/auth/web-login"]);
      expect(h.assigned).toEqual([]);
      expect(composerOf(container).value).toBe("are you there?");
      // Signed in again in another tab: the next command goes through and the bar is quiet again.
      restore();
      press(composerOf(container), "Enter");
      await settle();
      expect(h.posts.at(-1)).toMatchObject({ body: { content: "are you there?" } });
      expect(all(container, ".r4-app-auth-ended")).toHaveLength(0);
      expect(all(container, ".r4-app-alert")).toHaveLength(0);
    },
  );

  test("Sign in replaces the page when nothing typed is unsent, or when the browser opens no tab (web-next-rubric-02)", async () => {
    const ops = sessionOps().turn(30, "t2", "run it").ask(40, "approval:a1", "Run the tests?");
    const { container, h } = await openSession("/app/next/s/s1", ops);
    commandResponse(h, "/decision", () => reply(401, { error: "Unauthorized" }));
    click(one(container, 'button[data-option="once"]'));
    await settle();
    expect(one(container, ".r4-app-bar .r4-app-auth-ended").textContent).toContain("Signing in reloads this page.");
    click(one(container, ".r4-app-composer .r4-app-alert-signin"));
    expect(h.assigned).toEqual(["/auth/web-login"]);
    expect(h.opened).toEqual([]);
    // Something is typed now, but the browser refuses a new tab: the old way still signs in.
    typeInto(composerOf(container), "a draft");
    h.popups = false;
    click(one(container, ".r4-app-bar button.r4-app-signin"));
    expect(h.assigned).toEqual(["/auth/web-login", "/auth/web-login"]);
  });

  test("a passed expiry stops being the end once the server accepts a command (signed in again in another tab)", async () => {
    const expired = { ...HOSTED_SESSION, expires_at: (T0 + 59_000) / 1000 };
    const started = await start("/app/next/s/s1", true, expired);
    const { container, h } = started;
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    expect(one(container, ".r4-app-bar .r4-app-expiry").textContent).toBe("sign-in ended");
    await typeAndSend(container, "still there?");
    expect(h.posts.at(-1)).toMatchObject({ body: { content: "still there?" } });
    expect(all(container, ".r4-app-bar .r4-app-auth-ended")).toHaveLength(0);
    expect(all(container, ".r4-app-bar .r4-app-expiry")).toHaveLength(0);
    expect(all(container, ".r4-app-bar button.r4-app-signin")).toHaveLength(0);
  });

  test("an expired session says that nothing can be sent and offers Sign in, on the home page too (web-next-rubric-03)", async () => {
    const expired = { ...HOSTED_SESSION, expires_at: (T0 + 59_000) / 1000 };
    const { container, h } = await start("/app/next/", true, expired);
    expect(one(container, ".r4-app-home").textContent).toContain("What do you want to work on?");
    expect(one(container, ".r4-app-bar .r4-app-expiry").textContent).toBe("sign-in ended");
    expect(one(container, ".r4-app-bar .r4-app-auth-ended").textContent).toContain("Nothing can be sent until you sign in again.");
    click(one(container, ".r4-app-bar button.r4-app-signin"));
    expect(h.assigned).toEqual(["/auth/web-login"]);
  });

  test("a Task stop the server does not serve says so, and Stop is not offered again (web-next-rubric-18)", async () => {
    const ops = sessionOps()
      .task(30, { id: "job1", kind: "agent", title: "writer", state: "running", steerable: false, startedAt: T0 + 30 })
      .op(31, "turn.open", { turn: { id: "k-t1", user: "", taskId: "job1" } });
    const { container, h } = await openSession("/app/next/s/s1/t/job1", ops);
    commandResponse(h, "/tasks/job1/stop", () => reply(501, { detail: "task.verb is not served" }));
    const panel = one(container, "aside.r4-app-panel");
    click(one(panel, ".r4-app-task .r4-app-stop"));
    await settle();
    expect(h.posts.at(-1)?.url).toBe("/gw/companion/sessions/s1/tasks/job1/stop");
    const alert = one(panel, ".r4-app-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(one(alert, ".r4-app-alert-text").textContent).toBe(
      "This task was not stopped: the server does not support stopping a single task. Stop the whole answer from the conversation.",
    );
    expect(all(alert, ".r4-app-alert-retry")).toHaveLength(0);
    expect(all(panel, ".r4-app-task .r4-app-stop")).toHaveLength(0);
    // The conversation has no notice of its own for it.
    expect(all(container, ".r4-app-composer .r4-app-alert")).toHaveLength(0);
    const dismiss = one(alert, ".r4-app-alert-dismiss") as HTMLButtonElement;
    dismiss.focus();
    click(dismiss);
    expect(all(panel, ".r4-app-alert")).toHaveLength(0);
    // Dismiss took itself away: the focus is on a control of the panel that stays.
    expect(document.activeElement).toBe(one(panel, ".r4-app-panel-close"));
  });

  test("the Stop that goes away after the server's 501 leaves the focus in the panel, not on the page", async () => {
    const ops = sessionOps()
      .task(30, { id: "job1", kind: "agent", title: "writer", state: "running", steerable: false, startedAt: T0 + 30 })
      .op(31, "turn.open", { turn: { id: "k-t1", user: "", taskId: "job1" } });
    const { container, h } = await openSession("/app/next/s/s1/t/job1", ops);
    commandResponse(h, "/tasks/job1/stop", () => reply(501, {}));
    const panel = one(container, "aside.r4-app-panel");
    const stop = one(panel, ".r4-app-task .r4-app-stop") as HTMLButtonElement;
    stop.focus();
    click(stop);
    await settle();
    expect(all(panel, ".r4-app-task .r4-app-stop")).toHaveLength(0);
    expect(document.activeElement).toBe(one(panel, ".r4-app-panel-close"));
  });

  test("a failure of another command shows beside a notice that holds an unsent message; neither hides the other", async () => {
    const ops = sessionOps();
    const { container, h } = await openSession("/app/next/s/s1", ops);
    const pending = deferred<TestResponse>();
    commandResponse(h, "/queue", () => pending.promise);
    await typeAndSend(container, "first thought");
    typeInto(composerOf(container), "second thought");
    pending.resolve(await reply(500, {}));
    await settle();
    liveSource(h, "s1").emit(ops.turn(30, "t2", "long job").list.slice(-1));
    await settle();
    commandResponse(h, "/venue/stop", () => reply(500, { detail: "busy" }));
    click(one(container, ".r4-app-stop"));
    await settle();
    const texts = all(container, ".r4-app-composer .r4-app-alert-text").map((text) => text.textContent);
    expect(texts).toEqual([
      "Your message was not sent: the server answered an error. Retry in a moment.",
      "The answer was not stopped: the server answered an error. Retry in a moment.",
    ]);
    expect(one(container, ".r4-app-alert-unsent").textContent).toBe("Not sent: first thought");
    expect(composerOf(container).value).toBe("second thought");
  });

  test("New chat that did not go through says so on the home page, where it was pressed (web-next-rubric-01)", async () => {
    // Narrow: the home page has the button (the list is behind Menu).
    const h = harness("/app/next/");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    const restore = commandResponse(h, "/companion/sessions", () => reply(500, { detail: "boom" }));
    const button = one(container, ".r4-app-home .r4-app-new");
    click(button);
    await settle();
    const alert = one(container, ".r4-app-home .r4-app-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(one(alert, ".r4-app-alert-text").textContent).toBe(
      "A new conversation could not be started: the server answered an error. Try New conversation again in a moment.",
    );
    expect(one(alert, ".r4-app-alert-detail").textContent).toContain("HTTP 500: boom");
    expect(all(container, ".r4-app-sidebar-error")).toHaveLength(0);
    expect(h.pushed).toEqual([]);
    restore();
    click(button);
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
    expect(all(container, ".r4-app-home")).toHaveLength(0);
  });

  test("narrow: New chat pressed in the drawer keeps the drawer open on a failure, with the sentence beside the button", async () => {
    const h = harness("/app/next/s/s1");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const restore = commandResponse(h, "/companion/sessions", () => reply(500, { detail: "boom" }));
    const app = one(container, ".r4-app");
    click(one(container, ".r4-app-menu"));
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    expect(app.getAttribute("data-drawer")).toBe("open");
    expect(one(container, ".r4-app-sidebar-error").textContent).toBe(
      "A new conversation could not be started: the server answered an error. Try New conversation again in a moment.",
    );
    restore();
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    expect(app.getAttribute("data-drawer")).toBe("closed");
    expect(h.pushed.at(-1)).toBe("/app/next/s/s-new");
    expect(all(container, ".r4-app-sidebar-error")).toHaveLength(0);
  });

  test("a turn that failed at the model can be sent again from its row (web-next-rubric-25)", async () => {
    const ops = new Ops("s1", { title: "Notes" })
      .turn(10, "t1", "fit the picks")
      .op(11, "block.add", {
        block: { id: "e1", turnId: "t1", kind: "error", state: "failed", startedAt: T0 + 11, summary: "Rate limit reached", error: { kind: "rate_limit" } },
      })
      .op(12, "turn.close", { turnId: "t1", status: "failed" });
    const { container, h } = await openSession("/app/next/s/s1", ops);
    const row = one(container, ".r4-app-thread .r4-app-turn-retry");
    click(one(row, ".r4-app-turn-retry-send"));
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/queue", body: { action: "append", content: "fit the picks" } });
    click(one(row, ".r4-app-turn-retry-models"));
    expect(h.pushed.at(-1)).toBe("/app/next/models");
  });

  test("Send the message again sends once however often it is clicked, and is offered again when the send fails (web-next-rubric-25)", async () => {
    const ops = new Ops("s1", { title: "Notes" })
      .turn(10, "t1", "fit the picks")
      .op(11, "block.add", {
        block: { id: "e1", turnId: "t1", kind: "error", state: "failed", startedAt: T0 + 11, summary: "Rate limit reached", error: { kind: "rate_limit" } },
      })
      .op(12, "turn.close", { turnId: "t1", status: "failed" });
    const { container, h } = await openSession("/app/next/s/s1", ops);
    const pending = deferred<TestResponse>();
    const restore = commandResponse(h, "/queue", () => pending.promise);
    const button = one(container, ".r4-app-turn-retry-send") as HTMLButtonElement;
    const before = h.posts.length;
    button.focus();
    act(() => {
      button.click();
      button.click();
    });
    click(button);
    expect(h.posts).toHaveLength(before + 1);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(one(container, ".r4-app-turn-retry-status").textContent).toBe("Sending…");
    // The button is on its way out: the focus is in the message box.
    expect(document.activeElement).toBe(composerOf(container));
    pending.resolve(await reply(500, {}));
    await settle();
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(one(container, ".r4-app-alert-text").textContent).toContain("Your message was not sent");
    // Accepted this time: it stays unavailable until the answer starts and the row goes.
    restore();
    click(button);
    click(button);
    await settle();
    expect(h.posts).toHaveLength(before + 2);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    liveSource(h, "s1").emit(ops.turn(30, "t2", "fit the picks").list.slice(-1));
    await settle();
    expect(all(container, ".r4-app-turn-retry")).toHaveLength(0);
  });
});

describe("loading, unreachable, refused and not found are not an empty conversation (web-next-rubric-04)", () => {
  test("until the snapshot arrives the Thread says Loading, the composer is disabled and no model is named", async () => {
    const { container, h } = await start("/app/next/s/s1");
    const thread = one(container, ".r4-app-thread");
    expect(thread.textContent).toBe("Loading conversation…");
    expect(thread.getAttribute("aria-busy")).toBe("true");
    expect(composerOf(container).disabled).toBe(true);
    expect(all(container, '.r4-app-fact[data-fact="model"]')).toHaveLength(0);
    expect(all(container, ".r4-session-row, [data-sid]").some((row) => (row.textContent ?? "").includes("New conversation"))).toBe(false);
    expect(h.titles.at(-1)).toBe("Loading · R4");
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    expect(composerOf(container).disabled).toBe(false);
    expect(one(container, '.r4-app-fact[data-fact="model"]').textContent).toBe("Model: test-model");
    expect(h.titles.at(-1)).toBe("Notes · R4");
  });

  test("a session the server does not have is not found: no composer, no sidebar row, a way back", async () => {
    const { container, h } = await start("/app/next/s/does-not-exist");
    streamError(liveSource(h, "does-not-exist"), 2);
    await settle();
    const state = one(container, ".r4-app-thread .r4-app-state");
    expect(state.getAttribute("role")).toBe("alert");
    expect(one(state, "p").textContent).toBe("This conversation was not found. It may have been removed, or the address may be wrong.");
    expect(all(container, "textarea.r4-composer-input")).toHaveLength(0);
    expect(all(container, ".r4-app-chip")).toHaveLength(0);
    const sidebar = one(container, ".r4-app-sidebar");
    expect(all(sidebar, ".r4-session-title").map((title) => title.textContent)).not.toContain("New conversation");
    expect(all(sidebar, '[data-archive-sid="does-not-exist"]')).toHaveLength(0);
    expect(h.titles.at(-1)).toBe("Not found · R4");
    click(one(state, ".r4-app-state-back"));
    expect(h.pushed.at(-1)).toBe("/app/next/");
  });

  test("a server that cannot be reached says so and can be asked again", async () => {
    const { container, h } = await start("/app/next/s/s-old");
    streamError(liveSource(h, "s-old"), 0);
    await settle();
    const state = one(container, ".r4-app-thread .r4-app-state");
    expect(one(state, "p").textContent).toBe("Cannot reach the server to load this conversation. Trying again…");
    expect(composerOf(container).disabled).toBe(true);
    expect(h.titles.at(-1)).toBe("Reconnecting · R4");
    // The listed session keeps its own row and title while it cannot load.
    expect(one(container, ".r4-app-sidebar").textContent).toContain("Older work");
    const opened = h.sources.length;
    click(one(state, ".r4-app-state-retry"));
    await settle();
    expect(h.sources).toHaveLength(opened + 1);
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
    await settle();
    expect(all(container, ".r4-app-state")).toHaveLength(0);
    expect(composerOf(container).disabled).toBe(false);
  });

  test("Retry now opens a new stream also after the server ended the old one and the list cannot tell (web-next-rubric-04)", async () => {
    const { container, h } = await start("/app/next/s/s-old");
    const original = h.env.fetch;
    h.env.fetch = (url, init) => (url.startsWith("/gw/companion/sessions") ? reply(503, {}) : original(url, init));
    liveSource(h, "s-old").end();
    await settle();
    const state = one(container, ".r4-app-thread .r4-app-state");
    expect(one(state, "p").textContent).toBe("This conversation could not be loaded: the server did not answer or refused.");
    const opened = h.sources.length;
    const retry = one(state, ".r4-app-state-retry") as HTMLButtonElement;
    retry.focus();
    click(retry);
    await settle();
    expect(h.sources).toHaveLength(opened + 1);
    const thread = one(container, ".r4-app-thread");
    expect(thread.textContent).toBe("Loading conversation…");
    // Retry now went away: the focus is on the Thread, then in the message box once it can be typed in.
    expect(document.activeElement).toBe(thread);
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
    await settle();
    expect(composerOf(container).disabled).toBe(false);
    expect(document.activeElement).toBe(composerOf(container));
  });

  test("a listed session whose stream the server refused could not be loaded (it is not called missing)", async () => {
    const { container, h } = await start("/app/next/s/s-old");
    streamError(liveSource(h, "s-old"), 2);
    await settle();
    expect(one(container, ".r4-app-state p").textContent).toBe(
      "This conversation could not be loaded: the server did not answer or refused.",
    );
    expect(all(container, ".r4-app-state button").map((button) => button.textContent)).toEqual(["Retry now", "Back to conversations"]);
    expect(h.titles.at(-1)).toBe("Not loaded · R4");
  });

  test("a stream refused because the sign-in ended: the list is asked again and its 401 shows Sign in (web-next-rubric-02)", async () => {
    const { container, h } = await start("/app/next/s/s-old");
    const original = h.env.fetch;
    h.env.fetch = (url, init) => (url.startsWith("/gw/companion/sessions") ? reply(401, { error: "Unauthorized" }) : original(url, init));
    streamError(liveSource(h, "s-old"), 2);
    await settle();
    expect(one(container, ".r4-app-state p").textContent).toBe(
      "This conversation could not be loaded: the server did not answer or refused.",
    );
    expect(one(container, ".r4-app-bar .r4-app-expiry").textContent).toBe("sign-in ended");
    expect(all(container, ".r4-app-bar button.r4-app-signin")).toHaveLength(1);
  });
});

describe("composer, keys and focus (UX review 2026-12-30)", () => {
  async function conversation(path = "/app/next/s/s1", ops: Ops = sessionOps()) {
    const started = await start(path);
    liveSource(started.h, "s1").emit(ops.list);
    await settle();
    return started;
  }

  function queuePosts(h: Harness): unknown[] {
    return h.posts.filter((post) => post.url.endsWith("/queue")).map((post) => post.body);
  }

  function statusOf(container: HTMLElement): string {
    return one(container, ".r4-composer-status").textContent ?? "";
  }

  function type(container: HTMLElement, text: string): HTMLTextAreaElement {
    const box = composerOf(container);
    act(() => box.focus());
    typeInto(box, text);
    return box;
  }

  test("New chat puts the focus in the message box, and not back on the button while it loads (web-next-persona-03)", async () => {
    const { container, h } = await start("/app/next/");
    const button = one(container, ".r4-app-sidebar .r4-app-new");
    act(() => button.focus());
    click(button);
    await settle();
    // Loading: a Space typed now must not press New chat again.
    expect(document.activeElement).toBe(one(container, ".r4-app-thread"));
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect(document.activeElement).toBe(composerOf(container));
    expect(h.posts.filter((post) => post.url === "/gw/companion/sessions")).toHaveLength(1);
  });

  test("opening a conversation from the list puts the focus in its message box (web-next-persona-03)", async () => {
    const { container, h } = await conversation();
    const row = one(container, 'button[data-sid="s-old"]');
    act(() => row.focus());
    click(row);
    await settle();
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
    await settle();
    expect(document.activeElement).toBe(composerOf(container));
    // The row of the conversation already on screen does it too.
    const same = one(container, 'button[data-sid="s-old"]');
    act(() => same.focus());
    click(same);
    await settle();
    expect(document.activeElement).toBe(composerOf(container));
  });

  test("a conversation that waits for an answer gives the focus to its card, not to the message box", async () => {
    const { container, h } = await conversation();
    const row = one(container, 'button[data-sid="s-old"]');
    act(() => row.focus());
    click(row);
    await settle();
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).turn(30, "t2", "run it").ask(40, "approval:a1", "Run the tests?").list);
    await settle();
    expect(document.activeElement?.closest(".r4-ask")).not.toBeNull();
  });

  test("a deep link does not move the focus, and text typed in another field is not interrupted", async () => {
    const { container, h } = await conversation();
    expect(document.activeElement).toBe(document.body);
    click(one(container, 'button[data-sid="s-old"]'));
    const filter = one(container, ".r4-app-filter") as HTMLInputElement;
    act(() => filter.focus());
    await settle();
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
    await settle();
    expect(document.activeElement).toBe(filter);
  });

  test("/help opens the Keys overlay and nothing is sent to the model (web-next-rubric-05)", async () => {
    const { container, h } = await conversation();
    const box = type(container, "/help");
    expect(press(box, "Enter")).toBe(true);
    await settle();
    const dialog = one(container, ".r4-app-keys");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Keys and commands");
    expect(queuePosts(h)).toEqual([]);
    expect(box.value).toBe("");
    expect(dialog.textContent).toContain("/help");
    expect(dialog.textContent).toContain("Ctrl+K");
    // A browser keeps Ctrl+T for a new tab: the overlay names the key that works.
    expect(dialog.textContent).toContain("Alt+T");
    const close = one(container, ".r4-app-keys-close");
    expect(document.activeElement).toBe(close);
    // Tab stays inside the dialog.
    press(close, "Tab");
    expect(document.activeElement).toBe(one(container, ".r4-app-keys-body"));
    press(one(container, ".r4-app-keys-body"), "Tab");
    expect(document.activeElement).toBe(close);
    expect(press(close, "Escape")).toBe(true);
    expect(all(container, ".r4-app-keys")).toHaveLength(0);
    expect(document.activeElement).toBe(box);
  });

  test("a /word that is no command is not sent and not run as its nearest match: it stays, with 'did you mean' (decision D2)", async () => {
    const { container, h } = await conversation();
    const box = type(container, "/hel");
    press(box, "Escape");
    press(box, "Enter");
    await settle();
    expect(queuePosts(h)).toEqual([]);
    expect(all(container, ".r4-app-keys")).toHaveLength(0);
    expect(box.value).toBe("/hel");
    expect(statusOf(container)).toBe(
      "No command /hel: nothing was sent. Did you mean /help? To send this text as a message, add words to it.",
    );
    typeInto(box, "/hel and more");
    expect(statusOf(container)).toBe("");
    typeInto(box, "/hel");
    expect(statusOf(container)).not.toContain("No command");
  });

  test("a path or a sentence that starts with a slash is a message", async () => {
    const { container, h } = await conversation();
    const box = type(container, "/home/x is missing");
    expect(all(container, ".r4-app-commands")).toHaveLength(0);
    press(box, "Enter");
    await settle();
    expect(queuePosts(h)).toEqual([{ action: "append", content: "/home/x is missing" }]);
  });

  test("a slash lists the commands; Enter runs the marked one, and only a marked or exactly typed one", async () => {
    const { container, h } = await conversation();
    const box = type(container, "/");
    const list = one(container, ".r4-app-commands");
    expect(list.getAttribute("role")).toBe("listbox");
    expect(all(list, '[role="option"]').map((item) => item.getAttribute("data-command"))).toEqual([
      "help", "new", "conversations", "activity", "models", "workflows", "media", "stop", "pause", "resume",
    ]);
    expect(all(list, '[aria-selected="true"]')).toHaveLength(0);
    typeInto(box, "/mo");
    expect(all(container, '.r4-app-commands [role="option"]').map((item) => item.textContent)).toEqual(["/modelsOpen Model Services"]);
    // Nothing marked: Enter does not run the only match.
    press(box, "Enter");
    await settle();
    expect(h.pushed).toEqual([]);
    expect(box.value).toBe("/mo");
    expect(press(box, "ArrowDown")).toBe(true);
    expect(one(container, '.r4-app-commands [aria-selected="true"]').getAttribute("data-command")).toBe("models");
    expect(statusOf(container)).toContain("/models: Open Model Services. Enter runs it");
    press(box, "Enter");
    await settle();
    expect(h.pushed).toEqual(["/app/next/models"]);
    expect(queuePosts(h)).toEqual([]);
    // The message box is gone with the conversation: the focus is on the page's content.
    expect(document.activeElement).toBe(one(container, "#r4-app-main"));
  });

  test("the command list: Tab writes the marked command, Escape closes the list, a click runs a command", async () => {
    const { container, h } = await conversation();
    const box = type(container, "/w");
    press(box, "ArrowUp");
    expect(press(box, "Tab")).toBe(true);
    expect(box.value).toBe("/workflows");
    expect(press(box, "Escape")).toBe(true);
    expect(all(container, ".r4-app-commands")).toHaveLength(0);
    typeInto(box, "/a");
    click(one(container, '[data-command="activity"]'));
    await settle();
    expect(one(container, ".r4-app").getAttribute("data-panel")).toBe("open");
    expect(composerOf(container).value).toBe("");
    expect(queuePosts(h)).toEqual([]);
  });

  test("/new starts a chat; /conversations puts the focus in the filter; /stop with nothing running says so", async () => {
    const { container, h } = await conversation();
    let box = type(container, "/stop");
    press(box, "Enter");
    await settle();
    expect(statusOf(container)).toBe("No answer is being written, so there is nothing to stop.");
    expect(h.posts.filter((post) => post.url.endsWith("/venue/stop"))).toEqual([]);
    typeInto(box, "/conversations");
    press(box, "Enter");
    await settle();
    expect(document.activeElement).toBe(one(container, ".r4-app-filter"));
    box = type(container, "/new");
    press(box, "Enter");
    await settle();
    expect(h.pushed.at(-1)).toBe("/app/next/s/s-new");
  });

  test("/stop stops the answer that is being written, at once and without queueing", async () => {
    const { container, h } = await conversation("/app/next/s/s1", sessionOps().turn(30, "t2", "long job"));
    const box = type(container, "/stop");
    press(box, "Enter");
    await settle();
    expect(h.posts.at(-1)).toMatchObject({ url: "/gw/companion/sessions/s1/venue/stop" });
    expect(all(container, ".r4-queued-block")).toHaveLength(0);
  });

  test("exact /pause and /resume dispatch their venue routes once, never as chat", async () => {
    const { container, h } = await conversation();
    for (const name of ["pause", "resume"] as const) {
      const box = type(container, `/${name}`);
      expect(press(box, "Enter")).toBe(true);
      await settle();
      const posts = h.posts.filter((post) => post.url.endsWith(`/venue/${name}`));
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ url: `/gw/companion/sessions/s1/venue/${name}`, body: {} });
      expect(statusOf(container)).toBe("");
      expect(queuePosts(h)).toEqual([]);
    }
  });

  test("a refused venue lifecycle command shows its retryable failure and sends no chat", async () => {
    const { container, h } = await conversation();
    const restore = commandResponse(h, "/venue/pause", () => reply(409, { detail: "venue is not running" }));
    try {
      const box = type(container, "/pause");
      press(box, "Enter");
      await settle();
      expect(one(container, ".r4-app-alert-text").textContent).toBe("The session was not paused: the server refused it.");
      expect(one(container, ".r4-app-alert").getAttribute("data-next")).toBe("retry");
      expect(one(container, ".r4-app-alert-detail").textContent).toContain("venue is not running");
      expect(queuePosts(h)).toEqual([]);
      click(one(container, ".r4-app-alert-retry"));
      await settle();
      expect(h.posts.filter((post) => post.url.endsWith("/venue/pause"))).toHaveLength(2);
      expect(queuePosts(h)).toEqual([]);
    } finally {
      restore();
    }
  });

  test("? on the page opens the Keys overlay; in the message box it is text; on an Ask card it is the card's", async () => {
    const { container, h } = await conversation();
    const box = type(container, "why");
    expect(press(box, "?")).toBe(false);
    expect(all(container, ".r4-app-keys")).toHaveLength(0);
    expect(press(document.body, "?")).toBe(true);
    expect(all(container, ".r4-app-keys")).toHaveLength(1);
    // In the dialog the page's keys are off.
    press(one(container, ".r4-app-keys-close"), "?");
    press(one(container, ".r4-app-keys-close"), "k", { ctrl: true });
    expect(document.activeElement).toBe(one(container, ".r4-app-keys-close"));
    click(one(container, ".r4-app-keys-close"));
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "run it").ask(40, "approval:a1", "Run the tests?").list.slice(-2));
    await settle();
    press(one(container, ".r4-ask"), "?");
    expect(all(container, ".r4-app-keys")).toHaveLength(0);
  });

  test("the Keys button beside Activity opens the overlay; closing gives the focus back to it", async () => {
    const { container } = await conversation();
    const button = one(container, ".r4-app-keys-open");
    expect(button.tagName).toBe("BUTTON");
    act(() => button.focus());
    click(button);
    expect(all(container, ".r4-app-keys")).toHaveLength(1);
    click(one(container, ".r4-app-keys-close"));
    expect(document.activeElement).toBe(button);
  });

  test("Ctrl+K and ⌘K put the focus in the conversation filter, from the message box too", async () => {
    const { container } = await conversation();
    const filter = one(container, ".r4-app-filter");
    expect(press(composerOf(container), "k", { ctrl: true })).toBe(true);
    expect(document.activeElement).toBe(filter);
    act(() => composerOf(container).focus());
    expect(press(document.body, "k", { meta: true })).toBe(true);
    expect(document.activeElement).toBe(filter);
  });

  test("narrow: Ctrl+K opens the drawer for the filter", async () => {
    const h = harness("/app/next/s/s1");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    press(document.body, "k", { ctrl: true });
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("open");
    expect(document.activeElement).toBe(one(container, ".r4-app-filter"));
  });

  test("Alt+T opens and closes Activity; Ctrl+T too when the browser passes it on", async () => {
    const { container } = await conversation();
    const app = one(container, ".r4-app");
    expect(press(composerOf(container), "t", { alt: true })).toBe(true);
    expect(app.getAttribute("data-panel")).toBe("open");
    expect(press(document.body, "†", { alt: true })).toBe(false);
    expect(press(document.body, "t", { ctrl: true })).toBe(true);
    expect(app.getAttribute("data-panel")).toBe("closed");
  });

  test("a slash on the page puts the focus in the message box and leaves the key to it", async () => {
    const { container } = await conversation();
    expect(press(document.body, "/")).toBe(false);
    expect(document.activeElement).toBe(composerOf(container));
  });

  test("Esc on the page says that one more stops, and Esc Esc there stops (web-next-persona-09)", async () => {
    const { container, h } = await conversation("/app/next/s/s1", sessionOps().turn(30, "t2", "long job"));
    press(document.body, "Escape");
    expect(statusOf(container)).toBe("Press Esc again to stop the answer.");
    expect(h.posts.filter((post) => post.url.endsWith("/venue/stop"))).toHaveLength(0);
    press(one(container, ".r4-app-thread"), "Escape");
    await settle();
    expect(h.posts.filter((post) => post.url.endsWith("/venue/stop"))).toHaveLength(1);
    expect(statusOf(container)).toBe("");
  });

  test("narrow: the Escape that closes the drawer is not counted towards Esc Esc", async () => {
    const h = harness("/app/next/s/s1");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "long job").list);
    await settle();
    click(one(container, ".r4-app-menu"));
    press(document.body, "Escape");
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("closed");
    expect(statusOf(container)).toBe("");
    press(document.body, "Escape");
    await settle();
    expect(h.posts.filter((post) => post.url.endsWith("/venue/stop"))).toHaveLength(0);
  });

  test("Stop gives the focus to the message box, not to the page (web-next-rubric-36)", async () => {
    const { container, h } = await conversation("/app/next/s/s1", sessionOps().turn(30, "t2", "long job"));
    const stop = one(container, ".r4-app-stop");
    act(() => stop.focus());
    click(stop);
    await settle();
    expect(document.activeElement).toBe(composerOf(container));
    liveSource(h, "s1").emit(sessionOps().turn(30, "t2", "long job").endTurn(40, "t2").list.slice(-1));
    await settle();
    expect(all(container, ".r4-app-stop")).toHaveLength(0);
    expect(document.activeElement).toBe(composerOf(container));
  });

  test("the skip link is the first control and goes to the message box, or to the content of a page without one (web-next-rubric-36)", async () => {
    const { container } = await conversation();
    const first = one(container, "a[href], button, input, select, textarea");
    expect(first.className).toBe("r4-app-skip");
    expect(first.textContent).toBe("Skip to conversation");
    click(first);
    expect(document.activeElement).toBe(composerOf(container));
    click(one(container, '[data-service="models"]'));
    await settle();
    const skip = one(container, ".r4-app-skip");
    expect(skip.textContent).toBe("Skip to content");
    click(skip);
    const main = one(container, "#r4-app-main");
    expect(document.activeElement).toBe(main);
    // Not a Tab stop, and a click on its text later leaves the focus on the page as before.
    act(() => main.blur());
    expect(main.hasAttribute("tabindex")).toBe(false);
  });

  test("choosing a project keeps the focus on the Project control of the page drawn for it (web-next-rubric-36)", async () => {
    const { container } = await start("/app/next/", true, hostedMembership("live"));
    act(() => one(container, "select.r4-app-project").focus());
    chooseProject(container, "p-beta");
    await settle();
    const select = one(container, "select.r4-app-project") as HTMLSelectElement;
    expect(select.value).toBe("p-beta");
    expect(document.activeElement).toBe(select);
  });

  test("the model and the mode are labelled text, not pills like the buttons beside them (web-next-rubric-37)", async () => {
    const { container } = await conversation();
    const facts = all(container, ".r4-app-chips .r4-app-fact");
    expect(facts.map((fact) => fact.textContent)).toEqual(["Model: test-model", "Mode: chat"]);
    for (const fact of facts) {
      expect(fact.tagName).toBe("SPAN");
      expect(fact.classList.contains("r4-app-chip")).toBe(false);
    }
    expect(all(container, ".r4-app-chips .r4-app-chip").map((chip) => `${chip.tagName} ${chip.textContent}`)).toEqual([
      "BUTTON Activity",
      "BUTTON Keys",
    ]);
  });

  test("a queued message is headed Queued and can be withdrawn before it is sent (web-next-rubric-22)", async () => {
    const ops = sessionOps().turn(30, "t2", "long job");
    const { container, h } = await conversation("/app/next/s/s1", ops);
    const box = type(container, "and list the stations");
    click(one(container, ".r4-composer-send"));
    await settle();
    expect(one(container, ".r4-queued-title").textContent).toBe("Queued · sent when this answer ends");
    click(one(container, ".r4-queued-remove"));
    expect(document.activeElement).toBe(box);
    liveSource(h, "s1").emit(ops.endTurn(40, "t2").list.slice(-1));
    await settle();
    expect(queuePosts(h)).toEqual([]);
  });

  /** New chat's request is not answered until the returned function is
   * called; `calls` counts the requests. */
  function slowCreate(h: Harness, answer: { status: number; body: unknown } = { status: 201, body: { session_id: "s-new", name: "" } }) {
    const original = h.env.commandFetch;
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.env.commandFetch = (url, init) => {
      if (url !== "/gw/companion/sessions") return original(url, init);
      calls.push(url);
      const text = () => Promise.resolve(JSON.stringify(answer.body));
      return pending.then(() => ({ ok: answer.status < 300, status: answer.status, text })) as ReturnType<AppEnv["commandFetch"]>;
    };
    return { calls, release: () => release?.() };
  }

  /** Type `text` where the focus is, one key at a time; true when every
   * key was kept from the control under the focus. */
  function typeAhead(text: string): boolean {
    return [...text].every((key) => press(document.activeElement ?? document.body, key));
  }

  test("New chat while the server is slow: one chat however often it is pressed, and the sentence typed meanwhile is in its message box (web-next-persona-03)", async () => {
    const h = harness("/app/next/");
    const create = slowCreate(h);
    const { container } = mount(<App env={h.env} />);
    await settle();
    const button = one(container, ".r4-app-sidebar .r4-app-new");
    act(() => button.focus());
    click(button);
    await settle();
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent).toBe("Starting a conversation…");
    // Each Space of the sentence used to press New chat again.
    expect(typeAhead("Compare residuals ")).toBe(true);
    click(button);
    // An example pressed meanwhile starts no second one and adds no words.
    click(one(container, ".r4-app-home .r4-app-example"));
    expect(typeAhead("for ST01")).toBe(true);
    create.release();
    await settle();
    expect(create.calls).toHaveLength(1);
    // The conversation loads: still kept.
    expect(typeAhead(" and ST17")).toBe(true);
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    const box = composerOf(container);
    expect(box.value).toBe("Compare residuals for ST01 and ST17");
    expect(document.activeElement).toBe(box);
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
    expect(one(container, ".r4-app-sidebar .r4-app-new").textContent).toBe("New conversation");
    // From here on the keys are the message box's own.
    expect(press(box, "x")).toBe(false);
    expect(queuePosts(h)).toEqual([]);
  });

  test("a conversation opened with Enter on its row: what is typed while it loads is in its message box", async () => {
    const { container, h } = await conversation();
    type(container, "kept in s1");
    const row = one(container, 'button[data-sid="s-old"]');
    act(() => row.focus());
    click(row);
    await settle();
    expect(typeAhead("hello there friend")).toBe(true);
    await settle();
    liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
    await settle();
    expect(composerOf(container).value).toBe("hello there friend");
    expect(document.activeElement).toBe(composerOf(container));
    expect(press(composerOf(container), "x")).toBe(false);
  });

  /** The line that shows the text kept while no message box can take it. */
  function keptLine(container: HTMLElement): { shown: string | null; sentence: string; text: string } {
    const line = one(container, ".r4-app-kept");
    return {
      shown: line.getAttribute("data-shown"),
      sentence: one(line, '[role="status"]').textContent ?? "",
      text: line.querySelector(".r4-app-kept-text")?.textContent ?? "",
    };
  }

  test("what is typed for a new chat is shown while it is kept, not put in the conversation still on screen; Tab ends the keeping, not the text", async () => {
    const h = harness("/app/next/s/s1");
    const create = slowCreate(h);
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    expect(keptLine(container)).toEqual({ shown: "false", sentence: "", text: "" });
    const button = one(container, ".r4-app-sidebar .r4-app-new");
    act(() => button.focus());
    click(button);
    expect(typeAhead("abc")).toBe(true);
    await settle();
    expect(composerOf(container).value).toBe("");
    expect(keptLine(container)).toEqual({
      shown: "true",
      sentence: "What you type is kept. It will be in the message box when the conversation is open:",
      text: "abc",
    });
    // Another text field, a chord and Tab are not kept.
    expect(press(one(container, ".r4-app-filter"), "x")).toBe(false);
    expect(press(button, "Tab")).toBe(false);
    expect(press(button, "d")).toBe(false);
    expect(keptLine(container).text).toBe("abc");
    create.release();
    await settle();
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect(composerOf(container).value).toBe("abc");
    expect(keptLine(container).shown).toBe("false");
  });

  test("New chat fails while the user types in the message box on screen: the text typed meanwhile is shown, then is in that box (D3)", async () => {
    const h = harness("/app/next/s/s1");
    const create = slowCreate(h, { status: 500, body: { detail: "boom" } });
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const box = type(container, "/new");
    press(box, "Enter");
    await settle();
    expect(create.calls).toHaveLength(1);
    expect(box.value).toBe("");
    expect(typeAhead("important text typed meanwhile")).toBe(true);
    await settle();
    expect(keptLine(container).text).toBe("important text typed meanwhile");
    create.release();
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).not.toBe("");
    expect(composerOf(container).value).toBe("important text typed meanwhile");
    expect(document.activeElement).toBe(composerOf(container));
    expect(keptLine(container).shown).toBe("false");
    // The keys are the box's own again.
    expect(press(composerOf(container), "x")).toBe(false);
    expect(queuePosts(h)).toEqual([]);
  });

  test("New chat fails on the home page: the sentence typed meanwhile is kept, said to be kept, and is in the chat New chat opens next (D3)", async () => {
    const h = harness("/app/next/");
    const original = h.env.commandFetch;
    const failing = slowCreate(h, { status: 500, body: { detail: "boom" } });
    const { container } = mount(<App env={h.env} />);
    await settle();
    const button = one(container, ".r4-app-sidebar .r4-app-new");
    act(() => button.focus());
    click(button);
    expect(typeAhead("Compare residuals")).toBe(true);
    failing.release();
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).not.toBe("");
    expect(keptLine(container)).toEqual({
      shown: "true",
      sentence: "What you typed is kept. It will be in the message box of the next conversation you open:",
      text: "Compare residuals",
    });
    // Asked again: the server answers now, and the user goes on typing.
    h.env.commandFetch = original;
    click(button);
    expect(typeAhead(" for ST01")).toBe(true);
    await settle();
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect(composerOf(container).value).toBe("Compare residuals for ST01");
    expect(document.activeElement).toBe(composerOf(container));
    expect(keptLine(container).shown).toBe("false");
    expect(queuePosts(h)).toEqual([]);
  });

  test("a correction typed while the new conversation loads is applied: Backspace takes what was kept before the box was there", async () => {
    const h = harness("/app/next/");
    const { container } = mount(<App env={h.env} />);
    await settle();
    const button = one(container, ".r4-app-sidebar .r4-app-new");
    act(() => button.focus());
    click(button);
    expect(typeAhead("Comapre")).toBe(true);
    // The conversation is on screen, its stream is not: still kept.
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
    for (let count = 0; count < 4; count += 1) expect(press(document.activeElement ?? document.body, "Backspace")).toBe(true);
    expect(typeAhead("pare now")).toBe(true);
    await settle();
    expect(keptLine(container).text).toBe("Compare now");
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect(composerOf(container).value).toBe("Compare now");
    expect(document.activeElement).toBe(composerOf(container));
  });

  describe("after a touch", () => {
    const original = window.matchMedia;
    afterEach(() => {
      window.matchMedia = original;
    });

    function touch(target: Element): void {
      act(() => void target.dispatchEvent(new Event("pointerdown", { bubbles: true })));
      click(target);
    }

    test("an existing conversation opened from the home page keeps the on-screen keyboard down; a new chat takes the focus (web-next-persona-03)", async () => {
      window.matchMedia = ((query: string) => ({ matches: query.includes("coarse") })) as unknown as typeof window.matchMedia;
      const { container, h } = await start("/app/next/");
      touch(one(container, 'button[data-sid="s-old"]'));
      await settle();
      liveSource(h, "s-old").emit(new Ops("s-old", { title: "Older work" }).list);
      await settle();
      expect(composerOf(container).disabled).toBe(false);
      expect(document.activeElement).not.toBe(composerOf(container));
      touch(one(container, ".r4-app-sidebar .r4-app-new"));
      await settle();
      liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
      await settle();
      expect(document.activeElement).toBe(composerOf(container));
    });
  });

  test("the Keys overlay keeps its keys when the focus is on the page: Escape closes it and is not counted towards Esc Esc (web-next-rubric-05)", async () => {
    const { container, h } = await conversation("/app/next/s/s1", sessionOps().turn(30, "t2", "long job"));
    const stops = () => h.posts.filter((post) => post.url.endsWith("/venue/stop"));
    for (let round = 0; round < 2; round += 1) {
      click(one(container, ".r4-app-keys-open"));
      // A click on the dialog's text: it takes the focus itself.
      expect(one(container, ".r4-app-keys").getAttribute("tabindex")).toBe("-1");
      act(() => (document.activeElement as HTMLElement).blur());
      expect(document.activeElement).toBe(document.body);
      // No key of the page works behind the dialog.
      press(document.body, "/");
      expect(document.activeElement).toBe(document.body);
      expect(press(document.body, "Tab")).toBe(true);
      expect(document.activeElement).toBe(one(container, ".r4-app-keys-close"));
      act(() => (document.activeElement as HTMLElement).blur());
      expect(press(document.body, "Escape")).toBe(true);
      expect(all(container, ".r4-app-keys")).toHaveLength(0);
      expect(statusOf(container)).toBe("");
    }
    await settle();
    expect(stops()).toHaveLength(0);
  });

  test("? in the empty message box opens the Keys overlay and types nothing; closing gives the focus back to the box", async () => {
    const { container } = await conversation();
    const box = composerOf(container);
    act(() => box.focus());
    expect(press(box, "?")).toBe(true);
    expect(all(container, ".r4-app-keys")).toHaveLength(1);
    expect(box.value).toBe("");
    press(one(container, ".r4-app-keys-close"), "Escape");
    expect(all(container, ".r4-app-keys")).toHaveLength(0);
    expect(document.activeElement).toBe(box);
  });

  test("narrow: Escape closes the drawer from its button, the bar and inside it, and its button has the focus (2027-01-01)", async () => {
    const h = harness("/app/next/", true, hostedMembership("live"));
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    const menu = one(container, "button.r4-app-menu");
    const isOpen = () => one(container, ".r4-app").getAttribute("data-drawer") === "open";
    for (const place of ["button.r4-app-menu", "select.r4-app-project", ".r4-app-filter", 'button[data-sid="s-old"]']) {
      click(menu);
      expect(isOpen()).toBe(true);
      const control = one(container, place);
      act(() => control.focus());
      expect(press(control, "Escape"), place).toBe(true);
      expect(isOpen(), place).toBe(false);
      expect(document.activeElement, place).toBe(menu);
    }
    // Closed: the key on the button is the button's.
    expect(press(menu, "Escape")).toBe(false);
  });

  test("narrow: an Escape that closes the open account menu leaves the drawer open", async () => {
    const h = harness("/app/next/");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    click(one(container, "button.r4-app-menu"));
    const account = one(container, "details.r4-app-account") as HTMLDetailsElement;
    account.open = true;
    press(one(account, "summary"), "Escape");
    expect(account.open).toBe(false);
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("open");
  });

  test("narrow: Escape after Ctrl+K closes the drawer and gives the focus back to the message box, not to the page (web-next-rubric-36)", async () => {
    const h = harness("/app/next/s/s1");
    h.env.narrow = () => true;
    const { container } = mount(<App env={h.env} />);
    await settle();
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const box = composerOf(container);
    act(() => box.focus());
    press(box, "k", { ctrl: true });
    const filter = one(container, ".r4-app-filter");
    expect(document.activeElement).toBe(filter);
    press(filter, "Escape");
    expect(one(container, ".r4-app").getAttribute("data-drawer")).toBe("closed");
    expect(document.activeElement).toBe(box);
    // From the page: the message box, since nothing had the focus.
    press(document.body, "k", { ctrl: true });
    press(filter, "Escape");
    expect(document.activeElement).toBe(box);
  });
});

describe("the list of conversations (UX review 2026-12-30)", () => {
  type Row = { session_id: string; name: string; state: string; updated_at: number };

  /** The app with the server's list answered by `list()`. */
  async function startWith(path: string, list: (url: string) => ReturnType<ApiFetch>) {
    const h = harness(path);
    const original = h.env.fetch;
    h.env.fetch = (url, init) => (url.startsWith("/gw/companion/sessions?") ? list(url) : original(url, init));
    const mounted = mount(<App env={h.env} />);
    await settle();
    return { ...mounted, h };
  }

  function rows(...list: Row[]): () => ReturnType<ApiFetch> {
    return () => reply(200, { snapshots: list, count: list.length });
  }

  function ongoing(sid: string, updatedAt: number): Row {
    return { session_id: sid, name: `Work ${sid}`, state: "ongoing", updated_at: updatedAt };
  }

  function openStreams(h: Harness): string[] {
    return h.sources.filter((s) => !s.closed).map((s) => /sessions\/([^/]+)\/events/.exec(s.url)?.[1] ?? "").sort();
  }

  test("Archive asks once with the title; only its confirmation sends; the conversation is then found under Archived (web-next-rubric-15)", async () => {
    const { container, h } = await start("/app/next/");
    const posted = h.posts.length;
    const action = one(container, 'button[data-archive-sid="s-old"]');
    action.focus();
    click(action);
    await settle();
    expect(h.posts).toHaveLength(posted);
    const ask = one(container, '[data-ask-archive="s-old"]');
    expect(ask.textContent).toContain("Archive “Older work”?");
    expect(one(container, 'button[data-sid="s-old"]')).toBeDefined();
    // Cancel: nothing sent, the row stays.
    click(one(ask, ".r4-session-ask-cancel"));
    await settle();
    expect(h.posts).toHaveLength(posted);
    expect(document.activeElement).toBe(action);
    confirmArchive(container, "s-old");
    await settle();
    expect(h.posts.slice(posted).map((post) => post.url)).toEqual(["/gw/companion/sessions/s-old/archive"]);
    const notice = one(container, ".r4-app-sidebar-notice");
    expect(one(notice, '[role="status"]').textContent).toBe("Archived “Older work”. It is under Archived at the end of this list.");
    // The row went away with the focus on it: the notice's Dismiss has it now.
    expect(document.activeElement).toBe(one(notice, "button"));
    const group = one(container, 'section[data-group="archived"]');
    expect(all(group, "[data-sid]")).toHaveLength(0);
    click(one(group, "h3 button"));
    expect(one(group, 'button[data-sid="s-old"]').textContent).toBe("Older work");
    expect(all(group, "[data-archive-sid]")).toHaveLength(0);
    expect(all(container, 'section[data-group="recent"]')).toHaveLength(0);
    expect(container.textContent).not.toContain("No conversations yet");
    click(one(notice, "button"));
    expect(all(container, ".r4-app-sidebar-notice")).toHaveLength(0);
    expect(one(container, 'section[data-group="archived"] button[data-sid="s-old"]')).toBeDefined();
  });

  test("a conversation the server lists as archived is under Archived after a reload, and the filter finds it", async () => {
    const stamped = { session_id: "s-gone", name: "Rate limited", state: "stopped", updated_at: 5, archived_at: "2026-12-30T09:00:00+00:00" };
    const { container } = await startWith("/app/next/", () => reply(200, { snapshots: [stamped], count: 1 }));
    expect(all(container, 'button[data-sid="s-gone"]')).toHaveLength(0);
    expect(one(container, 'section[data-group="archived"] h3 button').textContent).toBe("Archived (1)");
    typeInto(one(container, ".r4-app-filter") as HTMLInputElement, "Rate");
    await settle();
    expect(one(container, 'section[data-group="archived"] button[data-sid="s-gone"]').textContent).toBe("Rate limited");
  });

  test("the hosted list leaves archived conversations out: they are asked for, so Archived survives a reload (2027-01-01)", async () => {
    const current = { session_id: "s-old", name: "Older work", state: "stopped", updated_at: 1 };
    const gone = { session_id: "s-gone", name: "Rate limited", state: "archived", updated_at: 5, archived_at: "2026-12-30 09:00:00+00:00" };
    const hosted = (url: string) => rows(...(new URL(url, "http://x").searchParams.get("include_archived") === "true" ? [gone] : [current]))();
    const { container } = await startWith("/app/next/", hosted);
    expect(one(container, 'section[data-group="archived"] h3 button').textContent).toBe("Archived (1)");
    click(one(container, 'section[data-group="archived"] h3 button'));
    expect(one(container, 'section[data-group="archived"] button[data-sid="s-gone"]').textContent).toBe("Rate limited");
    expect(one(container, 'section[data-group="recent"] button[data-sid="s-old"]')).toBeDefined();
  });

  test("archived conversations that cannot be read leave the list as it is", async () => {
    const answer = (url: string) => (url.includes("state=archived") ? reply(500, { detail: "no" }) : rows({ session_id: "s-old", name: "Older work", state: "stopped", updated_at: 1 })());
    const { container } = await startWith("/app/next/", answer);
    expect(one(container, 'button[data-sid="s-old"]')).toBeDefined();
    expect(all(container, 'section[data-group="archived"], .r4-app-list-failed')).toHaveLength(0);
  });

  test("a list that could not be loaded says so and offers Retry; it does not say there are no conversations (web-next-rubric-16)", async () => {
    let fail = true;
    const answer = () => (fail ? reply(500, { detail: "upstream unavailable" }) : rows({ session_id: "s-old", name: "Older work", state: "stopped", updated_at: 1 })());
    const { container } = await startWith("/app/next/", answer);
    const failed = one(container, ".r4-app-sidebar .r4-app-list-failed");
    expect(one(failed, "p").textContent).toBe("The list of conversations could not be loaded.");
    expect(one(failed, "details").textContent).toContain("upstream unavailable");
    expect(all(container, ".r4-app-sidebar .r4-app-empty")).toHaveLength(0);
    expect(all(container, ".r4-app-sidebar-error")).toHaveLength(0);
    expect(one(container, ".r4-app-sidebar").textContent).not.toContain("No conversations yet");
    fail = false;
    const retry = one(failed, "button.r4-app-list-retry");
    retry.focus();
    click(retry);
    await settle();
    expect(all(container, ".r4-app-list-failed")).toHaveLength(0);
    expect(one(container, 'button[data-sid="s-old"]').textContent).toContain("Older work");
    // Retry by keyboard: the box went away with the focus; the first row has it now.
    expect(document.activeElement).toBe(one(container, 'button[data-sid="s-old"]'));
  });

  test("a row that moves to Needs you while it has the focus keeps it (Retry by keyboard, then the look in the background)", async () => {
    let fail = true;
    const { container, h } = await startWith("/app/next/", () => (fail ? reply(500, { detail: "upstream unavailable" }) : rows(ongoing("s-a", 40))()));
    fail = false;
    const retry = one(container, "button.r4-app-list-retry");
    retry.focus();
    click(retry);
    await settle();
    const before = one(container, 'section[data-group="working"] button[data-sid="s-a"]');
    expect(document.activeElement).toBe(before);
    liveSource(h, "s-a").emit(new Ops("s-a", { title: "Fit all stations" }).turn(10, "t1").ask(20, "a1", "Run it?").list);
    await settle();
    const after = one(container, 'section[data-group="needs"] button[data-sid="s-a"]');
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
  });

  test("Retry by keyboard that loads an empty list leaves the focus on the filter field", async () => {
    let fail = true;
    const { container } = await startWith("/app/next/", () => (fail ? reply(500, { detail: "upstream unavailable" }) : rows()()));
    fail = false;
    const retry = one(container, "button.r4-app-list-retry");
    retry.focus();
    click(retry);
    await settle();
    expect(one(container, ".r4-app-sidebar .r4-app-empty").textContent).toBe("No conversations yet");
    expect(document.activeElement).toBe(one(container, ".r4-app-filter"));
  });

  test("a list refused because the sign-in ended offers Sign in, not Retry, and is read again once the server accepts the user", async () => {
    let refused = true;
    let asked = 0;
    // 2027-01-01: once the list is read, the archived conversations are asked
    // for as well (`state=archived`): `asked` counts the list alone.
    const answer = (url: string) => ((asked += url.includes("state=archived") ? 0 : 1), refused) ? reply(401, { error: "Unauthorized" }) : rows({ session_id: "s-old", name: "Older work", state: "stopped", updated_at: 1 })();
    const { container, h } = await startWith("/app/next/s/s1", answer);
    liveSource(h, "s1").emit(sessionOps().list);
    await settle();
    const box = one(container, ".r4-app-sidebar .r4-app-list-failed");
    expect(one(box, "p").textContent).toBe("Sign in again to see your conversations.");
    expect(all(container, ".r4-app-list-retry")).toHaveLength(0);
    expect(container.textContent).not.toContain("could not be loaded");
    click(one(box, "button.r4-app-list-signin"));
    expect(h.assigned).toHaveLength(1);
    // The user signed in in another tab: the next command is accepted.
    refused = false;
    const lists = asked;
    await typeAndSend(container, "go on");
    await settle();
    expect(asked).toBe(lists + 1);
    expect(all(container, ".r4-app-list-failed")).toHaveLength(0);
    expect(one(container, 'button[data-sid="s-old"]').textContent).toContain("Older work");
  });

  test.each([
    [404, "This server cannot archive conversations yet, or it no longer has this one."],
    [405, "This server cannot archive conversations yet."],
    [501, "This server cannot archive conversations yet."],
    [401, "Sign in again, then use Archive."],
    [403, "The server refused it."],
    [502, "Try Archive again."],
  ])("an Archive answered %i says a next step that can work: %s (web-next-rubric-15)", async (status, step) => {
    const { container, h } = await start("/app/next/");
    archiveResponse(h, () => reply(status, { detail: "words of the server" }));
    confirmArchive(container, "s-old");
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).toBe(
      `“Older work” was not archived and is still in the list. ${step} (words of the server)`,
    );
    expect(one(container, 'button[data-sid="s-old"]')).toBeDefined();
  });

  test("an Archive that got no answer says Try Archive again", async () => {
    const { container, h } = await start("/app/next/");
    archiveResponse(h, () => Promise.reject(new TypeError("Failed to fetch")));
    confirmArchive(container, "s-old");
    await settle();
    expect(one(container, ".r4-app-sidebar-error").textContent).toContain("Try Archive again. (");
  });

  test("the list while it is read says Loading, and an empty list says so", async () => {
    const pending = deferred<TestResponse>();
    const { container } = await startWith("/app/next/", () => pending.promise);
    expect(one(container, ".r4-app-sidebar .r4-app-empty").textContent).toBe("Loading conversations…");
    pending.resolve(await reply(200, { snapshots: [], count: 0 }));
    await settle();
    expect(one(container, ".r4-app-sidebar .r4-app-empty").textContent).toBe("No conversations yet");
  });

  /** Fake timers: run what is due within `ms`, and the promises around it. */
  async function tick(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** The app under fake timers, the list answered by `list`. */
  async function startTimed(path: string, list: () => ReturnType<ApiFetch>) {
    const h = harness(path);
    const original = h.env.fetch;
    h.env.fetch = (url, init) => (url.startsWith("/gw/companion/sessions?") ? list() : original(url, init));
    const mounted = mount(<App env={h.env} />);
    await flush();
    await tick(0);
    return { ...mounted, h };
  }

  function setVisibility(state: "visible" | "hidden"): void {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  }

  const WORK = [ongoing("s-a", 40), ongoing("s-b", 30), ongoing("s-c", 20), ongoing("s-d", 10), { session_id: "s-old", name: "Older work", state: "stopped", updated_at: 50 }];

  test("a conversation that waits for the user is under Needs you with its question before it is opened, and no stream is held for it (web-next-persona-10)", async () => {
    vi.useFakeTimers();
    try {
      const { container, h, unmount } = await startTimed("/app/next/", rows(...WORK));
      // The newest at work is looked at first: one stream, not three.
      expect(openStreams(h)).toEqual(["s-a"]);
      expect(one(container, 'section[data-group="working"]').textContent).toContain("Work s-a");
      liveSource(h, "s-a").emit(new Ops("s-a", { title: "Fit all stations" }).turn(10, "t1").ask(20, "a1", "Run shell command: python src/fit.py").list);
      await tick(0);
      const row = () => one(container, 'section[data-group="needs"] button[data-sid="s-a"]');
      expect(one(container, 'section[data-group="needs"] h3').textContent).toBe("Needs you");
      expect(one(row(), ".r4-session-counts").textContent).toContain("1 needs you");
      expect(one(row(), ".r4-session-question").textContent).toBe("Run shell command: python src/fit.py");
      // Its state arrived: the stream is closed and the next one is looked at.
      await tick(500);
      expect(openStreams(h)).toEqual(["s-b"]);
      liveSource(h, "s-b").emit(new Ops("s-b", { title: "Work s-b" }).list);
      await tick(500);
      expect(openStreams(h)).toEqual(["s-c"]);
      liveSource(h, "s-c").emit(new Ops("s-c", { title: "Work s-c" }).list);
      await tick(500);
      // At rest the page holds no stream (Home), and the row keeps what was found.
      expect(openStreams(h)).toEqual([]);
      expect(h.sources.some((source) => source.url.includes("/s-d/") || source.url.includes("/s-old/"))).toBe(false);
      expect(one(row(), ".r4-session-question").textContent).toBe("Run shell command: python src/fit.py");
      expect(h.pushed).toEqual([]);
      expect(h.titles.at(-1)).toBe("(1) R4");
      // Opening it: its stream, and a look at the one that is new among the three.
      click(row());
      await tick(0);
      expect(openStreams(h)).toEqual(["s-a", "s-d"]);
      await tick(8000);
      // At rest with a conversation open: one stream.
      expect(openStreams(h)).toEqual(["s-a"]);
      unmount();
      expect(openStreams(h)).toEqual([]);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  test("the conversations are looked at again every 30 s, and not while the page is hidden", async () => {
    vi.useFakeTimers();
    try {
      const { h } = await startTimed("/app/next/", rows(ongoing("s-a", 40)));
      liveSource(h, "s-a").emit(new Ops("s-a", { title: "Work s-a" }).list);
      await tick(500);
      expect(openStreams(h)).toEqual([]);
      await tick(30_000);
      expect(openStreams(h)).toEqual(["s-a"]);
      liveSource(h, "s-a").emit([]);
      await tick(500);
      expect(openStreams(h)).toEqual([]);
      const looks = h.sources.length;
      setVisibility("hidden");
      await tick(120_000);
      expect(h.sources).toHaveLength(looks);
      setVisibility("visible");
      await tick(0);
      expect(openStreams(h)).toEqual(["s-a"]);
    } finally {
      setVisibility("visible");
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("the first screen (UX review 2026-12-30, web-next-rubric-24, web-next-persona-15)", () => {
  /** An account without any conversation. */
  function emptyAccount(narrow: boolean): Harness {
    const h = harness("/app/next/");
    const original = h.env.fetch;
    h.env.fetch = (url, init) =>
      init.method !== "POST" && url !== "/auth/session" ? reply(200, { snapshots: [], count: 0 }) : original(url, init);
    h.env.narrow = () => narrow;
    return h;
  }

  test("an empty account: what R4 is for, example requests, and one New conversation button", async () => {
    const h = emptyAccount(false);
    const { container } = mount(<App env={h.env} />);
    await settle();
    const home = one(container, ".r4-app-home");
    expect(one(home, "h1").textContent).toBe("What do you want to work on?");
    expect(one(home, ".r4-app-home-purpose").textContent).toContain("R4 is an assistant for research work.");
    expect(all(home, "button.r4-app-example").map((button) => button.textContent)).toEqual([...EXAMPLE_REQUESTS]);
    // The list is beside the page: its button is the only one, and the page says where it is.
    expect(all(container, "button.r4-app-new")).toHaveLength(1);
    expect(all(home, "button.r4-app-new")).toHaveLength(0);
    expect(home.textContent).toContain("New conversation at the top of the list");
    expect(home.textContent).not.toMatch(/on the left|Pick a/);
    expect(one(container, ".r4-app-sidebar .r4-app-empty").textContent).toBe("No conversations yet");
  });

  test("narrow: nothing is 'on the left'; the page has the New conversation button and names Menu", async () => {
    const h = emptyAccount(true);
    const { container } = mount(<App env={h.env} />);
    await settle();
    const home = one(container, ".r4-app-home");
    expect(one(home, "button.r4-app-new").textContent).toBe("New conversation");
    expect(home.textContent).toContain("Your earlier conversations are under Menu.");
    expect(home.textContent).not.toMatch(/on the left|top of the list/);
    click(one(home, "button.r4-app-new"));
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
  });

  test("an example starts a conversation with its words in the message box, and sends nothing", async () => {
    const h = emptyAccount(false);
    const { container } = mount(<App env={h.env} />);
    await settle();
    click(all(container, "button.r4-app-example")[1]!);
    await settle();
    expect(h.pushed).toEqual(["/app/next/s/s-new"]);
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    const box = one(container, 'textarea[aria-label="Message"]') as HTMLTextAreaElement;
    expect(box.value).toBe(EXAMPLE_REQUESTS[1]);
    expect(h.posts.map((post) => post.url)).toEqual(["/gw/companion/sessions", "/gw/companion/sessions/s-new/venue/start"]);
    expect(h.posts.some((post) => post.url.endsWith("/queue"))).toBe(false);
  });

  test("an example whose conversation could not be started is kept and goes into the next one", async () => {
    const h = emptyAccount(false);
    const { container } = mount(<App env={h.env} />);
    await settle();
    const restore = commandResponse(h, "/companion/sessions", () => reply(500, { detail: "boom" }));
    click(all(container, "button.r4-app-example")[0]!);
    await settle();
    expect(one(container, ".r4-app-home .r4-app-alert-text").textContent).toContain("A new conversation could not be started");
    expect(one(container, ".r4-app-kept-text").textContent).toBe(EXAMPLE_REQUESTS[0]);
    restore();
    click(one(container, ".r4-app-sidebar .r4-app-new"));
    await settle();
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect((one(container, 'textarea[aria-label="Message"]') as HTMLTextAreaElement).value).toBe(EXAMPLE_REQUESTS[0]);
  });

  test("an example that could not be started gives way to the example pressed next, and is called a request, not typed text", async () => {
    const h = emptyAccount(false);
    const { container } = mount(<App env={h.env} />);
    await settle();
    const restore = commandResponse(h, "/companion/sessions", () => reply(500, { detail: "boom" }));
    click(all(container, "button.r4-app-example")[1]!);
    await settle();
    // A line of the page above the home page's heading, not over it.
    const line = one(container, ".r4-app-centre > .r4-app-kept");
    expect(line.dataset.held).toBe("true");
    expect(line.nextElementSibling?.className).toBe("r4-app-home");
    expect(one(line, '[role="status"]').textContent).toBe(
      "Your request is kept. It will be in the message box of the next conversation you open:",
    );
    expect(one(line, ".r4-app-kept-text").textContent).toBe(EXAMPLE_REQUESTS[1]);
    restore();
    click(all(container, "button.r4-app-example")[2]!);
    await settle();
    liveSource(h, "s-new").emit(new Ops("s-new", { title: "" }).list);
    await settle();
    expect((one(container, 'textarea[aria-label="Message"]') as HTMLTextAreaElement).value).toBe(EXAMPLE_REQUESTS[2]);
    expect(one(container, ".r4-app-kept").dataset.held).toBe("false");
  });

  test("signed out: what the service is, which account to use, and the Sign in button", async () => {
    const { container } = await start("/app/next/", false);
    const gate = one(container, ".r4-app-gate");
    expect(one(gate, "h1").textContent).toBe("R4 Workspace");
    expect(one(gate, ".r4-app-gate-purpose").textContent).toContain("R4 is an assistant for research work");
    expect(one(gate, ".r4-app-gate-account").textContent).toBe("Sign in with your institute account.");
    expect(one(gate, "button").className).toBe("r4-app-signin");
  });
});
