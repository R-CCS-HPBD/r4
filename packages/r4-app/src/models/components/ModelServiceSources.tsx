import type { ReactElement } from "react";

import type { DiscoverySource, ModelServiceSourceRead, ModelServicesDiscovery } from "../client";
import type { ModelServiceInventory } from "../types";

const SOURCE_LABELS: Readonly<Record<DiscoverySource, { label: string; route: string }>> = {
  connectInfo: { label: "UMRS role discovery", route: "/gw/ops/connect-info" },
  registry: { label: "UMRS model registry", route: "/gw/models" },
  servedModels: { label: "UMRS served-model list", route: "/gw/llm/v1/models" },
};

function ReadStatus({ read }: Readonly<{ read?: ModelServiceSourceRead }>): ReactElement {
  if (read?.state === "received") return <span className="r4-ms-source-ok">response received · HTTP {read.httpStatus}</span>;
  const failure = read?.failure ?? "network_error";
  return (
    <span className="r4-ms-source-error" role="status">
      read unavailable · {failure}{read?.httpStatus === null || read?.httpStatus === undefined ? "" : ` · HTTP ${read.httpStatus}`}
    </span>
  );
}

function SourceRow({ source, inventory, read }: Readonly<{ source: DiscoverySource; inventory: ModelServiceInventory; read?: ModelServiceSourceRead }>): ReactElement {
  const meta = SOURCE_LABELS[source];
  return (
    <li className="r4-ms-source">
      <div><strong>{meta.label}</strong><code>{meta.route}</code></div>
      <ReadStatus read={read} />
      <span>inventory mapping: {inventory.sources[source]}</span>
    </li>
  );
}

export function ModelServiceSources({ discovery }: Readonly<{ discovery: ModelServicesDiscovery }>): ReactElement {
  const reads = discovery.reads;
  return (
    <section className="r4-ms-panel" aria-labelledby="r4-ms-sources-heading">
      <h2 id="r4-ms-sources-heading">Owner responses</h2>
      <p>Read failures belong to their source. They are not claims that a model is unhealthy.</p>
      <ul className="r4-ms-source-list">
        {(Object.keys(SOURCE_LABELS) as DiscoverySource[]).map((source) => (
          <SourceRow key={source} source={source} inventory={discovery.inventory} read={reads.find((read) => read.source === source)} />
        ))}
        <li className="r4-ms-source">
          <div><strong>R4 agent model choices</strong><code>models/list</code></div>
          <span className="r4-ms-operation r4-ms-operation-adapters_required">adapters_required</span>
          <span>No separate browser ACP list is assumed. Served aliases are not relabelled as agent choices.</span>
        </li>
      </ul>
    </section>
  );
}
