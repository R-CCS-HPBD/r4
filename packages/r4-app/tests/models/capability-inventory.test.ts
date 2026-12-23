/** RW-2 model-service inventory: owner responses in, honest browser capabilities out. */

import { describe, expect, test } from "vitest";

import { buildModelServiceInventory } from "../../src/models/capability-inventory";
import type { ModelServiceInventory, ModelServiceRow } from "../../src/models/types";

const ALL_ROLES = {
  chat: "svc-chat",
  fast: "svc-fast",
  decision: "svc-decision",
  vision: "svc-vision",
  ocr: "svc-ocr",
  embed: "svc-embed",
  rerank: "svc-rerank",
  asr: "svc-asr",
  fallback: ["svc-fast"],
};

function registryRow(modelType: string, name = `${modelType}-model`) {
  return {
    model_id: `mdl-${name}`,
    name,
    scope: "project",
    owner_id: "internal-owner",
    project_id: "internal-project",
    storage_ref: "/srv/private/models/weights",
    model_ref: { type: "s3_ref", bucket: "private-models", key: "weights", endpoint_url: "http://storage.internal:9000" },
    model_type: modelType,
    huggingface_id: "example/model",
    description: "registry fixture",
    serving_profile: {
      serving_backend: modelType === "vision" ? "bentoml" : "vllm",
      service_kind: modelType === "vision" ? "bentoml_vision" : "openai",
      launch_profiles: ["profile"],
      container_image: "registry.internal/private/image:1",
      service_port: 49152,
      readiness_path: "/private/ready",
      invoke_base_path: "/private/invoke",
      api_base: "http://inference.internal:8000/v1",
      served_model_name: `${name}-served`,
      max_output_tokens: 256,
    },
    capabilities: {
      supports_tool_calling: modelType === "llm",
      supports_vision: modelType === "vlm",
      supports_reasoning: modelType === "vlm",
      supports_structured_output: true,
      requires_eager_mode: true,
      requires_fp8_kv_cache: true,
      max_output_tokens: 256,
      max_position_embeddings: 8192,
      model_family: "example-family",
      reasoning_effort_levels: ["none", "high"],
      reasoning_effort_default: "high",
    },
    execution_authority_default: "slurm",
    status: "available",
    created_at: "2026-11-28T00:00:00Z",
    updated_at: "2026-11-28T00:00:00Z",
    visibility_source: "project",
  };
}

function servedRow(id: string, catalogModel?: string) {
  return {
    id,
    object: "model",
    created: 0,
    owned_by: "system",
    catalog_model: catalogModel,
    context_window: 8192,
    max_output_tokens: 256,
    reasoning: true,
    supports_reasoning_effort: true,
  };
}

function oneRow(inventory: ModelServiceInventory, capability: ModelServiceRow["capability"], serviceRef?: string): ModelServiceRow {
  const found = inventory.rows.find((row) => row.capability === capability && (serviceRef === undefined || row.serviceRef === serviceRef));
  expect(found, `${capability} ${serviceRef ?? ""}`).toBeDefined();
  return found!;
}

function capabilities(inventory: ModelServiceInventory, serviceRef: string): ModelServiceRow["capability"][] {
  return inventory.rows.filter((row) => row.serviceRef === serviceRef).map((row) => row.capability);
}

describe("connect-info role advertisements", () => {
  test("maps every published role to its real interaction family, never a universal chat action", () => {
    const inventory = buildModelServiceInventory({
      connectInfo: {
        zmq: { host: "private.internal", control_port: 5555, data_port_range: { start: 5556, end: 5560 }, auth_type: "session" },
        services: { s3_url: "http://storage.internal:9000", rag_url: "http://rag.internal:8081" },
        institutional_provider_hosts: ["provider.internal"],
        default_models: ALL_ROLES,
        role_models: { chat: ["chat-model"], decision: ["Bespoke-Nimble-9B"], asr: ["speech-model"] },
        knowledge_models: { parser: { ready: true, internal_path: "/srv/private/parser" } },
      },
    });

    const chat = oneRow(inventory, "conversational", "svc-chat");
    expect(chat.interactions).toEqual({
      invoke: { status: "adapters_required", contract: "r4_venue_turn", reason: null },
      chooseForAgent: { status: "available", contract: "r4_set_model", reason: null },
      manage: { status: "unsupported_in_browser", contract: null, reason: "role_not_manageable" },
    });
    expect(chat.backingModels).toEqual(["chat-model"]);

    const fast = oneRow(inventory, "conversational", "svc-fast");
    expect(fast.interactions.invoke).toEqual({ status: "adapters_required", contract: "r4_subagent", reason: null });
    expect(fast.interactions.chooseForAgent).toEqual({
      status: "unsupported_in_browser",
      contract: null,
      reason: "implicit_subagent_role",
    });

    expect(oneRow(inventory, "decision").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "r4_decision_evaluate",
      reason: null,
    });
    expect(oneRow(inventory, "vision").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "r4_vision_describe",
      reason: null,
    });
    expect(oneRow(inventory, "ocr").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "umrs_ocr_workflow",
      reason: null,
    });
    expect(oneRow(inventory, "embedding").interactions.invoke).toEqual({
      status: "available",
      contract: "openai_embeddings",
      reason: null,
    });
    expect(oneRow(inventory, "reranker").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "umrs_rag_rerank",
      reason: null,
    });
    expect(inventory.rows.some((row) => row.serviceRef === "fallback" || row.serviceRef === "svc-fast,svc-chat")).toBe(false);
  });

  test("ASR stays visible but has no invented public transcription route", () => {
    const inventory = buildModelServiceInventory({ connectInfo: { default_models: { asr: "svc-asr" }, role_models: { asr: ["speech-model"] } } });
    const asr = oneRow(inventory, "asr", "svc-asr");
    expect(asr.evidence).toEqual(["role_advertised"]);
    expect(asr.interactions.invoke).toEqual({
      status: "unsupported_in_browser",
      contract: null,
      reason: "no_public_transcription_route",
    });
    expect(asr.backingModels).toEqual(["speech-model"]);
  });

  test("wrong role aliases and malformed role-model lists are not silently treated as live", () => {
    const inventory = buildModelServiceInventory({
      connectInfo: { default_models: { chat: "not-the-role-alias", translation: "svc-translation" }, role_models: { chat: "not-a-list" } },
    });
    const chat = oneRow(inventory, "conversational");
    expect(chat.evidence).toEqual(["invalid"]);
    expect(chat.interactions.invoke.status).toBe("unavailable");
    expect(chat.interactions.invoke.reason).toBe("invalid_role_alias");
    expect(chat.backingModels).toEqual([]);
    const unknown = oneRow(inventory, "unknown");
    expect(unknown.interactions.invoke.status).toBe("unavailable");
    expect(inventory.sources.connectInfo).toBe("partial");
    expect(inventory.problems.map((problem) => problem.code)).toEqual(
      expect.arrayContaining(["invalid_role_alias", "invalid_role_models_row", "unknown_role_alias"]),
    );
  });

  test("an own __proto__ role_models array cannot mutate an accumulator or pollute projections", () => {
    const roleModels = JSON.parse('{"__proto__":["not-a-chat-model"],"chat":["chat-model"]}') as Record<string, unknown>;
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__");
    const originalSet = descriptor?.set;
    expect(originalSet).toBeDefined();
    let prototypeWrites = 0;
    Object.defineProperty(Object.prototype, "__proto__", {
      ...descriptor,
      set(this: object, value: unknown) {
        prototypeWrites += 1;
        originalSet!.call(this, value);
      },
    });
    const inventory = (() => {
      try {
        return buildModelServiceInventory({ connectInfo: { default_models: { chat: "svc-chat" }, role_models: roleModels } });
      } finally {
        Object.defineProperty(Object.prototype, "__proto__", descriptor!);
      }
    })();

    expect(prototypeWrites).toBe(0);
    const chat = oneRow(inventory, "conversational", "svc-chat");
    expect(chat.backingModels).toEqual(["chat-model"]);
    expect(Object.getPrototypeOf(inventory)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(chat)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(chat.backingModels)).toBe(Array.prototype);
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("UMRS registry and served-model contracts", () => {
  test("registry availability alone does not imply a running invocation", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm"), registryRow("vlm"), registryRow("vision"), registryRow("ocr"), registryRow("embedding"), registryRow("reranker")], total: 6, limit: 100, offset: 0 },
    });

    expect(capabilities(inventory, "llm-model")).toEqual(["conversational"]);
    expect(capabilities(inventory, "vlm-model")).toEqual(["conversational", "vision"]);
    expect(capabilities(inventory, "vision-model")).toEqual(["vision"]);
    expect(capabilities(inventory, "ocr-model")).toEqual(["ocr"]);
    expect(capabilities(inventory, "embedding-model")).toEqual(["embedding"]);
    expect(capabilities(inventory, "reranker-model")).toEqual(["reranker"]);
    for (const row of inventory.rows) {
      expect(row.evidence).toEqual(["registry_entry"]);
      expect(row.interactions.invoke).toEqual({ status: "unavailable", contract: null, reason: "not_served" });
      expect(row.interactions.manage).toEqual({ status: "adapters_required", contract: "umrs_model_registry", reason: null });
    }
  });

  test("served /v1/models rows enrich registry facts by catalog_model and unlock only the mapped contract", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm"), registryRow("vlm"), registryRow("vision"), registryRow("embedding"), registryRow("reranker")], total: 5 },
      servedModels: {
        object: "list",
        data: [
          servedRow("llm-model-128k", "llm-model"),
          servedRow("vlm-model-served"),
          servedRow("vision-model-served"),
          servedRow("embedding-model-served"),
          servedRow("reranker-model-served"),
        ],
      },
    });

    expect(oneRow(inventory, "conversational", "llm-model").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "r4_venue_turn",
      reason: null,
    });
    expect(oneRow(inventory, "conversational", "llm-model").servedRefs).toEqual(["llm-model-128k"]);
    expect(oneRow(inventory, "vision", "vlm-model").interactions.invoke.contract).toBe("r4_vision_describe");
    expect(oneRow(inventory, "vision", "vision-model").interactions.invoke.contract).toBe("umrs_vision_async");
    expect(oneRow(inventory, "embedding").interactions.invoke.status).toBe("available");
    expect(oneRow(inventory, "reranker").interactions.invoke).toEqual({
      status: "adapters_required",
      contract: "umrs_rag_rerank",
      reason: null,
    });
  });

  test("the actual Nimble contract is decision-only even though its registry type is llm", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm", "Bespoke-Nimble-9B")], total: 1 },
      servedModels: { object: "list", data: [servedRow("Bespoke-Nimble-9B-served")] },
      agentModels: { models: [{ name: "Bespoke-Nimble-9B-served", source: "endpoint", status: "ready", label: "Nimble" }], current: "", problems: [] },
    });
    const decision = oneRow(inventory, "decision");
    expect(capabilities(inventory, "Bespoke-Nimble-9B")).toEqual(["decision"]);
    expect(decision.interactions.invoke).toEqual({ status: "adapters_required", contract: "r4_decision_evaluate", reason: null });
    expect(decision.interactions.chooseForAgent.status).toBe("unsupported_in_browser");
    expect(decision.interactions.chooseForAgent.reason).toBe("not_conversational");
  });

  test("deprecated remains usable when served; staging and unknown status fail closed", () => {
    const old = { ...registryRow("llm", "old"), status: "deprecated" };
    const staging = { ...registryRow("llm", "staging"), status: "staging" };
    const odd = { ...registryRow("llm", "odd"), status: "mystery" };
    const inventory = buildModelServiceInventory({
      registry: { models: [old, staging, odd] },
      servedModels: { data: [old, staging, odd].map((row) => servedRow(`${row.name}-served`)) },
    });
    expect(oneRow(inventory, "conversational", "old").interactions.invoke.status).toBe("adapters_required");
    expect(oneRow(inventory, "conversational", "staging").interactions.invoke.status).toBe("unavailable");
    expect(oneRow(inventory, "conversational", "odd").interactions.invoke.status).toBe("unavailable");
    expect(oneRow(inventory, "conversational", "odd").interactions.invoke.reason).toBe("invalid_registry_row");
  });

  test("unknown registry types remain named unknown instead of disappearing or becoming chat", () => {
    const inventory = buildModelServiceInventory({ registry: { models: [registryRow("future-policy-engine")], total: 1 } });
    const unknown = oneRow(inventory, "unknown");
    expect(unknown.model?.type).toBe("unknown");
    expect(unknown.interactions.invoke).toEqual({ status: "unsupported_in_browser", contract: null, reason: "unmapped_capability" });
    expect(unknown.interactions.chooseForAgent.status).toBe("unsupported_in_browser");
    expect(unknown.interactions.manage.status).toBe("adapters_required");
  });

  test("science models are listed as job-only without a served capability", () => {
    const inventory = buildModelServiceInventory({ registry: { models: [registryRow("science")], total: 1 } });
    const row = oneRow(inventory, "unknown", "science-model");
    expect(row.model).toMatchObject({ name: "science-model", type: "science" });
    expect(row.servedRefs).toEqual([]);
    expect(row.agentSelectionRef).toBeNull();
    expect(row.interactions.invoke).toEqual({ status: "unsupported_in_browser", contract: null, reason: "runs_as_job" });
    expect(row.interactions.chooseForAgent).toEqual({ status: "unsupported_in_browser", contract: null, reason: "not_conversational" });
    expect(inventory.problems).toEqual([]);
  });

  test("an unknown type keeps its registry name and has no capability", () => {
    const inventory = buildModelServiceInventory({ registry: { models: [registryRow("future-engine", "named-future-model")], total: 1 } });
    const row = oneRow(inventory, "unknown", "named-future-model");
    expect(row.model).toMatchObject({ name: "named-future-model", type: "unknown" });
    expect(row.servedRefs).toEqual([]);
    expect(row.agentSelectionRef).toBeNull();
    expect(row.interactions.invoke).toEqual({ status: "unsupported_in_browser", contract: null, reason: "unmapped_capability" });
    expect(row.interactions.chooseForAgent).toEqual({ status: "unsupported_in_browser", contract: null, reason: "not_conversational" });
    expect(inventory.problems).toEqual([]);
  });

  test("model_type asr is not invented: ASR is a role, not a UMRS ModelType", () => {
    const inventory = buildModelServiceInventory({ registry: { models: [registryRow("asr")], total: 1 } });
    expect(oneRow(inventory, "unknown").model?.type).toBe("unknown");
    expect(inventory.rows.some((row) => row.capability === "asr")).toBe(false);
  });

  test.each(["name", "served alias"])("ambiguous registry %s matches never select the first response row", (kind) => {
    const first = { ...registryRow("llm", kind === "name" ? "duplicate" : "first"), model_id: "id-llm" };
    const second = { ...registryRow("embedding", kind === "name" ? "duplicate" : "second"), model_id: "id-embedding", scope: "system" };
    first.serving_profile = { ...first.serving_profile, served_model_name: kind === "name" ? "first-served" : "shared-served" };
    second.serving_profile = { ...second.serving_profile, served_model_name: kind === "name" ? "second-served" : "shared-served" };
    const ref = kind === "name" ? "duplicate" : "shared-served";
    const inventory = buildModelServiceInventory({
      registry: { models: [first, second] },
      servedModels: { data: [servedRow("incoming-served", ref)] },
    });

    expect(inventory.rows).toHaveLength(2);
    for (const row of inventory.rows) {
      expect(row.evidence).toContain("ambiguous_registry_match");
      expect(row.evidence).not.toContain("served_listed");
      expect(row.servedRefs).toEqual([]);
      for (const operation of Object.values(row.interactions)) {
        expect(operation).toEqual({ status: "unavailable", contract: null, reason: "ambiguous_registry_match" });
      }
    }
    expect(inventory.problems).toContainEqual({ source: "servedModels", code: "ambiguous_registry_match", row: 0 });
    expect(inventory.sources.servedModels).toBe("partial");
  });

  test("a unique exact registry id match is deterministic even when visible names duplicate", () => {
    const first = { ...registryRow("llm", "duplicate"), model_id: "id-llm" };
    const second = { ...registryRow("embedding", "duplicate"), model_id: "id-embedding" };
    const inventory = buildModelServiceInventory({
      registry: { models: [first, second] },
      agentModels: { models: [{ id: "id-llm", name: "Display Model" }], current: "id-llm" },
    });

    expect(inventory.rows).toHaveLength(2);
    const exact = inventory.rows.find((row) => row.model?.id === "id-llm");
    expect(exact?.evidence).toEqual(["registry_entry", "served_listed", "agent_pickable"]);
    expect(exact?.interactions.invoke.status).toBe("adapters_required");
    expect(exact?.interactions.chooseForAgent).toEqual({ status: "available", contract: "r4_set_model", reason: null });
    expect(exact?.interactions.manage.status).toBe("adapters_required");
    const other = inventory.rows.find((row) => row.model?.id === "id-embedding");
    expect(other?.evidence).toEqual(["registry_entry"]);
    expect(other?.interactions.invoke).toEqual({ status: "unavailable", contract: null, reason: "not_served" });
    expect(other?.interactions.manage.status).toBe("adapters_required");
  });
});

describe("R4 model-choice contracts", () => {
  test("bridge list_models is choose-for-agent evidence and current is preserved", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm"), registryRow("embedding")] },
      agentModels: {
        models: [
          { name: "llm-model-served", source: "endpoint", status: "ready", label: "Chat", is_profile_default: true },
          { name: "embedding-model-served", source: "endpoint", status: "ready", label: "Wrong picker row" },
        ],
        current: "llm-model-served",
        problems: [{ source: "other-source", error: "connect to private.internal:443 with credential abc" }],
      },
    });
    const chat = oneRow(inventory, "conversational");
    expect(chat.agentSelectionRef).toBe("llm-model-served");
    expect(chat.currentForAgent).toBe(true);
    expect(chat.interactions.chooseForAgent).toEqual({ status: "available", contract: "r4_set_model", reason: null });
    expect(oneRow(inventory, "embedding").interactions.chooseForAgent).toEqual({
      status: "unsupported_in_browser",
      contract: null,
      reason: "not_conversational",
    });
    expect(inventory.problems).toContainEqual({ source: "agentModels", code: "agent_probe_failed", row: 0 });
    expect(inventory.problems).toContainEqual({ source: "agentModels", code: "non_conversational_agent_row", row: 1 });
  });

  test("ACP selects a registry-backed id, not a distinct display name", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm", "svc-chat")] },
      agentModels: { models: [{ id: "svc-chat", name: "Display Model", status: "available" }] },
    });
    const chat = oneRow(inventory, "conversational", "svc-chat");
    expect(chat.label).toBe("svc-chat");
    expect(chat.agentSelectionRef).toBe("svc-chat");
    expect(inventory.rows).toHaveLength(1);
  });

  test("an unmatched standalone ACP row remains unknown, not conversational by list membership", () => {
    const inventory = buildModelServiceInventory({
      agentModels: { models: [{ id: "public-model@provider", name: "public-model@provider", status: "available" }], current: "public-model@provider" },
    });
    const row = oneRow(inventory, "unknown", "public-model@provider");
    expect(row.origin).toBe("agent");
    expect(row.evidence).toEqual(["served_listed", "agent_pickable"]);
    expect(row.agentSelectionRef).toBeNull();
    expect(row.currentForAgent).toBe(false);
    expect(row.interactions.invoke).toEqual({ status: "unsupported_in_browser", contract: null, reason: "unmapped_capability" });
    expect(row.interactions.chooseForAgent).toEqual({ status: "unsupported_in_browser", contract: null, reason: "not_conversational" });
    expect(row.interactions.manage).toEqual({ status: "unavailable", contract: null, reason: "not_a_registry_model" });
  });

  test("an ACP id containing @ still enriches its exact registry match", () => {
    const inventory = buildModelServiceInventory({
      registry: { models: [registryRow("llm", "public-model@provider")] },
      agentModels: { models: [{ id: "public-model@provider", name: "Display Model" }], current: "public-model@provider" },
    });
    expect(inventory.rows).toHaveLength(1);
    const chat = oneRow(inventory, "conversational", "public-model@provider");
    expect(chat.model?.id).toBe("mdl-public-model@provider");
    expect(chat.agentSelectionRef).toBe("public-model@provider");
    expect(chat.currentForAgent).toBe(true);
    expect(chat.interactions.chooseForAgent).toEqual({ status: "available", contract: "r4_set_model", reason: null });
  });

  test.each(["served", "agent"])("svc-vision2 uses the BentoML async vision path without registry metadata: %s", (origin) => {
    const inventory = buildModelServiceInventory(
      origin === "served"
        ? { servedModels: { data: [servedRow("svc-vision2")] } }
        : { agentModels: { models: [{ id: "svc-vision2", name: "Vision sidecar" }] } },
    );
    expect(inventory.rows).toHaveLength(1);
    const vision = oneRow(inventory, "vision", "svc-vision2");
    expect(vision.origin).toBe(origin);
    expect(vision.interactions.invoke).toEqual({ status: "adapters_required", contract: "umrs_vision_async", reason: null });
    expect(vision.interactions.chooseForAgent).toEqual({ status: "unsupported_in_browser", contract: null, reason: "not_conversational" });
  });

  test("unmatched served ids stay unknown; OpenAI shape alone never proves conversational ability", () => {
    const inventory = buildModelServiceInventory({ servedModels: { object: "list", data: [servedRow("opaque-model")] } });
    const row = oneRow(inventory, "unknown", "opaque-model");
    expect(row.origin).toBe("served");
    expect(row.interactions.invoke.status).toBe("unsupported_in_browser");
    expect(row.interactions.chooseForAgent.status).toBe("unsupported_in_browser");
  });
});

describe("unavailable and safe projections", () => {
  test("required registry fields fail closed without dropping the bad row", () => {
    const missingName = { ...registryRow("llm"), name: undefined };
    const missingType = { ...registryRow("embedding", "missing-type"), model_type: null };
    const inventory = buildModelServiceInventory({ registry: { models: [missingName, missingType, "not-an-object"] } });
    expect(inventory.rows).toHaveLength(3);
    for (const row of inventory.rows) {
      expect(row.interactions.invoke.status).toBe("unavailable");
      expect(row.interactions.invoke.reason).toBe("invalid_registry_row");
      expect(row.interactions.manage.status).toBe("unavailable");
      expect(row.evidence).toContain("invalid");
    }
    expect(inventory.sources.registry).toBe("partial");
  });

  test("sparse valid capability flags stay valid and unspecified flags remain unknown", () => {
    const row = { ...registryRow("llm"), capabilities: { supports_vision: false } };
    const inventory = buildModelServiceInventory({ registry: { models: [row] } });
    expect(oneRow(inventory, "conversational").declaredFeatures).toEqual({
      toolCalling: null,
      visionInput: false,
      structuredOutput: null,
      reasoning: null,
    });
    expect(inventory.sources.registry).toBe("mapped");
    expect(inventory.problems).toEqual([]);
  });

  test("a wrong vision flag is unknown, never true-by-truthiness", () => {
    const row = { ...registryRow("llm"), capabilities: { supports_vision: "true", supports_tool_calling: 1 } };
    const inventory = buildModelServiceInventory({ registry: { models: [row] } });
    expect(capabilities(inventory, "llm-model")).toEqual(["conversational"]);
    expect(oneRow(inventory, "conversational").declaredFeatures).toEqual({
      toolCalling: null,
      visionInput: null,
      structuredOutput: null,
      reasoning: null,
    });
    expect(inventory.sources.registry).toBe("partial");
  });

  test.each([null, [[]], "bad", 4, { models: "bad" }, { data: "bad" }])("malformed owner responses produce unavailable source state: %j", (body) => {
    const inventory = buildModelServiceInventory({ registry: body, servedModels: body, agentModels: body, connectInfo: body });
    expect(inventory.sources).toEqual({ connectInfo: "unavailable", registry: "unavailable", servedModels: "unavailable", agentModels: "unavailable" });
    expect(inventory.rows).toEqual([]);
    expect(inventory.problems.every((problem) => problem.code === "invalid_response")).toBe(true);
  });

  test("an ACP error is partial availability and its arbitrary text is not relayed", () => {
    const inventory = buildModelServiceInventory({ agentModels: { models: [], error: "credential abc at private.internal:9999" } });
    expect(inventory.sources.agentModels).toBe("partial");
    expect(inventory.problems).toEqual([{ source: "agentModels", code: "agent_list_incomplete", row: null }]);
    expect(JSON.stringify(inventory)).not.toContain("credential abc");
    expect(JSON.stringify(inventory)).not.toContain("private.internal");
  });

  test("internal transport, storage, credential and management fields never reach the public inventory", () => {
    const inventory = buildModelServiceInventory({
      connectInfo: {
        zmq: { host: "private.internal", control_port: 5555, auth_type: "session", secret: "connect-secret" },
        services: { s3_url: "http://storage.internal:9000", rag_url: "http://rag.internal" },
        default_models: { chat: "svc-chat" },
        role_models: { chat: ["llm-model"] },
      },
      registry: { models: [registryRow("llm")] },
      servedModels: { data: [{ ...servedRow("llm-model-served"), upstream_url: "http://inference.internal:8000", api_key: "served-secret" }] },
    });
    const encoded = JSON.stringify(inventory);
    for (const marker of ["private.internal", "storage.internal", "inference.internal", "connect-secret", "served-secret", "internal-owner", "internal-project", "/srv/private", "private-models", "registry.internal"]) {
      expect(encoded).not.toContain(marker);
    }
    expect(inventory.rows[0]).not.toHaveProperty("host");
    expect(inventory.rows[0]).not.toHaveProperty("port");
    expect(inventory.rows[0]).not.toHaveProperty("storage_ref");
    expect(inventory.rows[0]).not.toHaveProperty("serving_profile");
    expect(inventory.rows[0]).not.toHaveProperty("owner_id");
    expect(inventory.rows[0]).not.toHaveProperty("health");
    expect(inventory.rows[0]).not.toHaveProperty("receipt");
  });

  test("omitted optional responses are explicit, not empty-success or fake health", () => {
    const inventory = buildModelServiceInventory({});
    expect(inventory).toEqual({
      rows: [],
      sources: { connectInfo: "not_provided", registry: "not_provided", servedModels: "not_provided", agentModels: "not_provided" },
      problems: [],
    });
  });
});
