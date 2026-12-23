/**
 * Pure RW-2 projection of the actual UMRS registry, connect-info and served
 * model responses plus R4's model-choice responses.
 *
 * It performs no I/O and infers no liveness. `role_advertised` and
 * `served_listed` merely preserve what those owner responses said. Management
 * is separate from invocation and agent choice; all payloads are projected onto
 * the safe DTOs in `types.ts` rather than relayed.
 */

import type {
  ModelOperation,
  ModelOperationContract,
  ModelOperationReason,
  ModelRegistryProjection,
  ModelServiceCapability,
  ModelServiceEvidence,
  ModelServiceFeatures,
  ModelServiceInventory,
  ModelServiceInventoryInput,
  ModelServiceOrigin,
  ModelServiceProblem,
  ModelServiceProblemCode,
  ModelServiceRow,
  ModelServiceSource,
  ModelServiceSourceState,
  UmrsModelScope,
  UmrsModelStatus,
  UmrsModelType,
} from "./types";

type ServiceRole = "chat" | "fast" | "decision" | "vision" | "ocr" | "embed" | "rerank" | "asr";
type SourceStates = Record<ModelServiceSource, ModelServiceSourceState>;
type DraftReason = Extract<ModelOperationReason, "invalid_role_alias" | "unknown_role_alias" | "invalid_registry_row" | "invalid_model_row">;

interface Draft {
  key: string;
  origin: ModelServiceOrigin;
  capability: ModelServiceCapability;
  label: string;
  serviceRef: string | null;
  backingModels: string[];
  model: ModelRegistryProjection | null;
  declaredFeatures: ModelServiceFeatures | null;
  evidence: ModelServiceEvidence[];
  servedRefs: string[];
  agentSelectionRef: string | null;
  currentForAgent: boolean;
  role?: ServiceRole;
  registered: boolean;
  valid: boolean;
  ambiguous: boolean;
  invalidReason?: DraftReason;
}

interface RegistryEntry {
  drafts: Draft[];
  lookupNames: Set<string>;
}

interface RegistryResolution {
  match?: RegistryEntry;
  ambiguous: boolean;
}

interface Context {
  rows: Draft[];
  registries: RegistryEntry[];
  problems: ModelServiceProblem[];
  sources: SourceStates;
}

const MODEL_TYPES = new Set<UmrsModelType>(["llm", "vlm", "vision", "ocr", "embedding", "reranker", "science"]);
const MODEL_SCOPES = new Set<UmrsModelScope>(["system", "project", "user"]);
const MODEL_STATUSES = new Set<UmrsModelStatus>(["staging", "available", "deprecated"]);
const ROLE_ALIASES: Readonly<Record<ServiceRole, string>> = {
  chat: "svc-chat",
  fast: "svc-fast",
  decision: "svc-decision",
  vision: "svc-vision",
  ocr: "svc-ocr",
  embed: "svc-embed",
  rerank: "svc-rerank",
  asr: "svc-asr",
};
const ROLE_CAPABILITIES: Readonly<Record<ServiceRole, ModelServiceCapability>> = {
  chat: "conversational",
  fast: "conversational",
  decision: "decision",
  vision: "vision",
  ocr: "ocr",
  embed: "embedding",
  rerank: "reranker",
  asr: "asr",
};
const KNOWN_ROLES = new Set<ServiceRole>(Object.keys(ROLE_ALIASES) as ServiceRole[]);
const DECISION_NAMES = new Set(["bespoke-nimble-9b", "svc-decision"]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function pushUnique<T>(items: T[], value: T): void {
  if (!items.includes(value)) items.push(value);
}

function problem(ctx: Context, source: ModelServiceSource, code: ModelServiceProblemCode, row: number | null): void {
  ctx.problems.push({ source, code, row });
  if (ctx.sources[source] === "mapped") ctx.sources[source] = "partial";
}

function sourceInvalid(ctx: Context, source: ModelServiceSource): void {
  ctx.sources[source] = "unavailable";
  ctx.problems.push({ source, code: "invalid_response", row: null });
}

function initialSources(input: ModelServiceInventoryInput): SourceStates {
  return {
    connectInfo: input.connectInfo === undefined ? "not_provided" : "mapped",
    registry: input.registry === undefined ? "not_provided" : "mapped",
    servedModels: input.servedModels === undefined ? "not_provided" : "mapped",
    agentModels: input.agentModels === undefined ? "not_provided" : "mapped",
  };
}

function newDraft(key: string, origin: ModelServiceOrigin, capability: ModelServiceCapability): Draft {
  return {
    key,
    origin,
    capability,
    label: "",
    serviceRef: null,
    backingModels: [],
    model: null,
    declaredFeatures: null,
    evidence: [],
    servedRefs: [],
    agentSelectionRef: null,
    currentForAgent: false,
    registered: origin === "registry",
    valid: true,
    ambiguous: false,
  };
}

function unavailable(reason: ModelOperationReason): ModelOperation {
  return { status: "unavailable", contract: null, reason };
}

function stopped(status: "unsupported_in_browser", reason: ModelOperationReason): ModelOperation {
  return { status, contract: null, reason };
}

function usable(status: "available" | "adapters_required", contract: ModelOperationContract): ModelOperation {
  return { status, contract, reason: null };
}

function roleName(role: string | undefined): ServiceRole | undefined {
  return role !== undefined && KNOWN_ROLES.has(role as ServiceRole) ? (role as ServiceRole) : undefined;
}

function roleFromRef(ref: string): ServiceRole | undefined {
  const entry = Object.entries(ROLE_ALIASES).find(([, alias]) => alias === ref);
  return roleName(entry?.[0]);
}

function isDecisionName(ref: string | null): boolean {
  return ref !== null && DECISION_NAMES.has(ref.toLowerCase());
}

const TYPE_CAPABILITIES: Readonly<Record<UmrsModelType, readonly ModelServiceCapability[]>> = {
  llm: ["conversational"],
  vlm: ["conversational", "vision"],
  vision: ["vision"],
  ocr: ["ocr"],
  embedding: ["embedding"],
  reranker: ["reranker"],
  science: ["unknown"],
};

function registryCapabilities(name: string | undefined, rawType: unknown, features: ModelServiceFeatures): ModelServiceCapability[] {
  if (isDecisionName(name ?? null)) return ["decision"];
  if (!MODEL_TYPES.has(rawType as UmrsModelType)) return ["unknown"];
  const capabilities = [...TYPE_CAPABILITIES[rawType as UmrsModelType]];
  if (rawType === "llm" && features.visionInput === true) capabilities.push("vision");
  return capabilities;
}

function featuresOf(ctx: Context, raw: unknown, row: number): ModelServiceFeatures {
  if (raw !== undefined && asRecord(raw) === undefined) problem(ctx, "registry", "invalid_capabilities", row);
  const caps = asRecord(raw) ?? {};
  const features = {
    toolCalling: booleanValue(caps.supports_tool_calling),
    visionInput: booleanValue(caps.supports_vision),
    structuredOutput: booleanValue(caps.supports_structured_output),
    reasoning: booleanValue(caps.supports_reasoning),
  };
  const featureInputs = [caps.supports_tool_calling, caps.supports_vision, caps.supports_structured_output, caps.supports_reasoning];
  if (featureInputs.some((value) => value !== undefined && typeof value !== "boolean")) {
    problem(ctx, "registry", "invalid_capabilities", row);
  }
  return features;
}

function modelProjection(id: string, name: string, rawType: string, scope: string, status: string): ModelRegistryProjection {
  return {
    id,
    name,
    type: MODEL_TYPES.has(rawType as UmrsModelType) ? (rawType as UmrsModelType) : "unknown",
    scope: scope as UmrsModelScope,
    status: status as UmrsModelStatus,
  };
}

function servedName(row: Record<string, unknown>): string | undefined {
  return text(asRecord(row.serving_profile)?.served_model_name);
}

function registryRowValid(row: Record<string, unknown>, scope: unknown, status: unknown): boolean {
  return (
    text(row.model_id) !== undefined &&
    text(row.name) !== undefined &&
    text(row.model_type) !== undefined &&
    MODEL_SCOPES.has(scope as UmrsModelScope) &&
    MODEL_STATUSES.has(status as UmrsModelStatus)
  );
}

function parseRegistryRow(ctx: Context, value: unknown, index: number): RegistryEntry {
  const row = asRecord(value);
  const id = text(row?.model_id);
  const name = text(row?.name);
  const rawType = text(row?.model_type);
  const valid = row !== undefined && registryRowValid(row, row.scope, row.status);
  if (!valid) problem(ctx, "registry", "invalid_registry_row", index);
  const features = row === undefined ? emptyFeatures() : featuresOf(ctx, row.capabilities, index);
  const capabilities = registryCapabilities(name, rawType, features);
  const lookupNames = new Set<string>();
  for (const candidate of [id, name, servedName(row ?? {})]) if (candidate !== undefined) lookupNames.add(candidate);
  const drafts = capabilities.map((capability) => {
    const draft = newDraft(`registry:${index}:${capability}`, "registry", capability);
    draft.label = name ?? "(unavailable registry row)";
    draft.serviceRef = name ?? null;
    draft.declaredFeatures = features;
    draft.evidence = valid ? ["registry_entry"] : ["registry_entry", "invalid"];
    draft.valid = valid;
    draft.invalidReason = valid ? undefined : "invalid_registry_row";
    if (valid) draft.model = modelProjection(id!, name!, rawType!, row!.scope as string, row!.status as string);
    ctx.rows.push(draft);
    return draft;
  });
  return { drafts, lookupNames };
}

function emptyFeatures(): ModelServiceFeatures {
  return { toolCalling: null, visionInput: null, structuredOutput: null, reasoning: null };
}

function parseRegistry(ctx: Context, body: unknown): void {
  const record = asRecord(body);
  if (record === undefined || !Array.isArray(record.models)) {
    sourceInvalid(ctx, "registry");
    return;
  }
  ctx.registries = record.models.map((row, index) => parseRegistryRow(ctx, row, index));
}

function roleModelStrings(ctx: Context, value: unknown): Record<string, string[]> {
  if (value === undefined) return {};
  const record = asRecord(value);
  if (record === undefined) {
    problem(ctx, "connectInfo", "invalid_role_models", null);
    return {};
  }
  const result = Object.create(null) as Record<string, string[]>;
  for (const [role, rawNames] of Object.entries(record)) {
    if (!Array.isArray(rawNames)) {
      problem(ctx, "connectInfo", "invalid_role_models_row", null);
      continue;
    }
    result[role] = rawNames.flatMap((name) => (text(name) === undefined ? [] : [name!]));
    if (result[role]!.length !== rawNames.length) problem(ctx, "connectInfo", "invalid_role_models_row", null);
  }
  return result;
}

function connectInfoShapeValid(record: Record<string, unknown> | undefined): record is Record<string, unknown> {
  return record !== undefined && ("default_models" in record || "role_models" in record || "zmq" in record);
}

function roleCapability(role: ServiceRole | undefined): ModelServiceCapability {
  return role === undefined ? "unknown" : ROLE_CAPABILITIES[role];
}

function invalidRoleReason(role: ServiceRole | undefined): "unknown_role_alias" | "invalid_role_alias" {
  return role === undefined ? "unknown_role_alias" : "invalid_role_alias";
}

function expectedRoleAlias(role: ServiceRole | undefined): string {
  return role === undefined ? "" : ROLE_ALIASES[role];
}

function roleServiceRef(expected: string, valid: boolean): string | null {
  return valid ? expected : null;
}

function roleEvidence(valid: boolean): ModelServiceEvidence[] {
  return valid ? ["role_advertised"] : ["invalid"];
}

function roleBackingModels(role: ServiceRole | undefined, names: Record<string, string[]>): string[] {
  return role === undefined ? [] : [...(names[role] ?? [])];
}

function parseRole(ctx: Context, key: string, value: unknown, index: number, names: Record<string, string[]>): void {
  if (key === "fallback") return;
  const role = roleName(key);
  const expected = expectedRoleAlias(role);
  const valid = expected !== "" && value === expected;
  const draft = newDraft(`role:${index}:${key}`, "role", roleCapability(role));
  draft.label = expected || "(unknown role alias)";
  draft.serviceRef = roleServiceRef(expected, valid);
  draft.role = role;
  draft.valid = valid;
  draft.evidence = roleEvidence(valid);
  draft.invalidReason = invalidRoleReason(role);
  draft.backingModels = roleBackingModels(role, names);
  if (!valid) problem(ctx, "connectInfo", draft.invalidReason, index);
  ctx.rows.push(draft);
}

function addRoleRegistryEvidence(ctx: Context, role: ServiceRole | undefined, backingModels: readonly string[]): void {
  if (role === undefined) return;
  for (const model of backingModels) {
    const { match } = resolveRegistry(ctx, model, "connectInfo", null);
    for (const draft of match?.drafts ?? []) pushUnique(draft.evidence, "role_advertised");
  }
}

function parseConnectInfo(ctx: Context, body: unknown): void {
  const record = asRecord(body);
  if (!connectInfoShapeValid(record)) {
    sourceInvalid(ctx, "connectInfo");
    return;
  }
  const rawRoles = record.default_models;
  const names = roleModelStrings(ctx, record.role_models);
  if (rawRoles === undefined) return;
  const defaults = asRecord(rawRoles);
  if (defaults === undefined) {
    problem(ctx, "connectInfo", "invalid_default_models", null);
    return;
  }
  const firstNewRow = ctx.rows.length;
  Object.entries(defaults).forEach(([key, value], index) => parseRole(ctx, key, value, index, names));
  for (const draft of ctx.rows.slice(firstNewRow)) {
    if (draft.valid) addRoleRegistryEvidence(ctx, draft.role, draft.backingModels);
  }
}

function markRegistryAmbiguous(entry: RegistryEntry): void {
  for (const draft of entry.drafts) {
    draft.ambiguous = true;
    pushUnique(draft.evidence, "ambiguous_registry_match");
  }
}

function resolveRegistry(
  ctx: Context,
  ref: string,
  source: ModelServiceSource,
  row: number | null,
): RegistryResolution {
  const matches = ctx.registries.filter((entry) => entry.lookupNames.has(ref));
  if (matches.length === 1) return { match: matches[0], ambiguous: false };
  if (matches.length === 0) return { ambiguous: false };
  for (const entry of matches) markRegistryAmbiguous(entry);
  problem(ctx, source, "ambiguous_registry_match", row);
  return { ambiguous: true };
}

function enrichFromServed(drafts: Draft[], id: string): void {
  for (const draft of drafts) {
    pushUnique(draft.evidence, "served_listed");
    pushUnique(draft.servedRefs, id);
  }
}

function servedAliasCapability(ref: string): { capability: ModelServiceCapability; role?: ServiceRole } {
  const role = roleFromRef(ref);
  if (role !== undefined) return { capability: ROLE_CAPABILITIES[role], role };
  if (ref === "svc-vision2") return { capability: "vision" };
  if (isDecisionName(ref)) return { capability: "decision", role: "decision" };
  return { capability: "unknown" };
}

function servedRegistryResolution(
  ctx: Context,
  catalogModel: string | undefined,
  id: string,
  index: number,
): RegistryResolution {
  const primary = resolveRegistry(ctx, catalogModel ?? id, "servedModels", index);
  if (primary.ambiguous || primary.match !== undefined || catalogModel === undefined) return primary;
  return resolveRegistry(ctx, id, "servedModels", index);
}

function parseServedRow(ctx: Context, value: unknown, index: number): void {
  const record = asRecord(value);
  const id = text(record?.id);
  if (id === undefined) {
    problem(ctx, "servedModels", "invalid_served_row", index);
    ctx.rows.push(invalidStandalone(`served:${index}:invalid`, "served"));
    return;
  }
  const catalogModel = text(record?.catalog_model);
  const resolution = servedRegistryResolution(ctx, catalogModel, id, index);
  if (resolution.ambiguous) return;
  if (resolution.match !== undefined) {
    enrichFromServed(resolution.match.drafts, id);
    return;
  }
  const inferred = servedAliasCapability(id);
  const draft = newDraft(`served:${index}:${inferred.capability}`, "served", inferred.capability);
  draft.label = id;
  draft.serviceRef = id;
  draft.role = inferred.role;
  draft.registered = false;
  draft.evidence = ["served_listed"];
  draft.servedRefs = [id];
  ctx.rows.push(draft);
}

function invalidStandalone(key: string, origin: ModelServiceOrigin): Draft {
  const draft = newDraft(key, origin, "unknown");
  draft.label = "(unavailable model row)";
  draft.valid = false;
  draft.evidence = ["invalid"];
  draft.registered = false;
  draft.invalidReason = "invalid_model_row";
  return draft;
}

function parseServedModels(ctx: Context, body: unknown): void {
  const record = asRecord(body);
  if (record === undefined || !Array.isArray(record.data)) {
    sourceInvalid(ctx, "servedModels");
    return;
  }
  record.data.forEach((row, index) => parseServedRow(ctx, row, index));
}

function agentProblems(ctx: Context, record: Record<string, unknown>): void {
  if (text(record.error) !== undefined) problem(ctx, "agentModels", "agent_list_incomplete", null);
  if (!Array.isArray(record.problems)) return;
  record.problems.forEach((_value, index) => problem(ctx, "agentModels", "agent_probe_failed", index));
}

function agentRef(record: Record<string, unknown> | undefined): string | undefined {
  return text(record?.id) ?? text(record?.name);
}

function enrichFromAgent(drafts: Draft[], ref: string, current: string, index: number, ctx: Context): void {
  const conversational = drafts.filter((draft) => draft.capability === "conversational");
  if (conversational.length === 0) problem(ctx, "agentModels", "non_conversational_agent_row", index);
  for (const draft of drafts) {
    pushUnique(draft.evidence, "served_listed");
    pushUnique(draft.evidence, "agent_pickable");
  }
  for (const draft of conversational) {
    if (draft.agentSelectionRef === null) draft.agentSelectionRef = ref;
    draft.currentForAgent ||= ref === current;
  }
}

function standaloneAgent(ctx: Context, ref: string, current: string, index: number): void {
  const inferred = servedAliasCapability(ref);
  const conversational = inferred.capability === "conversational";
  const draft = newDraft(`agent:${index}:${inferred.capability}`, "agent", inferred.capability);
  draft.label = ref;
  draft.serviceRef = ref;
  draft.role = inferred.role;
  draft.registered = false;
  draft.evidence = ["served_listed", "agent_pickable"];
  if (conversational) {
    draft.agentSelectionRef = ref;
    draft.currentForAgent = ref === current;
  } else if (inferred.capability !== "unknown") {
    problem(ctx, "agentModels", "non_conversational_agent_row", index);
  }
  ctx.rows.push(draft);
}

function parseAgentRow(ctx: Context, value: unknown, current: string, index: number): void {
  const record = asRecord(value);
  const ref = agentRef(record);
  if (ref === undefined) {
    problem(ctx, "agentModels", "invalid_agent_row", index);
    ctx.rows.push(invalidStandalone(`agent:${index}:invalid`, "agent"));
    return;
  }
  const resolution = resolveRegistry(ctx, ref, "agentModels", index);
  if (resolution.match !== undefined) enrichFromAgent(resolution.match.drafts, ref, current, index, ctx);
  else if (!resolution.ambiguous) standaloneAgent(ctx, ref, current, index);
}

function parseAgentModels(ctx: Context, body: unknown): void {
  const record = asRecord(body);
  if (record === undefined || !Array.isArray(record.models)) {
    sourceInvalid(ctx, "agentModels");
    return;
  }
  const current = typeof record.current === "string" ? record.current : "";
  if (record.current !== undefined && typeof record.current !== "string") problem(ctx, "agentModels", "invalid_agent_row", null);
  record.models.forEach((row, index) => parseAgentRow(ctx, row, current, index));
  agentProblems(ctx, record);
}

function invalidReason(draft: Draft): ModelOperationReason {
  return draft.invalidReason ?? "invalid_model_row";
}

function hasServingEvidence(draft: Draft): boolean {
  return ["role_advertised", "served_listed", "agent_pickable"].some((kind) => draft.evidence.includes(kind as ModelServiceEvidence));
}

function directInvocation(capability: ModelServiceCapability, draft: Draft): ModelOperation {
  if (capability === "conversational") return usable("adapters_required", draft.role === "fast" ? "r4_subagent" : "r4_venue_turn");
  if (capability === "decision") return usable("adapters_required", "r4_decision_evaluate");
  if (capability === "vision") {
    const asyncVision = draft.serviceRef === "svc-vision2" || draft.model?.type === "vision";
    return usable("adapters_required", asyncVision ? "umrs_vision_async" : "r4_vision_describe");
  }
  if (capability === "ocr") return usable("adapters_required", "umrs_ocr_workflow");
  if (capability === "embedding") return usable("available", "openai_embeddings");
  return usable("adapters_required", "umrs_rag_rerank");
}

function invokeOperation(draft: Draft): ModelOperation {
  if (draft.ambiguous) return unavailable("ambiguous_registry_match");
  if (!draft.valid) return unavailable(invalidReason(draft));
  if (draft.model?.type === "science") return stopped("unsupported_in_browser", "runs_as_job");
  if (draft.capability === "unknown") return stopped("unsupported_in_browser", "unmapped_capability");
  if (draft.capability === "asr") return stopped("unsupported_in_browser", "no_public_transcription_route");
  if (!hasServingEvidence(draft) || draft.model?.status === "staging") return unavailable("not_served");
  return directInvocation(draft.capability, draft);
}

function chooseOperation(draft: Draft): ModelOperation {
  if (draft.ambiguous) return unavailable("ambiguous_registry_match");
  if (!draft.valid) return unavailable(invalidReason(draft));
  if (draft.capability !== "conversational") return stopped("unsupported_in_browser", "not_conversational");
  if (draft.role === "fast") return stopped("unsupported_in_browser", "implicit_subagent_role");
  if (draft.agentSelectionRef !== null || draft.role === "chat") return usable("available", "r4_set_model");
  return unavailable("not_agent_pickable");
}

function manageOperation(draft: Draft): ModelOperation {
  if (draft.ambiguous) return unavailable("ambiguous_registry_match");
  if (draft.registered && draft.valid) return usable("adapters_required", "umrs_model_registry");
  if (draft.origin === "registry") return unavailable("invalid_registry_row");
  if (draft.origin === "role" || draft.role !== undefined) return stopped("unsupported_in_browser", "role_not_manageable");
  if (!draft.valid) return unavailable(invalidReason(draft));
  return unavailable("not_a_registry_model");
}

function finalizeRow(draft: Draft): ModelServiceRow {
  return {
    key: draft.key,
    origin: draft.origin,
    capability: draft.capability,
    label: draft.label,
    serviceRef: draft.serviceRef,
    backingModels: draft.backingModels,
    model: draft.model,
    declaredFeatures: draft.declaredFeatures,
    evidence: draft.evidence,
    servedRefs: draft.servedRefs,
    agentSelectionRef: draft.agentSelectionRef,
    currentForAgent: draft.currentForAgent,
    interactions: { invoke: invokeOperation(draft), chooseForAgent: chooseOperation(draft), manage: manageOperation(draft) },
  };
}

export function buildModelServiceInventory(input: ModelServiceInventoryInput): ModelServiceInventory {
  const ctx: Context = { rows: [], registries: [], problems: [], sources: initialSources(input) };
  if (input.registry !== undefined) parseRegistry(ctx, input.registry);
  if (input.connectInfo !== undefined) parseConnectInfo(ctx, input.connectInfo);
  if (input.servedModels !== undefined) parseServedModels(ctx, input.servedModels);
  if (input.agentModels !== undefined) parseAgentModels(ctx, input.agentModels);
  return { rows: ctx.rows.map(finalizeRow), sources: ctx.sources, problems: ctx.problems };
}
