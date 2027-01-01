/**
 * `/models` and `/mode` as the console answers them (ADR-103 VP-2e).
 *
 * Bare `/models` (or `list`) is a picker over the bridge's `list_models`: the
 * current model marked, and the named sources whose probe failed said aloud
 * (an empty picker must say "rikyu: API key rejected", not "no models").
 * `/models registry` is a read-only view of the bridge's up-model registry;
 * `/models default <name>` persists the profile default through `set_model`;
 * one other non-option name selects that model through `setModel`; other
 * forms go to the bridge. `/mode <chat|plan|autopilot>` switches the
 * interaction mode; `/mode write-plan on|off` is its own verb
 * (`set_write_requires_plan`); bare `/mode` goes to the bridge.
 * No vscode import.
 */

export type OutputLine = { kind: "info" | "error"; text: string };

export interface ModelRow {
  name: string;
  label: string;
}

export interface RegistryModelRow {
  name: string;
  source: string;
  status: string;
  label: string;
  running: boolean;
}

export interface ModelModeDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  output(command: string, lines: OutputLine[]): void;
  adoptState(state: unknown): void;
  setModel(model: string): Promise<void>;
  /** The bridge's mode name (chat | plan | autopilot). */
  setMode(mode: string): Promise<void>;
  pickModel?(ask: { models: ModelRow[]; current: string; problems: string[] }): Promise<string | null>;
}

export const MODE_NAMES = ["chat", "plan", "autopilot"] as const;
const DEFAULT_MODEL = /^default\s+(\S+)$/i;
const DIRECT_MODEL = /^(?!-)(?!(?:default|list|ls|registry)$)\S+$/i;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function registryLabel(row: RegistryModelRow, name: string): string {
  const label = str(row?.label);
  if (!label || label === name) return "";
  return ` — ${label}`;
}

function registrySessionMarker(name: string, sessionModel: string): string {
  if (!sessionModel || name !== sessionModel) return "";
  return " · session model";
}

function registryRowText(row: RegistryModelRow, sessionModel: string): string {
  const name = str(row?.name) || "(unnamed model)";
  const running = row?.running === true;
  const source = str(row?.source) || "unknown";
  const status = str(row?.status) || "unknown";
  const marker = running ? "●" : "○";
  const state = running ? "running" : "not running";
  return `${marker} ${name}${registryLabel(row, name)} · source: ${source} · status: ${status} · ${state}${registrySessionMarker(name, sessionModel)}`;
}

function registryLines(rows: RegistryModelRow[], sessionModel: string): OutputLine[] {
  if (!rows.length) {
    const current = sessionModel ? ` — session model: ${sessionModel}` : "";
    return [{ kind: "info", text: `model registry: empty — no up-models returned${current}` }];
  }
  const header = `model registry (up-model reads)${sessionModel ? ` — session model: ${sessionModel}` : ""}`;
  return [
    { kind: "info", text: header },
    ...rows.map((row) => ({ kind: "info" as const, text: registryRowText(row, sessionModel) })),
  ];
}

/** True for the `/models` forms handled locally (picker, registry, default, or one name). */
export function claimsModels(args: string): boolean {
  const verb = args.trim().toLowerCase();
  return verb === "" || verb === "list" || verb === "ls" || verb === "registry" || DEFAULT_MODEL.test(verb) || DIRECT_MODEL.test(verb);
}

/** True for the `/mode` forms answered here (a mode name, write-plan on|off). */
export function claimsMode(args: string): boolean {
  const target = args.trim().toLowerCase();
  return (MODE_NAMES as readonly string[]).includes(target) || target === "write-plan on" || target === "write-plan off";
}

/** A `list_models` answer → rows, the current model, and the named problems. */
export function modelChoices(result: unknown): { models: ModelRow[]; current: string; problems: string[] } {
  const r = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const rows = Array.isArray(r.models) ? (r.models as Record<string, unknown>[]) : [];
  const models = rows.map((m) => ({ name: str(m.name), label: str(m.label) })).filter((m) => m.name);
  const problems = (Array.isArray(r.problems) ? (r.problems as Record<string, unknown>[]) : [])
    .map((p) => [str(p.source), str(p.error)].filter(Boolean).join(": "))
    .filter(Boolean);
  return { models, current: str(r.current), problems };
}

export class ModelMode {
  constructor(private readonly deps: ModelModeDeps) {}

  /** `/models`: select a named model or open the picker. */
  async models(args = ""): Promise<void> {
    const target = args.trim();
    const defaultMatch = DEFAULT_MODEL.exec(target);
    if (defaultMatch) return this.defaultModel(defaultMatch[1]);
    if (target.toLowerCase() === "registry") return this.registry();
    if (DIRECT_MODEL.test(target)) return this.deps.setModel(target);
    let choices: ReturnType<typeof modelChoices>;
    try {
      choices = modelChoices(await this.deps.request("list_models", {}, 30_000));
    } catch (error) {
      return this.deps.output("/models", [{ kind: "error", text: `models failed: ${errText(error)}` }]);
    }
    if (!choices.models.length) {
      const why = choices.problems.length ? choices.problems.join("; ") : "no provisioned models";
      return this.deps.output("/models", [{ kind: "error", text: `no models to pick — ${why}` }]);
    }
    const picked = await this.deps.pickModel?.(choices);
    if (!picked || picked === choices.current) return;
    await this.deps.setModel(picked);
    this.deps.output("/models", [{ kind: "info", text: `model → ${picked}` }]);
  }

  /** Persist the profile default without starting an agent turn. */
  private async defaultModel(model: string): Promise<void> {
    const command = `/models default ${model}`;
    try {
      const result = (await this.deps.request("set_model", { model, persist_default: true }, 60_000)) as {
        session?: { profile_default?: string };
      };
      this.deps.adoptState(result);
      const saved = result?.session?.profile_default || model;
      this.deps.output(command, [{ kind: "info", text: `profile default → ${saved}` }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `profile default failed: ${errText(error)}` }]);
    }
  }

  /** Read the registry/up-model inventory; never select or provision a model. */
  private async registry(): Promise<void> {
    const command = "/models registry";
    try {
      const result = (await this.deps.request("list_up_models", {}, 30_000)) as {
        models?: RegistryModelRow[];
        session_model?: string;
      };
      const rows = Array.isArray(result?.models) ? result.models : [];
      this.deps.output(command, registryLines(rows, str(result?.session_model)));
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `model registry read failed: ${errText(error)}` }]);
    }
  }

  /** `/mode <name>` and `/mode write-plan on|off`. */
  async mode(args: string): Promise<void> {
    const target = args.trim().toLowerCase();
    const command = `/mode ${target}`;
    if (target.startsWith("write-plan ")) return this.writePlan(target.endsWith(" on"), command);
    try {
      await this.deps.setMode(target);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `mode not changed: ${errText(error)}` }]);
    }
  }

  private async writePlan(enabled: boolean, command: string): Promise<void> {
    try {
      const result = (await this.deps.request("set_write_requires_plan", { enabled }, 15_000)) as { write_requires_plan?: boolean };
      this.deps.output(command, [{ kind: "info", text: `write_requires_plan → ${result?.write_requires_plan ? "on" : "off"}` }]);
    } catch (error) {
      this.deps.output(command, [{ kind: "error", text: `write-plan failed: ${errText(error)}` }]);
    }
  }
}
