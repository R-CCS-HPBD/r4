// After `vite build`: the built index.html keeps the strict CSP (csp.ts).
// Usage: node scripts/check-dist.mjs dist
// Plain JavaScript so it runs without a TypeScript loader; it repeats the
// checks of csp.ts `cspViolations` that do not need the exact meta text.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "dist";
const html = readFileSync(join(dir, "index.html"), "utf8");
const problems = [];
if (!/http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self';/.test(html)) {
  problems.push("no strict CSP meta tag");
}
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) problems.push("inline <script>");
if (/<style[\s>]/i.test(html)) problems.push("inline <style>");
if (/\sstyle\s*=/i.test(html)) problems.push("style attribute");
if (/\son[a-z]+\s*=/i.test(html)) problems.push("event handler attribute");
if (/\s(?:src|href)=["']?(?:https?:)?\/\//i.test(html)) problems.push("remote source");
if (problems.length > 0) {
  console.error(`check-dist: ${join(dir, "index.html")}: ${problems.join(", ")}`);
  process.exit(1);
}
console.log("check-dist: index.html keeps the strict CSP");
