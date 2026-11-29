import type { ReactElement } from "react";

import type { ModelOperation } from "../types";

export function OperationBadge({ operation }: Readonly<{ operation: ModelOperation }>): ReactElement {
  return (
    <span className={`r4-ms-operation r4-ms-operation-${operation.status}`} data-status={operation.status}>
      {operation.status}
    </span>
  );
}
