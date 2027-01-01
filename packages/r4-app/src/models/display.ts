/**
 * The words the Model Services page shows (UX review 2026-12-30,
 * web-next-rubric-32, decision D9). The inventory keeps its own codes
 * (`types.ts`: statuses, reasons, contracts, evidence, problem codes); this
 * module is the only place that turns one into what a researcher reads:
 * whether a model can be used, why not, and what can be done about it. The
 * codes themselves are shown only under "Technical details". Pure.
 */

import type {
  ModelOperation,
  ModelOperationContract,
  ModelOperationReason,
  ModelOperationStatus,
  ModelServiceCapability,
  ModelServiceEvidence,
  ModelServiceFeatures,
  ModelServiceProblem,
  ModelServiceProblemCode,
  ModelServiceRow,
  ModelServiceSource,
  UmrsModelScope,
  UmrsModelStatus,
} from "./types";

/** The three questions the page answers about a model. */
export type ModelQuestion = "invoke" | "chooseForAgent" | "manage";

export const QUESTION_LABELS: Readonly<Record<ModelQuestion, string>> = {
  invoke: "Use from this page",
  chooseForAgent: "As the agent's model",
  manage: "Manage",
};

/** The same status reads differently per question: "available" for the
 * agent means it can be the agent's model, not that this page sets it. */
const STATUS_LABELS: Readonly<Record<ModelQuestion, Readonly<Record<ModelOperationStatus, string>>>> = {
  invoke: {
    available: "Can be tested here",
    adapters_required: "Used through R4",
    unsupported_in_browser: "Not in the browser",
    unavailable: "Not available",
  },
  chooseForAgent: {
    available: "Can be used",
    adapters_required: "Not on this page",
    unsupported_in_browser: "Cannot be used",
    unavailable: "Not available",
  },
  manage: {
    available: "Available",
    adapters_required: "Not on this page",
    unsupported_in_browser: "Cannot be managed",
    unavailable: "Not available",
  },
};

export function statusLabel(question: ModelQuestion, status: ModelOperationStatus): string {
  return STATUS_LABELS[question][status];
}

const CONTRACT_SENTENCES: Readonly<Record<ModelOperationContract, string>> = {
  r4_venue_turn: "The agent uses this model in conversations. It cannot be called directly from this page.",
  r4_subagent: "The agent uses this fast model for its own sub-tasks. It cannot be called directly from this page.",
  r4_set_model: "The agent can use this model. This page does not change the model of a conversation.",
  r4_decision_evaluate: "The agent uses this model for short decisions only; it is not a chat model.",
  r4_vision_describe: "The agent uses this model to describe images. It cannot be called directly from this page.",
  umrs_vision_async: "Image analysis with this model runs as a background job, so there is nothing to call from this page.",
  umrs_ocr_workflow: "Text recognition with this model runs as a workflow, so there is nothing to call from this page.",
  openai_embeddings: "You can send a short text to this model with “Test embedding” below.",
  umrs_rag_rerank: "Document search uses this model to order its results. It cannot be called directly from this page.",
  umrs_model_registry: "This model is in the project's model list. Adding models and changing who may use them is not done on this page.",
};

const REASON_SENTENCES: Readonly<Record<ModelOperationReason, string>> = {
  not_served: "This model is in the model list, but nothing says it is running.",
  runs_as_job: "This model runs as a batch job, not from the browser.",
  not_conversational: "Not a chat model, so the agent cannot hold a conversation with it.",
  not_agent_pickable: "Nothing says the agent can use this model.",
  implicit_subagent_role: "The agent picks this fast model by itself for sub-tasks; it is never chosen by hand.",
  unmapped_capability: "R4 does not know this kind of model, so it only shows its details.",
  no_public_transcription_route: "Speech-to-text has no service that a browser can call.",
  role_not_manageable: "This is a role name that points at a model, not a model that can be managed.",
  not_a_registry_model: "This model is not in the project's model list, so there is nothing to manage.",
  invalid_role_alias: "The server's entry for this role is not the name R4 expects.",
  unknown_role_alias: "The server named a role that R4 does not know.",
  invalid_registry_row: "This entry in the model list is incomplete.",
  invalid_model_row: "The server sent an entry without a model name.",
  ambiguous_registry_match: "More than one entry in the model list has this name, so R4 cannot tell which is meant.",
};

/** What a reader can do when the entry itself is at fault. */
const BROKEN_ENTRY = "Refresh to read it again; if it stays, tell the project's administrator.";
const BROKEN_REASONS: ReadonlySet<ModelOperationReason> = new Set<ModelOperationReason>([
  "invalid_role_alias",
  "unknown_role_alias",
  "invalid_registry_row",
  "invalid_model_row",
  "ambiguous_registry_match",
]);

/** Why the answer to one question is what it is, and what to do about it. */
export function operationSentence(operation: ModelOperation): string {
  if (operation.contract !== null) return CONTRACT_SENTENCES[operation.contract];
  const reason = operation.reason ?? "unmapped_capability";
  const sentence = REASON_SENTENCES[reason];
  return BROKEN_REASONS.has(reason) ? `${sentence} ${BROKEN_ENTRY}` : sentence;
}

const CAPABILITY_LABELS: Readonly<Record<ModelServiceCapability, string>> = {
  conversational: "Chat",
  decision: "Decision",
  vision: "Vision",
  ocr: "Text recognition",
  embedding: "Embedding",
  reranker: "Reranker",
  asr: "Speech to text",
  unknown: "Other",
};

export function capabilityLabel(capability: ModelServiceCapability): string {
  return CAPABILITY_LABELS[capability];
}

const EVIDENCE_LABELS: Readonly<Record<ModelServiceEvidence, string>> = {
  role_advertised: "assigned to a role",
  registry_entry: "in the model list",
  served_listed: "listed by the model server",
  agent_pickable: "offered to the agent",
  ambiguous_registry_match: "name used more than once",
  invalid: "incomplete entry",
};

/** Where a model is listed, as words: "in the model list, listed by the model server". */
export function evidenceText(evidence: readonly ModelServiceEvidence[]): string {
  if (evidence.length === 0) return "not listed anywhere";
  return evidence.map((kind) => EVIDENCE_LABELS[kind]).join(", ");
}

const MODEL_STATUS_LABELS: Readonly<Record<UmrsModelStatus, string>> = {
  staging: "Being set up",
  available: "Ready",
  deprecated: "Being retired",
};

const MODEL_SCOPE_LABELS: Readonly<Record<UmrsModelScope, string>> = {
  system: "Everyone",
  project: "This project",
  user: "Only you",
};

export function modelStatusLabel(status: UmrsModelStatus): string {
  return MODEL_STATUS_LABELS[status];
}

export function modelScopeLabel(scope: UmrsModelScope): string {
  return MODEL_SCOPE_LABELS[scope];
}

function stated(value: boolean | null): string {
  if (value === null) return "Not stated";
  return value ? "Yes" : "No";
}

/** What the model list states about a model (stated, never tested). */
export function featureFacts(features: ModelServiceFeatures): readonly { label: string; value: string }[] {
  return [
    { label: "Tool use", value: stated(features.toolCalling) },
    { label: "Image input", value: stated(features.visionInput) },
    { label: "Structured output", value: stated(features.structuredOutput) },
    { label: "Reasoning", value: stated(features.reasoning) },
  ];
}

/** The model the agent uses, when the lists say which; null when they do not. */
export function agentModelName(rows: readonly ModelServiceRow[]): string | null {
  const current = rows.find((row) => row.currentForAgent);
  return current === undefined ? null : rowLabel(current);
}

const SOURCE_NAMES: Readonly<Record<ModelServiceSource, string>> = {
  connectInfo: "Role list",
  registry: "Model list",
  servedModels: "Model server's list",
  agentModels: "Agent's model list",
};

export function sourceName(source: ModelServiceSource): string {
  return SOURCE_NAMES[source];
}

const PROBLEM_SENTENCES: Readonly<Record<ModelServiceProblemCode, string>> = {
  invalid_response: "the answer could not be read",
  invalid_default_models: "the roles could not be read",
  invalid_role_alias: "a role does not have the name R4 expects",
  unknown_role_alias: "a role is not known to R4",
  invalid_role_models: "the models behind the roles could not be read",
  invalid_role_models_row: "the models behind one role could not be read",
  invalid_registry_row: "the entry is incomplete",
  invalid_capabilities: "what the model can do is not stated in a readable way",
  invalid_served_row: "the entry has no model name",
  agent_list_incomplete: "the list is incomplete",
  agent_probe_failed: "one model could not be checked",
  non_conversational_agent_row: "a model that is not a chat model was offered to the agent",
  invalid_agent_row: "the entry has no model name",
  ambiguous_registry_match: "the name matches more than one entry in the model list",
};

/** "Model list, entry 1: the entry is incomplete" (entries are counted from 1). */
export function problemSentence(problem: ModelServiceProblem): string {
  const where = problem.row === null ? sourceName(problem.source) : `${sourceName(problem.source)}, entry ${problem.row + 1}`;
  return `${where}: ${PROBLEM_SENTENCES[problem.code]}`;
}

/** "1 entry" / "3 entries". */
export function entryCount(count: number): string {
  return count === 1 ? "1 entry" : `${count} entries`;
}

/** The inventory's placeholders for an entry without a readable name. */
const UNNAMED_LABELS: Readonly<Record<string, string>> = {
  "(unavailable registry row)": "Unnamed entry in the model list",
  "(unknown role alias)": "Unknown role",
  "(unavailable model row)": "Unnamed entry",
};

/** The name a model is shown under. */
export function rowLabel(row: ModelServiceRow): string {
  return UNNAMED_LABELS[row.label] ?? row.label;
}
