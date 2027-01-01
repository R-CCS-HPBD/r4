import type { ReactElement } from "react";

import { statusLabel, type ModelQuestion } from "../display";
import type { ModelOperation } from "../types";

/** The answer to one question about a model, in words; the inventory's own
 * status stays on `data-status` for styling and tests. */
export function OperationBadge({ question, operation }: Readonly<{ question: ModelQuestion; operation: ModelOperation }>): ReactElement {
  return (
    <span className={`r4-ms-operation r4-ms-operation-${operation.status}`} data-status={operation.status}>
      {statusLabel(question, operation.status)}
    </span>
  );
}
