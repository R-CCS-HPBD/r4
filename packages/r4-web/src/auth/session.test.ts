// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { endSession, loadSession, loginHref } from "./session";

const originals = ["fetch", "localStorage"].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
const LOGGED_OUT = { status: "unauthenticated", user: null };
const UNCONFIRMED = { status: "unconfirmed", user: null };
const ALICE = { user_id: "alice", email: "alice@example.org", is_admin: true };

let stored: Map<string, string>;
let calls: { path: string; init: RequestInit }[];

/** The edge: `answer` gets the Authorization header, or null. */
function edge(answer: (bearer: string | null) => Response) {
  const fake = async (path: string, init: RequestInit = {}) => {
    calls.push({ path, init });
    return answer(new Headers(init.headers).get("Authorization"));
  };
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: fake });
}

beforeEach(() => {
  stored = new Map();
  calls = [];
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
});

afterEach(() => {
  for (const [name, original] of originals) {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe("loadSession", () => {
  test("asks the edge with the browser's cookie only", async () => {
    edge(() => Response.json(ALICE));
    expect(await loadSession()).toEqual({
      status: "authenticated",
      user: { id: "alice", name: "alice@example.org", email: "alice@example.org", admin: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/auth/session");
    expect(calls[0].init.credentials).toBe("same-origin");
    expect([...new Headers(calls[0].init.headers).keys()]).toEqual(["accept"]);
  });

  test("names a person without an email by the user id", async () => {
    edge(() => Response.json({ user_id: "bob", email: "" }));
    expect((await loadSession()).user).toEqual({ id: "bob", name: "bob", email: "", admin: false });
  });

  test("401 is logged out", async () => {
    edge(() => new Response("{}", { status: 401 }));
    expect(await loadSession()).toEqual(LOGGED_OUT);
  });

  for (const [name, answer] of Object.entries({
    "a refusal": () => new Response("{}", { status: 403 }),
    "a failure": () => new Response("", { status: 503 }),
    "a page": () => new Response("<html>"),
    "an answer without a user": () => Response.json(null),
    "no answer": () => { throw new TypeError("network"); },
  })) {
    test(`${name} is not a logout`, async () => {
      edge(answer);
      expect(await loadSession()).toEqual(UNCONFIRMED);
    });
  }

  test("a stored development token goes first, as in every gateway request", async () => {
    stored.set("r4_jwt_token", "dev");
    edge((bearer) => Response.json({ user_id: bearer ?? "cookie" }));
    expect((await loadSession()).user?.id).toBe("Bearer dev");
    expect(stored.has("r4_jwt_token")).toBe(true);
  });

  test("a rejected token gives way to a good cookie", async () => {
    stored.set("r4_jwt_token", "old");
    edge((bearer) => (bearer ? new Response("{}", { status: 401 }) : Response.json(ALICE)));
    expect((await loadSession()).user?.id).toBe("alice");
    expect(stored.has("r4_jwt_token")).toBe(false);
  });

  test("a rejected token stays when there is no cookie session", async () => {
    stored.set("r4_jwt_token", "old");
    edge(() => new Response("{}", { status: 401 }));
    expect(await loadSession()).toEqual(LOGGED_OUT);
    expect(stored.has("r4_jwt_token")).toBe(true);
  });
});

describe("endSession", () => {
  test("posts to the edge's logout and forgets the stored token", async () => {
    stored.set("r4_jwt_token", "dev");
    edge(() => new Response(null, { status: 204 }));
    expect(await endSession()).toEqual(LOGGED_OUT);
    expect(calls.map(({ path, init }) => [init.method, path])).toEqual([["POST", "/auth/logout"]]);
    expect(stored.has("r4_jwt_token")).toBe(false);
  });

  test("does not claim a logout the edge refused or did not answer", async () => {
    edge(() => new Response("{}", { status: 403 }));
    expect(await endSession()).toEqual(UNCONFIRMED);
    edge(() => { throw new TypeError("network"); });
    expect(await endSession()).toEqual(UNCONFIRMED);
  });
});

test("the login link keeps the whole return path in one parameter", () => {
  const path = "/app/media/review?bucket=b&key=runs%2Fclip.mp4";
  const link = new URL(loginHref(path), "https://edge.example");
  expect(link.pathname).toBe("/auth/web-login");
  expect([...link.searchParams]).toEqual([["redirect_to", path]]);
});
