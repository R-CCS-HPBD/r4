/**
 * A workflow error in plain words: one sentence saying what failed and one
 * next step that this page has. The code, the HTTP status and the service's
 * own text stay available as secondary detail (WorkflowErrorAlert).
 */

import { WorkflowClientError, WorkflowOwnerRefusal } from "../types";

/** What the user was doing; `subject` is what they typed or chose. */
export interface WorkflowErrorContext {
  action: "find" | "list" | "folder" | "prepare" | "start" | "run";
  subject?: string;
}

export interface WorkflowErrorText {
  sentence: string;
  /** A step that exists on this page; null when the sentence already is one. */
  next: string | null;
  /** False: the service's own text is the only explanation, so it is shown open. */
  recognised: boolean;
}

const REFERENCE_CODES = new Set(["immutable_version_required", "invalid_workflow_ref", "invalid_workflow_version"]);

const TRY_AGAIN: Record<WorkflowErrorContext["action"], string> = {
  find: "Wait a moment, then press Find workflow again.",
  list: "Wait a moment, then press Retry.",
  folder: "Wait a moment, then try again.",
  prepare: "Wait a moment, then press Prepare run again.",
  start:
    "The run may or may not have started. If you have its run ID, open it under Open a run. " +
    "Otherwise press Discard and edit inputs and prepare the run again.",
  run: "Wait a moment, then press Open run again.",
};

function workflowName(value: string): string {
  const cut = value.lastIndexOf("@");
  return cut > 0 ? value.slice(0, cut) : value;
}

function notFound(context: WorkflowErrorContext): WorkflowErrorText {
  const subject = (context.subject ?? "").trim();
  if (context.action === "run") {
    return {
      sentence: subject ? `No run with the ID ${subject} was found.` : "That run was not found.",
      next: "Check the run ID and press Open run again.",
      recognised: true,
    };
  }
  if (context.action === "find") {
    return {
      sentence: `No workflow named ${workflowName(subject)} with that version was found.`,
      next: "Pick one from the list, or check the name and the version.",
      recognised: true,
    };
  }
  return { sentence: "The workflow service did not find what this page asked for.", next: null, recognised: false };
}

/** A reply that is not the service's JSON (a proxy's HTML page) or a 5xx: the service did not answer. */
function serviceDidNotAnswer(error: WorkflowOwnerRefusal): boolean {
  return error.status >= 500 || error.responseBody === undefined;
}

function refusalText(error: WorkflowOwnerRefusal, context: WorkflowErrorContext): WorkflowErrorText {
  if (error.status === 404 && error.responseBody !== undefined) return notFound(context);
  if (serviceDidNotAnswer(error)) {
    return { sentence: "The workflow service did not answer.", next: TRY_AGAIN[context.action], recognised: true };
  }
  return { sentence: "The workflow service refused this request.", next: null, recognised: false };
}

type PlainText = Pick<WorkflowErrorText, "sentence" | "next">;

const CHOOSE_FOLDER: PlainText = { sentence: "Choose one of your input folders.", next: null };

/** Errors this page raises itself, in the words of the page. */
const CLIENT_TEXT: Readonly<Record<string, PlainText>> = {
  definition_binding_mismatch: {
    sentence: "The service answered with another version of this workflow.",
    next: "Pick the version from the list.",
  },
  bucket_not_owned: CHOOSE_FOLDER,
  output_bucket_required: CHOOSE_FOLDER,
  invalid_bucket_alias: { sentence: "Type a name for the new input folder.", next: null },
  invalid_input_files: {
    sentence: 'Write the input files as a JSON list of paths, for example ["raw/input.dat"].',
    next: null,
  },
  grant_recommit_unsupported: { sentence: "This plan cannot be started a second time.", next: null },
};

/** Checks of the form's own fields: their message names the field and what it needs. */
const FORM_CODES = new Set(["invalid_parameter_json", "invalid_parameter_type", "required_parameter"]);

/** What did not work, when the cause is one this page has no words for. */
const COULD_NOT: Record<WorkflowErrorContext["action"], string> = {
  find: "This workflow could not be opened.",
  list: "The list of workflows could not be loaded.",
  folder: "The input folder could not be created.",
  prepare: "The run could not be prepared.",
  start: "Starting the run did not work.",
  run: "This run could not be shown.",
};

function clientText(error: WorkflowClientError, context: WorkflowErrorContext): WorkflowErrorText {
  if (error.code === "request_timeout") {
    return { sentence: "The workflow service took too long to answer.", next: TRY_AGAIN[context.action], recognised: true };
  }
  if (REFERENCE_CODES.has(error.code)) {
    return {
      sentence: "Type the workflow as name@version, for example fit@1.0.0.",
      next: "Or pick one from the list.",
      recognised: true,
    };
  }
  const plain = CLIENT_TEXT[error.code];
  if (plain) return { ...plain, recognised: true };
  if (FORM_CODES.has(error.code)) return { sentence: error.message, next: null, recognised: true };
  if (error.code === "invalid_owner_response") {
    return { sentence: "The workflow service sent an answer this page cannot read.", next: null, recognised: false };
  }
  // The client's own message is wire wording: it stays in the details, shown open.
  return { sentence: COULD_NOT[context.action], next: null, recognised: false };
}

export function workflowErrorText(error: unknown, context: WorkflowErrorContext): WorkflowErrorText {
  if (error instanceof WorkflowOwnerRefusal) return refusalText(error, context);
  if (error instanceof WorkflowClientError) return clientText(error, context);
  if (error instanceof Error) {
    return { sentence: "The workflow service could not be reached.", next: TRY_AGAIN[context.action], recognised: true };
  }
  return { sentence: "This step did not work.", next: null, recognised: false };
}
