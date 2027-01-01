// A reader for the webview stylesheet in node:test (which runs no CSS):
// `declared(".a > .b", "display", "(max-width: 640px)")` is the value the
// last rule for that exact selector sets, inside that @media block or (no
// third argument) outside any. Comments, neighbouring selectors and the
// order of declarations do not matter to a test written with it.
import { readFileSync } from "node:fs";

function parseDeclarations(body) {
  const out = new Map();
  for (const part of body.split(";")) {
    const at = part.indexOf(":");
    if (at > 0) out.set(part.slice(0, at).trim(), part.slice(at + 1).trim().replace(/\s+/g, " "));
  }
  return out;
}

function splitSelectors(text) {
  return text.split(",").map((selector) => selector.trim().replace(/\s+/g, " ")).filter(Boolean);
}

/** Top-level blocks of `text` as [prelude, body] (nested braces stay in body). */
function blocks(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "{") {
      if (depth === 0) open = i;
      depth += 1;
    } else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        out.push([text.slice(start, open).trim(), text.slice(open + 1, i)]);
        start = i + 1;
      }
    }
  }
  return out;
}

export function readStylesheet(file) {
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const [prelude, body] of blocks(text)) {
    const media = prelude.match(/^@media\s+(.*)$/);
    if (media) {
      for (const [inner, innerBody] of blocks(body)) {
        rules.push({ media: media[1].trim(), selectors: splitSelectors(inner), declarations: parseDeclarations(innerBody) });
      }
    } else if (!prelude.startsWith("@")) {
      rules.push({ media: null, selectors: splitSelectors(prelude), declarations: parseDeclarations(body) });
    }
  }
  /** The value of `property` from the last rule for `selector` in `media`. */
  function declared(selector, property, media = null) {
    let value;
    for (const rule of rules) {
      if (rule.media !== media || !rule.selectors.includes(selector)) continue;
      if (rule.declarations.has(property)) value = rule.declarations.get(property);
    }
    return value;
  }
  /** Every value `property` is given for `selector`, in any block. */
  function everyValue(selector, property) {
    return rules.filter((rule) => rule.selectors.includes(selector) && rule.declarations.has(property)).map((rule) => rule.declarations.get(property));
  }
  return { rules, declared, everyValue };
}
