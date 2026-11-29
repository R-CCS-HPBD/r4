import { describe, expect, test, vi } from "vitest";

import { diagnoseEmbedding, loadModelServices, parseEmbeddingReceipt } from "../../src/models/client";
import { createFetchModelServicesTransport, MODEL_SERVICE_ROUTES, ModelServicesError } from "../../src/models/transport";
import type { ModelServicesFetch, ModelServicesFetchInit } from "../../src/models/transport";

function reply(body: unknown, status = 200) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)) });
}

const registry = {
  models: [{
    model_id: "mdl-embed",
    name: "embed-catalog",
    scope: "project",
    model_type: "embedding",
    status: "available",
    serving_profile: { served_model_name: "embed-served", api_base: "http://private.internal/v1" },
    capabilities: {},
  }],
};

function ownerFetch(calls: { url: string; init: ModelServicesFetchInit }[]): ModelServicesFetch {
  return (url, init) => {
    calls.push({ url, init });
    if (url === MODEL_SERVICE_ROUTES.connectInfo) {
      return reply({ default_models: { embed: "svc-embed", decision: "svc-decision", asr: "svc-asr" }, role_models: { embed: ["embed-served"] } });
    }
    if (url === MODEL_SERVICE_ROUTES.registry) return reply({ ...registry, total: 1 });
    if (url === MODEL_SERVICE_ROUTES.servedModels) return reply({ object: "list", data: [{ id: "embed-served", catalog_model: "embed-catalog" }, { id: "svc-vision2" }] });
    throw new Error(`unexpected route with credential super-secret at private.internal: ${url}`);
  };
}

describe("same-origin model-service discovery", () => {
  test("reads only implemented owner routes with exact project/cookie headers and keeps evidence separate", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const transport = createFetchModelServicesTransport(ownerFetch(calls));
    const discovery = await loadModelServices({ transport, projectId: "project-a" });

    expect(calls.map((call) => call.url).sort()).toEqual([
      MODEL_SERVICE_ROUTES.connectInfo,
      MODEL_SERVICE_ROUTES.registry,
      MODEL_SERVICE_ROUTES.servedModels,
    ].sort());
    for (const call of calls) {
      expect(call.init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
      expect(call.init.headers).toEqual({ accept: "application/json", "X-Project-ID": "project-a" });
      expect(call.init.body).toBeUndefined();
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.headers).not.toHaveProperty("Authorization");
    }
    expect(discovery.inventory.sources.agentModels).toBe("not_provided");
    const embed = discovery.inventory.rows.find((row) => row.capability === "embedding" && row.origin === "registry");
    const roleEmbed = discovery.inventory.rows.find((row) => row.capability === "embedding" && row.origin === "role");
    const vision = discovery.inventory.rows.find((row) => row.serviceRef === "svc-vision2");
    expect(embed?.servedRefs).toEqual(["embed-served"]);
    expect(embed?.interactions.invoke).toEqual({ status: "available", contract: "openai_embeddings", reason: null });
    expect(roleEmbed?.servedRefs).toEqual([]);
    expect(vision?.interactions.invoke).toEqual({ status: "adapters_required", contract: "umrs_vision_async", reason: null });
    expect(vision?.interactions.chooseForAgent.status).toBe("unsupported_in_browser");
    expect(discovery.inventory.rows.some((row) => row.capability === "decision" && row.interactions.invoke.contract === "r4_venue_turn")).toBe(false);
    expect(JSON.stringify(discovery)).not.toContain("private.internal");
  });

  test("documents read errors per source without owner hosts, errors, bodies, or health conclusions", async () => {
    const fetcher: ModelServicesFetch = (url) => {
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return Promise.reject(new Error("https://user:secret@private.internal failed"));
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ detail: "credential registry-secret at db.internal" }, 503);
      return reply("not-json-private.internal");
    };
    const discovery = await loadModelServices({ transport: createFetchModelServicesTransport(fetcher), projectId: "project-a" });
    expect(discovery.reads).toEqual([
      { source: "connectInfo", state: "read_failed", failure: "network_error", httpStatus: null },
      { source: "registry", state: "read_failed", failure: "http_error", httpStatus: 503 },
      { source: "servedModels", state: "read_failed", failure: "invalid_json", httpStatus: null },
    ]);
    expect(discovery.inventory.sources.servedModels).toBe("not_provided");
    const encoded = JSON.stringify(discovery);
    for (const marker of ["private.internal", "db.internal", "secret", "credential", "not-json"]) expect(encoded).not.toContain(marker);
  });

  test("does not turn an unavailable source into successful empty model evidence", async () => {
    const fetcher: ModelServicesFetch = () => reply({ detail: "HTTP private detail" }, 500);
    const discovery = await loadModelServices({ transport: createFetchModelServicesTransport(fetcher), projectId: "p" });
    expect(discovery.inventory.rows).toEqual([]);
    expect(discovery.reads.every((read) => read.state === "read_failed")).toBe(true);
  });
});

describe("typed embedding diagnostic", () => {
  test("posts the bounded OpenAI payload to embeddings and returns only vector metadata", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const fetcher: ModelServicesFetch = (url, init) => {
      calls.push({ url, init });
      return reply({ object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1, -0.2, 0.3] }], model: "embed-served" });
    };
    const transport = createFetchModelServicesTransport(fetcher);
    await expect(diagnoseEmbedding({ transport, projectId: "project-a", model: "embed-served", input: "measure this" })).resolves.toEqual({ vectorCount: 1, dimension: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/gw/llm/v1/embeddings");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.body).toBe('{"model":"embed-served","input":"measure this"}');
    expect(calls[0]?.init.headers).toEqual({ accept: "application/json", "X-Project-ID": "project-a", "content-type": "application/json" });
    expect(calls[0]?.init.credentials).toBe("same-origin");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  test.each([
    { data: [] },
    { data: [{ embedding: [] }] },
    { data: [{ embedding: [1, "sensitive-vector-value"] }] },
    { data: [{ embedding: [1, 2] }, { embedding: [1] }] },
    { data: [{ embedding: [null] }] },
  ])("fails closed on malformed vector response %#", async (body) => {
    const fetcher: ModelServicesFetch = () => reply(body);
    const pending = diagnoseEmbedding({ transport: createFetchModelServicesTransport(fetcher), projectId: "p", model: "embed", input: "bounded" });
    await expect(pending).rejects.toMatchObject({ code: "invalid_embedding_response" });
    await pending.catch((error: unknown) => {
      expect(error).toBeInstanceOf(ModelServicesError);
      expect(String(error)).not.toContain("sensitive-vector-value");
    });
  });

  test("bounds input before any network request", async () => {
    const fetcher = vi.fn<ModelServicesFetch>(() => reply({ data: [{ embedding: [1] }] }));
    const pending = diagnoseEmbedding({ transport: createFetchModelServicesTransport(fetcher), projectId: "p", model: "embed", input: "x".repeat(2049) });
    await expect(pending).rejects.toMatchObject({ code: "invalid_request" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("does not start fetch for an already-cancelled identity", async () => {
    const fetcher = vi.fn<ModelServicesFetch>(() => reply({ data: [] }));
    const controller = new AbortController();
    controller.abort();
    const pending = createFetchModelServicesTransport(fetcher).request({ method: "GET", path: MODEL_SERVICE_ROUTES.servedModels, projectId: "p", signal: controller.signal });
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  test("sanitizes network exceptions from transport callers", async () => {
    const fetcher: ModelServicesFetch = () => Promise.reject(new Error("token=secret host=inference.internal"));
    const transport = createFetchModelServicesTransport(fetcher);
    const pending = transport.request({ method: "GET", path: MODEL_SERVICE_ROUTES.servedModels, projectId: "p" });
    await expect(pending).rejects.toEqual(expect.objectContaining({ code: "network_error", message: "The owner request could not be completed" }));
    await pending.catch((error: unknown) => expect(String(error)).not.toContain("secret"));
  });
});

describe("embedding response parser", () => {
  test("does not retain coordinates in its aggregate receipt", () => {
    const receipt = parseEmbeddingReceipt({ data: [{ embedding: [1, 2] }, { embedding: [3, 4] }] });
    expect(receipt).toEqual({ vectorCount: 2, dimension: 2 });
    expect(JSON.stringify(receipt)).not.toContain("0.1");
  });
});
