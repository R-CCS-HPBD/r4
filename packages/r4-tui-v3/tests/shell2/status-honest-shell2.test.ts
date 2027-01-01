/**
 * Honest status in shell2 (UX review 2026-12-30, decisions D3, D4, D6, D8;
 * findings tui-next persona-16, rubric-26, rubric-11, rubric-12, rubric-13,
 * rubric-14). Each case fails on the code before the fix:
 *
 * - the account left the header whenever a reply named none (rubric-26);
 * - the first screen said nothing of who is signed in, of a sign-out or,
 *   offline, invited chatting under four names for one state;
 * - bare `/login` answered with one usage line;
 * - `✗ bridge down` named no key, and the footer said `enter retry`;
 * - `2 notices` named no way to read them;
 * - an offline page offered `f5 retry`.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { OFFLINE_WELCOME, renderLines, rowText } from "../../../r4-console-core/src/render/index";
import { resolveRoute } from "../../src/shell2/commands/routes";
import { LOCAL_TITLES, localLines } from "../../src/shell2/commands/local";
import { signInLines } from "../../src/shell2/commands/sign-in";
import { KEY } from "../../src/shell2/keys-vocab";
import { PagesController } from "../../src/shell2/pages/controller";
import { activeAccount, activeCredential, setActiveAccount } from "../../src/shell2/state/account";
import { afterKey, initialNav, noticeExceptions, toastAt, withToast } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { type ScreenInput, composeScreen, screenRows } from "../../src/shell2/state/screen";
import { absorbReply, emptyFacts, signedInNotice } from "../../src/shell2/state/session-facts";
import { AGENT_STOPPED, AGENT_STOPPED_NOTICE, OFFLINE, OFFLINE_NEEDS, OFFLINE_REFUSED, isOfflineError, modeUnchanged } from "../../src/shell2/state/status-words";
import { OFFLINE_ROW, SIGNED_OUT_ROW } from "../../src/shell2/state/welcome";
import type { WireNotice } from "../../src/shell2/state/wire-notices";
import { FakeBridge, T0, initResult, settle } from "./helpers";

const SID = "fx-1";

// The account is one value of the process (`state/account.ts`).
afterEach(() => setActiveAccount());

async function started(config: Record<string, unknown> = {}, said: WireNotice[] = []): Promise<{ bridge: FakeBridge; runtime: SessionRuntime }> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult({}, config);
  const runtime = new SessionRuntime({ bridge, now: () => T0, onNotice: (notice) => said.push(notice) });
  await runtime.start();
  await settle();
  return { bridge, runtime };
}

function input(runtime: Pick<SessionRuntime, "view" | "exceptions">, over: Partial<ScreenInput> = {}): ScreenInput {
  return { view: runtime.view(), width: 80, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: runtime.exceptions(), ...over };
}

function frame(runtime: Pick<SessionRuntime, "view" | "exceptions">, over: Partial<ScreenInput> = {}): string[] {
  return screenRows(composeScreen(input(runtime, over))).map(rowText);
}

describe("the account is written the same way in every frame (rubric-26)", () => {
  const reply = (config: Record<string, unknown>) => ({ config });

  it("a reply whose config names no account keeps the one already known, while the kind is the same", () => {
    let facts = absorbReply(emptyFacts(), reply({ credential: "jwt", username: "fx-user" }), SID, T0);
    expect(facts.username).toBe("fx-user");
    facts = absorbReply(facts, reply({ credential: "jwt", username: "" }), SID, T0);
    expect(facts.username).toBe("fx-user");
    facts = absorbReply(facts, { state: reply({ credential: "jwt", username: "  " }) }, SID, T0);
    expect(facts.username).toBe("fx-user");
    // A reply with no config at all changes nothing.
    expect(absorbReply(facts, { response: "ok" }, SID, T0).username).toBe("fx-user");
  });

  it("another kind of credential without a name clears it: the name was the earlier account's", () => {
    const token = absorbReply(emptyFacts(), reply({ credential: "jwt", username: "alice" }), SID, T0);
    const keyed = absorbReply(token, reply({ credential: "api-key", username: "" }), SID, T0);
    expect(keyed).toMatchObject({ credential: "api-key", username: "" });
    // Back to a login token that names nobody: still nobody.
    expect(absorbReply(keyed, reply({ credential: "jwt" }), SID, T0).username).toBe("");
  });

  it("a sign-out clears it; another account replaces it", () => {
    const signedIn = absorbReply(emptyFacts(), reply({ credential: "jwt", username: "fx-user" }), SID, T0);
    expect(absorbReply(signedIn, reply({ credential: "none", username: "" }), SID, T0).username).toBe("");
    expect(absorbReply(signedIn, reply({ credential: "jwt", username: "fx-other" }), SID, T0).username).toBe("fx-other");
  });

  it("the header keeps `account@project` across a reply that names no account", async () => {
    const { bridge, runtime } = await started({ credential: "jwt", username: "fx-user" });
    expect(frame(runtime)[0]).toContain("fx-user@example");
    void runtime.request("get_state").catch(() => undefined);
    bridge.last().resolve(initResult({}, { credential: "jwt", username: "" }));
    await settle();
    expect(activeAccount()).toBe("fx-user");
    expect(frame(runtime)[0]).toContain("fx-user@example");
  });

  it("the header, the first screen and /login drop the account when the credential becomes an API key", async () => {
    const { bridge, runtime } = await started({ credential: "jwt", username: "alice" });
    expect(frame(runtime)[0]).toContain("alice@example");
    void runtime.request("get_state").catch(() => undefined);
    bridge.last().resolve(initResult({}, { credential: "api-key", username: "" }));
    await settle();
    expect(activeAccount()).toBe("");
    const text = frame(runtime).join("\n");
    expect(text).not.toContain("alice");
    expect(text).toContain("signed in with an API key");
  });
});

describe("the first screen says how the console is connected (persona-16, rubric-11, rubric-12)", () => {
  it("signed in: who, and the project, under the model row", async () => {
    const { runtime } = await started({ credential: "jwt", username: "fx-user" });
    const rows = frame(runtime);
    const at = rows.findIndex((row) => row.includes("R4 · fixture-model via local"));
    expect(rows[at + 1]?.trim()).toBe("signed in as fx-user · project example");
    expect(rows[at + 2]).toContain("Type to chat");
    // The screen keeps its height: the row took a blank one.
    expect(rows).toHaveLength(24);
  });

  it("a credential that names no account says its kind; nothing known says nothing", async () => {
    const { runtime } = await started({ credential: "api-key" });
    expect(frame(runtime).join("\n")).toContain("signed in with an API key · project example");
    setActiveAccount();
    const quiet = await started();
    expect(activeCredential()).toBe("");
    expect(frame(quiet.runtime).join("\n")).not.toContain("signed in");
  });

  it("signed out: the body says so and names the command that signs in", async () => {
    const { runtime } = await started({ credential: "none" });
    const text = frame(runtime, { width: 120 }).join("\n");
    expect(text).toContain(SIGNED_OUT_ROW);
    expect(SIGNED_OUT_ROW).toContain("/connect");
    expect(SIGNED_OUT_ROW).toContain("/login");
    // At 60 columns the sentence wraps; no word is cut.
    const narrow = frame(runtime, { width: 60, height: 30 }).join(" ").replace(/\s+/gu, " ");
    expect(narrow).toContain(SIGNED_OUT_ROW);
  });

  it("offline: one word, no invitation to chat, and the next step", async () => {
    const runtime = new SessionRuntime({ bridge: null });
    await runtime.start();
    expect(runtime.exceptions()).toEqual([OFFLINE]);
    const rows = frame(runtime, { width: 100 });
    const text = rows.join("\n");
    expect(text).toContain(OFFLINE_ROW);
    expect(OFFLINE_ROW).toContain("quit and start r4 again with a backend");
    expect(text).not.toContain("Type to chat");
    expect(text).not.toContain(OFFLINE_WELCOME);
    expect(text).not.toContain("demo");
    expect(text).not.toContain("no bridge");
    // What still works stays named.
    expect(text).toContain("/ commands · ^K sessions · ^T tasks · ? keys");
    expect(rows.at(-1)).toMatch(/ offline · /u);
    expect(rows).toHaveLength(24);
  });

  it("the rewrite finds the core's rows: the core still draws the invitation and its offline row", async () => {
    const runtime = new SessionRuntime({ bridge: null });
    await runtime.start();
    const core = renderLines(runtime.view(), 100, { height: 24, offline: true }).map(rowText).join("\n");
    expect(core).toContain("Type to chat");
    expect(core).toContain(OFFLINE_WELCOME);
  });

  it("a short screen with no blank row: the status takes the keys row's place, never a row more", async () => {
    const runtime = new SessionRuntime({ bridge: null });
    await runtime.start();
    for (const height of [4, 5, 6, 8]) {
      const rows = frame(runtime, { width: 100, height });
      expect(rows).toHaveLength(height);
      expect(rows.join("\n")).not.toContain("Type to chat");
    }
  });

  it("a Thread with a turn is left as it is", async () => {
    const { bridge, runtime } = await started({ credential: "none" });
    runtime.submit("hello");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    await settle();
    expect(frame(runtime).join("\n")).not.toContain("signed out:");
  });
});

describe("bare /login lists the ways to sign in (rubric-11)", () => {
  it("is a route of its own; with a token it stays the frozen command's", () => {
    expect(resolveRoute("/login")).toEqual({ kind: "local", command: "login" });
    expect(resolveRoute("/login eyJ.fx.token")).toBeNull();
    expect(LOCAL_TITLES.login).toBe("/login");
  });

  it("names where the token comes from and only ways that exist; every line fits 80 columns", async () => {
    const host = { request: () => Promise.reject(new Error("unused")), background: () => [], now: () => T0, signIn: () => ({ credential: "none", account: "" }) };
    const lines = await localLines("login", host);
    const text = lines.join("\n");
    expect(lines[0]).toContain("You are signed out");
    expect(text).toContain("the administrator of your R4 platform issues it");
    expect(text).toContain("/connect");
    expect(text).toContain("/login <token>");
    // The form that asks for the token hidden: the CLI warns that
    // `--api-key <token>` stays in the shell's history.
    expect(text).toContain("r4 auth login --api-key-stdin");
    expect(text).not.toContain("--api-key <token>");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(100);
    // Each command on a row of its own, its words under it, none over 50
    // characters: nothing is re-flowed at 60 columns (a two-column table
    // lost its second column on the rows the page had to wrap).
    const rows = lines.filter((line) => line.startsWith("  "));
    expect(rows.filter((line) => !line.startsWith("      "))).toEqual(["  /connect", "  /login <token>", "  r4 auth login --api-key-stdin"]);
    for (const line of rows) expect(line.length).toBeLessThanOrEqual(50);
    expect(signInLines({ credential: "jwt", account: "fx-user" })[0]).toContain("signed in as fx-user");
  });

  it("offline it does not advise a command that needs a backend as the way on", () => {
    const lines = signInLines({ credential: "", account: "" }, true);
    expect(lines[0]).toContain("offline: there is no backend to sign in to");
    expect(lines.join("\n")).toContain("r4 auth login --api-key-stdin");
    for (const line of lines.filter((one) => one.startsWith("  "))) expect(line.length).toBeLessThanOrEqual(50);
  });

  it("signed in again: the console says so once", async () => {
    const said: WireNotice[] = [];
    const { bridge, runtime } = await started({ credential: "none" }, said);
    expect(runtime.exceptions()).toContain("signed out");
    void runtime.request("get_state").catch(() => undefined);
    bridge.last().resolve(initResult({}, { credential: "jwt", username: "fx-user" }));
    await settle();
    expect(runtime.exceptions()).not.toContain("signed out");
    expect(said).toEqual([{ severity: "success", text: "✓ signed in as fx-user" }]);
    expect(signedInNotice("jwt", absorbReply(emptyFacts(), { config: { credential: "jwt", username: "fx-user" } }, SID, T0))).toBe("");
  });
});

describe("offline: a refused send and a failed page (rubric-12)", () => {
  it("the refusal is an error toast: it stays until a key, says what to do, and is kept for /log", () => {
    const nav = withToast(initialNav(), OFFLINE_REFUSED, T0);
    expect(toastAt(nav, T0 + 60_000)).toBe(OFFLINE_REFUSED);
    expect(OFFLINE_REFUSED).toContain("your text is kept");
    expect(OFFLINE_REFUSED).toContain("quit and start r4 again with a backend");
    expect(nav.history.map((entry) => entry.text)).toEqual([OFFLINE_REFUSED]);
    expect(toastAt(afterKey(nav), T0)).toBe("");
  });

  it("a read with no backend fails in the same words, and its page offers no retry", async () => {
    const runtime = new SessionRuntime({ bridge: null });
    await runtime.start();
    await expect(runtime.request("workflows.list")).rejects.toThrow(OFFLINE_NEEDS);
    expect(isOfflineError(`run workflow: ${OFFLINE_NEEDS}`)).toBe(true);
    const toasts: string[] = [];
    const pages = new PagesController({
      host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions() },
      now: () => T0,
      onChange: () => undefined,
      toast: (text) => toasts.push(text),
      quit: () => undefined,
    });
    expect(pages.command("/run")).toBe(true);
    await settle();
    await settle();
    const base = composeScreen(input(runtime));
    const rows = screenRows(pages.page(base, 80, "")).map(rowText);
    const text = rows.join("\n");
    expect(text).toContain(`failed: ${OFFLINE_NEEDS}`);
    expect(text).not.toContain("no bridge");
    expect(text).not.toContain(KEY.retry);
    expect(text).not.toContain(KEY.reload);
    expect(rows.at(-1)).toContain("esc close");
  });

  it("/log offline shows the console's notices and reports no failure of its own", async () => {
    const runtime = new SessionRuntime({ bridge: null });
    await runtime.start();
    const toasts: string[] = [];
    const asked: string[] = [];
    const pages = new PagesController({
      host: {
        request: (m, p, t) => {
          asked.push(m);
          return runtime.request(m, p, t);
        },
        view: () => runtime.view(),
        bridge: () => runtime.status,
        exceptions: () => runtime.exceptions(),
        notices: () => [{ at: T0, text: OFFLINE_REFUSED, severity: "error" }],
      },
      now: () => T0,
      onChange: () => undefined,
      toast: (text) => toasts.push(text),
      quit: () => undefined,
    });
    expect(pages.command("/log")).toBe(true);
    await settle();
    await settle();
    const text = screenRows(pages.page(composeScreen(input(runtime, { width: 100 })), 100, "")).map(rowText).join("\n");
    expect(text).toContain("offline: no session events");
    expect(text).toContain("your text is kept");
    expect(text).not.toContain("failed:");
    expect(text).not.toContain(OFFLINE_NEEDS);
    expect(toasts).toEqual([]);
    expect(asked).not.toContain("get_event_log");
    expect(pages.errorOf("log")).toBe("");
  });

  it("Shift+Tab says why the mode stays, in the words of the state", () => {
    expect(modeUnchanged("offline")).toBe("mode unchanged: the console is offline");
    expect(modeUnchanged("down")).toContain("the agent stopped");
    expect(modeUnchanged("starting")).toContain("still starting");
  });
});

describe("the agent process ended (rubric-13)", () => {
  it("the footer says it in plain words with the key that restarts; `enter retry` is not offered", async () => {
    const said: WireNotice[] = [];
    const { bridge, runtime } = await started({}, said);
    runtime.submit("doomed");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    const request = bridge.last();
    bridge.emit("exit", new Error("bridge exited"));
    request.reject(new Error("bridge exited"));
    await settle();
    expect(runtime.exceptions()).toEqual([AGENT_STOPPED]);
    // The key is part of the word: at 80 columns the footer kept the model
    // and dropped `enter restart`.
    for (const width of [80, 100]) {
      const footer = frame(runtime, { width }).at(-1) ?? "";
      expect(footer).toContain("✗ agent stopped · enter restarts it");
      expect(footer).not.toContain("retry");
      expect(footer).not.toContain("bridge");
    }
    // A narrow footer says it in fewer words and keeps both keys: the one
    // that restarts and `? help` (the long wording pushed help off 60 and 40
    // columns), with a notice waiting too.
    for (const width of [40, 50, 60, 70, 80]) {
      for (const unread of [0, 1, 3]) {
        const footer = frame(runtime, { width, nav: { ...initialNav(), unread } }).at(-1) ?? "";
        expect(footer).toMatch(/✗ .*enter restarts/u);
        expect(footer).toContain("? help");
        expect(footer).not.toContain("retry");
      }
    }
    expect(frame(runtime, { width: 80, nav: { ...initialNav(), unread: 1 } }).at(-1)).toContain("✗ agent stopped · enter restarts it");
    // Where something else has the keys, Enter is not the restart.
    expect(frame(runtime, { width: 100, keys: [KEY.close] }).at(-1)).not.toContain("enter restarts it");
    // Said once when it happens, with the key; an error, so it stays.
    expect(said).toEqual([{ severity: "error", text: AGENT_STOPPED_NOTICE }]);
    expect(AGENT_STOPPED_NOTICE).toContain("the local agent stopped");
    expect(AGENT_STOPPED_NOTICE).toContain("Enter on an empty line");
    bridge.emit("exit", new Error("again"));
    expect(said).toHaveLength(1);
  });

  it("a failed turn with the agent up still offers `enter retry`", async () => {
    const { bridge, runtime } = await started();
    runtime.submit("fails");
    bridge.last().reject(new Error("model failed"));
    await settle();
    expect(frame(runtime, { width: 100 }).at(-1)).toContain(KEY.retryLast);
  });
});

describe("the notice counter names how to read them (rubric-14)", () => {
  it("`/log: 2 notices`, dim, in the footer", async () => {
    const { runtime } = await started();
    let nav = afterKey(withToast(initialNav(), "✗ job j1 failed", T0));
    expect(noticeExceptions(nav, false)).toEqual(["/log: 1 notice"]);
    nav = afterKey(withToast(nav, "fx warning", T0 + 1, "warning"));
    const footer = composeScreen(input(runtime, { width: 100, nav })).footer.at(-1);
    expect(rowText(footer!)).toContain("/log: 2 notices");
    const part = footer?.spans.find((one) => one.text.includes("/log: 2 notices"));
    expect(part?.style).toBe("dim");
  });
});
