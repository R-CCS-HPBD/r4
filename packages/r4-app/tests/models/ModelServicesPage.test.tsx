import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";

import type { AppEnv } from "../../src/env";
import { ModelServicesPage } from "../../src/models/ModelServicesPage";
import type { ModelServicesFetch, ModelServicesFetchInit } from "../../src/models/transport";
import { MODEL_SERVICE_ROUTES } from "../../src/models/transport";
import type { AuthSession } from "../../src/types";
import type { ResponseLike } from "../../src/ui";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";

afterEach(cleanup);

function session(project = "project-a", user = "ada"): AuthSession {
  return { user, email: "", admin: false, project, memberships: [project], membershipMode: "live", expiresAt: null, local: false };
}

function env(): AppEnv {
  const fail = () => Promise.reject(new Error("test fetch was not injected"));
  return {
    fetch: fail,
    commandFetch: fail,
    eventSource: () => { throw new Error("events unused"); },
    base: "/app/next/",
    pathname: () => "/app/next/",
    push: () => { throw new Error("navigation unused"); },
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
  };
}

function reply(body: unknown, status = 200): Promise<ResponseLike> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
}

function registryRow(modelType: string, name: string) {
  return {
    model_id: `id-${name}`,
    name,
    scope: "project",
    model_type: modelType,
    status: "available",
    storage_ref: "/srv/private/credentials",
    serving_profile: { served_model_name: `${name}-served`, api_base: "http://model.internal/v1" },
    capabilities: modelType === "vlm" ? { supports_vision: true } : {},
  };
}

const ownerBodies = {
  connectInfo: { default_models: { chat: "svc-chat", decision: "svc-decision", asr: "svc-asr" }, role_models: { chat: ["chat-served"] } },
  registry: { models: [registryRow("embedding", "embed-catalog"), registryRow("future-engine", "unknown-model")], total: 2 },
  servedModels: { data: [{ id: "embed-catalog-served", catalog_model: "embed-catalog", api_key: "served-secret" }, { id: "svc-vision2" }] },
};

function ownerFetch(calls: { url: string; init: ModelServicesFetchInit }[]): ModelServicesFetch {
  return (url, init) => {
    calls.push({ url, init });
    if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply(ownerBodies.connectInfo);
    if (url === MODEL_SERVICE_ROUTES.registry) return reply(ownerBodies.registry);
    if (url === MODEL_SERVICE_ROUTES.servedModels) return reply(ownerBodies.servedModels);
    return reply({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] });
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
}

describe("ModelServicesPage", () => {
  test("renders real family counts and independent operation labels without fabricating ACP or served aliases", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    const text = mounted.container.textContent ?? "";
    expect(text).toContain("discovery/inventory, not execution evidence");
    expect(text).toContain("No separate browser ACP list is assumed");
    expect(text).toContain("svc-vision2");
    expect(text).toContain("unknown-model");
    const visionButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("svc-vision2"));
    click(visionButton!);
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("umrs_vision_async");
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("No conversational invoke");
    const asrButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("svc-asr"));
    click(asrButton!);
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("no_public_transcription_route");
    expect(all(mounted.container, '[data-status="unavailable"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="adapters_required"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="unsupported_in_browser"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="available"]').length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.url.includes("models/list"))).toEqual([]);
    expect(text).not.toContain("model.internal");
    expect(text).not.toContain("served-secret");
    expect(text).not.toContain("/srv/private");

    const unknownButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("unknown-model"));
    expect(unknownButton).toBeDefined();
    click(unknownButton!);
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("no generic chat fallback");
    expect(all(mounted.container, ".r4-ms-diagnostic")).toHaveLength(0);
    const tableRegion = one(mounted.container, '[role="region"][aria-label="Model service capabilities"]');
    expect(tableRegion.getAttribute("tabindex")).toBe("0");
    expect(one(mounted.container, "h1").textContent).toBe("Model service capabilities");
  });

  test("runs only the explicitly selected typed embedding diagnostic and renders dimensions, not vectors", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    const form = one(mounted.container, "form.r4-ms-diagnostic");
    const textarea = one(form, "textarea") as HTMLTextAreaElement;
    typeInto(textarea, "Bounded scientific text");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    const embedding = calls.find((call) => call.url === MODEL_SERVICE_ROUTES.embeddings);
    expect(embedding?.init.method).toBe("POST");
    expect(embedding?.init.body).toBe('{"model":"embed-catalog-served","input":"Bounded scientific text"}');
    expect(embedding?.init.headers["X-Project-ID"]).toBe("project-a");
    expect(embedding?.init.credentials).toBe("same-origin");
    expect(textarea.value).toBe("Bounded scientific text");
    expect(one(mounted.container, '[data-testid="embedding-receipt"]').textContent).toContain("1 vector(s), 4 dimensions");
    expect(mounted.container.textContent).not.toContain("0.1,0.2");
    expect(calls.some((call) => call.url.includes("chat/completions") || call.url.includes("rag/retrieve"))).toBe(false);
  });

  test("shows a safe malformed-vector error without sensitive response values", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const base = ownerFetch(calls);
    const malformed: ModelServicesFetch = (url, init) => url === MODEL_SERVICE_ROUTES.embeddings
      ? reply({ data: [{ embedding: [0.1, "secret-coordinate"] }] })
      : base(url, init);
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={malformed} />);
    await settle();
    await act(async () => {
      one(mounted.container, "form.r4-ms-diagnostic").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(one(mounted.container, '[role="alert"]').textContent).toContain("valid, consistent numeric vector result");
    expect(mounted.container.textContent).not.toContain("secret-coordinate");
    expect(all(mounted.container, '[data-testid="embedding-receipt"]')).toHaveLength(0);
  });

  test("keeps a failed source and its sanitized error separate from other owner evidence", async () => {
    const failing: ModelServicesFetch = (url) => {
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return Promise.reject(new Error("https://ada:secret@private.internal"));
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ detail: "registry-secret at db.internal" }, 503);
      return reply({ data: [{ id: "opaque-served-only", credential: "served-secret" }] });
    };
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={failing} />);
    await settle();
    const text = mounted.container.textContent ?? "";
    expect(text).toContain("UMRS role discovery");
    expect(text).toContain("network_error");
    expect(text).toContain("HTTP 503");
    expect(text).toContain("opaque-served-only");
    expect(text).toContain("read-only detail only, with no generic chat fallback");
    for (const marker of ["private.internal", "db.internal", "registry-secret", "served-secret", "ada:secret"]) expect(text).not.toContain(marker);
  });

  test("project switch aborts old owner reads and an old completion cannot write the new identity", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    let releaseOld: ((response: ResponseLike) => void) | undefined;
    const oldSignals: AbortSignal[] = [];
    const switchingFetch: ModelServicesFetch = (url, init) => {
      calls.push({ url, init });
      if (init.headers["X-Project-ID"] === "project-a") {
        oldSignals.push(init.signal!);
        return new Promise<ResponseLike>((resolve) => {
          releaseOld = resolve;
        });
      }
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply({ default_models: { chat: "svc-chat" } });
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ models: [registryRow("llm", "project-b-chat")], total: 1 });
      if (url === MODEL_SERVICE_ROUTES.servedModels) return reply({ data: [{ id: "b-served", catalog_model: "project-b-chat" }] });
      return reply({ data: [{ embedding: [1] }] });
    };
    const page = (project: string) => <ModelServicesPage env={env()} session={session(project)} fetch={switchingFetch} />;
    const mounted = mount(page("project-a"));
    await settle();
    expect(calls).toHaveLength(3);
    mounted.rerender(page("project-b"));
    await settle();
    expect(oldSignals).toHaveLength(3);
    expect(oldSignals.every((signal) => signal.aborted)).toBe(true);
    expect(mounted.container.textContent).toContain("project-b-chat");
    expect(mounted.container.textContent).toContain("project project-b");
    await act(async () => {
      releaseOld?.({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ models: [{ name: "old-project-secret-model" }] })) });
      await Promise.resolve();
    });
    await settle();
    expect(mounted.container.textContent).not.toContain("old-project-secret-model");
    expect(calls.filter((call) => call.init.headers["X-Project-ID"] === "project-b")).toHaveLength(3);
  });

  test("user switch also invalidates an older diagnostic identity and aborts it", async () => {
    const signals: AbortSignal[] = [];
    const baseCalls: { url: string; init: ModelServicesFetchInit }[] = [];
    const base = ownerFetch(baseCalls);
    const fetcher: ModelServicesFetch = (url, init) => {
      if (url === MODEL_SERVICE_ROUTES.embeddings) {
        signals.push(init.signal!);
        return new Promise<ResponseLike>(() => undefined);
      }
      return base(url, init);
    };
    const page = (user: string) => <ModelServicesPage env={env()} session={session("project-a", user)} fetch={fetcher} />;
    const mounted = mount(page("ada"));
    await settle();
    await act(async () => {
      one(mounted.container, "form.r4-ms-diagnostic").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(signals).toHaveLength(1);
    mounted.rerender(page("grace"));
    await settle();
    expect(signals[0]?.aborted).toBe(true);
    expect(mounted.container.textContent).not.toContain("Owner accepted the request");
  });

  test("mobile-width DOM keeps named controls, accessible table scrolling and no project fetch when unscoped", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const unscoped = mount(<ModelServicesPage env={env()} session={session("")} fetch={ownerFetch(calls)} />);
    expect(unscoped.container.textContent).toContain("Select a project");
    expect(calls).toHaveLength(0);
    unscoped.rerender(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    expect(one(unscoped.container, ".r4-ms-refresh").textContent).toBe("Refresh inventory");
    expect(all(unscoped.container, "button[type='button']").every((button) => (button.textContent ?? "").trim().length > 0)).toBe(true);
    expect(one(unscoped.container, ".r4-ms-table-scroll").getAttribute("role")).toBe("region");
  });
});
