/**
 * Pure ADR-115 selection mapping for the media Run pane.
 *
 * Selected refs are already object identities supplied by the media tree. A
 * durable input batch is an existing server-side id. This helper only validates
 * the declaration's local limits and maps either input into workflow parameters;
 * it never lists objects, derives locations, or starts work.
 */

import type { WorkflowInput } from "./workflowRuns";

export interface WorkflowSelectionDeclaration {
  param: string;
  form?: "refs" | "stems";
  accept?: readonly string[];
  max_items?: number | null;
  mode?: unknown;
  selection_digest?: unknown;
}

const ACCEPT_TOKEN = /^\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*$/;
const SELECTION_DIGEST = /^sha256:[0-9a-f]{64}$/;

/** Apply selected refs or a durable input batch without mutating any input. */
export function applyWorkflowSelection(
  parameters: WorkflowInput,
  selection: WorkflowSelectionDeclaration,
  selectedRefs: readonly string[],
  inputBatch?: string,
  explicitSelectionDigest?: string,
): WorkflowInput {
  const accept = validatedAccept(selection);
  validateParam(selection.param);
  validateMaxItems(selection.max_items);
  const batch = inputBatch?.trim();
  if (selectedRefs.length > 0 && batch) {
    throw new Error("Use only one of selected refs and input batch.");
  }
  const explicitDigest = validatedExplicitDigest(
    selection,
    selectedRefs,
    batch,
    explicitSelectionDigest,
  );
  if (batch) return { ...parameters, [selection.param]: { input_batch: batch } };
  validateRefs(selectedRefs, accept);

  // In mode "chunked" the server splits the selection: max_items bounds one run of it.
  if (selection.mode !== "chunked" && selection.max_items != null && selectedRefs.length > selection.max_items) {
    throw new Error(`selection has ${selectedRefs.length} items; max_items is ${selection.max_items}`);
  }

  // The server derives the stems of a "stems" workflow and accepts only refs.
  if (selection.form === "stems") refuseStemCollision(selectedRefs);
  return withSelectionDigest(parameters, selection, [...selectedRefs], explicitDigest);
}

function validatedExplicitDigest(
  selection: WorkflowSelectionDeclaration,
  selectedRefs: readonly string[],
  inputBatch: string | undefined,
  explicitDigest: string | undefined,
): string | undefined {
  if (!explicitDigest) return undefined;
  if (inputBatch) {
    throw new Error("An explicit selection digest cannot be combined with an input batch.");
  }
  if (selectedRefs.length === 0) {
    throw new Error("An explicit selection digest requires selected refs.");
  }
  if (!SELECTION_DIGEST.test(explicitDigest)) {
    throw new Error("selection.selection_digest must be sha256:<64 lowercase hex>");
  }
  const registered = selection.selection_digest;
  if (registered !== undefined && registered !== null && registered !== explicitDigest) {
    throw new Error(
      "--selection-digest does not match the registered selection.selection_digest: "
      + `expected ${String(registered)}, got ${explicitDigest}`,
    );
  }
  return explicitDigest;
}

function withSelectionDigest(
  parameters: WorkflowInput,
  selection: WorkflowSelectionDeclaration,
  values: readonly string[],
  explicitDigest: string | undefined,
): WorkflowInput {
  if (explicitDigest) {
    return {
      ...parameters,
      [selection.param]: { refs: values, selection_digest: explicitDigest },
    };
  }
  if (!("selection_digest" in selection)) {
    return { ...parameters, [selection.param]: values };
  }
  return {
    ...parameters,
    [selection.param]: { refs: values, selection_digest: selection.selection_digest },
  };
}

function refuseStemCollision(refs: readonly string[]): void {
  const stems = new Map<string, string>();
  for (const ref of refs) {
    const stem = objectStem(ref);
    const previousRef = stems.get(stem);
    if (previousRef !== undefined) {
      throw new Error(
        `selection.stem_collision: '${previousRef}' and '${ref}' both map to stem '${stem}'`,
      );
    }
    stems.set(stem, ref);
  }
}

function validateParam(param: string): void {
  if (typeof param !== "string" || !param.trim()) {
    throw new Error("selection.param must be a non-empty string");
  }
}

function validatedAccept(selection: WorkflowSelectionDeclaration): string[] {
  const accept = selection.accept === undefined ? [] : selection.accept;
  if (!Array.isArray(accept) || accept.some(
    (extension) => typeof extension !== "string" || !ACCEPT_TOKEN.test(extension),
  )) {
    throw new Error("selection.accept must be a list of extensions such as '.mp4'");
  }
  return accept.map((extension) => extension.toLowerCase());
}

function validateMaxItems(maxItems: number | null | undefined): void {
  if (maxItems != null && (!Number.isInteger(maxItems) || maxItems <= 0)) {
    throw new Error("selection.max_items must be a positive integer");
  }
}

function validateRefs(refs: readonly string[], accept: readonly string[]): void {
  const accepted = new Set(accept);
  for (const ref of refs) {
    if (!isObjectRef(ref)) {
      throw new Error("every selected value must be an s3://bucket/key object ref");
    }
    if (accepted.size > 0 && !accepted.has(objectExtension(ref))) {
      throw new Error(`selected object extension is not accepted; allowed: ${accept.join(", ")}`);
    }
  }
}

function isObjectRef(ref: string): boolean {
  if (typeof ref !== "string" || !ref.startsWith("s3://") || /\s/.test(ref)) return false;
  const separator = ref.indexOf("/", 5);
  return separator > 5 && separator < ref.length - 1;
}

/** Match pathlib's final suffix rules, including leading-dot file names. */
function objectExtension(ref: string): string {
  const basename = ref.slice(ref.lastIndexOf("/") + 1).replace(/^\.+/, "");
  const dot = basename.lastIndexOf(".");
  return dot < 0 ? "" : basename.slice(dot).toLowerCase();
}

/** Match pathlib's stem rules: remove only a non-leading, non-final suffix. */
function objectStem(ref: string): string {
  const basename = ref.slice(ref.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  return dot > 0 && dot < basename.length - 1 ? basename.slice(0, dot) : basename;
}
