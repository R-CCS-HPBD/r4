/**
 * One frame on every screen (UX review 2026-12-30, slice "help, footers and
 * overlays"): the footer under a setup overlay (rubric-07), the argument
 * hint of a command (rubric-25) and the footer of the Sessions inbox
 * (persona-20, rubric-27). Pure functions only; the mounted shell is in
 * `shell2-commands/app.test.tsx` and `shell2/app.test.tsx`.
 */

import { describe, expect, test } from "bun:test";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { type Row, rowText } from "../../../r4-console-core/src/render/index";
import { overlayFooter, overlayKeys } from "../../src/shell2/commands/overlay-footer";
import { HINT_ROWS_MAX, assistRows, hintRows } from "../../src/shell2/composer/render";
import type { ComposerView } from "../../src/shell2/composer/types";
import { FOOTER_KEYS_MAX, KEY, footerKeys, helpKey } from "../../src/shell2/keys-vocab";
import { type PaneChrome, paneFooterRow } from "../../src/shell2/pane";
import { inboxFooterKeys } from "../../src/shell2/sessions/inbox-render";
import { initialInbox } from "../../src/shell2/sessions/inbox-keys";
import { initialNav } from "../../src/shell2/state/nav";
import { type Screen, composeScreen } from "../../src/shell2/state/screen";
import { SessionsController } from "../../src/shell2/state/sessions";
import { T0, retainedAttention } from "../shell2-sessions/helpers";

const chrome = (over: Partial<PaneChrome> = {}): PaneChrome => ({ project: "p", model: "glm-5.3", mode: "chat", ctxPct: 9, attention: { running: 0, needsYou: 0 }, exceptions: [], toast: "", ...over });

function screen(footer: readonly string[]): Screen {
  const rows = (region: Row["region"], texts: readonly string[]): Row[] => texts.map((text) => ({ region, spans: [{ text }] }));
  return { header: rows("header", ["h"]), thread: rows("thread", ["t"]), live: [], dock: [], composer: rows("composer", [" › Message R4…"]), footer: rows("footer", footer) };
}

describe("the footer under a setup overlay (rubric-07)", () => {
  const CHAT = " glm-5.3 · chat · ctx 9%                                    ^K sessions · ? help";

  test("it names Esc alone: no key of the chat, no help key", () => {
    const shown = overlayFooter(screen([CHAT]), overlayKeys(false), chrome(), 80);
    expect(shown.footer.map(rowText)).toEqual([` glm-5.3 · chat · ctx 9%${" ".repeat(47)}esc close`]);
    expect(rowText(shown.footer[0] as Row)).not.toContain("help");
    // The other regions are the frame's own.
    expect(shown.thread).toEqual(screen([CHAT]).thread);
  });

  test("an overlay in a step of its own: Esc goes back", () => {
    expect(overlayKeys(true)).toEqual([KEY.back]);
    expect(overlayKeys(false)).toEqual([KEY.close]);
    expect(rowText(overlayFooter(screen([CHAT]), overlayKeys(true), chrome(), 80).footer[0] as Row)).toMatch(/ {2}esc back$/u);
  });

  test("an exception and the mode stay; at 40 columns the key is still named", () => {
    const row = rowText(overlayFooter(screen([CHAT]), overlayKeys(false), chrome({ exceptions: ["umrs down"] }), 40).footer[0] as Row);
    expect(row).toContain("chat");
    expect(row).toMatch(/umrs down · esc close$/u);
    expect(displayWidth(row)).toBeLessThanOrEqual(40);
  });

  test("a toast is in the row; one wrapped above the footer stays there and is not said twice", () => {
    const toast = "theme: nord";
    expect(rowText(overlayFooter(screen([CHAT]), overlayKeys(false), chrome({ toast }), 80).footer[0] as Row)).toMatch(/^ theme: nord · chat · ctx 9% +esc close$/u);
    const wrapped = overlayFooter(screen([" a long toast, wrapped", CHAT]), overlayKeys(false), chrome({ toast: "a long toast, wrapped" }), 80);
    expect(wrapped.footer.map(rowText)).toEqual([" a long toast, wrapped", ` glm-5.3 · chat · ctx 9%${" ".repeat(47)}esc close`]);
  });
});

describe("the argument hint of a command (rubric-25)", () => {
  const JOB = "/job <job-id>|list|describe|cancel|retry <id> — Job attempt timeline — /job <id> overlays attempt state history; list|describe|cancel|retry run on the companion";
  const texts = (rows: readonly Row[]): string[] => rows.map(rowText);

  test("at 120 columns the usage of /job wraps between words: nothing is cut", () => {
    const rows = texts(hintRows(JOB, 120));
    expect(rows).toHaveLength(2);
    expect(rows.join(" ").replace(/\s+/gu, " ").trim()).toBe(JOB);
    expect(rows.join("\n")).not.toContain("…");
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(120);
    // Every row starts under the first, in the hint's column.
    expect(rows.every((row) => row.startsWith("     ") && row[5] !== " ")).toBe(true);
  });

  test("at 80 columns it is three rows, whole; a short hint is one row, as before", () => {
    const rows = texts(hintRows(JOB, 80));
    expect(rows).toHaveLength(3);
    expect(rows.join(" ").replace(/\s+/gu, " ").trim()).toBe(JOB);
    expect(texts(hintRows("/login <token> — sign in", 80))).toEqual(["     /login <token> — sign in"]);
  });

  test("never more than three rows: only then is the end cut, on the last row", () => {
    const rows = texts(hintRows(JOB, 40));
    expect(rows).toHaveLength(HINT_ROWS_MAX);
    expect(rows.at(-1)?.endsWith("…")).toBe(true);
    expect(rows.slice(0, -1).join("\n")).not.toContain("…");
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(40);
  });

  test("the composer draws the wrapped hint under its list", () => {
    const view = { hint: JOB } as ComposerView;
    expect(texts(assistRows(view, 120))).toEqual(texts(hintRows(JOB, 120)));
  });
});

describe("the same frame on every page (persona-20, rubric-27)", () => {
  /** The Sessions page as its controller draws it, with no bridge. */
  function sessionsFooter(width: number): string {
    const { state, current } = retainedAttention();
    const sessions = new SessionsController({
      host: { request: () => new Promise(() => undefined), sessionId: () => current.session.id, view: () => current, viewState: () => state, busy: () => false, queued: () => [] },
      now: () => T0,
      onChange: () => undefined,
      toast: () => undefined,
    });
    sessions.open();
    const base = composeScreen({ view: current, width, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    return rowText(sessions.page(base, width, T0, "").footer[0] as Row);
  }

  // Review of the slice: this went through `paneFooterRow` with the help
  // key handed in, so it passed on the code that named none.
  test("the Sessions page itself ends its footer in the help key that works there", () => {
    expect(inboxFooterKeys(initialInbox())).toEqual([KEY.open, KEY.actions, KEY.close]);
    expect(sessionsFooter(80)).toMatch(/enter open · \. actions · esc close · f1 help$/u);
    expect(sessionsFooter(120)).toMatch(/enter open · \. actions · esc close · f1 help$/u);
  });

  test("a footer is at most three keys and then the help key, Esc kept", () => {
    expect(FOOTER_KEYS_MAX).toBe(3);
    expect(footerKeys([KEY.open, KEY.actions, KEY.reload, KEY.close])).toEqual([KEY.open, KEY.actions, KEY.close]);
    const row = rowText(paneFooterRow({ keys: [KEY.open, KEY.actions, KEY.reload, KEY.close], help: KEY.helpF1 }, chrome(), 100));
    expect(row).toMatch(/ {2}enter open · \. actions · esc close · f1 help$/u);
  });

  // `keys-vocab.ts` rule 6: the one key that may stand beside the three.
  test("the one exception: a page beside the chat names ^W after Esc, and it is the first to go", () => {
    const pane = { keys: [KEY.scroll, KEY.actions, KEY.reload, KEY.close], help: KEY.helpF1, also: KEY.pageWide };
    expect(rowText(paneFooterRow(pane, chrome(), 120))).toMatch(/ {2}↑↓ scroll · \. actions · esc close · \^W wide · f1 help$/u);
    // The three are still three with it: F5 is not named.
    expect(rowText(paneFooterRow(pane, chrome(), 120))).not.toContain("f5");
    // The model and `ctx` yield first (`pane.ts`); then ^W is the first
    // key to go: one column short, the three and the help key stay.
    const least = displayWidth(" chat ↑↓ scroll · . actions · esc close · ^W wide · f1 help");
    expect(rowText(paneFooterRow(pane, chrome(), least))).toBe(" chat ↑↓ scroll · . actions · esc close · ^W wide · f1 help");
    expect(rowText(paneFooterRow(pane, chrome(), least - 1)).trimEnd()).toMatch(/^ \S.* ↑↓ scroll · \. actions · esc close · f1 help$/u);
    expect(rowText(paneFooterRow(pane, chrome(), least - 1))).not.toContain("^W");
    // No `also`: nothing stands between Esc and the help key.
    expect(rowText(paneFooterRow({ ...pane, also: "" }, chrome(), 120))).toMatch(/esc close · f1 help$/u);
  });

  test("`? help` only where `?` is not typed text", () => {
    expect(helpKey("composer")).toBe("? help");
    expect(helpKey("typing")).toBe("f1 help");
    expect(helpKey("none")).toBe("");
  });
});
