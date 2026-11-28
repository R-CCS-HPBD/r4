/** csp.ts and index.html: the strict CSP of plan UI-D6 (the lane's own). */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import { CSP_DIRECTIVES, cspMeta, cspValue, cspViolations, withCsp } from "../csp";

const INDEX = readFileSync(resolve(__dirname, "..", "index.html"), "utf8");

describe("the policy", () => {
  test("scripts, styles and connections are same-origin only", () => {
    const policy = Object.fromEntries(CSP_DIRECTIVES);
    expect(policy["default-src"]).toBe("'self'");
    expect(policy["script-src"]).toBe("'self'");
    expect(policy["style-src"]).toBe("'self'");
    expect(policy["connect-src"]).toBe("'self'");
    expect(policy["object-src"]).toBe("'none'");
    expect(policy["base-uri"]).toBe("'none'");
  });

  test("no unsafe source anywhere", () => {
    expect(cspValue()).not.toMatch(/unsafe-|\*|https?:|blob:/);
  });

  test("the value is one header line", () => {
    expect(cspValue().startsWith("default-src 'self'; script-src 'self';")).toBe(true);
    expect(cspValue()).not.toContain('"');
  });
});

describe("withCsp", () => {
  test("puts the meta right after the charset, before any script", () => {
    const html = withCsp('<html><head>\n<meta charset="utf-8" />\n<script type="module" src="/a.js"></script></head></html>');
    const meta = html.indexOf(cspMeta());
    expect(meta).toBeGreaterThan(html.indexOf("charset"));
    expect(meta).toBeLessThan(html.indexOf("<script"));
  });

  test("without a charset meta: right after <head>", () => {
    const html = withCsp("<html><head lang=x><title>t</title></head></html>");
    expect(html.indexOf(cspMeta())).toBeLessThan(html.indexOf("<title>"));
  });

  test("refuses a page without <head> and a second policy", () => {
    expect(() => withCsp("<html><body></body></html>")).toThrow("no <head>");
    expect(() => withCsp(withCsp("<head></head>"))).toThrow("already");
  });
});

describe("cspViolations", () => {
  const clean = withCsp('<head><meta charset="utf-8"><script type="module" src="/app/next/assets/i.js"></script></head>');

  test("a clean built page", () => {
    expect(cspViolations(clean)).toEqual([]);
  });

  test.each([
    ["<head></head>", "no CSP meta tag"],
    [`${clean}<script>alert(1)</script>`, "inline <script>"],
    [`${clean}<style>p{}</style>`, "inline <style>"],
    [`${clean}<div style="color:red"></div>`, "style attribute"],
    [`${clean}<img src="/x.png" onerror="x()">`, "event handler attribute"],
    [`${clean}<a href="javascript:x()">`, "javascript: URL"],
    [`${clean}<script src="https://cdn.example.org/x.js"></script>`, "remote source"],
    [`${clean}<link href="//cdn.example.org/x.css">`, "remote source"],
  ])("finds %#", (html, problem) => {
    expect(cspViolations(html)).toContain(problem);
  });
});

describe("index.html", () => {
  test("has no inline script, style or handler, and no policy of its own (the build adds it)", () => {
    const problems = cspViolations(INDEX).filter((p) => p !== "no CSP meta tag");
    expect(problems).toEqual([]);
    expect(INDEX).not.toMatch(/content-security-policy/i);
    expect(cspViolations(withCsp(INDEX))).toEqual([]);
  });
});
