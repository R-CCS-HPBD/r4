import type { ReactElement } from "react";

import type { DiscoverySource, ModelServiceSourceRead, ModelServicesDiscovery } from "../client";
import { sourceName } from "../display";
import type { ModelServiceInventory } from "../types";

const SOURCE_ROUTES: Readonly<Record<DiscoverySource, string>> = {
  connectInfo: "/gw/ops/connect-info",
  registry: "/gw/models",
  servedModels: "/gw/llm/v1/models",
};
const SOURCES = Object.keys(SOURCE_ROUTES) as DiscoverySource[];

function failedReads(discovery: ModelServicesDiscovery): readonly DiscoverySource[] {
  return SOURCES.filter((source) => discovery.reads.find((read) => read.source === source)?.state !== "received");
}

function sentenceList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** None of the lists was read: the page has nothing to show, which is not
 * the same as a project without models. */
export function allReadsFailed(discovery: ModelServicesDiscovery): boolean {
  return failedReads(discovery).length === SOURCES.length;
}

/** A list that was not read is said above the table, in words: what is
 * shown may be incomplete, and Refresh reads it again. Not a claim that a
 * model is down. When no list was read, it says that and nothing less. */
export function ModelServiceReadFailures({ discovery }: Readonly<{ discovery: ModelServicesDiscovery }>): ReactElement | null {
  const failed = failedReads(discovery);
  if (failed.length === 0) return null;
  if (failed.length === SOURCES.length) {
    return <p role="alert" className="r4-ms-error r4-ms-read-failures">The model lists could not be read. Press Refresh to try again.</p>;
  }
  const names = sentenceList(failed.map((source) => sourceName(source).toLowerCase()));
  return (
    <p role="alert" className="r4-ms-error r4-ms-read-failures">
      Not everything could be read (the {names}), so this page may be incomplete. Press Refresh to try again.
    </p>
  );
}

function ReadStatus({ read }: Readonly<{ read?: ModelServiceSourceRead }>): ReactElement {
  if (read?.state === "received") return <span className="r4-ms-source-ok">read · HTTP {read.httpStatus}</span>;
  const failure = read?.failure ?? "network_error";
  return (
    <span className="r4-ms-source-error">
      not read · {failure}{read?.httpStatus === null || read?.httpStatus === undefined ? "" : ` · HTTP ${read.httpStatus}`}
    </span>
  );
}

function SourceRow({ source, inventory, read }: Readonly<{ source: DiscoverySource; inventory: ModelServiceInventory; read?: ModelServiceSourceRead }>): ReactElement {
  return (
    <li className="r4-ms-source">
      <div><strong>{sourceName(source)}</strong><code>{SOURCE_ROUTES[source]}</code></div>
      <ReadStatus read={read} />
      <span>mapping: {inventory.sources[source]}</span>
    </li>
  );
}

/** Where the page's lists come from, with the transport's own codes: closed
 * by default, for whoever reports a problem. */
export function ModelServiceSources({ discovery }: Readonly<{ discovery: ModelServicesDiscovery }>): ReactElement {
  const reads = discovery.reads;
  return (
    <details className="r4-ms-technical r4-ms-sources">
      <summary>Technical details: where these lists come from</summary>
      <ul className="r4-ms-source-list">
        {SOURCES.map((source) => (
          <SourceRow key={source} source={source} inventory={discovery.inventory} read={reads.find((read) => read.source === source)} />
        ))}
        <li className="r4-ms-source">
          <div><strong>{sourceName("agentModels")}</strong><code>models/list</code></div>
          <span>not read by this page</span>
        </li>
      </ul>
      <p>A list that could not be read says nothing about whether a model is healthy.</p>
    </details>
  );
}
