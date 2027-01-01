// @ts-expect-error -- the test runner supplies bun:test without a package import.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { forgetProjects, lastProjects, listMyProjects, parseProjects } from "./projects";

const realFetch = globalThis.fetch;
let calls: Array<{ path: string; headers: Headers }>;
let answers: Array<() => Response>;

beforeEach(() => {
  calls = [];
  answers = [];
  forgetProjects();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === "r4_project_id" ? "not-mine" : null) },
  });
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({ path, headers: new Headers(init?.headers) });
    return (answers.shift() ?? (() => new Response("{}", { status: 200 })))();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const ANSWER = {
  status: "ok",
  memberships: ["seismo-lab", "default", " "],
  projects: [
    { project_id: "seismo-lab", name: "Seismology lab" },
    { project_id: "old", name: "Closed", retired_at: "2026-01-01T00:00:00Z" },
    { project_id: "scratch", name: "" },
    { name: "no id" },
    null,
  ],
  count: 4,
};

test("the choices are the owned rows and the memberships, each once, by id", () => {
  expect(parseProjects(ANSWER)).toEqual([
    { id: "default", name: "" },
    { id: "scratch", name: "" },
    { id: "seismo-lab", name: "Seismology lab" },
  ]);
});

test("an answer without lists gives no choices", () => {
  expect(parseProjects({ status: "ok", standing_only: true })).toEqual([]);
  expect(parseProjects(null)).toEqual([]);
  expect(parseProjects({ projects: "x", memberships: 3 })).toEqual([]);
});

test("one request serves every caller, and names no project", async () => {
  answers.push(() => Response.json(ANSWER));
  const [first, second] = await Promise.all([listMyProjects(1000), listMyProjects(2000)]);
  expect(first).toBe(second);
  expect(first.map((choice) => choice.id)).toEqual(["default", "scratch", "seismo-lab"]);
  expect(calls.map((call) => call.path)).toEqual(["/gw/projects"]);
  // The selected project may refuse the person: the list must not depend on it.
  expect(calls[0].headers.has("X-Project-ID")).toBe(false);
});

test("the answer is asked again after a minute, and after another person signs in", async () => {
  await listMyProjects(1000);
  await listMyProjects(1000 + 59_000);
  expect(calls).toHaveLength(1);
  await listMyProjects(1000 + 61_000);
  expect(calls).toHaveLength(2);
  forgetProjects();
  await listMyProjects(1000 + 62_000);
  expect(calls).toHaveLength(3);
});

test("a failed request is thrown with the server's words and asked again next time", async () => {
  answers.push(() => new Response(JSON.stringify({ detail: "upstream unavailable" }), { status: 503 }));
  await expect(listMyProjects(1000)).rejects.toThrow("upstream unavailable");
  answers.push(() => Response.json(ANSWER));
  expect(await listMyProjects(1500)).toHaveLength(3);
  expect(calls).toHaveLength(2);
});

test("how the last request ended is remembered, so the next page starts with the same control", async () => {
  expect(lastProjects()).toBeNull();
  answers.push(() => new Response("{}", { status: 404 }));
  await expect(listMyProjects(1000)).rejects.toThrow();
  expect(lastProjects()).toBe("unavailable");
  // Still asked again, and the list replaces the memory once it is here.
  answers.push(() => Response.json(ANSWER));
  await listMyProjects(1500);
  expect(calls).toHaveLength(2);
  expect((lastProjects() as Array<{ id: string }>).map((choice) => choice.id)).toEqual(["default", "scratch", "seismo-lab"]);
  forgetProjects();
  expect(lastProjects()).toBeNull();
});
