/**
 * Plain mode keeps the status the footer carries and has a help of its own
 * (UX review 2026-12-30, finding tui-next rubric-18; decisions D4, D8).
 * Each case fails on the code before the fix: the mode started with the
 * brand line alone, refused `/help`, printed a typed line and an approval's
 * title twice, and after the agent stopped named a key and a command it
 * does not have (and then printed nothing of the next turn).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { askLines } from "../../src/shell2/plain/ask";
import { NOT_IN_PLAIN } from "../../src/shell2/plain/input";
import { PLAIN_HELP, PLAIN_HELP_OFFLINE, forgetGone, initialPrinter, plainStatusLine, printStep, withoutUserLines } from "../../src/shell2/plain/printer";
import { OFFLINE_UNSENT, OUTCOME_NOTES, PLAIN_SIGNED_OUT, PlainSession, QUEUED_FOR_AGENT, plainSignIn, runPlain, unsentNote } from "../../src/shell2/plain/run";
import { DEFAULT_A11Y } from "../../src/shell2/settings/types";
import { setActiveAccount } from "../../src/shell2/state/account";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { FakeBridge, clock, initResult, settle } from "../shell2/helpers";

afterEach(() => setActiveAccount());

function harness(bridge: FakeBridge | null, echoed = false) {
  const out: string[] = [];
  const time = clock();
  let session: PlainSession | undefined;
  const runtime = new SessionRuntime({ bridge, now: time.now, onChange: () => session?.flush() });
  session = new PlainSession({ runtime, write: (text) => out.push(text), width: () => 80, now: time.now, echoed: () => echoed });
  return { runtime, session, text: () => out.join(""), lines: () => out.join("").split("\n") };
}

function ready(config: Record<string, unknown> = {}): FakeBridge {
  const bridge = new FakeBridge();
  bridge.initResult = initResult({}, config);
  return bridge;
}

/** One finished turn of the fake bridge: the user's message and a reply. */
async function turn(bridge: FakeBridge, id: string, reply: string): Promise<void> {
  bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: id } } });
  bridge.last().resolve({ response: reply });
  await settle();
  await settle();
}

describe("the start says where the console stands and how plain mode is used", () => {
  test("model, mode and who is signed in; then the help lines", async () => {
    const h = harness(ready({ credential: "jwt", username: "fx-user" }));
    await h.runtime.start();
    h.session.start();
    const lines = h.lines();
    expect(lines[0]).toBe("fixture-model · chat · signed in as fx-user");
    expect(lines.slice(1, 1 + PLAIN_HELP.length)).toEqual(PLAIN_HELP.map((line) => `  ${line}`));
    expect(h.text()).toContain("/help");
    expect(h.text()).toContain("/quit");
  });

  test("signed out, an API key, offline: each has its own words; parts not known are left out", () => {
    expect(plainSignIn("up", "none", "")).toBe(PLAIN_SIGNED_OUT);
    // Signed out names the next step, one that exists outside this mode.
    expect(PLAIN_SIGNED_OUT).toContain("r4 auth login");
    expect(plainSignIn("up", "api-key", "")).toBe("signed in with an API key");
    expect(plainSignIn("up", "jwt", "fx-user")).toBe("signed in as fx-user");
    expect(plainSignIn("up", "", "")).toBe("");
    expect(plainSignIn("offline", "", "")).toBe("offline: no backend, nothing can be sent");
    expect(plainStatusLine({ model: "", mode: "chat", signIn: "" })).toBe("chat");
  });

  test("runPlain prints the brand, the status and the help before the first turn", async () => {
    const out: string[] = [];
    const input = new PassThrough();
    const done = runPlain({ forceOffline: true, a11y: DEFAULT_A11Y, bridge: null, input, write: (text) => out.push(text) });
    await settle();
    input.end("/quit\n");
    expect(await done).toBe(0);
    const lines = out.join("").split("\n");
    expect(lines[0]).toMatch(/^R4 · Research Companion Console v/u);
    expect(lines[1]).toContain("offline: no backend, nothing can be sent");
    // Offline nothing can be sent: the help names only what still works.
    expect(lines.slice(2, 2 + PLAIN_HELP_OFFLINE.length)).toEqual(PLAIN_HELP_OFFLINE.map((line) => `  ${line}`));
    expect(out.join("")).not.toContain("press Enter to send it");
    expect(PLAIN_HELP_OFFLINE.join(" ")).toContain("quit and start r4 again with a backend");
  });

  test("offline, /help prints the offline lines too", async () => {
    const h = harness(null);
    await h.runtime.start();
    h.session.line("/help");
    expect(h.lines().slice(0, PLAIN_HELP_OFFLINE.length)).toEqual(PLAIN_HELP_OFFLINE.map((line) => `  ${line}`));
    expect(h.text()).not.toContain(PLAIN_HELP[0]);
  });

  test("the help gives no numbered example: on an approval 2 is the standing grant, which takes no note", () => {
    const text = PLAIN_HELP.join("\n");
    expect(text).not.toMatch(/\b2 with a note\b/u);
    expect(text).toContain("words typed after the number go with that answer as a note");
    // With its indent a line fits 80 columns: at 100 one wrapped in the middle of a word.
    for (const line of [...PLAIN_HELP, ...PLAIN_HELP_OFFLINE]) expect(line.length).toBeLessThanOrEqual(76);
  });
});

describe("/help is answered; a refusal names only what plain mode has", () => {
  test("/help prints the help lines and sends nothing", async () => {
    const bridge = ready();
    const h = harness(bridge);
    await h.runtime.start();
    expect(h.session.line("/help")).toBe(false);
    expect(h.lines().slice(0, PLAIN_HELP.length)).toEqual(PLAIN_HELP.map((line) => `  ${line}`));
    expect(h.text()).not.toContain("not in plain mode");
    expect(bridge.requests.some((made) => made.method === "send_message")).toBe(false);
  });

  test("another command: refused, and every command the refusal names works", async () => {
    const h = harness(ready());
    await h.runtime.start();
    h.session.line("/status");
    expect(h.text()).toContain(NOT_IN_PLAIN);
    expect(NOT_IN_PLAIN).not.toContain("/log");
    for (const line of PLAIN_HELP) expect(line).not.toMatch(/\/log\b|\/status\b|\bf1\b/u);
  });
});

describe("a typed line is on screen once", () => {
  test("on a terminal the turn's user row is not printed again; the reply follows the echo", async () => {
    const bridge = ready();
    const h = harness(bridge, true);
    await h.runtime.start();
    h.session.line("hello");
    await turn(bridge, "t1", "FX-REPLY");
    expect(h.text()).toContain("FX-REPLY");
    expect(h.text()).not.toContain("› hello");
  });

  test("piped input keeps the row: nothing else shows what was sent", async () => {
    const bridge = ready();
    const h = harness(bridge, false);
    await h.runtime.start();
    h.session.line("hello");
    await turn(bridge, "t1", "FX-REPLY");
    expect(h.text()).toContain("› hello");
  });

  test("a line queued behind a running turn is printed when its turn starts, also on a terminal", async () => {
    const bridge = ready();
    const h = harness(bridge, true);
    await h.runtime.start();
    h.session.line("first");
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    const first = bridge.last();
    h.session.line("second");
    expect(h.text()).toContain(OUTCOME_NOTES.queued);
    first.resolve({ response: "FX-ONE" });
    await settle();
    await settle();
    await turn(bridge, "t2", "FX-TWO");
    expect(h.text()).not.toContain("› first");
    expect(h.text()).toContain("› second");
  });

  test("a line typed after the agent stopped is not printed again under its own echo", async () => {
    const bridge = ready();
    const h = harness(bridge, true);
    await h.runtime.start();
    bridge.emit("exit", new Error("bridge exited"));
    await settle();
    // No turn ran, so no error row says it: the console does, once.
    expect(h.text()).toContain("· the local agent stopped. The next message you send starts it again");
    h.session.flush();
    expect(h.text().split("the local agent stopped")).toHaveLength(2);
    h.session.line("again");
    expect(h.text()).toContain(QUEUED_FOR_AGENT);
    await settle();
    await settle();
    await turn(bridge, "t1", "FX-AGAIN");
    expect(h.text()).toContain("FX-AGAIN");
    expect(h.text()).not.toContain("› again");
  });

  test("withoutUserLines drops exactly the user rows", () => {
    const whole = { id: "t1", status: "done" as const, lines: [" › hello", "   reply", "   └ ✓ 1s"], userCount: 1 };
    expect(withoutUserLines(whole)).toEqual({ ...whole, lines: ["   reply", "   └ ✓ 1s"], userCount: 0 });
  });
});

describe("an approval's title is printed once", () => {
  const options = [{ id: "once", label: "Yes, once" }, { id: "reject", label: "No" }];

  test("a preview that only repeats the prompt is left out", () => {
    const lines = askLines({ prompt: "Run shell command: echo fx", preview: "Run shell command: echo fx", options });
    expect(lines).toEqual(["? Run shell command: echo fx", "  1 Yes, once", "  2 No", "  type 1-2 and enter, or /reject"]);
  });

  test("a preview that says more is kept", () => {
    const lines = askLines({ prompt: "Run this command?", preview: "$ echo fx", options });
    expect(lines.slice(0, 2)).toEqual(["? Run this command?", "  $ echo fx"]);
  });
});

describe("after the agent stopped", () => {
  test("a message that waits for the restart says so; offline says what to do", () => {
    expect(unsentNote("queued", "down")).toBe(QUEUED_FOR_AGENT);
    expect(unsentNote("queued", "up")).toBe(OUTCOME_NOTES.queued);
    expect(unsentNote("refused", "offline")).toBe(OFFLINE_UNSENT);
    expect(unsentNote("refused", "up")).toBe(OUTCOME_NOTES.refused);
    expect(unsentNote("sent", "up")).toBe("");
    expect(QUEUED_FOR_AGENT).not.toContain("bridge");
  });

  test("the next message's turn is printed though the new session reuses a turn id", async () => {
    const bridge = ready();
    const h = harness(bridge);
    await h.runtime.start();
    h.session.line("before");
    await turn(bridge, "t1", "FX-BEFORE");
    expect(h.text()).toContain("FX-BEFORE");
    bridge.emit("exit", new Error("bridge exited"));
    await settle();
    h.session.line("after");
    expect(h.text()).toContain(QUEUED_FOR_AGENT);
    await settle();
    await settle();
    // The agent started again into a new session: its first turn is `t1` again.
    await turn(bridge, "t1", "FX-AFTER");
    expect(h.runtime.status).toBe("up");
    expect(h.text()).toContain("FX-AFTER");
  });

  test("forgetGone forgets only turns that left the session", () => {
    const printed = printStep(initialPrinter(), {
      turns: [
        { id: "t1", status: "done", lines: [" › a", "   one"], userCount: 1 },
        { id: "t2", status: "done", lines: [" › b", "   two"], userCount: 1 },
      ],
      asks: [],
    }).state;
    const kept = forgetGone(printed, ["t2"]);
    expect(kept.users).toEqual(["t2"]);
    expect(kept.turns).toEqual(["t2"]);
    expect(kept.started).toBe(true);
    expect(forgetGone(printed, ["t1", "t2"])).toEqual(printed);
  });
});
