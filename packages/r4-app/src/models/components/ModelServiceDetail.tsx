import type { ReactElement } from "react";

import type { EmbeddingDiagnostic as DiagnosticState } from "../hooks/useModelServices";
import type { ModelOperationContract, ModelOperationReason, ModelServiceRow } from "../types";
import { EmbeddingDiagnostic } from "./EmbeddingDiagnostic";
import { OperationBadge } from "./OperationBadge";

const ADAPTER_GUIDANCE: Readonly<Record<ModelOperationContract, string>> = {
  r4_venue_turn: "R4 venue-turn adapter required; no raw chat-completions fallback is offered here.",
  r4_subagent: "R4 implicit subagent adapter required; this role is not a direct agent-picker action.",
  r4_set_model: "R4 set-model capability is mapped. This page does not alter a session model.",
  r4_decision_evaluate: "Decision-only R4 evaluation adapter required; Nimble is not invoked as general chat.",
  r4_vision_describe: "R4 vision-description adapter required; VLM evidence comes only from registry capabilities.",
  umrs_vision_async: "BentoML async workflow adapter required: submit, then owner status/result/cancel. No conversational invoke.",
  umrs_ocr_workflow: "Registered UMRS OCR workflow adapter required; no chat or direct OCR endpoint is invented.",
  openai_embeddings: "The bounded diagnostic below uses the actual OpenAI-compatible owner embeddings route.",
  umrs_rag_rerank: "Owner-side reranking adapter required; retrieval is not relabelled as a reranker or embedding call.",
  umrs_model_registry: "Registry lifecycle adapter required. This page performs no registration, permission, or lifecycle mutation.",
};

const REASON_GUIDANCE: Readonly<Partial<Record<ModelOperationReason, string>>> = {
  not_served: "Registry presence only: no role, served-list, or agent-choice serving evidence was received.",
  not_conversational: "This family cannot be selected for conversational agent use.",
  not_agent_pickable: "No R4 agent-choice evidence was received.",
  implicit_subagent_role: "The fast role belongs to the implicit subagent flow, not the agent model picker.",
  unmapped_capability: "Unknown model type: read-only detail only, with no generic chat fallback.",
  no_public_transcription_route: "ASR has no public browser transcription route; no transcription call is offered.",
  role_not_manageable: "A role alias is not a registry lifecycle object.",
  not_a_registry_model: "This row has no registry lifecycle evidence.",
  ambiguous_registry_match: "Ambiguous owner references fail closed; no operation is offered.",
};

interface OperationDetailProps {
  label: string;
  operation: ModelServiceRow["interactions"]["invoke"];
}

function OperationDetail({ label, operation }: Readonly<OperationDetailProps>): ReactElement {
  const guidance = operation.contract === null ? REASON_GUIDANCE[operation.reason ?? "unmapped_capability"] : ADAPTER_GUIDANCE[operation.contract];
  return (
    <section className="r4-ms-operation-detail">
      <h3>{label}</h3>
      <OperationBadge operation={operation} />
      <dl><div><dt>Contract</dt><dd>{operation.contract ?? "none"}</dd></div><div><dt>Reason</dt><dd>{operation.reason ?? "none"}</dd></div></dl>
      <p>{guidance ?? "The owner response does not admit a browser operation. No fallback is attempted."}</p>
    </section>
  );
}

interface Props {
  row: ModelServiceRow;
  diagnostic: DiagnosticState | null;
  onRunEmbedding(row: ModelServiceRow, input: string): Promise<void>;
}

export function ModelServiceDetail({ row, diagnostic, onRunEmbedding }: Readonly<Props>): ReactElement {
  return (
    <aside className="r4-ms-panel r4-ms-detail" aria-labelledby="r4-ms-detail-heading">
      <p className="r4-ms-eyebrow">Selected capability</p>
      <h2 id="r4-ms-detail-heading">{row.label}</h2>
      <dl className="r4-ms-facts">
        <div><dt>Family</dt><dd>{row.capability}</dd></div>
        <div><dt>Origin</dt><dd>{row.origin}</dd></div>
        <div><dt>Registry type</dt><dd>{row.model?.type ?? "not supplied"}</dd></div>
        <div><dt>Registry status</dt><dd>{row.model?.status ?? "not supplied"}</dd></div>
        <div><dt>Registry scope</dt><dd>{row.model?.scope ?? "not supplied"}</dd></div>
        <div><dt>Public service reference</dt><dd>{row.serviceRef ?? "unreadable"}</dd></div>
        <div><dt>Served ids from /v1/models</dt><dd>{row.servedRefs.length ? row.servedRefs.join(", ") : "none supplied"}</dd></div>
        <div><dt>Evidence</dt><dd>{row.evidence.join(", ")}</dd></div>
        <div><dt>Current R4 agent model</dt><dd>{row.currentForAgent ? "yes, from R4 list response" : "not evidenced"}</dd></div>
      </dl>
      {row.backingModels.length ? <p><strong>Role backing models:</strong> {row.backingModels.join(", ")}</p> : null}
      {row.declaredFeatures ? (
        <p className="r4-ms-muted">Declared (untested): tools {String(row.declaredFeatures.toolCalling)}, vision {String(row.declaredFeatures.visionInput)}, structured output {String(row.declaredFeatures.structuredOutput)}, reasoning {String(row.declaredFeatures.reasoning)}.</p>
      ) : null}
      <OperationDetail label="Invoke" operation={row.interactions.invoke} />
      <OperationDetail label="Choose for R4 agent" operation={row.interactions.chooseForAgent} />
      <OperationDetail label="Manage / permissions" operation={row.interactions.manage} />
      {row.interactions.invoke.status === "available" && row.interactions.invoke.contract === "openai_embeddings" ? (
        <EmbeddingDiagnostic row={row} diagnostic={diagnostic} onRun={onRunEmbedding} />
      ) : null}
    </aside>
  );
}
