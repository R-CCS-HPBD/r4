/**
 * Two tabs of the app on one HTTP/1.1 origin (UX review 2026-12-30,
 * web-next-persona-10, review repair). A browser gives one origin six
 * connections over HTTP/1.1 (`r4 web`): when each tab held the streams of
 * the conversations it marks in the list, two tabs used all six, a third
 * could not load, and a message that was sent went nowhere with no word.
 *
 * Streams that stay open are needed to see that, so `/auth` and `/gw` are
 * answered by a small HTTP/1.1 server of this spec on 127.0.0.1 (a
 * fulfilled route ends its stream at once). Hermetic: nothing else is
 * reached.
 */

import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { type Page, expect, test } from "@playwright/test";

import { BUILT_APP_URL } from "../../playwright.config";

test.use({ baseURL: BUILT_APP_URL });

const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
const SIDS = ["s-one", "s-two", "s-three", "s-four", "s-five"];
const SESSION = { user_id: "u-17", email: "ada@example.org", is_admin: false, project_id: "p-alpha", project_memberships: ["p-alpha"], membership_mode: "token", expires_at: null };

function snapshot(sid: string): Record<string, unknown>[] {
  const at = (seq: number) => ({ v: 1, sid, seq, at: T0 + seq });
  const session = { id: sid, project: "demo", title: `Work ${sid}`, venue: "local", model: "test-model", mode: "chat", state: "working", ctxPct: 0, detail: "full" };
  const options = [{ id: "once", label: "Yes, once" }, { id: "reject", label: "No" }];
  return [
    { ...at(1), op: "session.snapshot", session, turns: [], tasks: [], asks: [], artifacts: [] },
    { ...at(2), op: "turn.open", turn: { id: "t1", user: "go on" } },
    { ...at(3), op: "ask.open", ask: { id: "approval:1", kind: "approval", prompt: `Run the step of ${sid}?`, options, allowNote: false } },
  ];
}

interface Backend {
  server: Server;
  port: number;
  /** Streams open now, by session. */
  streams: string[];
  /** The most streams that were open at one time. */
  peak: number;
  posts: string[];
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/** A stream that stays open until the browser closes it. */
function stream(backend: Backend, sid: string, request: IncomingMessage, response: ServerResponse): void {
  backend.streams.push(sid);
  backend.peak = Math.max(backend.peak, backend.streams.length);
  request.on("close", () => void backend.streams.splice(backend.streams.indexOf(sid), 1));
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.write(snapshot(sid).map((op) => `data: ${JSON.stringify(op)}\n\n`).join(""));
}

function answer(backend: Backend, request: IncomingMessage, response: ServerResponse): void {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (path.startsWith("/auth/")) return json(response, SESSION);
  if (request.method === "POST") {
    backend.posts.push(path);
    return json(response, {});
  }
  const sid = /\/sessions\/([^/]+)\/events$/.exec(path)?.[1];
  if (sid !== undefined) return stream(backend, sid, request, response);
  const snapshots = SIDS.map((item, index) => ({ session_id: item, name: `Work ${item}`, state: "ongoing", venue: "local", updated_at: Math.floor(T0 / 1000) - index, archived_at: "" }));
  return json(response, { snapshots, count: snapshots.length });
}

async function startBackend(): Promise<Backend> {
  const backend: Backend = { server: createServer(), port: 0, streams: [], peak: 0, posts: [] };
  backend.server.on("request", (request, response) => answer(backend, request, response));
  await new Promise<void>((resolve) => backend.server.listen(0, "127.0.0.1", resolve));
  backend.port = (backend.server.address() as AddressInfo).port;
  return backend;
}

/** The page's `/auth` and `/gw` requests go to the backend, each on a
 * connection of the browser's own (so its limit per origin holds). */
async function wire(page: Page, backend: Backend): Promise<void> {
  const forward = (pattern: string) =>
    page.route(pattern, (route) => {
      const url = new URL(route.request().url());
      return route.continue({ url: `http://127.0.0.1:${backend.port}${url.pathname}${url.search}` });
    });
  await forward("**/auth/**");
  await forward("**/gw/**");
}

/** The page shows its conversation and has marked the others in the list. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByRole("group", { name: /^Approval needed/ })).toBeVisible();
  await expect(page.locator('.r4-app-sidebar section[data-group="needs"] .r4-session-title')).toHaveCount(4);
}

test("two tabs leave the browser its connections: a tab at rest holds one stream, and a message is sent", async ({ browser }) => {
  const backend = await startBackend();
  const context = await browser.newContext({ baseURL: BUILT_APP_URL, viewport: { width: 1440, height: 900 } });
  try {
    const first = await context.newPage();
    await wire(first, backend);
    await first.goto("/app/next/s/s-one");
    await settled(first);
    // At rest: the stream of the conversation on screen, and no other.
    await expect.poll(() => [...backend.streams].sort()).toEqual(["s-one"]);

    const second = await context.newPage();
    await wire(second, backend);
    await second.goto("/app/next/s/s-one");
    await settled(second);
    await expect.poll(() => [...backend.streams].sort()).toEqual(["s-one", "s-one"]);
    // Never more than a tab's own stream and one look at a time for each tab.
    expect(backend.peak).toBeLessThanOrEqual(4);

    // The first tab can still talk to the server: its answer goes out.
    await first.bringToFront();
    await first.getByRole("group", { name: /^Approval needed/ }).getByRole("button", { name: /Yes, once/ }).click();
    await expect.poll(() => backend.posts, { timeout: 5000 }).toContainEqual(expect.stringMatching(/\/sessions\/s-one\/approvals\/[^/]+\/decision$/));

    // And a third tab still loads.
    const third = await context.newPage();
    await wire(third, backend);
    await third.goto("/app/next/", { timeout: 10_000 });
    await expect(third.locator('.r4-app-sidebar [data-sid="s-one"]')).toBeVisible();
  } finally {
    await context.close();
    backend.server.closeAllConnections();
    await new Promise((resolve) => backend.server.close(resolve));
  }
});
