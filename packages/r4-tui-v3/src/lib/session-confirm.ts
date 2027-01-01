/**
 * Sessions pane: archiving a session and stopping its remote runtime ask
 * first and name the session (UX review 2026-12-30, tui-classic-persona-24,
 * decision D5). The single key `d` used to archive the cursor row at once.
 * Keyboard and mouse use the same two requests.
 */

import { armConfirm, sayAction, type ConfirmRequest } from "./confirm-action";

export interface SessionNamed {
  id: string;
  name?: string | null;
}

/** `"fixture session 1" (fxsess01)`: the name in full and the full id. */
export function sessionFullName(record: SessionNamed): string {
  const name = (record.name ?? "").trim();
  return name ? `"${name}" (${record.id})` : record.id;
}

async function archiveNow(record: SessionNamed, key: string): Promise<void> {
  const name = sessionFullName(record);
  sayAction(key, `Archiving session ${name}…`);
  const { archiveSession } = await import("../bridge/session-bridge");
  const ok = await archiveSession(record.id);
  sayAction(
    key,
    ok
      ? `Session ${name} archived. [A] shows archived sessions.`
      : `Session ${name} was not archived: the transcript says why.`,
  );
}

export function archiveSessionConfirm(record: SessionNamed): ConfirmRequest {
  const name = sessionFullName(record);
  const key = `archive-session:${record.id}`;
  return {
    key,
    question: `Archive session ${name}?`,
    effect: "It leaves this list; its messages are kept and [A] shows archived sessions.",
    yes: "archive it",
    no: "keep it in the list",
    kept: `Session ${name} was not archived.`,
    home: "sessions",
    run: () => archiveNow(record, key),
  };
}

async function stopRemoteNow(record: SessionNamed, key: string): Promise<void> {
  const name = sessionFullName(record);
  sayAction(key, `Stopping the remote session of ${name}…`);
  const { stopRemoteSession } = await import("../bridge/venue-bridge");
  const ok = await stopRemoteSession(record.id);
  sayAction(
    key,
    ok
      ? `The remote session of ${name} was stopped.`
      : `The remote session of ${name} was not stopped: the transcript says why.`,
  );
}

export function stopRemoteSessionConfirm(record: SessionNamed): ConfirmRequest {
  const name = sessionFullName(record);
  const key = `stop-remote-session:${record.id}`;
  return {
    key,
    question: `Stop the remote session of ${name}?`,
    effect: "Its runtime on the server is shut down and work running there ends; the conversation is kept.",
    yes: "stop it",
    no: "leave it running",
    kept: `The remote session of ${name} was not stopped.`,
    home: "sessions",
    run: () => stopRemoteNow(record, key),
  };
}

export function askArchiveSession(record: SessionNamed): void {
  armConfirm(archiveSessionConfirm(record));
}

export function askStopRemoteSession(record: SessionNamed): void {
  armConfirm(stopRemoteSessionConfirm(record));
}
