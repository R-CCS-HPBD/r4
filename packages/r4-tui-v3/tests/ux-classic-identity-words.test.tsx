/**
 * UX review 2026-12-30, tui-classic-persona-12, -rubric-15, -rubric-14
 * (decisions D4, D9): who is signed in, and what to type first.
 *
 * On the base the status bar read "? · key-only(fixture)" / "? · signed-out"
 * beside "web:? srch:? gw:connected", /connect was titled "connect —
 * probe-user" with Login and Log out offered together and a refresh row
 * that changed nothing, /health named no account, a signed-out console's
 * transcript said nothing about signing in, and the live first screen named
 * no first task (the greeting showed only on the demo start).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { GreetingPanel } from "../src/components/greeting";
import { authSentence, authViewOf, connectRows, connectTitle, refreshNotice } from "../src/lib/connect-menu";
import { welcomeChatContent } from "../src/lib/chat-welcome";
import { FIRST_STEPS, SIGNED_OUT_LINE, SIGNED_OUT_STEP, TITLE_HINT, firstSteps, titleHint } from "../src/lib/first-steps";
import { splashLines } from "../src/lib/splash";
import { withEventTarget } from "../src/tabs/registry";
import { accountSentence, connectionLabels, identityLabel } from "../src/lib/identity-words";
import { SIGNED_IN_LINE, SIGNIN_NOTICE_KEY, noteSignInState } from "../src/lib/signin-notice";
import { setDemoMode } from "../src/lib/console-mode";
import { actions, resetWorkspace, workspace } from "../src/stores";

beforeEach(() => {
  setDemoMode(false);
  resetWorkspace();
});

const facts = (over: Partial<Parameters<typeof identityLabel>[0]> = {}) => ({
  username: "",
  project: "",
  credential: "",
  profile: "default",
  ...over,
});

describe("identity in words", () => {
  it("status bar label: no '?', no 'key-only', no 'signed-out'", () => {
    expect(identityLabel(facts({ username: "alice", project: "seismo" }))).toBe("alice@seismo");
    expect(identityLabel(facts({ username: "alice", project: "?" }))).toBe("alice");
    expect(identityLabel(facts({ credential: "api-key", profile: "fixture", project: "?" }))).toBe("API key only (fixture)");
    expect(identityLabel(facts({ credential: "api-key", project: "r4-dev" }))).toBe("API key only (default) · r4-dev");
    expect(identityLabel(facts({ credential: "none", project: "?" }))).toBe("not signed in");
    expect(identityLabel(facts({ credential: "none", project: "r4-dev" }))).toBe("not signed in · r4-dev");
    expect(identityLabel(facts({ credential: "token", project: "lab" }))).toBe("default/lab");
    // A cut bar loses the project's end, never the sign-in state.
    expect(identityLabel(facts({ credential: "none", project: "seismo-long-project" })).slice(0, 13)).toBe("not signed in");
  });

  it("/health account sentence", () => {
    expect(accountSentence(facts({ username: "alice", project: "seismo" }))).toBe("signed in as alice (project seismo)");
    expect(accountSentence(facts({ credential: "none" }))).toContain("not signed in (type /connect");
    expect(accountSentence(facts({ credential: "api-key", profile: "fixture" }))).toBe(
      "an API key of profile fixture is in use, no user name (no project chosen)",
    );
  });

  it("connection chips: services by name, a problem before the ok chip", () => {
    expect(connectionLabels({ gateway: "connected", umrs: "connected", hpc: "connected" })).toEqual([
      { label: "gateway UMRS HPC ok", ok: true },
    ]);
    expect(connectionLabels({ gateway: "connected", umrs: "degraded", hpc: "disconnected" })).toEqual([
      { label: "UMRS:degraded", ok: false },
      { label: "HPC:disconnected", ok: false },
      { label: "gateway ok", ok: true },
    ]);
  });
});

describe("/connect menu states who is signed in", () => {
  const signedIn = authViewOf({ ok: true, identity: "probe-user", raw: "" });
  const signedOut = authViewOf({ ok: false, raw: "No credentials" });

  it("title", () => {
    expect(connectTitle(signedIn)).toBe("Sign-in: signed in as probe-user");
    expect(connectTitle(signedOut)).toBe("Sign-in: not signed in");
    expect(connectTitle({ state: "checking" })).toBe("Sign-in: checking…");
  });

  it("rows follow the state: no Sign out when signed out", () => {
    const keys = (rows: ReturnType<typeof connectRows>) => rows.map((row) => row.key);
    expect(keys(connectRows(signedOut))).toEqual(["connect:login", "connect:ollama", "connect:custom", "connect:refresh"]);
    expect(connectRows(signedOut)[0]!.label).toContain("Sign in with a token");
    expect(keys(connectRows(signedIn))).toContain("connect:logout");
    expect(connectRows(signedIn)[0]!.label).toContain("different token");
  });

  it("the token row's detail fits the menu at 80 columns", () => {
    for (const view of [signedIn, signedOut]) {
      const login = connectRows(view).find((r) => r.key === "connect:login")!;
      expect(login.detail).toContain("token once (masked)");
      expect(login.detail.length).toBeLessThanOrEqual(53);
    }
  });

  it("the check row says what it found", () => {
    const row = (rows: ReturnType<typeof connectRows>) => rows.find((r) => r.key === "connect:refresh")!;
    expect(row(connectRows(signedIn)).label).toContain("Check again who is signed in");
    expect(row(connectRows(signedIn, true)).detail).toBe("Checked just now: signed in as probe-user");
    expect(refreshNotice(signedOut)).toBe("sign-in checked: not signed in");
    expect(authSentence({ state: "unknown" })).toContain("could not be checked");
  });
});

describe("a signed-out console says so in the transcript", () => {
  const notice = () => workspace.chatMessages.find((m) => m.noticeKey === SIGNIN_NOTICE_KEY)?.content;

  it("credential none: one row with /connect; signing in rewrites it", () => {
    noteSignInState("none");
    noteSignInState("none");
    expect(workspace.chatMessages.filter((m) => m.noticeKey === SIGNIN_NOTICE_KEY)).toHaveLength(1);
    expect(notice()).toBe(SIGNED_OUT_LINE);
    expect(notice()).toContain("/connect");
    noteSignInState("token");
    expect(notice()).toBe(SIGNED_IN_LINE);
  });

  it("a background tab's state is compared with that tab's own row", () => {
    const first = workspace.activeChatTabId;
    noteSignInState("none");
    const second = actions.tabCreate()!;
    actions.tabActivate(first);
    // The second tab has no row: a credential there is no news.
    withEventTarget(second, () => noteSignInState("token"));
    // Signed out in the background, while the tab on screen shows the row.
    withEventTarget(second, () => noteSignInState("none"));
    noteSignInState("token");
    expect(notice()).toBe(SIGNED_IN_LINE);
    actions.tabActivate(second);
    expect(workspace.chatMessages.filter((m) => m.noticeKey === SIGNIN_NOTICE_KEY)).toHaveLength(1);
    expect(notice()).toBe(SIGNED_OUT_LINE);
    actions.tabActivate(first);
    // Its sign-in rewrites its own row though the active tab's is rewritten already.
    withEventTarget(second, () => noteSignInState("token"));
    actions.tabActivate(second);
    expect(notice()).toBe(SIGNED_IN_LINE);
  });

  it("signed in from the start, or not reported: no row", () => {
    noteSignInState("token");
    noteSignInState(undefined);
    noteSignInState("");
    expect(notice()).toBeUndefined();
  });
});

describe("first steps in plain words", () => {
  it("title hints and footer: no jargon, the guided tour, what Esc skips", () => {
    const text = [...FIRST_STEPS, TITLE_HINT].join("\n");
    expect(text).toContain("/tour");
    expect(text).toContain("/project list");
    expect(text).toContain("/job list");
    expect(text).toContain("esc to skip this title screen");
    expect(text).not.toMatch(/verbs|overlays|IS the help|primary surface/);
    for (const line of FIRST_STEPS) expect(line.length + 2).toBeLessThanOrEqual(78);
  });

  it("a narrow title uses fewer words, never a cut command or key", () => {
    for (const demo of [false, true]) {
      // 60 columns: the title column is 58 cells, the hints are indented by 2.
      const rows = splashLines("1.0.0", demo, 58).filter((line) => line.startsWith("  "));
      expect(rows).toHaveLength(3);
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(58);
      const full = firstSteps(demo).join(" ");
      const named = full.match(/\/[a-z]+( list)?|Ctrl\+P|Enter/g) ?? [];
      expect(named.length).toBeGreaterThanOrEqual(5);
      for (const name of named) expect(rows.join(" ")).toContain(name);
    }
    expect(titleHint(58).length).toBeLessThanOrEqual(58);
    expect(titleHint(40).length).toBeLessThanOrEqual(40);
    for (const width of [40, 58, 200]) expect(titleHint(width)).toMatch(/enter.*esc.*\/help/);
    expect(titleHint(200)).toBe(TITLE_HINT);
  });

  it("live welcome: the tour, and Ctrl+P is not 'keyboard shortcuts'", () => {
    const text = welcomeChatContent({ demoMode: false });
    expect(text).toContain("/tour");
    expect(text).not.toContain("keyboard shortcuts");
  });

  it("the greeting stays until the first message, system rows or not", async () => {
    actions.upsertSystemNotice("workspace", "⌂ workspace ready: /tmp/x");
    const setup = await testRender(() => <GreetingPanel />, { width: 100, height: 8 });
    await setup.renderOnce();
    const before = setup.captureCharFrame();
    expect(before).toContain("First steps: Type a question");
    expect(before).toContain("/workflow  workflows");
    expect(before).not.toContain("Not signed in");
    actions.setChatBackend(null as never);
    actions.sendChatMessage("hello");
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const after = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(after).not.toContain("First steps");
  });

  it("demo greeting: steps that work on sample data, the head whole at 60 columns", async () => {
    setDemoMode(true, "forced");
    const setup = await testRender(() => <GreetingPanel />, { width: 60, height: 10 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(frame).toContain("First steps: Type a question, press Enter (demo)");
    expect(frame).toContain("/endpoints");
    expect(frame).not.toMatch(/\/project|\/workflow|\/job/);
  });

  it("signed out: the greeting leads with the sign-in step (80x24 scrolls the notice off)", async () => {
    actions.setIdentityState({ credential: "none" });
    const setup = await testRender(() => <GreetingPanel />, { width: 76, height: 8 });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(frame).toContain(SIGNED_OUT_STEP);
    expect(frame.indexOf(SIGNED_OUT_STEP)).toBeLessThan(frame.indexOf("/project list"));
    expect(SIGNED_OUT_LINE.length).toBeLessThanOrEqual(72);
  });
});
