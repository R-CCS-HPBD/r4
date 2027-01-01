/**
 * The edge as the browser sees it, for the browser tests: the built console
 * under /app/, the login session and the /gw routes the media review calls.
 * No UMRS, no store.
 *
 * Read from the product: the response headers of /app/, Content-Security-Policy
 * included (deploy/standalone/workspace.nginx.conf). Copied by hand, keep in step:
 * - object answers: umrs/src/umrs/api/_ranged_download.py; which object may be
 *   read: `_download_target` in umrs/src/umrs/api/files.py
 * - the playable answer: umrs/src/umrs/api/media.py and _media_identity.py
 * - the create-only save: `upload` in umrs/src/umrs/api/files.py
 * - who is logged in, and logout: `web_session` and `web_logout` in
 *   gateway/sidecar/main.py
 * - the edge's own 403 and 503 bodies: gateway/nginx/conf.d/server.conf
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrowserContext } from "@playwright/test";
import { extname, join, normalize } from "node:path";
import type { PlayableDerivative } from "../src/companion/mediaPlayable";
import { makeClip, SECOND_BYTES } from "./clip";

const DIST = join(import.meta.dirname, "../dist");
const ROUTES = join(import.meta.dirname, "../../../deploy/standalone/workspace.nginx.conf");
const CLIP = makeClip();
/** The same clip in a codec no browser has; same length. */
const UNKNOWN_CODEC_CLIP = makeClip({ codec: "V_XXX" });

/** What a new object at the played key can hold. */
const REPLACEMENTS = {
  "another clip of the same size": makeClip({ blueFirst: true }),
  // A later position is past its end: 416.
  "a shorter object": CLIP.subarray(0, 2 * SECOND_BYTES),
  "a longer object": Buffer.concat([CLIP, CLIP]),
  "bytes that are no video": Buffer.alloc(CLIP.length, "no video "),
};
export type Replacement = keyof typeof REPLACEMENTS;
export const REPLACEMENT_NAMES = Object.keys(REPLACEMENTS) as Replacement[];

/**
 * A link a little faster than the clip plays. A later position is then not on
 * its way already, so a seek has to ask for its own range.
 */
const STEP_MS = 100;
const STEP_BYTES = Math.ceil((1.25 * SECOND_BYTES * STEP_MS) / 1000);

/** A seek past this byte cannot be served by an answer that started at 0. */
export const CLIP_MIDDLE = CLIP.length / 2;

export const SESSION_COOKIE = "r4_jwt";
export const SESSION_USER = "demo@example.org";
const DOWNLOAD = "/gw/files/download/";
export const BUCKET = "u-demo-output";
export const SOURCE_KEY = "runs/exec-1/clip.webm";
export const COPY_KEY = "runs/exec-1/playback/clip.webm";

/** What the edge refuses, with the code it writes in the body. */
const REFUSALS = {
  "project_not_member": {
    status: 403,
    body: { error: "Forbidden", code: "project_not_member", message: "Access denied" },
  },
  // nginx turns the sidecar's 503 into a 500 and its error page answers 503.
  "media.membership_mode_required": {
    status: 503,
    body: {
      error: "Service Unavailable",
      code: "media.membership_mode_required",
      message: "Backend service temporarily unavailable",
    },
  },
} as const;

export interface EdgeOptions {
  /** The built console to serve; the default build in dist/ when absent. */
  dist?: string;
  /** Play a verified copy, because no browser plays the source's type. */
  copyOnly?: boolean;
  /** The browser plays the source, and a verified copy exists as well. */
  spareCopy?: boolean;
  /** Every /gw/media/ request is refused with this code. */
  refuse?: keyof typeof REFUSALS;
  /** Harness check: change the policy the product serves. */
  policy?: (served: string) => string;
  /** Harness check: answer every download with the whole object. */
  ignoreRange?: boolean;
  /** Harness check: serve a clip this browser cannot decode. */
  unknownCodec?: boolean;
  /**
   * Canned /gw answers by exact path (no query), any method, status 200. The
   * shapes are copied by hand from umrs/src/umrs/api/workflows.py; they serve
   * the run and outputs pages, which need no store.
   */
  json?: Record<string, unknown>;
  /**
   * Every /gw request without the session cookie is answered 401, as the
   * edge's auth_request does (gateway/nginx/conf.d/server.conf).
   */
  sessionRequired?: boolean;
}

/** One answered download. `start` is the first byte asked for. */
export interface Download {
  method: string;
  start: number;
  status: number;
  disposition: string | null;
}

interface StoredObject {
  bytes: Buffer;
  type: string;
  version: number;
}

export interface Edge {
  url: string;
  downloads: Download[];
  /** Saved review records by key. */
  reviews: Map<string, string>;
  /** Another object is now stored at the played key. */
  replaceObject: (content: Replacement) => void;
  close: () => Promise<void>;
}

const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "application/javascript",
};

/** The headers nginx adds to the console's files. */
function consoleHeaders(): Record<string, string> {
  const block = readFileSync(ROUTES, "utf8").split("\nlocation ^~ /app/ {\n")[1]?.split("\n}")[0];
  const found = [...(block ?? "").matchAll(/add_header (\S+) "([^"]*)" always;/g)];
  const headers = Object.fromEntries(found.map((match) => [match[1], match[2]]));
  if (!headers["Content-Security-Policy"]) throw new Error(`no policy for /app/ in ${ROUTES}`);
  return headers;
}

function json(response: ServerResponse, status: number, body: unknown, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

/** `try_files $uri $uri/ /app/index.html` over the built console in `dist`. */
function serveConsole(dist: string, path: string, response: ServerResponse, headers: Record<string, string>) {
  const wanted = join(dist, normalize(path.slice("/app".length)));
  const file = statSync(wanted, { throwIfNoEntry: false })?.isFile()
    ? wanted
    : join(dist, "index.html");
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  response.writeHead(200, { ...headers, "Content-Type": type });
  response.end(readFileSync(file));
}

/** The stored objects by key, all in BUCKET. */
function storeObjects({ copyOnly, spareCopy, unknownCodec }: EdgeOptions) {
  const bytes = unknownCodec ? UNKNOWN_CODEC_CLIP : CLIP;
  const type = copyOnly ? "video/x-msvideo" : "video/webm";
  const objects = new Map<string, StoredObject>([[SOURCE_KEY, { bytes, type, version: 1 }]]);
  if (copyOnly || spareCopy) objects.set(COPY_KEY, { bytes, type: "video/webm", version: 1 });
  return objects;
}

function identity(key: string, { bytes, type, version }: StoredObject): PlayableDerivative {
  return {
    bucket: BUCKET,
    key,
    content_type: type,
    etag: `v${version}`,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    verification: { server_attested: true, manifest_sha256: null },
  };
}

/** The answer about the source; anything else is refused as the route does. */
function answerPlayable(
  query: URLSearchParams,
  response: ServerResponse,
  objects: Map<string, StoredObject>,
) {
  if (query.get("bucket") !== BUCKET) {
    json(response, 404, { detail: "File not found" });
    return;
  }
  const source = query.get("key") === SOURCE_KEY ? objects.get(SOURCE_KEY) : undefined;
  if (source === undefined) {
    json(response, 200, notPlayable("source_unavailable", "The source object cannot be read from the store."));
    return;
  }
  const original = identity(SOURCE_KEY, source);
  const copy = objects.get(COPY_KEY);
  json(response, 200, copy === undefined
    ? { ...notPlayable("no_playable_copy", "No verified playable copy is available."), original }
    : { playable: true, status: "playable", original, derivative: identity(COPY_KEY, copy) });
}

function notPlayable(reason_code: string, reason: string) {
  return { playable: false, status: "not_playable", reason, reason_code };
}

/** `bytes=a-` and `bytes=a-b`, the forms a media element sends; else null. */
function askedSpan(request: IncomingMessage, etag: string, size: number): [number, number] | null {
  const condition = request.headers["if-range"];
  const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
  if (match === null || (condition !== undefined && condition !== etag)) return null;
  const last = match[2] === "" ? size - 1 : Number(match[2]);
  return [Number(match[1]), Math.min(last, size - 1)];
}

function objectHeaders(etag: string, disposition: string | null): Record<string, string> {
  return {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": `${disposition === "inline" ? "inline" : "attachment"}; filename="clip.webm"`,
    "Content-Type": "video/webm",
    ETag: etag,
    "Last-Modified": "Thu, 24 Dec 2026 00:00:00 GMT",
    "X-Content-Type-Options": "nosniff",
  };
}

/** 200, 206, 416 or a HEAD without a body, as `stream_object` answers. */
function serveObject(
  request: IncomingMessage,
  response: ServerResponse,
  headers: Record<string, string>,
  bytes: Buffer,
): number {
  const size = bytes.length;
  const span = askedSpan(request, headers.ETag, size);
  if (span !== null && span[0] >= size) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return 416;
  }
  const [first, last] = span ?? [0, size - 1];
  const status = span === null ? 200 : 206;
  response.writeHead(status, {
    ...headers,
    "Content-Length": last - first + 1,
    ...(span === null ? {} : { "Content-Range": `bytes ${first}-${last}/${size}` }),
  });
  if (request.method === "HEAD") response.end();
  else sendOverSlowLink(response, bytes.subarray(first, last + 1));
  return status;
}

/** One second of the clip at once, the rest at the rate of a slow link. */
function sendOverSlowLink(response: ServerResponse, body: Buffer) {
  let sent = 0;
  const send = (bytes: number) => {
    response.write(body.subarray(sent, sent + bytes));
    sent += bytes;
    if (sent >= body.length) response.end();
  };
  const timer = setInterval(() => send(STEP_BYTES), STEP_MS);
  response.on("close", () => clearInterval(timer)).on("finish", () => clearInterval(timer));
  send(SECOND_BYTES);
}

/** A server that does not know Range: always the whole object, at once. */
function serveWholeObject(
  response: ServerResponse,
  { "Accept-Ranges": _none, ...headers }: Record<string, string>,
  bytes: Buffer,
): number {
  response.writeHead(200, { ...headers, "Content-Length": bytes.length }).end(bytes);
  return 200;
}

/** What is wrong with a review upload, else null. */
function uploadRefusal(form: FormData): { status: number; detail: string } | null {
  if (form.get("bucket") !== BUCKET) return { status: 403, detail: "Bucket is not one of yours" };
  // The server makes every reviews/ key create-only; the console must still ask.
  for (const [name, value] of [["purpose", "reviews"], ["create_only", "true"]]) {
    if (form.get(name) !== value) return { status: 422, detail: `${name} is not ${value}` };
  }
  return null;
}

/** The create-only save: 201 once, then 409 for the same key. */
async function saveReview(
  request: IncomingMessage,
  response: ServerResponse,
  reviews: Map<string, string>,
) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const type = request.headers["content-type"] ?? "";
  const form = await new Response(Buffer.concat(chunks), {
    headers: { "content-type": type },
  }).formData();
  const refusal = uploadRefusal(form);
  if (refusal !== null) {
    json(response, refusal.status, { detail: refusal.detail });
    return;
  }
  const key = String(form.get("key"));
  if (reviews.has(key)) {
    const detail = `'${key}' already exists or is being saved`;
    json(response, 409, { detail }, { "x-platform-error-code": "files.create_only_exists" });
    return;
  }
  const record = await (form.get("file") as File).text();
  reviews.set(key, record);
  json(response, 201, { key, bucket: form.get("bucket"), size: record.length });
}

/** The browser holds the session cookie, HttpOnly as the sidecar sets it. */
export function logIn(context: BrowserContext, edge: Pick<Edge, "url">) {
  return context.addCookies([
    { name: SESSION_COOKIE, value: "demo", url: edge.url, httpOnly: true, sameSite: "Strict" },
  ]);
}

function hasSession(request: IncomingMessage): boolean {
  return request.headers.cookie === `${SESSION_COOKIE}=demo`;
}

/** The session of the cookie, or 401. */
function answerSession(request: IncomingMessage, response: ServerResponse) {
  if (!hasSession(request)) {
    json(response, 401, { detail: "No session" });
    return;
  }
  json(response, 200, { user_id: "demo", email: SESSION_USER, is_admin: false });
}

function answerLogout(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST" || request.headers["sec-fetch-site"] !== "same-origin") {
    json(response, 403, { detail: "not same-origin" });
    return;
  }
  const ended = `${SESSION_COOKIE}=""; HttpOnly; Max-Age=0; Path=/; SameSite=strict`;
  response.writeHead(204, { "Set-Cookie": ended }).end();
}

function answerLoginPage(response: ServerResponse) {
  response.writeHead(200, { "Content-Type": "text/html" }).end("edge login page");
}

function firstByte(request: IncomingMessage): number {
  return Number(/^bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0);
}

export async function startEdge(options: EdgeOptions = {}): Promise<Edge> {
  const downloads: Download[] = [];
  const reviews = new Map<string, string>();
  const headers = consoleHeaders();
  const served = headers["Content-Security-Policy"];
  headers["Content-Security-Policy"] = options.policy?.(served) ?? served;
  const objects = storeObjects(options);

  const answerDownload = (request: IncomingMessage, response: ServerResponse) => {
    const { pathname, searchParams } = urlOf(request);
    const object = objects.get(decodeURIComponent(pathname.slice(DOWNLOAD.length)));
    if (searchParams.get("bucket") !== BUCKET || object === undefined) {
      json(response, 404, { detail: "File not found" });
      return 404;
    }
    const answer = objectHeaders(`"v${object.version}"`, searchParams.get("disposition"));
    return options.ignoreRange
      ? serveWholeObject(response, answer, object.bytes)
      : serveObject(request, response, answer, object.bytes);
  };
  const download = (request: IncomingMessage, response: ServerResponse) => {
    const status = answerDownload(request, response);
    const disposition = urlOf(request).searchParams.get("disposition");
    downloads.push({ method: request.method ?? "", start: firstByte(request), status, disposition });
  };
  const playable = (request: IncomingMessage, response: ServerResponse) => {
    const refusal = options.refuse && REFUSALS[options.refuse];
    if (refusal) json(response, refusal.status, refusal.body);
    else answerPlayable(urlOf(request).searchParams, response, objects);
  };
  const routes: [string, (request: IncomingMessage, response: ServerResponse) => unknown][] = [
    ["/app/", (request, response) => serveConsole(options.dist ?? DIST, urlOf(request).pathname, response, headers)],
    ["/auth/session", answerSession],
    ["/auth/logout", answerLogout],
    ["/auth/web-login", (_request, response) => answerLoginPage(response)],
    ["/gw/media/playable", playable],
    [DOWNLOAD, download],
    ["/gw/files/upload", (request, response) => saveReview(request, response, reviews)],
  ];

  const canned = Object.entries(options.json ?? {}).map(([path, body]): typeof routes[number] => [
    path,
    (request, response) => {
      if (urlOf(request).pathname === path) json(response, 200, body);
      else json(response, 404, { error: "Not Found" });
    },
  ]);
  // Longest path first: a prefix must not shadow the answer of a longer path.
  routes.push(...canned.sort(([a], [b]) => b.length - a.length));

  const refused = (request: IncomingMessage) =>
    options.sessionRequired === true && urlOf(request).pathname.startsWith("/gw/") && !hasSession(request);

  const server = createServer((request, response) => {
    if (refused(request)) {
      json(response, 401, { error: "Unauthorized" });
      return;
    }
    const route = routes.find(([prefix]) => urlOf(request).pathname.startsWith(prefix));
    // Anything else, /auth/validate too: the edge keeps that location internal.
    if (route) void route[1](request, response);
    else json(response, 404, { error: "Not Found" });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    downloads,
    reviews,
    replaceObject: (content) => {
      const key = options.copyOnly ? COPY_KEY : SOURCE_KEY;
      const { type, version } = objects.get(key)!;
      objects.set(key, { bytes: REPLACEMENTS[content], type, version: version + 1 });
    },
    close: () => new Promise((closed) => {
      server.close(() => closed());
      server.closeAllConnections();
    }),
  };
}

function urlOf(request: IncomingMessage): URL {
  return new URL(request.url ?? "/", "http://edge");
}
