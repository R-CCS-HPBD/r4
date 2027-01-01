/**
 * The Thread keeps what happened, mounted (UX review 2026-12-30, findings
 * tui-next persona-06, rubric-15, rubric-21): the answer to an approval is
 * a row, a `!command`'s result is a shell result and not the user's words,
 * and under a card the live line names the key that still stops the turn.
 * `Shell2App` headless on a fake bridge.
 */

import { describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { SHELL_GOES_TO_AGENT, Shell2App, type Shell2Props } from "../../src/shell2/app";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

type Setup = Awaited<ReturnType<typeof testRender>>;

interface Mounted {
  setup: Setup;
  bridge: FakeBridge;
  frame: () => Promise<string[]>;
  done: () => void;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(props: Partial<Shell2Props> = {}): Promise<Mounted> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const setup = await testRender(() => <Shell2App bridge={bridge} onQuit={() => undefined} cardGuardMs={0} {...props} />, { width: 80, height: 24, exitOnCtrlC: false });
  const frame = async (): Promise<string[]> => {
    await pause(60);
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").map((row) => row.trimEnd());
  };
  await frame();
  return { setup, bridge, frame, done: () => setup.renderer.destroy() };
}

/** A turn that runs, then a shell command that asks first (no tool row,
 * as the fixture's `fx approve`). */
async function askApproval(app: Mounted): Promise<string[]> {
  await app.setup.mockInput.typeText("fx approve");
  app.setup.mockInput.pressEnter();
  await app.frame();
  app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
  app.bridge.deliver({ approval_request: { id: 7, tool: "shell_exec", description: "Run shell command: echo fixture-approval-probe", options: ["once", "always", "reject"] } });
  await settle();
  return app.frame();
}

const answers = (bridge: FakeBridge) => bridge.sent.filter((line) => "approval_response" in line);
const cancels = (bridge: FakeBridge) => bridge.sent.filter((line) => "cancel_turn" in line);
const messages = (bridge: FakeBridge) => bridge.requests.filter((made) => made.method === "send_message").map((made) => String(made.params.text ?? ""));

describe("the Thread keeps the answer to an approval (persona-06)", () => {
  it("No: the Thread says what was refused", async () => {
    const app = await mount();
    const card = await askApproval(app);
    expect(card.join("\n")).not.toContain("you refused");
    await app.setup.mockInput.typeText("3");
    const after = (await app.frame()).join("\n");
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "reject" } }]);
    expect(after).toContain("you refused: Run shell command: echo fixture-approval-probe");
    expect(after).not.toContain("you approved");
    app.done();
  });

  it("Yes, once: the Thread says what was approved", async () => {
    const app = await mount();
    await askApproval(app);
    await app.setup.mockInput.typeText("1");
    const after = (await app.frame()).join("\n");
    expect(answers(app.bridge)).toEqual([{ approval_response: { id: "7", decision: "once" } }]);
    expect(after).toContain("you approved once: Run shell command: echo fixture-approval-probe");
    expect(after).not.toContain("you refused");
    app.done();
  });
});

describe("Esc under a card (rubric-21)", () => {
  it("the live line names Ctrl+C, and Ctrl+C stops the turn from under the card", async () => {
    const app = await mount();
    const card = (await askApproval(app)).join("\n");
    expect(card).not.toContain("esc esc");
    expect(card).toContain("esc reject");
    // Esc Esc is the card's: it asks `reject?` and goes back; nothing stops.
    app.setup.mockInput.pressEscape();
    await app.frame();
    app.setup.mockInput.pressEscape();
    const back = (await app.frame()).join("\n");
    expect(back).toContain("▸ 1 Yes, once");
    expect(cancels(app.bridge)).toEqual([]);
    expect(answers(app.bridge)).toEqual([]);
    app.setup.mockInput.pressKey("c", { ctrl: true });
    await app.frame();
    expect(cancels(app.bridge)).toHaveLength(1);
    expect(answers(app.bridge)).toEqual([]);
    app.done();
  });
});

describe("Ctrl+C under a card with a draft (review of rubric-21)", () => {
  it("one press stops the turn, as the live line says, and the draft is kept", async () => {
    const app = await mount();
    await askApproval(app);
    // Keys typed as the card came up are the composer's: a draft under a card.
    app.setup.mockInput.pressKey("g", { ctrl: true });
    await app.frame();
    await app.setup.mockInput.typeText("keep this draft");
    await app.frame();
    app.setup.mockInput.pressKey("g", { ctrl: true });
    const card = (await app.frame()).join("\n");
    expect(card).toContain("keep this draft");
    expect(card).toContain("^C stop");
    app.setup.mockInput.pressKey("c", { ctrl: true });
    const after = (await app.frame()).join("\n");
    expect(cancels(app.bridge)).toHaveLength(1);
    expect(answers(app.bridge)).toEqual([]);
    expect(after).toContain("keep this draft");
    app.done();
  });
});

describe("a `!command` is a shell result, not the user's words (rubric-15)", () => {
  const runShell = async (command: string) => ({ command, exitCode: 1, stdout: "", stderr: "ls: /nonexistent: No such file or directory\n", durationMs: 70 });

  it("the Thread shows the command and its output; the agent still gets the result", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const app = await mount({ runShell: async (command) => (await held, runShell(command)) });
    await app.setup.mockInput.typeText("!ls /nonexistent");
    app.setup.mockInput.pressEnter();
    const running = (await app.frame()).join("\n");
    // Said before it happens: the output is sent to the agent.
    expect(running).toContain(`running $ ls /nonexistent${SHELL_GOES_TO_AGENT}`);
    release();
    await settle();
    await app.frame();
    app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    await settle();
    const rows = await app.frame();
    const all = rows.join("\n");
    expect(messages(app.bridge)[0]).toContain("I ran `!ls /nonexistent`");
    const user = rows.findIndex((row) => row.startsWith(" › !ls /nonexistent"));
    expect(user).toBeGreaterThan(0);
    expect(rows[user + 1]).toContain("shell result · exit 1 · 70ms · sent to R4");
    expect(rows[user + 2]).toContain("│ ls: /nonexistent: No such file or directory");
    expect(all).not.toContain("I ran");
    expect(all).not.toContain("tool history");
    expect(all).not.toContain("--- stdout ---");
    app.done();
  });

  it("a command that ends while a turn runs waits as the command, and Up brings the command back", async () => {
    const app = await mount({ runShell });
    await app.setup.mockInput.typeText("fx slow");
    app.setup.mockInput.pressEnter();
    await app.frame();
    app.bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    await settle();
    await app.setup.mockInput.typeText("!ls /nonexistent");
    app.setup.mockInput.pressEnter();
    await settle();
    const queued = (await app.frame()).join("\n");
    expect(queued).toContain("› !ls /nonexistent · shell result, exit 1");
    expect(queued).toContain("(queued · ↑ to edit)");
    expect(queued).not.toContain("I ran");
    expect(queued).not.toContain("tool history");
    // Up on the empty composer: the command, not the message for the model.
    app.setup.mockInput.pressArrow("up");
    const taken = (await app.frame()).join("\n");
    expect(taken).not.toContain("I ran");
    expect(taken).not.toContain("tool history");
    expect(taken).not.toContain("Exit code");
    expect(taken).not.toContain("(queued");
    expect(taken).toContain("!ls /nonexistent");
    expect(taken).toContain("its result is not sent to R4");
    // Nothing of it was sent.
    expect(messages(app.bridge)).toEqual(["fx slow"]);
    app.done();
  });
});
