/**
 * The app end to end in jsdom (plan section 5 MVP): sign-in gate, deep
 * links, the op stream, the Ask card, the composer, New chat, the Task
 * panel and Sign out, over test doubles of fetch and EventSource.
 */

import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { App } from "../../src/App";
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
  addEventListener(): void {}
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
    expect(one(container, ".r4-app-membership").textContent).toContain("token fallback");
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
