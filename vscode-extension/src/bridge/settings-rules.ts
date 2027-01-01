/**
 * `/settings rules [rm <n>|clear]`: list and remove the companion's
 * deny-first permission rules without reading or writing rule files here.
 * Rule indices are the companion's zero-based indices, as in the console.
 */

export const SETTINGS_RULES_USAGE = "usage: /settings rules [rm <n>|clear]";
const RULES_RPC_TIMEOUT_MS = 15_000;

export type SettingsRulesOutputLine = { kind: "info" | "error"; text: string };

export interface PermissionRuleRow {
  index: number;
  behavior: string;
  rule: string;
  source: string;
  removable: boolean;
}

export interface PermissionRulesListing {
  projectId: string;
  rules: PermissionRuleRow[];
}

export interface SettingsRulesDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  output(command: string, lines: SettingsRulesOutputLine[]): void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asRuleRow(raw: unknown): PermissionRuleRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.index !== "number" || typeof row.rule !== "string") return null;
  return {
    index: row.index,
    behavior: String(row.behavior ?? "allow"),
    rule: row.rule,
    source: String(row.source ?? "user"),
    removable: row.removable === true,
  };
}

/** Narrow an RPC answer; unknown rows are ignored rather than rendered as rules. */
export function parseSettingsRulesListing(raw: unknown): PermissionRulesListing {
  const reply = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(reply.rules) ? reply.rules.map(asRuleRow) : [];
  return {
    projectId: typeof reply.project_id === "string" ? reply.project_id : "",
    rules: rows.filter((row): row is PermissionRuleRow => row !== null),
  };
}

/** Render every companion field, including whether this surface may remove the row. */
export function formatSettingsRulesListing(listing: PermissionRulesListing): string {
  const project = listing.projectId ? ` (project ${listing.projectId})` : "";
  const head = `permission rules${project} — deny first, evaluated by the companion:`;
  if (listing.rules.length === 0) return `${head}\n  (none)`;
  const rows = listing.rules.map((row) => {
    const removable = row.removable ? "removable" : "not removable";
    return `  ${row.index}. ${row.behavior.padEnd(5)} ${row.rule} — ${row.source} · ${removable}`;
  });
  return [head, ...rows, SETTINGS_RULES_USAGE].join("\n");
}

/** Accept exactly the companion's non-negative, whole-number rule indices. */
export function parseSettingsRuleIndex(token: string | undefined): number | null {
  if (!token || !/^\d+$/.test(token)) return null;
  const index = Number(token);
  return Number.isSafeInteger(index) ? index : null;
}

export class SettingsRulesVerb {
  constructor(private readonly deps: SettingsRulesDeps) {}

  async command(args: string, command: string): Promise<void> {
    const tokens = args.trim() ? args.trim().split(/\s+/) : [];
    try {
      await this.dispatch(tokens, command);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `rules: ${errorText(error)}` }]);
    }
  }

  private async dispatch(tokens: string[], command: string): Promise<void> {
    const subcommand = tokens[1]?.toLowerCase();
    if (tokens.length === 1) return this.list(command);
    if (subcommand === "rm" && tokens.length === 3) return this.remove(tokens[2], command);
    if (subcommand === "clear" && tokens.length === 2) return this.clear(command);
    if (subcommand === "rm") return this.indexError(tokens[2], command);
    this.usageError(`unknown subcommand "${tokens[1] ?? "(none)"}"`, command);
  }

  private async call(method: "permission_rules.list" | "permission_rules.remove", index?: number): Promise<PermissionRulesListing> {
    const params = index === undefined ? {} : { index };
    const reply = await this.deps.request(method, params, RULES_RPC_TIMEOUT_MS);
    return parseSettingsRulesListing(reply);
  }

  private async list(command: string): Promise<void> {
    const listing = await this.call("permission_rules.list");
    this.deps.output(command, [{ kind: "info", text: formatSettingsRulesListing(listing) }]);
  }

  private async remove(token: string | undefined, command: string): Promise<void> {
    const index = parseSettingsRuleIndex(token);
    if (index === null) return this.indexError(token, command);
    const after = await this.call("permission_rules.remove", index);
    const text = `removed rule #${index} — ${after.rules.length} rule(s) remain\n${formatSettingsRulesListing(after)}`;
    this.deps.output(command, [{ kind: "info", text }]);
  }

  private async clear(command: string): Promise<void> {
    const listing = await this.call("permission_rules.list");
    const removable = listing.rules.filter((row) => row.removable).map((row) => row.index).sort((a, b) => b - a);
    if (removable.length === 0) throw new Error("no removable rules");
    let after = listing;
    for (const index of removable) after = await this.call("permission_rules.remove", index);
    const text = `removed ${removable.length} rule(s)\n${formatSettingsRulesListing(after)}`;
    this.deps.output(command, [{ kind: "info", text }]);
  }

  private indexError(token: string | undefined, command: string): void {
    this.usageError(`invalid rule index: ${token ?? "(none)"}`, command);
  }

  private usageError(message: string, command: string): void {
    this.deps.output(command, [{ kind: "error", text: `rules: ${message}\n${SETTINGS_RULES_USAGE}` }]);
  }
}
