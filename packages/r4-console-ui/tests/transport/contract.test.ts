/**
 * The browser side of contracts/web/v1/routes.json (the web join,
 * 2026-11-27): every command example maps to its route's method and path
 * and to the exact body, the unserved ones to no request, and the events
 * URL to the contract's resume query. The Python side is
 * r4/tests/test_web_route_contract.py on the same file.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import { commandRequest, eventsUrl } from "../../src/transport/routes";
import type { Command } from "../../src/types";

interface Route {
  name: string;
  method: string;
  path: string;
  hosted: "served" | "planned";
  local: "served" | "planned";
}

interface Contract {
  base: string;
  events: { route: string; resume_query: string; reset_event: string; end_event: string };
  routes: Route[];
  commands: { command: Command; route: string; url: string; body: Record<string, unknown> }[];
  unserved: Command[];
}

const contract = JSON.parse(
  readFileSync(resolve(__dirname, "../../../../contracts/web/v1/routes.json"), "utf8"),
) as Contract;

function route(name: string): Route {
  const found = contract.routes.find((entry) => entry.name === name);
  if (!found) throw new Error(`no route ${name}`);
  return found;
}

/** `path` with each `{name}` replaced by `[^/]+`, anchored. */
function pattern(path: string): RegExp {
  return new RegExp(`^${path.replace(/\{[a-z]+\}/g, "[^/]+")}$`);
}

describe("contracts/web/v1/routes.json", () => {
  test("route names are unique and every path is base-relative", () => {
    const names = contract.routes.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of contract.routes) expect(entry.path.startsWith("/sessions")).toBe(true);
  });

  test.each(contract.commands.map((example) => [example.command.kind, example] as const))(
    "%s goes to its route with the contract's body",
    (_kind, example) => {
      const request = commandRequest(contract.base, example.command);
      const target = route(example.route);
      expect(request?.method).toBe(target.method);
      expect(request?.url).toBe(contract.base + example.url);
      expect(example.url).toMatch(pattern(target.path));
      expect(request?.body).toEqual(example.body);
    },
  );

  test("every POST route the client builds is in an example", () => {
    const covered = new Set(contract.commands.map((example) => example.route));
    // Served routes the browser client has no command for yet.
    const notBuilt = new Set(["session.queue", "venue.pause", "venue.resume"]);
    const posts = contract.routes.filter((entry) => entry.method === "POST" && !notBuilt.has(entry.name));
    for (const entry of posts) expect(covered.has(entry.name)).toBe(true);
    expect(covered.has("session.queue")).toBe(true);
  });

  test("an unserved command makes no request", () => {
    for (const command of contract.unserved) expect(commandRequest(contract.base, command)).toBeUndefined();
  });

  test("the events URL is the events route with the resume query", () => {
    const events = route(contract.events.route);
    expect(events.method).toBe("GET");
    const url = eventsUrl(contract.base, "s1", 4);
    expect(url).toBe(`${contract.base}/sessions/s1/events?${contract.events.resume_query}=4`);
    expect(url.slice(contract.base.length).split("?")[0]).toMatch(pattern(events.path));
  });
});
