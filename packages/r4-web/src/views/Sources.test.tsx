// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";

declare const require: { (id: string): any; resolve(id: string): string };

function loadReact(): typeof import("react") {
  try {
    require.resolve("react");
  } catch {
    const { env } = (globalThis as unknown as { Bun: { env: Record<string, string> } }).Bun;
    return require(`${env.HOME}/.bun/install/cache/react@19.1.0@@@1`);
  }
  return require("react");
}

const react = loadReact();

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

let slots: unknown[] = [];
let cursor = 0;

function useState<T>(initial: T) {
  const index = cursor++;
  slots[index] ??= initial;
  const set = (next: T | ((previous: T) => T)) => {
    slots[index] = typeof next === "function"
      ? (next as (previous: T) => T)(slots[index] as T)
      : next;
  };
  return [slots[index] as T, set] as const;
}

function useRef<T>(initial: T) {
  const index = cursor++;
  slots[index] ??= { current: initial };
  return slots[index] as { current: T };
}

interface Call {
  path: string;
  method: string;
  body: any;
}
let calls: Call[] = [];
let answers: Record<string, [number, unknown]> = {};

mock.module("react", () => ({ ...react, useState, useRef }));
mock.module("../companion/gateway", () => ({
  gatewayFetch: async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ path, method, body: init.body ? JSON.parse(String(init.body)) : null });
    const [status, body] = answers[`${method} ${path}`] ?? [404, { message: "not found" }];
    return new Response(JSON.stringify(body), { status });
  },
}));

const { Sources } = await import("./Sources");

const SERVER = {
  id: "src-0123456789abcdef", name: "camera", kind: "webdav", scope: "user", lane: "server",
  base_url: "https://files.site-a.example/dav", root_path: "/", has_credential: true,
};
const CLIENT = { ...SERVER, id: "src-fedcba9876543210", name: "lab", lane: "client", root_path: "/a;b" };
const SECRET = "test-only-source-secret";

/** Every element of the rendered pane, components expanded. */
function elements(value: unknown): TestElement[] {
  if (typeof value !== "object" || value === null || !("props" in value)) return [];
  const element = value as TestElement;
  if (typeof element.type === "function") {
    return elements((element.type as (props: unknown) => unknown)(element.props));
  }
  const children = react.Children.toArray(element.props.children as ReactNode);
  return [element, ...children.flatMap(elements)];
}

function render(): TestElement[] {
  cursor = 0;
  return elements(Sources());
}

function find(label: string): TestElement {
  const all = render();
  const found = all.find(({ props }) => props["aria-label"] === label)
    ?? all.find(({ props }) => props.children === label);
  if (!found) throw new Error(`no element ${label}`);
  return found;
}

const click = (label: string) => find(label).props.onClick();
const type = (label: string, value: string) => find(label).props.onChange({ target: { value } });
const submit = (label: string) => find(label).props.onSubmit({ preventDefault() {} });
const alertText = () => render().find(({ props }) => props.role === "alert")?.props.children;

beforeEach(() => {
  slots = [];
  calls = [];
  answers = {
    "GET /gw/sources": [200, { sources: [SERVER, CLIENT] }],
    [`GET /gw/sources/${SERVER.id}/tree?path=`]: [200, { entries: [
      { name: "day 1", path: "day 1", is_dir: true, size: null },
      { name: "a.mp4", path: "a.mp4", is_dir: false, size: 3 },
    ] }],
  };
});

describe("media Sources tab", () => {
  test("sends a credential once and keeps it nowhere", async () => {
    answers["POST /gw/sources"] = [409, { message: "host not allowed on this server" }];
    type("Source name", "camera");
    type("WebDAV address", SERVER.base_url);
    type("Sign-in", "password");
    type("Source user name", "ana");
    type("Source password", SECRET);
    expect(find("Source password").props.type).toBe("password");
    const pending = submit("Connect a source");
    expect(JSON.stringify(slots)).not.toContain(SECRET);
    await pending;

    expect(calls).toHaveLength(1);
    expect(calls[0].path).not.toContain(SECRET);
    expect(calls[0].body.credential).toEqual({ username: "ana", password: SECRET });
    expect(calls[0].body.lane).toBe("server");
    expect(JSON.stringify(slots)).not.toContain(SECRET);
    expect(alertText()).toBe("host not allowed on this server");
  });

  test("lists the other sources too after connecting one", async () => {
    const added = { ...SERVER, id: "src-00000000000000aa", name: "scope" };
    answers["POST /gw/sources"] = [201, { source: added }];
    answers["GET /gw/sources"] = [200, { sources: [SERVER, CLIENT, added] }];
    await submit("Connect a source"); // the list was never shown
    for (const name of ["camera", "lab", "scope"]) find(`Disconnect ${name}`);
    expect(find("Show sources").props.disabled).toBe(false);

    answers["POST /gw/sources"] = [201, { source: { ...added, id: "src-00000000000000bb", name: "probe" } }];
    await submit("Connect a source"); // a list on screen only grows
    find("Disconnect camera");
    find("Disconnect probe");
    expect(calls.map(({ method }) => method)).toEqual(["POST", "GET", "POST"]);
  });

  test("offers a client-lane source as the CLI relay only", async () => {
    await click("Show sources");
    const code = render().find(({ type: tag }) => tag === "code");
    expect(code?.props.children).toBe(
      `r4 sources pull ${CLIENT.base_url} '/a;b' --source-id ${CLIENT.id}`,
    );
    expect(() => find("Browse lab")).toThrow();
  });

  test("shows the server's message when no worker answers", async () => {
    const message = "server lane not available: no transfer worker answers";
    answers[`GET /gw/sources/${SERVER.id}/tree?path=`] = [503, { message }];
    await click("Show sources");
    await click("Browse camera");
    expect(alertText()).toBe(message);
  });

  test("imports the chosen files and names the job", async () => {
    answers[`POST /gw/sources/${SERVER.id}/import`] = [202, { job_id: "job-1", files: 1 }];
    await click("Show sources");
    await click("Browse camera");
    expect(find("Import chosen files").props.disabled).toBe(true);
    find("Choose a.mp4").props.onChange();
    type("Destination bucket", "my-bucket");
    await submit("Import files");
    expect(calls.at(-1)?.body).toEqual({ paths: ["a.mp4"], bucket: "my-bucket", prefix: "" });
    expect(find("job-1").type).toBe("code");
    expect(render().some(({ props }) => props.href === "/app/jobs")).toBe(true);
  });

  test("attaches a durable input batch id to an import", async () => {
    answers[`POST /gw/sources/${SERVER.id}/import`] = [202, { job_id: "job-1", files: 1 }];
    await click("Show sources");
    await click("Browse camera");
    find("Choose a.mp4").props.onChange();
    type("Destination bucket", "my-bucket");
    type("Durable input batch id (optional)", "batch-123");
    await submit("Import files");
    expect(calls.at(-1)?.body).toEqual({
      paths: ["a.mp4"], bucket: "my-bucket", prefix: "", batch_id: "batch-123",
    });
  });

  test("drops an answer that arrives after the pane moved on", async () => {
    const first = click("Show sources");
    answers["GET /gw/sources"] = [200, { sources: [CLIENT] }];
    await Promise.all([first, click("Show sources")]);
    expect(() => find("Browse camera")).toThrow();
  });
});
