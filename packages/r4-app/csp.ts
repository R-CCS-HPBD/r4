/**
 * The strict Content-Security-Policy of the web app (plan UI-D6: "Strict
 * CSP (`script-src 'self'`)"). Written by the lane, not a worker task: it
 * is security-sensitive.
 *
 * The policy goes into the built `index.html` as a `<meta http-equiv>` tag
 * (vite.config.ts, build only: the dev server's module preamble is an
 * inline script). A meta CSP cannot carry `frame-ancestors`; the gateway
 * and `r4 web` send that one as a header (README, "Serving").
 *
 * Nothing in the app needs more: no inline script, no inline `<style>`, no
 * `eval`, no remote origin. React sets style properties through the CSSOM,
 * which `style-src` does not govern.
 */

export const CSP_DIRECTIVES: readonly (readonly [string, string])[] = [
  ["default-src", "'self'"],
  ["script-src", "'self'"],
  ["style-src", "'self'"],
  ["img-src", "'self' data:"],
  ["font-src", "'self'"],
  ["connect-src", "'self'"],
  ["object-src", "'none'"],
  ["base-uri", "'none'"],
  ["form-action", "'self'"],
  ["frame-src", "'none'"],
  ["worker-src", "'self'"],
  ["manifest-src", "'self'"],
];

/** The policy as one header value: `default-src 'self'; script-src 'self'; ...`. */
export function cspValue(): string {
  return CSP_DIRECTIVES.map(([name, value]) => `${name} ${value}`).join("; ");
}

/** The meta tag. The value has no `"`, so it needs no escaping. */
export function cspMeta(): string {
  return `<meta http-equiv="Content-Security-Policy" content="${cspValue()}" />`;
}

/** `html` with the meta tag placed right after `<meta charset>` when the
 * head starts with one, else right after `<head>`: before any script or
 * stylesheet. Throws when there is no `<head>` or when a CSP meta is
 * already present (never two policies). */
export function withCsp(html: string): string {
  if (/http-equiv=["']?content-security-policy/i.test(html)) {
    throw new Error("index.html already carries a Content-Security-Policy");
  }
  const head = /<head(\s[^>]*)?>(\s*<meta charset=[^>]*>)?/i.exec(html);
  if (head === null) throw new Error("index.html has no <head>");
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n    ${cspMeta()}${html.slice(at)}`;
}

/** Why a built page breaks the policy; [] when it does not. Checks: the
 * CSP meta is present; no `<script>` without `src`; no `<style>` element;
 * no `style=` or `on*=` attribute; no `javascript:` URL; no absolute
 * `http(s)://` or protocol-relative `//` script or stylesheet source. */
export function cspViolations(html: string): string[] {
  const found: string[] = [];
  if (!html.includes(cspMeta())) found.push("no CSP meta tag");
  if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) found.push("inline <script>");
  if (/<style[\s>]/i.test(html)) found.push("inline <style>");
  if (/\sstyle\s*=/i.test(html)) found.push("style attribute");
  if (/\son[a-z]+\s*=/i.test(html)) found.push("event handler attribute");
  if (/javascript:/i.test(html)) found.push("javascript: URL");
  if (/\s(?:src|href)=["']?(?:https?:)?\/\//i.test(html)) found.push("remote source");
  return found;
}
