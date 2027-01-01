// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterEach, expect, test } from "bun:test";
import { accountFetch, gatewayFetch, SESSION_CHECK_EVENT } from "./gateway";

const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;

function answerWith(status: number): string[] {
  const events: string[] = [];
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { dispatchEvent: (event: Event) => events.push(event.type) },
  });
  globalThis.fetch = (async () => new Response("{}", { status })) as unknown as typeof fetch;
  return events;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.defineProperty(globalThis, "window", { configurable: true, value: realWindow });
});

test("a 401 answer asks the login state who is signed in, and is still returned", async () => {
  const events = answerWith(401);
  const answer = await gatewayFetch("/gw/jobs");
  expect(answer.status).toBe(401);
  expect(events).toEqual([SESSION_CHECK_EVENT]);
});

test("other answers, a project's refusal included, ask nothing", async () => {
  for (const status of [200, 403, 404, 502]) {
    const events = answerWith(status);
    await gatewayFetch("/gw/jobs");
    expect(events).toEqual([]);
  }
});

test("a request for what is the person's asks who is signed in on a 401 as well", async () => {
  const events = answerWith(401);
  const answer = await accountFetch("/gw/projects");
  expect(answer.status).toBe(401);
  expect(events).toEqual([SESSION_CHECK_EVENT]);
});
