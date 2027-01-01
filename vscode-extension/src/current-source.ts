/**
 * The name of the source in use, for the status bar item and the account
 * menu (review 2026-12-30: neither said to what the extension is connected).
 * It is the source registered for the address the client talks to, so a
 * `r4.gatewayUrl` override is never shown under another source's name.
 */

import { serverName, sourceNameFor, type SourceLike } from "./status-bar-state";

/** What this needs of `AuthManager`. */
export interface SourceAuth {
  getGatewayUrl(): Promise<string | undefined>;
  listCliSources(): SourceLike[];
  getActiveCliSource(): Promise<SourceLike | undefined>;
}

export async function currentSourceName(auth: SourceAuth): Promise<string | undefined> {
  const url = await auth.getGatewayUrl();
  const active = await auth.getActiveCliSource();
  return sourceNameFor(url, auth.listCliSources(), active?.name);
}

/** The server in use, as every row and the status bar item name it: the source's name, else the address's host. */
export async function currentServerName(auth: SourceAuth): Promise<string> {
  return serverName({ source: await currentSourceName(auth), url: await auth.getGatewayUrl() });
}
