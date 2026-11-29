import { validateObjectKey } from "./parse";
import type { DeclaredOutputs, OutputDownloadReference } from "./types";
import { WorkflowClientError } from "./types";

function encodeKey(key: string): string {
  return validateObjectKey(key)
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function downloadRef(
  output: DeclaredOutputs["outputs"][number],
  expected: { executionId: string },
): OutputDownloadReference {
  const provenance = output.provenance;
  if (!provenance) {
    throw new WorkflowClientError(
      "download_policy_refused",
      `Output ${output.key} has no owner provenance; no download reference is exposed`,
    );
  }
  const verified =
    provenance.executionId === expected.executionId &&
    provenance.sourceKind === "step_output" &&
    provenance.sha256State === "verified";
  if (!verified) {
    throw new WorkflowClientError(
      "download_policy_refused",
      `Output ${output.key} is not owner-verified step_output provenance for ${expected.executionId}`,
    );
  }
  const path = `/gw/files/download/${encodeKey(output.key)}`;
  return {
    method: "GET",
    executionId: expected.executionId,
    step: output.step,
    bucket: output.bucket,
    key: output.key,
    path,
    query: { bucket: output.bucket },
    url: `${path}?bucket=${encodeURIComponent(output.bucket)}`,
    sha256: provenance.sha256,
    size: provenance.size,
  };
}

/**
 * Project only outputs returned and policy-checked by UMRS. Caller-provided
 * artifact strings or runs/<id> prefixes are deliberately not accepted.
 */
export function outputDownloadReferences(
  declared: DeclaredOutputs,
  expected: { executionId: string; outputBucket: string },
): OutputDownloadReference[] {
  if (declared.executionId !== expected.executionId) {
    throw new WorkflowClientError("download_policy_refused", "Declared outputs belong to another execution");
  }
  if (declared.executionStatus !== "succeeded" && declared.executionStatus !== "completed") {
    throw new WorkflowClientError(
      "download_policy_refused",
      `Downloads are exposed only for a successful terminal run; owner status is ${declared.executionStatus}`,
    );
  }
  const foreign = declared.outputs.find((output) => output.bucket !== expected.outputBucket);
  if (foreign) {
    throw new WorkflowClientError(
      "download_policy_refused",
      `Output ${foreign.key} is outside the selected caller-owned -output pair; refusing every download reference`,
    );
  }
  const unique = new Set(declared.outputs.map((output) => `${output.bucket}\0${output.key}`));
  if (unique.size !== declared.outputs.length) {
    throw new WorkflowClientError("download_policy_refused", "Owner returned duplicate declared output references");
  }
  return declared.outputs.map((output) => downloadRef(output, expected));
}
