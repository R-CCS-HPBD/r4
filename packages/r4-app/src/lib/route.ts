/**
 * Deep links: `<base>`, chat sessions/tasks, Model Services, Workflow
 * Workbench (including one execution), and Media review (also for one run). Pure: no
 * `window`, no history.
 *
 * `base` is where the app is served: `/app/next/` on the gateway until the
 * flip, `/app/` under `r4 web` (vite.config.ts; `import.meta.env.BASE_URL`
 * at run time). Ids are path segments: `encodeURIComponent` on the way out,
 * `decodeURIComponent` on the way in.
 */

import type { Route } from "../types";

/**
 * `raw` as a base path: a leading and a trailing `/`, nothing else changed.
 *
 *   appBase("/app/next/") → "/app/next/"
 *   appBase("/app/next")  → "/app/next/"
 *   appBase("app/")       → "/app/"
 *   appBase("")           → "/"
 *   appBase("./")         → "/"      (a relative base means the root)
 *   appBase("/")          → "/"
 */
export function appBase(raw: string): string {
  if (raw === "" || raw.startsWith(".")) return "/";
  const leading = raw.startsWith("/") ? raw : `/${raw}`;
  return leading.endsWith("/") ? leading : `${leading}/`;
}

function missing(path: string): Route {
  return { page: "missing", path };
}

function decodedParts(path: string, base: string): string[] | undefined {
  if (path === base || path === base.slice(0, -1)) return [];
  if (!path.startsWith(base)) return undefined;
  try {
    return path
      .slice(base.length)
      .split("/")
      .filter((part) => part !== "")
      .map((part) => decodeURIComponent(part));
  } catch {
    return undefined;
  }
}

function validId(id: string): boolean {
  return id.trim() !== "" && !/[\u0000-\u001f]/.test(id);
}

function sessionRoute(parts: string[]): Route | undefined {
  if (parts.length !== 2 || parts[0] !== "s" || !validId(parts[1])) return undefined;
  return { page: "session", sid: parts[1] };
}

function taskRoute(parts: string[]): Route | undefined {
  if (parts.length !== 4 || parts[0] !== "s" || parts[2] !== "t" || !validId(parts[1]) || !validId(parts[3])) {
    return undefined;
  }
  return { page: "task", sid: parts[1], taskId: parts[3] };
}

function serviceRoute(parts: string[]): Route | undefined {
  if (parts.length === 1) {
    if (parts[0] === "models") return { page: "models" };
    if (parts[0] === "media") return { page: "media" };
    if (parts[0] === "workflows") return { page: "workflows" };
  }
  if (parts.length === 2 && parts[0] === "workflows" && validId(parts[1])) {
    return { page: "workflow", executionId: parts[1] };
  }
  return mediaRunRoute(parts);
}

/** `media/run/<id>`: the Media review page with one run's outputs loaded. */
function mediaRunRoute(parts: string[]): Route | undefined {
  if (parts.length !== 3 || parts[0] !== "media" || parts[1] !== "run" || !validId(parts[2])) return undefined;
  return { page: "media", executionId: parts[2] };
}

function routeFromParts(parts: string[]): Route | undefined {
  if (parts.length === 0) return { page: "home" };
  return sessionRoute(parts) ?? taskRoute(parts) ?? serviceRoute(parts);
}

/**
 * The page `pathname` names under `base` (`base` as `appBase` returns it).
 *
 * - `pathname` is `base`, or `base` without its trailing `/`: `home`.
 * - Not under `base`: `missing` with `path: pathname`.
 * - The rest after `base` is split on `/`, empty parts dropped (so a
 *   trailing `/` or a doubled `//` changes nothing), each part decoded with
 *   `decodeURIComponent`:
 *     []                     → home
 *     ["s", sid]             → session
 *     ["s", sid, "t", tid]   → task
 *     ["media"]              → media
 *     ["media", "run", id]   → media with that run's outputs
 *     anything else          → missing (`path: pathname`)
 * - A part that does not decode (a lone `%`, `%E0%A4%A`) → missing.
 * - A decoded id that is empty after trim or holds a character below
 *   U+0020 (a control character) → missing.
 * - `pathname` may carry a query or a hash: everything from the first `?`
 *   or `#` is ignored.
 */
export function parseRoute(pathname: string, base: string): Route {
  const path = pathname.split(/[?#]/, 1)[0];
  const parts = decodedParts(path, base);
  return (parts && routeFromParts(parts)) || missing(pathname);
}

/**
 * The path of `route` under `base` (`base` as `appBase` returns it):
 *
 *   home      → base
 *   session   → `${base}s/${enc(sid)}`
 *   task      → `${base}s/${enc(sid)}/t/${enc(taskId)}`
 *   media     → `${base}media`, or `${base}media/run/${enc(executionId)}`
 *   missing   → base
 *
 * `enc` is `encodeURIComponent`. `parseRoute(routePath(r, base), base)`
 * gives `r` back for every home, session, task, models, workflows, workflow
 * and media route.
 */
export function routePath(route: Route, base: string): string {
  if (route.page === "session") return `${base}s/${encodeURIComponent(route.sid)}`;
  if (route.page === "task") {
    return `${base}s/${encodeURIComponent(route.sid)}/t/${encodeURIComponent(route.taskId)}`;
  }
  if (route.page === "models") return `${base}models`;
  if (route.page === "media") return mediaPath(route.executionId, base);
  if (route.page === "workflows") return `${base}workflows`;
  if (route.page === "workflow") return `${base}workflows/${encodeURIComponent(route.executionId)}`;
  return base;
}

function mediaPath(executionId: string | undefined, base: string): string {
  if (executionId === undefined) return `${base}media`;
  return `${base}media/run/${encodeURIComponent(executionId)}`;
}

/** True when `a` and `b` name the same page (same `page` and the same ids;
 * two `missing` routes are the same when their `path` is). */
function routeKey(route: Route): string {
  if (route.page === "missing") return route.path;
  if (route.page === "session") return route.sid;
  if (route.page === "task") return `${route.sid}\u0000${route.taskId}`;
  if (route.page === "workflow") return route.executionId;
  if (route.page === "media") return route.executionId ?? "";
  return "";
}

export function sameRoute(a: Route, b: Route): boolean {
  return a.page === b.page && routeKey(a) === routeKey(b);
}

/** The session a route shows, or undefined for home and missing. */
export function routeSid(route: Route): string | undefined {
  if (route.page === "session" || route.page === "task") return route.sid;
  return undefined;
}
