/**
 * A failed request to the R4 server, said in one plain sentence with one
 * next step; the server's raw answer goes to the "R4" output channel behind
 * "Show details" (review 2026-12-30: the toast read
 * `R4: Gateway error 404 — fixture gateway: POST /gw/jobs/…`). Where the
 * server refuses with a reason of its own (a quota, a parameter it does not
 * accept), that reason is the sentence: it is what the user can act on.
 */

import * as vscode from "vscode";
import { describeErrorBody, type GatewayError } from "./gateway-client";

export interface ErrorText {
  /** The sentence shown. */
  message: string;
  /** The raw answer, for the output channel. */
  detail: string;
  /** The one next step, when it is signing in again. */
  signIn: boolean;
}

const STATUS_WORDS: Record<number, string> = {
  403: "your account is not allowed to do this",
  404: "the server does not know it (it may be gone)",
  409: "it is not in a state that allows this",
};

function statusWords(status: number): string {
  const known = STATUS_WORDS[status];
  if (known) return `${known} (the server answered ${status})`;
  return status >= 500
    ? `the server has a problem (it answered ${status}); try again in a moment`
    : `the server answered ${status}`;
}

function rawDetail(err: GatewayError): string {
  return [err.message, err.body ?? ""].filter(Boolean).join("\n");
}

/** A sentence's end is added once: the reason comes without its own. */
function unended(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
}

const REASON_LENGTH = 160;

/**
 * The server's own reason for a refusal (the body's `detail` / `message`),
 * on one line and short enough for a toast. Not for 404 (the reason is the
 * route) nor for 5xx (the body is the server's failure, not a reason).
 */
function serverReason(err: GatewayError): string {
  if (err.status === 404 || err.status >= 500) return "";
  const reason = unended(describeErrorBody(err.body));
  return reason.length > REASON_LENGTH ? `${reason.slice(0, REASON_LENGTH - 1)}…` : reason;
}

function refusalWords(err: GatewayError): string {
  // No body: the extension itself refused (e.g. "not available for public
  // sources"); its message is already plain words.
  if (err.body === undefined && err.status === 400) return unended(err.message);
  const reason = serverReason(err);
  return reason ? `${reason} (the server answered ${err.status})` : statusWords(err.status);
}

function gatewayText(err: GatewayError, action: string): ErrorText {
  const detail = rawDetail(err);
  if (err.status === 401) {
    return { message: `R4: Could not ${action}: your sign-in has expired.`, detail, signIn: true };
  }
  return { message: `R4: Could not ${action}: ${refusalWords(err)}.`, detail, signIn: false };
}

/** An answer of the server with a status (`GatewayError`), told by its shape. */
function isGatewayError(err: unknown): err is GatewayError {
  return err instanceof Error && typeof (err as { status?: unknown }).status === "number";
}

/** `action` finishes "Could not …": `retry the job`, `load the job's details`. Every caller says which. */
export function gatewayErrorText(err: unknown, action: string): ErrorText {
  if (isGatewayError(err)) return gatewayText(err, action);
  const detail = err instanceof Error ? err.stack ?? err.message : String(err);
  const why = unended(err instanceof Error ? err.message : String(err));
  return { message: `R4: Could not ${action}: ${why}.`, detail, signIn: false };
}

let channel: vscode.OutputChannel | undefined;

function showDetails(text: ErrorText): void {
  channel ??= vscode.window.createOutputChannel("R4");
  channel.appendLine(`[${new Date().toISOString()}] ${text.message}`);
  channel.appendLine(text.detail);
  channel.show(true);
}

const SIGN_IN = "Sign in again";
const DETAILS = "Show details";

export function showGatewayError(err: unknown, action: string): void {
  const text = gatewayErrorText(err, action);
  const buttons = text.signIn ? [SIGN_IN, DETAILS] : [DETAILS];
  void Promise.resolve(vscode.window.showErrorMessage(text.message, ...buttons)).then((picked) => {
    if (picked === SIGN_IN) void vscode.commands.executeCommand("r4.login");
    if (picked === DETAILS) showDetails(text);
  });
}
