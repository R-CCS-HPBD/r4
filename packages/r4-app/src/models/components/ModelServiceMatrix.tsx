import type { ReactElement } from "react";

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
    <ul className="r4-ms-family-counts" aria-label="Capability counts from owner responses">
      {FAMILY_ORDER.map((family) => (
        <li key={family}><strong>{counts[family]}</strong><span>{family}</span></li>
      ))}
    </ul>
  );
}

interface MatrixProps {
  rows: readonly ModelServiceRow[];
  selectedKey: string | undefined;
  onSelect(key: string): void;
}

export function ModelServiceMatrix({ rows, selectedKey, onSelect }: Readonly<MatrixProps>): ReactElement {
  return (
    <section className="r4-ms-panel" aria-labelledby="r4-ms-matrix-heading">
      <h2 id="r4-ms-matrix-heading">Family and capability matrix</h2>
      <FamilyCounts rows={rows} />
      {rows.length === 0 ? <p className="r4-ms-empty">No model-service rows were mapped from the received owner responses.</p> : null}
      <div className="r4-ms-table-scroll" role="region" aria-label="Model service capabilities" tabIndex={0}>
        <table className="r4-ms-table">
          <caption>Discovery/inventory only; status labels are interface mappings, not execution evidence.</caption>
          <thead>
            <tr><th scope="col">Model / family</th><th scope="col">Source evidence</th><th scope="col">Invoke</th><th scope="col">Choose for R4 agent</th><th scope="col">Manage / permissions</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} data-selected={selectedKey === row.key ? "true" : "false"}>
                <th scope="row">
                  <button type="button" className="r4-ms-row-select" aria-pressed={selectedKey === row.key} onClick={() => onSelect(row.key)}>
                    <span>{row.label}</span><small>{row.capability} · {row.origin}</small>
                  </button>
                </th>
                <td><span className="r4-ms-evidence">{row.evidence.join(", ")}</span></td>
                <td><OperationBadge operation={row.interactions.invoke} /></td>
                <td><OperationBadge operation={row.interactions.chooseForAgent} /></td>
                <td><OperationBadge operation={row.interactions.manage} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
