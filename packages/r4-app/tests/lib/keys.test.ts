/** lib/keys.ts and lib/page-keys.ts `placeOf` (UX review 2026-12-30,
 * web-next-rubric-05, decision D8). */

import { afterEach, describe, expect, test } from "vitest";

import { COMMANDS } from "../../src/lib/commands";
import { KEY_ROWS, type PagePlace, WELCOME_KEYS, pageAction } from "../../src/lib/keys";
import { placeOf } from "../../src/lib/page-keys";

const PLACES: readonly PagePlace[] = ["page", "text", "box", "card", "dialog"];

describe("pageAction", () => {
  test("? and / are keys of the page only: text in a field, the card's on an Ask card", () => {
    expect(pageAction({ key: "?" }, "page")).toBe("keys");
    expect(pageAction({ key: "/" }, "page")).toBe("slash");
    for (const place of ["text", "card", "dialog"] as const) {
      expect(pageAction({ key: "?" }, place)).toBeUndefined();
      expect(pageAction({ key: "/" }, place)).toBeUndefined();
    }
    expect(pageAction({ key: "?", ctrl: true }, "page")).toBeUndefined();
    expect(pageAction({ key: "/", meta: true }, "page")).toBeUndefined();
    expect(pageAction({ key: "/", alt: true }, "page")).toBeUndefined();
  });

  test("? in the empty message box opens Keys too (the welcome line says '? keys' there); / stays text", () => {
    expect(pageAction({ key: "?" }, "box")).toBe("keys");
    expect(pageAction({ key: "/" }, "box")).toBeUndefined();
    expect(pageAction({ key: "?", ctrl: true }, "box")).toBeUndefined();
    expect(pageAction({ key: "k", ctrl: true }, "box")).toBe("filter");
    expect(pageAction({ key: "t", alt: true }, "box")).toBe("activity");
  });

  test("Ctrl+K and ⌘K find a conversation from anywhere but a dialog", () => {
    for (const place of ["page", "text", "card"] as const) {
      expect(pageAction({ key: "k", ctrl: true }, place)).toBe("filter");
      expect(pageAction({ key: "K", meta: true }, place)).toBe("filter");
    }
    expect(pageAction({ key: "k", ctrl: true }, "dialog")).toBeUndefined();
    expect(pageAction({ key: "k" }, "page")).toBeUndefined();
    expect(pageAction({ key: "k", ctrl: true, alt: true }, "page")).toBeUndefined();
  });

  test("Alt+T (by the physical key: a Mac types † with it) and Ctrl+T are Activity; ⌘T is the browser's", () => {
    expect(pageAction({ key: "t", alt: true }, "text")).toBe("activity");
    expect(pageAction({ key: "†", code: "KeyT", alt: true }, "page")).toBe("activity");
    expect(pageAction({ key: "t", ctrl: true }, "card")).toBe("activity");
    expect(pageAction({ key: "t", meta: true }, "page")).toBeUndefined();
    expect(pageAction({ key: "t", ctrl: true, alt: true }, "page")).toBeUndefined();
    expect(pageAction({ key: "t" }, "page")).toBeUndefined();
    expect(pageAction({ key: "t", alt: true }, "dialog")).toBeUndefined();
  });

  test("digits, letters, Enter and Escape are never the page's: an Ask card keeps its answers", () => {
    for (const key of ["1", "2", "9", "y", "n", "a", "Enter", "Escape", " ", "ArrowDown", "Tab", "__proto__", "constructor"]) {
      for (const place of PLACES) expect(pageAction({ key }, place)).toBeUndefined();
    }
  });
});

describe("the Keys overlay's list", () => {
  test("names the keys the conversation's welcome line names, and the one that replaces Ctrl+T in a browser", () => {
    const text = KEY_ROWS.map((row) => `${row.keys} ${row.does}`).join("\n");
    for (const word of ["Enter", "Shift+Enter", "Esc Esc", "/", "?", "Ctrl+K", "Alt+T"]) expect(text).toContain(word);
    expect(new Set(KEY_ROWS.map((row) => row.keys)).size).toBe(KEY_ROWS.length);
    expect(COMMANDS.map((command) => command.name)).toContain("help");
  });
});

describe("the welcome line's keys", () => {
  test("every key it names is a key of the page or of the message box", () => {
    const line = WELCOME_KEYS.join(" · ");
    expect(pageAction({ key: "k", ctrl: true }, "box")).toBe("filter");
    expect(pageAction({ key: "t", alt: true, code: "KeyT" }, "box")).toBe("activity");
    expect(pageAction({ key: "?" }, "box")).toBe("keys");
    expect(line).toContain("Ctrl+K find a conversation");
    expect(line).toContain("Alt+T activity");
    expect(line).toContain("? keys");
    expect(line).not.toMatch(/\^[A-Z]|sessions|tasks/);
  });
});

describe("placeOf", () => {
  const hosts: HTMLElement[] = [];
  afterEach(() => {
    for (const host of hosts.splice(0)) host.remove();
  });

  function inside(html: string, selector: string): Element {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    hosts.push(host);
    const found = host.querySelector(selector);
    if (found === null) throw new Error(selector);
    return found;
  }

  test("text fields, an Ask card, a dialog, and everything else", () => {
    expect(placeOf(document.body)).toBe("page");
    expect(placeOf(null)).toBe("page");
    expect(placeOf(document)).toBe("page");
    expect(placeOf(inside("<button>b</button>", "button"))).toBe("page");
    expect(placeOf(inside("<textarea></textarea>", "textarea"))).toBe("text");
    expect(placeOf(inside('<input type="search">', "input"))).toBe("text");
    expect(placeOf(inside("<select><option>a</option></select>", "select"))).toBe("text");
    expect(placeOf(inside('<div contenteditable="true"><b>x</b></div>', "b"))).toBe("text");
    expect(placeOf(inside('<div class="r4-ask"><input></div>', "input"))).toBe("card");
    expect(placeOf(inside('<div role="dialog"><button>x</button></div>', "button"))).toBe("dialog");
  });

  test("the message box is its own place while it is empty", () => {
    const box = inside('<textarea class="r4-composer-input"></textarea>', "textarea") as HTMLTextAreaElement;
    expect(placeOf(box)).toBe("box");
    box.value = "why";
    expect(placeOf(box)).toBe("text");
    expect(placeOf(inside("<textarea></textarea>", "textarea"))).toBe("text");
  });

  test("while a dialog lies over the page every key is the dialog's, wherever the focus is", () => {
    const button = inside("<button>b</button>", "button");
    const box = inside('<textarea class="r4-composer-input"></textarea>', "textarea");
    inside('<div role="dialog" aria-modal="true"><h2>Keys</h2></div>', "h2");
    for (const target of [document.body, button, box, null]) expect(placeOf(target)).toBe("dialog");
    expect(pageAction({ key: "/" }, placeOf(document.body))).toBeUndefined();
  });
});
