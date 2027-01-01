/**
 * UX review 2026-12-30, tui-classic-rubric-07 (decision D4): the demo
 * adapter's sample data is labelled on every screen that shows it.
 *
 * On the base the offline console's status bar read "gw:connected
 * umrs:connected" in green beside a running "● literature: Searching
 * catalog …", the Infrastructure pane listed sample endpoints with no mark,
 * the title was the live title, /health said "GW: connected … Platform
 * check: good", and the reply to "hello offline" quoted the app's own
 * project-context preamble ("I cannot upload or index “[Project context]
 * Active proje…”").
 */
import { afterEach, describe, expect, it } from "bun:test";
import { OfflineDataSource } from "../src/adapters/offline";
import { generateLocalReply } from "../src/lib/chat-reply";
import { setDemoMode } from "../src/lib/console-mode";
import { DEMO_CHIP, DEMO_NOT_CONNECTED, DEMO_SPLASH_LINE, demoHealthLines, demoPaneNote, sampleActivity } from "../src/lib/demo-label";
import { firstSteps, greetingRows } from "../src/lib/first-steps";
import { buildHealthReportLines } from "../src/lib/health-report";
import { splashLines } from "../src/lib/splash";
import { actions, workspace } from "../src/stores";
import { installStabHarness, mountApp, settle } from "./helpers/stab-focus-harness";

installStabHarness();

const WIRE = '[Project context] Active project: p1 ("Demo"). Local project-store files: a.pdf. Answer questions about THIS project.\n\n';

describe("demo adapter: nothing reads as connected", () => {
  it("its connection is 'demo', never 'connected'", async () => {
    const snapshot = await new OfflineDataSource().loadWorkspace();
    expect(Object.values(snapshot.connection)).toEqual(["demo", "demo", "demo"]);
  });

  for (const width of [80, 120, 160]) {
    it(`${width} cols: the status bar says DEMO DATA and not connected`, async () => {
      const setup = await mountApp(width, 40);
      await settle(setup, 300);
      const bar = setup.captureCharFrame().split("\n").filter((line) => line.trim()).at(-1) ?? "";
      setup.renderer.destroy();
      expect(Object.values(workspace.connection)).toEqual(["demo", "demo", "demo"]);
      expect(bar).toContain(DEMO_CHIP);
      expect(bar).toContain(DEMO_NOT_CONNECTED);
      expect(bar).not.toMatch(/:connected|gw:|umrs:| ok\b/);
    });
  }

  it("a demo agent's activity is marked as a sample", () => {
    expect(sampleActivity("● literature: Searching catalog")).toBe("● sample: literature: Searching catalog");
  });

  it("every pane starts with a sample-data row, at every width", async () => {
    const setup = await mountApp(120, 40);
    actions.openPane("infrastructure");
    await settle(setup, 300);
    const frame = setup.captureCharFrame();
    setup.renderer.destroy();
    expect(frame).toContain("Sample data, not your platform.");
    expect(frame.indexOf("Sample data")).toBeLessThan(frame.indexOf("Endpoints"));
    for (const width of [10, 11, 31, 60, 200]) expect(demoPaneNote(width).length).toBeLessThanOrEqual(Math.max(width, 11));
  });

  it("the title names the demo under the tagline; the live title does not", () => {
    expect(splashLines("1.0.0", true)).toContain(DEMO_SPLASH_LINE);
    expect(splashLines("1.0.0")).not.toContain(DEMO_SPLASH_LINE);
  });

  it("/health: not connected, sample endpoints, no platform check", async () => {
    const setup = await mountApp(120, 40);
    await settle(setup, 300);
    const text = (await buildHealthReportLines()).join("\n");
    setup.renderer.destroy();
    expect(text).toContain("Gateway, UMRS, HPC: not connected (sample data)");
    expect(text).toContain("Sample endpoints:");
    expect(text).not.toMatch(/: connected|Platform check|R4_TUI_BACKEND/);
  });
});

describe("demo reply answers what the user typed", () => {
  it("never quotes or matches the project-context preamble", () => {
    const reply = generateLocalReply(`${WIRE}hello offline`, 0);
    expect(reply).not.toContain("[Project context]");
    expect(reply).not.toMatch(/upload|index/);
    expect(reply).toContain("“hello offline”");
    expect(reply).toContain("no model is connected");
  });

  it("a request it cannot do says what did not happen", () => {
    expect(generateLocalReply(`${WIRE}upload my papers`, 0)).toContain("nothing was uploaded and no indexing started");
    expect(generateLocalReply("make a plan", 0)).toContain("no plan was made");
    // "hi" inside another word is not a greeting, "this" is not a file.
    expect(generateLocalReply("what is this thing", 0)).not.toMatch(/uploaded|plan was made/);
  });
});

describe("demo adapter: first steps and next steps that exist there", () => {
  afterEach(() => setDemoMode(false));

  it("the title and the greeting name no command that needs a live backend", () => {
    const text = [...splashLines("1.0.0", true), ...greetingRows(false, true)].join("\n");
    expect(text).not.toMatch(/\/project|\/workflow|\/job/);
    for (const works of ["/endpoints", "/health", "/tour", "/help", "Ctrl+P"]) expect(text).toContain(works);
    expect(firstSteps(false).join("\n")).toContain("/project list");
  });

  it("a console that fell back to the demo is not told to drop --demo", () => {
    for (const reason of ["r4-unavailable", "cli-unavailable"] as const) {
      setDemoMode(true, reason);
      const said = [generateLocalReply("hello", 0), ...demoHealthLines(reason)].join("\n");
      expect(said).not.toContain("--demo");
      expect(said).toContain("The r4 CLI was not found");
      expect(said).toContain("r4 auth login");
    }
  });

  it("a demo the user asked for keeps 'without --demo'", () => {
    setDemoMode(true, "forced");
    expect(generateLocalReply("hello", 0)).toContain("without --demo");
    expect(demoHealthLines("explicit").join("\n")).toContain("without --demo");
  });
});
