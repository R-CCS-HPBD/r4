/**
 * UX review 2026-12-30, tui-classic-rubric-26: the default console honours
 * the accessibility switches it is started with, or says aloud what it
 * does not.
 *
 * On the base R4_TUI_ASCII=1 and R4_TUI_REDUCED_MOTION=1 changed nothing in
 * the classic console (three reads 0.4 s apart: "⠸ thinking…", "⠧
 * thinking…", "⠙ thinking…") and --help said "the classic shell ignores
 * them".
 */
import { afterEach, describe, expect, it } from "bun:test";
import { testRender } from "@opentui/solid";
import { main } from "../src/cli";
import { ASCII_NOTICE, a11yFromEnv, asciiMode, glyph, setConsoleA11y } from "../src/lib/a11y-flags";
import { PhaseGlyph, phaseFrames } from "../src/components/agent-activity";
import { statusIcon } from "../src/themes";
import { thoughtHeader } from "../src/lib/thought-widget";
import { activeTab } from "../src/stores";
import { installStabHarness, mountApp, settle } from "./helpers/stab-focus-harness";

installStabHarness();
afterEach(() => setConsoleA11y({ ascii: false, reducedMotion: false }));

const ASCII_ONLY = /^[\x20-\x7e]*$/;

describe("the switches as read", () => {
  it("the environment turns them on; nothing is on by default", () => {
    expect(a11yFromEnv({})).toEqual({ ascii: false, reducedMotion: false });
    expect(a11yFromEnv({ R4_TUI_ASCII: "1" }).ascii).toBe(true);
    expect(a11yFromEnv({ R4_TUI_REDUCED_MOTION: "yes" }).reducedMotion).toBe(true);
    expect(a11yFromEnv({ R4_TUI_STILL: "1" }).reducedMotion).toBe(true);
  });
});

describe("reduced motion", () => {
  it("the spinner is one static mark", async () => {
    setConsoleA11y({ reducedMotion: true });
    expect(phaseFrames("thinking")).toEqual(["●"]);
    expect(phaseFrames("running")).toEqual(["●"]);
    const setup = await testRender(() => <PhaseGlyph phase="thinking" />, { width: 4, height: 1 });
    await setup.renderOnce();
    const reads: string[] = [];
    for (let i = 0; i < 3; i++) {
      reads.push(setup.captureCharFrame());
      await new Promise((r) => setTimeout(r, 260));
      await setup.renderOnce();
    }
    expect(new Set(reads).size).toBe(1);
    expect(reads[0]).toContain("●");
    setup.renderer.destroy();
  });

  it("without the switch the spinner turns", async () => {
    expect(phaseFrames("thinking").length).toBeGreaterThan(1);
    const setup = await testRender(() => <PhaseGlyph phase="thinking" />, { width: 4, height: 1 });
    await setup.renderOnce();
    const reads = new Set<string>();
    for (let i = 0; i < 3; i++) {
      reads.add(setup.captureCharFrame());
      await new Promise((r) => setTimeout(r, 260));
      await setup.renderOnce();
    }
    expect(reads.size).toBeGreaterThan(1);
    setup.renderer.destroy();
  });
});

describe("ASCII", () => {
  it("spinner, state marks and the thought marker are ASCII", () => {
    setConsoleA11y({ ascii: true });
    expect(asciiMode()).toBe(true);
    expect(glyph("›", ">")).toBe(">");
    for (const phase of ["running", "thinking", "awaiting"] as const) {
      for (const frame of phaseFrames(phase)) expect(frame).toMatch(ASCII_ONLY);
    }
    for (const state of ["ready", "running", "failed", "warning", "queued"]) expect(statusIcon(state)).toMatch(ASCII_ONLY);
    expect(statusIcon("running")).toBe("*");
    expect(statusIcon("failed")).toBe("x");
    expect(thoughtHeader({ text: "a", open: true, elapsedMs: 0 })).not.toContain("⏳");
    setConsoleA11y({ reducedMotion: true });
    expect(phaseFrames("thinking")).toEqual(["*"]);
  });

  it("the marks are what they were without the switch", () => {
    expect(statusIcon("ready")).toBe("✔");
    expect(statusIcon("running")).toBe("◐");
    expect(statusIcon("queued")).toBe("○");
    expect(glyph("›", ">")).toBe("›");
  });

  it("the console draws its prompt and panel bars in ASCII and says what it does not", async () => {
    setConsoleA11y({ ascii: true });
    const setup = await mountApp(100, 30);
    await settle(setup);
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("┃");
    expect(frame).not.toContain("›Message");
    expect(frame).toMatch(/\| >Message R4/);
    const notices = activeTab().chatMessages.map((message) => message.content);
    expect(notices).toContain(ASCII_NOTICE);
    expect(ASCII_NOTICE).toContain("--shell next --ascii");
    expect(ASCII_NOTICE).toMatch(ASCII_ONLY);
    setup.renderer.destroy();
  });
});

describe("--help", () => {
  it("says what the classic shell honours, not that it ignores the switches", async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (text: string) => void lines.push(String(text));
    try {
      await main(["--help"]);
    } finally {
      console.log = log;
    }
    const help = lines.join("\n");
    expect(help).not.toContain("ignores them");
    expect(help).toContain("The classic shell and the switches");
    expect(help).toContain("--shell next --ascii");
    // The paragraph follows the Environment list; it does not split it.
    expect(help.indexOf("R4_TUI_PYTHON=")).toBeGreaterThan(help.indexOf("R4_TUI_MOUSE=off"));
    expect(help.indexOf("The classic shell and the switches")).toBeGreaterThan(help.indexOf("R4_TUI_PYTHON="));
  });
});
