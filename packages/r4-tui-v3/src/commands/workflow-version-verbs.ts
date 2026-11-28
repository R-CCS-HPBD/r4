/**
 * ADR-113 versions on the console's /workflow verbs (tutorial W2 F5,
 * 2026-11-23): `/workflow versions <name>` lists a workflow's registered
 * versions (the labs used `!r4 workflow versions`), and a `/workflow upload`
 * names what it registered as `name@version (digest …)`, the way
 * `r4 workflow upload` does. Both read `workflow_describe`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RpcRail as ProjectBridge } from "../bridge/rpc";
import { getCompanionBridge } from "../bridge";
import { resolveWorkspace } from "../lib/resolve-python";
import { defaultVersionOf, parseWorkflowRef, shortDigest, versionListLabel, workflowRefLabel } from "../lib/workflow-versions";
import { actions } from "../stores";

interface DescribeBody {
  version?: string;
  versions?: string[];
  source_sha256?: string;
}

async function describe(bridge: ProjectBridge, name: string, version?: string): Promise<DescribeBody> {
  const params = version ? { workflow_name: name, version } : { workflow_name: name };
  return ((await bridge.request("workflow_describe", params, 30_000)) ?? {}) as DescribeBody;
}

/** The notice for `/workflow versions <name>`. */
export function versionsNotice(name: string, body: DescribeBody): string {
  const versions = (body.versions ?? []).map(String);
  if (!versions.length) {
    const one = body.version ? ` — only ${workflowRefLabel(name, body.version)}` : "";
    return `workflow ${name}: this server lists no versions${one}`;
  }
  const digest = shortDigest(body.source_sha256);
  const lines = [`workflow ${name} versions: ${versionListLabel(versions, defaultVersionOf(versions))}`];
  if (digest) lines.push(`  ${workflowRefLabel(name, body.version)} digest ${digest}`);
  lines.push(`  run one: /workflow run ${name}@<version> · a bare ${name} runs the default`);
  return lines.join("\n");
}

/** `/workflow versions <name>` (WF_CARD_VERBS). */
export async function wfVersionsCommand(
  bridge: ProjectBridge,
  tokens: string[],
): Promise<{ kind: "handled" } | { kind: "insert"; text: string }> {
  const raw = tokens[1];
  if (!raw) return { kind: "insert", text: "/workflow versions " };
  const name = parseWorkflowRef(raw).name;
  actions.sendSystemNotice(versionsNotice(name, await describe(bridge, name)));
  return { kind: "handled" };
}

const UPLOADED_RE = /^workflow uploaded: (\S+)$/;

/** The `version` a local bundle's workflow.json declares, if readable. */
export function bundleVersion(path: string, base = resolveWorkspace()): string | undefined {
  try {
    const dir = resolve(base, path);
    const manifest = join(dir, "workflow.json");
    if (!statSync(dir).isDirectory() || !existsSync(manifest)) return undefined;
    const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown }).version;
    return typeof version === "string" && version ? version : undefined;
  } catch {
    return undefined;
  }
}

/** `uploaded name@1.1.0 (digest 3f2a9c1d0b7e)`: the version is the bundle's
 * (what the server registered), the digest the server's for that version. */
export function uploadedLine(name: string, version: string, body: DescribeBody): string {
  const label = "uploaded " + workflowRefLabel(name, version);
  const digest = shortDigest(body.source_sha256);
  return digest ? label + " (digest " + digest + ")" : label;
}

/** After a companion `/workflow upload <path>` that succeeded, name the
 * version it registered. A describe failure leaves the companion's lines.
 *
 * Only a version the local bundle declares is named: with none (a .zip, a
 * workflow.json without "version") a bare describe answers the server's
 * DEFAULT (highest SemVer), which need not be what was just uploaded, so
 * nothing is added. The path resolves against the tab workspace; the
 * companion's own upload result (version, source_sha256) is the better
 * source once `/workflow upload` prints it (tui/commands.py
 * `_cmd_workflow_upload`, Python lane). */
export async function reportUploadedVersion(parsed: { name: string; args: string }, lines: string[]): Promise<void> {
  const tokens = parsed.args.trim().split(/\s+/);
  if (parsed.name !== "workflow" || (tokens[0] ?? "").toLowerCase() !== "upload") return;
  const name = lines.map((line) => UPLOADED_RE.exec(line.trim())?.[1]).find(Boolean);
  if (!name || !tokens[1]) return;
  const version = bundleVersion(tokens[1]);
  if (!version) return;
  try {
    actions.sendSystemNotice(uploadedLine(name, version, await describe(getCompanionBridge(), name, version)));
  } catch {
    actions.sendSystemNotice(uploadedLine(name, version, {}));
  }
}
