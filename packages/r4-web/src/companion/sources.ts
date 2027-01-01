/**
 * External data sources, the server lane (ADR-131 S-6).
 *
 * UMRS keeps the sources, seals their credentials and runs the imports. A
 * credential is in one request body here and nowhere else; no answer carries
 * it. Every refusal is raised with the server's own message.
 */

import { gatewayFetch } from "./gateway";

export interface Source {
  id: string;
  name: string;
  kind: string;
  scope: string;
  lane: "server" | "client";
  base_url: string;
  root_path: string;
  has_credential: boolean;
}

export interface SourceEntry {
  path: string;
  name: string;
  is_dir: boolean;
  size?: number | null;
}

export interface SourceCredential {
  username?: string;
  password?: string;
  token?: string;
}

export interface NewSource {
  name: string;
  kind: string;
  base_url: string;
  root_path?: string;
  scope?: "user" | "project";
  lane?: "server" | "client";
  credential?: SourceCredential;
}

export interface SourceImport {
  paths: string[];
  bucket: string;
  prefix: string;
  batch_id?: string;
}

export interface QueuedImport {
  job_id: string;
  files: number;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problemLine(value: unknown): string {
  if (!isRecord(value)) return "";
  const field = Array.isArray(value.loc) ? value.loc.join(".") : "";
  return `${field}: ${String(value.msg ?? value.type ?? "refused")}`;
}

/** The server's message, and the fields it names in a refused form. */
function refusal(body: Json, status: number): Error {
  const message = typeof body.message === "string" && body.message
    ? body.message
    : `sources request failed: HTTP ${status}`;
  const details = isRecord(body.details) ? body.details : {};
  const problems = Array.isArray(details.problems) ? details.problems.map(problemLine) : [];
  return new Error([message, ...problems.filter(Boolean)].join("; "));
}

async function request(path: string, init: RequestInit = {}): Promise<Json> {
  const response = await gatewayFetch(`/gw/sources${path}`, init);
  const parsed: unknown = await response.json().catch(() => null);
  const body = isRecord(parsed) ? parsed : {};
  if (!response.ok) throw refusal(body, response.status);
  return body;
}

function post(path: string, body: unknown): Promise<Json> {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function rows<T>(body: Json, field: string): T[] {
  const value = body[field];
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error(`malformed sources answer: ${field} must be a list`);
  }
  return value as T[];
}

function sourcePath(id: string): string {
  return `/${encodeURIComponent(id)}`;
}

export async function listSources(): Promise<Source[]> {
  return rows<Source>(await request(""), "sources");
}

/** Connect a source. The browser must be on https (or localhost) to send a credential. */
export async function createSource(source: NewSource): Promise<Source> {
  if (source.lane !== "client" && source.credential && globalThis.isSecureContext === false) {
    throw new Error("This page is not on https, so the credential was not sent.");
  }
  const { credential: _credential, ...withoutCredential } = source;
  const body = await post("", source.lane === "client" ? withoutCredential : source);
  if (!isRecord(body.source)) throw new Error("malformed sources answer: no source");
  return body.source as unknown as Source;
}

export async function removeSource(id: string): Promise<void> {
  await request(sourcePath(id), { method: "DELETE" });
}

export async function listSourceTree(id: string, path: string): Promise<SourceEntry[]> {
  const query = new URLSearchParams({ path });
  return rows<SourceEntry>(await request(`${sourcePath(id)}/tree?${query}`), "entries");
}

export async function importFromSource(id: string, wanted: SourceImport): Promise<QueuedImport> {
  const body = await post(`${sourcePath(id)}/import`, wanted);
  if (typeof body.job_id !== "string") throw new Error("malformed sources answer: no job_id");
  return { job_id: body.job_id, files: Number(body.files ?? wanted.paths.length) };
}

function shellQuote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'"'"'`)}'`;
}

/** The client-lane command for a source: the user's own machine fetches. */
export function pullCommand(source: Source): string {
  const words = [source.base_url, source.root_path || "/", "--source-id", source.id];
  return `r4 sources pull ${words.map(shellQuote).join(" ")}`;
}
