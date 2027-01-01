import type { ReactElement } from "react";

import {
  QUESTION_LABELS,
  capabilityLabel,
  evidenceText,
  featureFacts,
  modelScopeLabel,
  modelStatusLabel,
  operationSentence,
  rowLabel,
  type ModelQuestion,
} from "../display";
import type { EmbeddingDiagnostic as DiagnosticState } from "../hooks/useModelServices";
import type { ModelOperation, ModelServiceRow } from "../types";
import { EmbeddingDiagnostic } from "./EmbeddingDiagnostic";
import { OperationBadge } from "./OperationBadge";

const QUESTIONS: readonly ModelQuestion[] = ["invoke", "chooseForAgent", "manage"];

/** One question about the model: the answer, then why and what to do. */
function OperationDetail({ question, operation }: Readonly<{ question: ModelQuestion; operation: ModelOperation }>): ReactElement {
  return (
    <section className="r4-ms-operation-detail" data-question={question}>
      <h3>{QUESTION_LABELS[question]}</h3>
      <OperationBadge question={question} operation={operation} />
      <p>{operationSentence(operation)}</p>
    </section>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: string }>): ReactElement {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function ListedFacts({ row }: Readonly<{ row: ModelServiceRow }>): ReactElement {
  return (
    <dl className="r4-ms-facts">
      <Fact label="Kind" value={capabilityLabel(row.capability)} />
      <Fact label="Where it is listed" value={evidenceText(row.evidence)} />
      {row.model ? <Fact label="State in the model list" value={modelStatusLabel(row.model.status)} /> : null}
      {row.model ? <Fact label="Shared with" value={modelScopeLabel(row.model.scope)} /> : null}
      {row.backingModels.length ? <Fact label="Models behind this role" value={row.backingModels.join(", ")} /> : null}
      {row.currentForAgent ? <Fact label="The agent uses this model" value="Yes" /> : null}
    </dl>
  );
}

function StatedFeatures({ row }: Readonly<{ row: ModelServiceRow }>): ReactElement | null {
  if (!row.declaredFeatures) return null;
  return (
    <section className="r4-ms-stated">
      <h3>Stated in the model list (not tested)</h3>
      <dl className="r4-ms-facts">
        {featureFacts(row.declaredFeatures).map((fact) => <Fact key={fact.label} label={fact.label} value={fact.value} />)}
      </dl>
    </section>
  );
}

function codes(operation: ModelOperation): string {
  return `${operation.status} · contract ${operation.contract ?? "none"} · reason ${operation.reason ?? "none"}`;
}

/** The inventory's own codes and references, for whoever reports a problem. */
function TechnicalDetails({ row }: Readonly<{ row: ModelServiceRow }>): ReactElement {
  return (
    <details className="r4-ms-technical">
      <summary>Technical details</summary>
      <dl className="r4-ms-facts">
        <Fact label="Origin" value={row.origin} />
        <Fact label="Registry type" value={row.model?.type ?? "not supplied"} />
        <Fact label="Registry status" value={row.model?.status ?? "not supplied"} />
        <Fact label="Registry scope" value={row.model?.scope ?? "not supplied"} />
        <Fact label="Public service reference" value={row.serviceRef ?? "unreadable"} />
        <Fact label="Served ids from /v1/models" value={row.servedRefs.length ? row.servedRefs.join(", ") : "none supplied"} />
        <Fact label="Evidence" value={row.evidence.join(", ")} />
        {QUESTIONS.map((question) => <Fact key={question} label={QUESTION_LABELS[question]} value={codes(row.interactions[question])} />)}
      </dl>
    </details>
  );
}

function canTestEmbedding(row: ModelServiceRow): boolean {
  return row.interactions.invoke.status === "available" && row.interactions.invoke.contract === "openai_embeddings";
}

interface Props {
  row: ModelServiceRow;
  diagnostic: DiagnosticState | null;
  onRunEmbedding(row: ModelServiceRow, input: string): Promise<void>;
}

export function ModelServiceDetail({ row, diagnostic, onRunEmbedding }: Readonly<Props>): ReactElement {
  return (
    <aside className="r4-ms-panel r4-ms-detail" aria-labelledby="r4-ms-detail-heading">
      <p className="r4-ms-eyebrow">Selected model</p>
      <h2 id="r4-ms-detail-heading">{rowLabel(row)}</h2>
      <ListedFacts row={row} />
      <StatedFeatures row={row} />
      {QUESTIONS.map((question) => <OperationDetail key={question} question={question} operation={row.interactions[question]} />)}
      {canTestEmbedding(row) ? <EmbeddingDiagnostic row={row} diagnostic={diagnostic} onRun={onRunEmbedding} /> : null}
      <TechnicalDetails row={row} />
    </aside>
  );
}
