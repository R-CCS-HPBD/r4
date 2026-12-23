/** Pure formatting for native workflow result notices (no renderer imports). */

import type {
  UmrsWorkflowResultManifest,
  UmrsWorkflowResultOutput,
} from "../stores/umrs-workflow";

export type WorkflowResultNoticeManifest = UmrsWorkflowResultManifest & {
  /** Total outputs across all manifest pages, when supplied by the server. */
  outputs_total?: number;
};

function manifestText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function manifestChecksum(value: unknown): string | null {
  const text = manifestText(value);
  if (text) return text;
  if (!value || typeof value !== "object") return null;
  const checksum = value as { algorithm?: unknown; value?: unknown };
  const checksumValue = manifestText(checksum.value);
  if (!checksumValue) return null;
  const algorithm = manifestText(checksum.algorithm);
  return algorithm ? `${algorithm}:${checksumValue}` : checksumValue;
}

function manifestOutputIdentity(output: UmrsWorkflowResultOutput): string {
  const key = manifestText(output.key) ?? manifestText(output.name) ?? manifestText(output.path);
  const bucket = manifestText(output.bucket);
  if (bucket && key) return `${bucket}/${key}`;
  return key ?? manifestText(output.id) ?? manifestText(output.output_id) ?? "unnamed output";
}

function manifestOutputChecksum(
  output: UmrsWorkflowResultOutput,
  manifest: WorkflowResultNoticeManifest,
): string {
  const direct = manifestChecksum(output.checksum);
  if (direct) return direct;
  const key = manifestText(output.key);
  return (key ? manifestChecksum(manifest.checksums?.[key]) : null) ?? "not reported";
}

function manifestVerificationFlags(verification: {
  checked?: boolean;
  verified?: boolean;
}): string {
  if (verification.verified === true) return "verified";
  if (verification.verified === false) return "not verified";
  if (verification.checked === false) return "not checked";
  if (verification.checked === true) return "checked (state not reported)";
  return "not reported";
}

function manifestVerification(manifest: WorkflowResultNoticeManifest): string {
  const verification = manifest.verification;
  const direct = manifestText(verification);
  if (direct) return direct;
  if (!verification || typeof verification !== "object") return "not reported";
  const state = manifestText(verification.status) ?? manifestText(verification.state);
  return state ?? manifestVerificationFlags(verification);
}

/** Summarize native outputs without treating their manifest as live status. */
export function workflowResultsNotice(manifest: WorkflowResultNoticeManifest): string {
  const outputs = Array.isArray(manifest.outputs) ? manifest.outputs : [];
  const details = outputs.map(
    (output) => `${manifestOutputIdentity(output)} (checksum ${manifestOutputChecksum(output, manifest)})`,
  );
  const suffix = details.length > 0 ? ` · ${details.join("; ")}` : "";
  const total = typeof manifest.outputs_total === "number" ? manifest.outputs_total : outputs.length;
  const noun = total === 1 ? "output" : "outputs";
  return `results ${manifest.execution_id.slice(0, 12)}: ${total} ${noun} · verification ${manifestVerification(manifest)}${suffix}`;
}
