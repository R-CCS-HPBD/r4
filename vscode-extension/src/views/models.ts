/**
 * Model tree view — sidebar panel for browsing the UMRS model
 * registry via Gateway /gw/models.
 */

import * as vscode from "vscode";
import { GatewayClient, type Model } from "../gateway-client";
import type { AuthManager } from "../auth";
import { applyRow, loadFailed, namedErrorRow, serverNamer, type LoadListener, type ServerNamer } from "./row-item";
import { emptyRow, errorRow, modelTooltip, spokenRow, type RowSpec } from "./tree-rows";

/** Format a context length for display (e.g. 131072 → "128K"). */
function formatCtx(n: number): string {
  if (n >= 1024 && n % 1024 === 0) {
    return `${n / 1024}K`;
  }
  if (n >= 1000) {
    return `${Math.round(n / 1024)}K`;
  }
  return String(n);
}

export class ModelTreeProvider
  implements vscode.TreeDataProvider<ModelItem>, vscode.Disposable
{
  private readonly _onDidChange = new vscode.EventEmitter<ModelItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  /** Last-seen model count keyed by source name. Used to detect catalog
   *  changes (new registration, deletion, publish) between refresh cycles
   *  so the tree and LM provider stay in sync without extra polling. */
  private lastCounts: Map<string, number> = new Map();

  constructor(
    private readonly getClient: () => GatewayClient | undefined,
    private readonly auth?: AuthManager,
    /** Told how each load ended, so the status bar item follows the list. */
    private readonly onLoad?: LoadListener,
  ) {}

  getTreeItem(element: ModelItem): vscode.TreeItem {
    return element;
  }

  async getChildren(): Promise<ModelItem[]> {
    const client = this.getClient();
    if (!client) {
      // Signed out: no row; the view's welcome ("Sign in to R4", package.json
      // viewsWelcome) is shown instead, with the button that signs in.
      return [];
    }

    // Multi-source aggregation: when more than one LLM source is configured,
    // poll each source and tag every model with the source it actually came
    // from. This prevents rccs-only models from being mislabeled as belonging
    // to the active (e.g. ai4s) source, and surfaces public OpenAI-compatible
    // sources alongside platform ones.
    const sourceConfigs = this.auth?.listLlmSourceConfigs() ?? [];

    const loaded = sourceConfigs.length > 1
      ? await loadFromSources(sourceConfigs)
      : await loadFromClient(client, serverNamer(this.auth));
    if (loaded.errors.length > 0) {
      this.onLoad?.(loadFailed(loaded.failure));
      return loaded.errors.map(placeholderItem);
    }
    this.onLoad?.({ ok: true });
    const models = loaded.models;

    if (models.length === 0) {
      return [placeholderItem(emptyRow("model", "No models registered", "This server lists no model yet"))];
    }
    this.noteCatalog(models);

    // Resolve the active source name as a fallback label for the
    // single-source path (no per-model _source available).
    let sourceName: string | undefined;
    if (this.auth) {
      try {
        sourceName = await this.auth.getActiveSourceName();
      } catch {
        // Degrade gracefully
      }
    }

    // Stable ordering: group by source, then model name.
    models.sort((a, b) => {
      const sa = a._source ?? sourceName ?? "";
      const sb = b._source ?? sourceName ?? "";
      if (sa !== sb) {
        return sa.localeCompare(sb);
      }
      return a.name.localeCompare(b.name);
    });

    return models.map((m) => {
      const scopeIcon =
        m.scope === "system"
          ? new vscode.ThemeIcon("server")
          : m.scope === "project"
            ? new vscode.ThemeIcon("organization")
            : new vscode.ThemeIcon("person");

      // Description: scope · model_type · ctx · via <true source>
      const descParts = [m.scope];
      if (m.model_type) {
        descParts.push(m.model_type);
      }
      if (m.max_model_len) {
        descParts.push(`ctx ${formatCtx(m.max_model_len)}`);
      }
      const sourceLabel = m._source ?? sourceName;
      if (sourceLabel) {
        descParts.push(`via ${sourceLabel}`);
      }

      const item = new ModelItem(
        m.name ?? "",
        descParts.join(" · "),
        `model-${m.scope}`,
        vscode.TreeItemCollapsibleState.None,
      );
      item.iconPath = scopeIcon;
      item.modelId = m.id;
      item.modelName = m.name;
      item.modelScope = m.scope;
      item.modelSource = m._source;
      // `llm`, `ctx 128K`, `system` are short for the row: the hover spells them out.
      return explain(item, m, sourceLabel);
    });
  }

  /**
   * Detect model catalog changes (new registrations, deletions): when the
   * model count changes for any source, fire an extra refresh so the LM
   * provider and all tree views see the latest catalog without waiting for
   * the next polling cycle.
   */
  private noteCatalog(models: Model[]): void {
    const counts = new Map<string, number>();
    for (const m of models) {
      const src = m._source ?? "__default__";
      counts.set(src, (counts.get(src) ?? 0) + 1);
    }
    let changed = false;
    for (const [src, count] of counts) {
      if (this.lastCounts.get(src) !== count) {
        changed = true;
        this.lastCounts.set(src, count);
      }
    }
    // Remove sources that disappeared (all models deleted for that source)
    for (const src of [...this.lastCounts.keys()]) {
      if (!counts.has(src)) {
        changed = true;
        this.lastCounts.delete(src);
      }
    }
    if (changed) {
      // Fire a follow-up refresh so VS Code re-queries the tree and LM
      // provider gets the updated capabilities.
      setTimeout(() => this._onDidChange.fire(undefined), 100);
    }
  }

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}

/** What a load gave: the models, or one error row per source when none could be listed. */
interface Loaded {
  models: Model[];
  errors: RowSpec[];
  failure?: unknown;
}

type SourceConfig = ReturnType<AuthManager["listLlmSourceConfigs"]>[number];

/** Every source polled, each model tagged with the source it came from.
 * Error rows are returned only when every source failed. */
async function loadFromSources(sourceConfigs: SourceConfig[]): Promise<Loaded> {
  const results = await Promise.allSettled(
    sourceConfigs.map(async (cfg) => {
      const srcClient = new GatewayClient({
        baseUrl: cfg.url,
        token: cfg.token,
        kind: cfg.kind,
      });
      const found = await srcClient.listModels();
      return found.map((m) => ({ ...m, _source: cfg.name }));
    }),
  );
  const loaded: Loaded = { models: [], errors: [] };
  results.forEach((r, i) => {
    if (r.status === "fulfilled") {
      loaded.models.push(...r.value);
      return;
    }
    // One row per source that failed, named; the raw answer is in its hover.
    loaded.errors.push(errorRow("model", "models", r.reason, sourceConfigs[i].name));
    loaded.failure = r.reason;
  });
  return loaded.models.length > 0 ? { models: loaded.models, errors: [] } : loaded;
}

async function loadFromClient(client: GatewayClient, where?: ServerNamer): Promise<Loaded> {
  try {
    return { models: (await client.listModels()) ?? [], errors: [] };
  } catch (err: unknown) {
    return { models: [], errors: [await namedErrorRow("model", "models", err, where)], failure: err };
  }
}

/** The hover and the spoken name of a model row: its short words spelled out. */
function explain(item: ModelItem, m: Model, source: string | undefined): ModelItem {
  const tooltip = modelTooltip(m, m.max_model_len ? formatCtx(m.max_model_len) : "", source);
  item.tooltip = tooltip;
  item.accessibilityInformation = { label: spokenRow(m.name ?? "", "model", ...tooltip.split("\n").slice(1)) };
  return item;
}

/** A row that is not a model (could not load, nothing to list). */
function placeholderItem(spec: RowSpec): ModelItem {
  return applyRow(new ModelItem(spec.label, spec.description, spec.contextValue, vscode.TreeItemCollapsibleState.None), spec);
}

export class ModelItem extends vscode.TreeItem {
  modelId?: string;
  modelName?: string;
  modelScope?: string;
  modelSource?: string;

  constructor(
    label: string,
    description: string,
    contextValue: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
  ) {
    super(label, collapsibleState);
    this.description = description;
    this.contextValue = contextValue;
  }
}
