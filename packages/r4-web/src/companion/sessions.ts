/**
 * Server-owned companion session lifecycle reads and archive.
 *
 * The browser keeps no session state: every operation goes through the
 * authenticated gateway and returns the server's payload, including fields
 * this adapter does not know about.
 */

import { httpFailure } from "./format";
import { gatewayFetch } from "./gateway";

const SESSIONS_PATH = "/gw/companion/sessions";

type SessionOperation = "list" | "detail" | "archive" | "venue pause" | "venue resume";

export interface CompanionSession {
  session_id: string;
  name?: string;
  updated_at?: string;
  venue?: string;
  state?: string;
  archived_at?: string;
  revision?: number;
  [key: string]: unknown;
}

export interface CompanionSessionList {
  snapshots: CompanionSession[];
  count: number;
  [key: string]: unknown;
}

export interface CompanionSessionArchive {
  session_id: string;
  archived: true;
  [key: string]: unknown;
}

export type CompanionSessionVenueResult = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSession(value: unknown): value is CompanionSession {
  return isRecord(value) && typeof value.session_id === "string" && value.session_id.length > 0;
}

function malformed(operation: SessionOperation, detail: string, cause?: unknown): Error {
  return new Error(`Malformed companion session ${operation} response: ${detail}`, { cause });
}

async function requestSession(
  operation: SessionOperation,
  path: string,
  method: "GET" | "POST",
): Promise<unknown> {
  const response = await gatewayFetch(path, { method });
  if (!response.ok) {
    const cause = await httpFailure(response);
    if (operation === "venue pause" || operation === "venue resume") {
      throw Object.assign(
        new Error(
          `Companion session ${operation} request failed: ${response.status} ${response.statusText}`,
          { cause },
        ),
        { status: cause.status },
      );
    }
    throw cause;
  }
  try {
    return await response.json();
  } catch (error) {
    throw malformed(operation, "invalid JSON", error);
  }
}

function parseSession(payload: unknown, operation: "detail" | "archive"): CompanionSession {
  if (!isSession(payload)) {
    throw malformed(operation, "expected a session object with a session_id");
  }
  return payload;
}

/** List the server's session snapshots without retaining a browser-side copy. */
export async function listCompanionSessions(): Promise<CompanionSessionList> {
  const payload = await requestSession("list", SESSIONS_PATH, "GET");
  if (
    !isRecord(payload)
    || !Array.isArray(payload.snapshots)
    || !payload.snapshots.every(isSession)
    || typeof payload.count !== "number"
    || !Number.isInteger(payload.count)
    || payload.count !== payload.snapshots.length
  ) {
    throw malformed("list", "expected snapshots and a matching integer count");
  }
  return payload as CompanionSessionList;
}

/** Read one exact server-owned session id. */
export async function getCompanionSession(sessionId: string): Promise<CompanionSession> {
  const path = `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}`;
  return parseSession(await requestSession("detail", path, "GET"), "detail");
}

/** Archive one exact server-owned session id. */
export async function archiveCompanionSession(
  sessionId: string,
): Promise<CompanionSessionArchive> {
  const path = `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}/archive`;
  const payload = await requestSession("archive", path, "POST");
  const session = parseSession(payload, "archive");
  if (session.archived !== true) {
    throw malformed("archive", "expected archived to be true");
  }
  return session as CompanionSessionArchive;
}

async function controlVenue(
  sessionId: string,
  operation: "pause" | "resume",
): Promise<CompanionSessionVenueResult> {
  const path = `${SESSIONS_PATH}/${encodeURIComponent(sessionId)}/venue/${operation}`;
  const venueOperation = `venue ${operation}` as const;
  const payload = await requestSession(venueOperation, path, "POST");
  if (!isRecord(payload)) {
    throw malformed(venueOperation, "expected a response object");
  }
  return payload;
}

/** Pause the server-owned worker venue, leaving its sandbox in place. */
export async function pauseCompanionSessionVenue(
  sessionId: string,
): Promise<CompanionSessionVenueResult> {
  return controlVenue(sessionId, "pause");
}

/** Resume the server-owned worker venue after a pause. */
export async function resumeCompanionSessionVenue(
  sessionId: string,
): Promise<CompanionSessionVenueResult> {
  return controlVenue(sessionId, "resume");
}
