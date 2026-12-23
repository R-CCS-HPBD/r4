/**
 * Browser-safe RW-2 model-service inventory types.
 *
 * This is a mapping contract, not a health report or an invocation receipt.
 * Owner responses are accepted as `unknown` at the module boundary so malformed
 * bodies and fields become explicit unavailable state rather than exceptions.
 */

export type ModelServiceCapability =
  | "conversational"
  | "decision"
  | "vision"
  | "ocr"
  | "embedding"
  | "reranker"
  | "asr"
  | "unknown";

export type ModelServiceSource = "connectInfo" | "registry" | "servedModels" | "agentModels";
export type ModelServiceSourceState = "not_provided" | "mapped" | "partial" | "unavailable";
export type ModelServiceOrigin = "role" | "registry" | "served" | "agent";
export type ModelServiceEvidence =
  | "role_advertised"
  | "registry_entry"
  | "served_listed"
  | "agent_pickable"
  | "ambiguous_registry_match"
  | "invalid";

/** UMRS `ModelType`, deliberately excluding ASR (a roster role, not a ModelType). */
export type UmrsModelType = "llm" | "vlm" | "vision" | "ocr" | "embedding" | "reranker" | "science";
export type UmrsModelScope = "system" | "project" | "user";
export type UmrsModelStatus = "staging" | "available" | "deprecated";

/**
 * `available` means a direct public owner API is mapped, not that a call ran.
 * `adapters_required` means the owner has the capability but the browser needs
 * its family-specific flow. `unsupported_in_browser` is a deliberate stop, and
 * `unavailable` means evidence or required fields were absent or inconsistent.
 */
export type ModelOperationStatus = "available" | "adapters_required" | "unsupported_in_browser" | "unavailable";

export type ModelOperationContract =
  | "r4_venue_turn"
  | "r4_subagent"
  | "r4_set_model"
  | "r4_decision_evaluate"
  | "r4_vision_describe"
  | "umrs_vision_async"
  | "umrs_ocr_workflow"
  | "openai_embeddings"
  | "umrs_rag_rerank"
  | "umrs_model_registry";

export type ModelOperationReason =
  | "not_served"
  | "runs_as_job"
  | "not_conversational"
  | "not_agent_pickable"
  | "implicit_subagent_role"
  | "unmapped_capability"
  | "no_public_transcription_route"
  | "role_not_manageable"
  | "not_a_registry_model"
  | "invalid_role_alias"
  | "unknown_role_alias"
  | "invalid_registry_row"
  | "invalid_model_row"
  | "ambiguous_registry_match";

export interface ModelOperation {
  status: ModelOperationStatus;
  /** Null for unknown, unavailable, or deliberately unmapped operations. */
  contract: ModelOperationContract | null;
  /** A fixed safe code; never arbitrary owner error text. */
  reason: ModelOperationReason | null;
}

export interface ModelServiceFeatures {
  /** Null means the owner did not supply a valid boolean. */
  toolCalling: boolean | null;
  visionInput: boolean | null;
  structuredOutput: boolean | null;
  reasoning: boolean | null;
}

export interface ModelRegistryProjection {
  id: string;
  name: string;
  type: UmrsModelType | "unknown";
  scope: UmrsModelScope;
  status: UmrsModelStatus;
}

export interface ModelServiceRow {
  /** Stable within this response mapping; it is not an owner storage key. */
  key: string;
  origin: ModelServiceOrigin;
  capability: ModelServiceCapability;
  label: string;
  /** Public role alias or model reference; null for an unreadable row. */
  serviceRef: string | null;
  backingModels: readonly string[];
  model: ModelRegistryProjection | null;
  declaredFeatures: ModelServiceFeatures | null;
  /** Actual list/advertisement evidence, never a synthetic health signal. */
  evidence: readonly ModelServiceEvidence[];
  /** Exact variants from UMRS `/v1/models`, when present. */
  servedRefs: readonly string[];
  /** The R4 `list_models`/`models/list` value needed by `set_model`, if any. */
  agentSelectionRef: string | null;
  currentForAgent: boolean;
  interactions: {
    invoke: ModelOperation;
    chooseForAgent: ModelOperation;
    manage: ModelOperation;
  };
}

export type ModelServiceProblemCode =
  | "invalid_response"
  | "invalid_default_models"
  | "invalid_role_alias"
  | "unknown_role_alias"
  | "invalid_role_models"
  | "invalid_role_models_row"
  | "invalid_registry_row"
  | "invalid_capabilities"
  | "invalid_served_row"
  | "agent_list_incomplete"
  | "agent_probe_failed"
  | "non_conversational_agent_row"
  | "invalid_agent_row"
  | "ambiguous_registry_match";

export interface ModelServiceProblem {
  source: ModelServiceSource;
  code: ModelServiceProblemCode;
  /** Response row index, not a payload or exception string. */
  row: number | null;
}

export interface ModelServiceInventory {
  rows: readonly ModelServiceRow[];
  sources: Readonly<Record<ModelServiceSource, ModelServiceSourceState>>;
  problems: readonly ModelServiceProblem[];
}

/** Direct owner response slots. No endpoint URL or credential belongs here. */
export interface ModelServiceInventoryInput {
  /** UMRS `GET /ops/connect-info`; only default_models and role_models are read. */
  connectInfo?: unknown;
  /** UMRS `GET /models` (`ModelListResponse.models`). */
  registry?: unknown;
  /** UMRS OpenAI-compatible `GET /llm/v1/models` (`data`). */
  servedModels?: unknown;
  /** R4 bridge `list_models` or ACP `models/list` response (`models`). */
  agentModels?: unknown;
}
