import type { ReactElement } from "react";

import { QUESTION_LABELS, capabilityLabel, evidenceText, rowLabel } from "../display";
import type { ModelServiceCapability, ModelServiceRow } from "../types";
import { OperationBadge } from "./OperationBadge";

const FAMILY_ORDER: readonly ModelServiceCapability[] = [
  "conversational",
  "decision",
  "vision",
  "ocr",
  "embedding",
  "reranker",
  "asr",
  "unknown",
];

export function familyCounts(rows: readonly ModelServiceRow[]): Readonly<Record<ModelServiceCapability, number>> {
  const counts = Object.fromEntries(FAMILY_ORDER.map((family) => [family, 0])) as Record<ModelServiceCapability, number>;
  for (const row of rows) counts[row.capability] += 1;
  return counts;
}

export function FamilyCounts({ rows }: Readonly<{ rows: readonly ModelServiceRow[] }>): ReactElement {
  const counts = familyCounts(rows);
  return (
    <ul className="r4-ms-family-counts" aria-label="Number of models of each kind">
      {FAMILY_ORDER.map((family) => (
        <li key={family} data-family={family}><strong>{counts[family]}</strong><span>{capabilityLabel(family)}</span></li>
      ))}
    </ul>
  );
}

interface MatrixProps {
  rows: readonly ModelServiceRow[];
  selectedKey: string | undefined;
  onSelect(key: string): void;
}

function MatrixRow({ row, selected, onSelect }: Readonly<{ row: ModelServiceRow; selected: boolean; onSelect(key: string): void }>): ReactElement {
  return (
    <tr data-selected={selected ? "true" : "false"}>
      <th scope="row">
        <button type="button" className="r4-ms-row-select" aria-pressed={selected} onClick={() => onSelect(row.key)}>
          <span>{rowLabel(row)}</span><small>{capabilityLabel(row.capability)}</small>
        </button>
      </th>
      <td><span className="r4-ms-evidence">{evidenceText(row.evidence)}</span></td>
      <td><OperationBadge question="invoke" operation={row.interactions.invoke} /></td>
      <td><OperationBadge question="chooseForAgent" operation={row.interactions.chooseForAgent} /></td>
      <td><OperationBadge question="manage" operation={row.interactions.manage} /></td>
    </tr>
  );
}

export function ModelServiceMatrix({ rows, selectedKey, onSelect }: Readonly<MatrixProps>): ReactElement {
  return (
    <section className="r4-ms-panel" aria-labelledby="r4-ms-matrix-heading">
      <h2 id="r4-ms-matrix-heading">Models</h2>
      <FamilyCounts rows={rows} />
      {rows.length === 0 ? <p className="r4-ms-empty">No models were found in the lists that could be read.</p> : null}
      {/* Outside the scrolling box: at a narrow width the sentence wraps in
          the card instead of being laid out at the table's width and cut. */}
      <p id="r4-ms-matrix-note" className="r4-ms-table-note">What each model can be used for. Choose a model to see why. A model listed here has not been tested.</p>
      <div className="r4-ms-table-scroll" role="region" aria-label="Models and what each can be used for" tabIndex={0}>
        <table className="r4-ms-table" aria-labelledby="r4-ms-matrix-heading" aria-describedby="r4-ms-matrix-note">
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Where it is listed</th>
              <th scope="col">{QUESTION_LABELS.invoke}</th>
              <th scope="col">{QUESTION_LABELS.chooseForAgent}</th>
              <th scope="col">{QUESTION_LABELS.manage}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <MatrixRow key={row.key} row={row} selected={selectedKey === row.key} onSelect={onSelect} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
