// Bun provides this built-in module at runtime; r4-web has no Bun type dependency.
// @ts-expect-error -- the test runner supplies bun:test without a package import.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { gatewayFetch } from "./gateway";
import {
  DEFAULT_PROJECT_ID,
  PROJECT_STORAGE_KEY,
  getSelectedProject,
  setSelectedProject,
} from "./project";

type FetchCall = {
  input: string | URL | Request;
  init?: RequestInit;
};

const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

let cookie = "";
let storage: Storage;
let calls: FetchCall[];

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

function restoreGlobal(name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}

function headersFor(call: FetchCall | undefined): Headers {
  return new Headers(call?.init?.headers);
}

describe("companion project selection and gateway requests", () => {
  beforeEach(() => {
    cookie = "";
    storage = makeStorage();
    calls = [];
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        get cookie() {
          return cookie;
        },
      },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storage,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ input, init });
        return new Response("ok");
      },
    });
  });

  afterEach(() => {
    restoreGlobal("fetch", originalFetch);
    restoreGlobal("document", originalDocument);
    restoreGlobal("localStorage", originalStorage);
  });

  test("uses the default project and the cookie bearer token", async () => {
    cookie = "r4_jwt=cookie-token";
    storage.setItem("r4_jwt_token", "storage-token");

    await gatewayFetch("/gw/models");

    expect(calls).toHaveLength(1);
    const headers = headersFor(calls[0]);
    expect(headers.get("Authorization")).toBe("Bearer cookie-token");
    expect(headers.get("X-Project-ID")).toBe(DEFAULT_PROJECT_ID);
  });

  test("retains the stored bearer token fallback", async () => {
    storage.setItem("r4_jwt_token", "storage-token");

    await gatewayFetch("/gw/jobs");

    expect(headersFor(calls[0]).get("Authorization")).toBe("Bearer storage-token");
    expect(headersFor(calls[0]).get("X-Project-ID")).toBe(DEFAULT_PROJECT_ID);
  });

  test("persists an explicit selection for later gateway calls", async () => {
    setSelectedProject("project-alpha");

    expect(getSelectedProject()).toBe("project-alpha");
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBe("project-alpha");
    await gatewayFetch("/gw/models");
    await gatewayFetch("/gw/jobs");

    expect(headersFor(calls[0]).get("X-Project-ID")).toBe("project-alpha");
    expect(headersFor(calls[1]).get("X-Project-ID")).toBe("project-alpha");
  });

  test("does not overwrite explicit project or authorization headers", async () => {
    cookie = "r4_jwt=cookie-token";
    setSelectedProject("project-alpha");

    await gatewayFetch("/gw/models", {
      headers: {
        Authorization: "Bearer explicit-token",
        "X-Project-ID": "project-explicit",
      },
    });

    const headers = headersFor(calls[0]);
    expect(headers.get("Authorization")).toBe("Bearer explicit-token");
    expect(headers.get("X-Project-ID")).toBe("project-explicit");
  });
});
