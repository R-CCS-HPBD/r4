/**
 * Typed errors (plan section 2.5): `rate_limit`, `auth`, `model`, `timeout`,
 * `tool`, `policy`, `bridge_exit`.
 *
 * `classifyError` reads the error object of a failed RPC reply
 * (`{ type, message, hint }`, bridge_server `_bridge_error_response`). It
 * never answers `bridge_exit`: a failed reply came from a bridge that is
 * alive. Only `projectBridgeExit` (turn.ts), which the client calls when the
 * process ended, uses that kind.
 */

import type { BlockError, ErrorKind } from "../view/types";
import { type Rec } from "../view/fields";
import { text } from "./state";

type WireErrorKind = Exclude<ErrorKind, "bridge_exit" | "tool">;

/** Python exception class → kind. `RateLimitError` is the model endpoint's
 * 429; `QuotaRefusedError` is the platform's own quota refusal (the hosted
 * service's request rate, daily tokens or session cap, `quota_notice.py`). */
const BY_TYPE: Readonly<Record<string, WireErrorKind>> = {
  RateLimitError: "rate_limit",
  QuotaRefusedError: "rate_limit",
  AuthenticationError: "auth",
  R4TimeoutError: "timeout",
  TimeoutError: "timeout",
  ModelRouteRefusedError: "policy",
  PermissionError: "policy",
};

/** Message patterns, first match wins: used when the type is not in BY_TYPE
 * (an `APIError` carries the HTTP status only in its text). */
const BY_TEXT: ReadonlyArray<[RegExp, WireErrorKind]> = [
  [/\b429\b|rate.?limit|too many requests|quota\.|limit reached/i, "rate_limit"],
  [/\b401\b|\b403\b|unauthori[sz]ed|forbidden|not signed in|invalid (?:api )?(?:key|token)/i, "auth"],
  [/timed? ?out|\b504\b|\b408\b/i, "timeout"],
  [/blocked by policy|not allowed by|refused by policy/i, "policy"],
];

/** `try again in 20s`, `retry in 20s`, `retry after 20 seconds`. */
const RETRY_AFTER = /(?:try again|retry)(?: in| after)? (\d+(?:\.\d+)?) ?s/i;

function kindOf(type: string, message: string): WireErrorKind {
  if (Object.hasOwn(BY_TYPE, type)) return BY_TYPE[type] as WireErrorKind;
  const hit = BY_TEXT.find(([pattern]) => pattern.test(message));
  return hit ? hit[1] : "model";
}

/** The delay the message names, in seconds. The wire has no retry-after
 * field: the platform's quota line says it in prose, a provider 429 not at all. */
export function retryAfterOf(message: string): number | undefined {
  const match = RETRY_AFTER.exec(message);
  return match ? Number(match[1]) : undefined;
}

/** The typed error of a failed reply's `error` object (or of a bare message). */
export function classifyError(error: Rec): BlockError {
  const message = text(error.message);
  const kind = kindOf(text(error.type), message);
  const retryAfterS = kind === "rate_limit" ? retryAfterOf(message) : undefined;
  return retryAfterS === undefined ? { kind } : { kind, retryAfterS };
}
