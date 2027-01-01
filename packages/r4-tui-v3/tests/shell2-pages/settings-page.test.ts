/** The Settings page and the project list (task ux-s6a-07, src/shell2/pages/settings-page.ts). */

import { describe, expect, it } from "bun:test";
import {
  UNKNOWN_SETTING,
  gatewayWords,
  modeDetail,
  parseSettings,
  projectItems,
  projectOf,
  settingAction,
  settingsItems,
} from "../../src/shell2/pages/settings-page";
import type { SettingsSnapshot } from "../../src/shell2/pages/types";
import { ACCESSIBILITY_OPTIONS, optionOn } from "../../src/shell2/settings/discovery";
import type { ConsolePrefs } from "../../src/shell2/settings/prefs";


const STATE = {
  session: {
    id: "s1",
    name: "fit",
    model: "glm-5.3",
    profile_default: "kimi-k3",
    interaction_mode: "plan",
    venue: "local",
    web_access: { mode: "allowlist", domains: ["pypi.org", "", 3, "example.org"], chosen_at: "", source: "user" },
    sandbox: { mode: "on", backend: "bwrap", available: true },
  },
  config: { profile: "p", gateway_url: "https://gateway.invalid", project_id: "example", username: "u", credential: "SECRET-TOKEN" },
};

function snap(over: Partial<SettingsSnapshot> = {}): SettingsSnapshot {
  return { model: "", profileDefault: "", mode: "", venue: "", project: "", webAccess: "", sandbox: "", ...over };
}

describe("parseSettings", () => {
  it("reads the session's settings and the project; never the credential", () => {
    const parsed = parseSettings(STATE);
    expect(parsed).toEqual({
      model: "glm-5.3",
      profileDefault: "kimi-k3",
      mode: "plan",
      venue: "local",
      project: "example",
      webAccess: "allowlist (pypi.org, example.org)",
      sandbox: "on (bwrap)",
      trustSource: "",
      writeNeedsPlan: false,
    });
    expect(JSON.stringify(parsed)).not.toContain("SECRET");
  });

  it("web access without domains is the mode; no mode is empty", () => {
    expect(parseSettings({ session: { web_access: { mode: "off", domains: [] } } }).webAccess).toBe("off");
    expect(parseSettings({ session: { web_access: { domains: ["a.org"] } } }).webAccess).toBe("");
  });

  it("the sandbox: off has no backend, unavailable says so", () => {
    expect(parseSettings({ session: { sandbox: { mode: "off", backend: "bwrap", available: true } } }).sandbox).toBe("off");
    expect(parseSettings({ session: { sandbox: { mode: "on", backend: "", available: true } } }).sandbox).toBe("on");
    expect(parseSettings({ session: { sandbox: { mode: "on", backend: "bwrap", available: false } } }).sandbox).toBe("on (unavailable)");
    expect(parseSettings({ session: { sandbox: { available: false } } }).sandbox).toBe("unavailable");
  });

  it("a null model and wrong shapes are empty", () => {
    expect(parseSettings({ session: { ...STATE.session, model: null } }).model).toBe("");
    for (const reply of [undefined, null, "x", [], {}, { session: [], config: "x" }]) expect(parseSettings(reply)).toEqual(snap({ trustSource: "", writeNeedsPlan: false }));
  });
});

/** The console's preferences as the app hands them in (`settings/prefs.ts`). */
const PREFS: ConsolePrefs = { theme: "aurora", bell: true, statusline: "", mouse: false, tasks: "auto", a11y: { plain: false, color: true, ascii: true, reducedMotion: false, mouse: false } };
const FULL = snap({ model: "glm-5.3", mode: "chat", venue: "local", project: "example", webAccess: "off", sandbox: "on (bwrap)" });

describe("settingsItems (2026-12-24, IC-13/14/15/18: a row is its value and its scope; it named a command)", () => {
  it("the session rows: the value as detail, the scope on the right; every row that can act is enterable", () => {
    expect(settingsItems(FULL, true, PREFS).filter((one) => one.group === "session")).toEqual([
      { id: "settings:model", group: "session", title: "Model", detail: "glm-5.3", right: "this session" },
      { id: "settings:mode", group: "session", title: "Mode", detail: "chat", right: "this session" },
      { id: "settings:web", group: "session", title: "Web access", detail: "off", right: "this session" },
      { id: "settings:sandbox", group: "session", title: "Local sandbox", detail: "on (bwrap)", right: "this session" },
      { id: "settings:venue", group: "session", title: "Runs on", detail: "local", right: "set when a session starts" },
      { id: "settings:project", group: "session", title: "Project", detail: "example", right: "this session" },
    ]);
  });

  it("the console rows show the theme, the bell, the status line, the mouse and where Tasks sits", () => {
    expect(settingsItems(FULL, true, PREFS).filter((one) => one.group === "console")).toEqual([
      { id: "settings:console:theme", group: "console", title: "Theme", detail: "aurora", right: "saved" },
      { id: "settings:console:bell", group: "console", title: "Completion bell", detail: "on", right: "this session" },
      { id: "settings:console:rules", group: "console", title: "Rules", detail: "of example", right: "project" },
      { id: "settings:console:statusline", group: "console", title: "Status line", detail: "off", right: "saved" },
      { id: "settings:console:mouse", group: "console", title: "Mouse", detail: "off", right: "this run" },
      { id: "settings:console:tasks", group: "console", title: "Tasks column", detail: "auto · by width (docked from 160 columns)", right: "", enterable: false },
    ]);
    const docked = settingsItems(FULL, true, { ...PREFS, tasks: "docked", statusline: "fx-status --short" });
    expect(docked.find((one) => one.id === "settings:console:tasks")).toMatchObject({ detail: "docked · beside the chat when it fits", right: "at launch" });
    expect(docked.find((one) => one.id === "settings:console:statusline")?.detail).toBe("fx-status --short");
  });

  it("a launch option says whether it is on and its whole invocation, and is not enterable; high contrast applies the theme", () => {
    expect(settingsItems(FULL, true, PREFS).filter((one) => one.group === "accessibility")).toEqual([
      { id: "settings:accessibility:plain", group: "accessibility", title: "Plain", detail: "off · r4 console --plain", right: "", enterable: false },
      { id: "settings:accessibility:no-color", group: "accessibility", title: "No colour", detail: "off · NO_COLOR=1 r4 console --shell next", right: "", enterable: false },
      { id: "settings:accessibility:ascii", group: "accessibility", title: "ASCII glyphs", detail: "on · r4 console --shell next --ascii", right: "", enterable: false },
      { id: "settings:accessibility:reduced-motion", group: "accessibility", title: "Reduced motion", detail: "off · r4 console --shell next --reduced-motion", right: "", enterable: false },
      { id: "settings:accessibility:no-mouse", group: "accessibility", title: "Start without the mouse", detail: "on · r4 console --shell next --no-mouse", right: "", enterable: false },
      { id: "settings:accessibility:high-contrast", group: "accessibility", title: "High contrast", detail: "off · /theme high-contrast", right: "saved" },
    ]);
    const contrast = settingsItems(FULL, true, { ...PREFS, theme: "high-contrast" }).at(-1);
    expect(contrast?.detail).toBe("on · /theme high-contrast");
  });

  it("no row at 80 columns is wider than its page: title, value and scope fit", () => {
    for (const one of settingsItems(FULL, true, PREFS)) expect(`${one.title}  ${one.detail}  ${one.right}`.length).toBeLessThanOrEqual(74);
  });

  it("empty values: auto model (with the profile default), unknown, none", () => {
    expect(settingsItems(snap({ profileDefault: "kimi-k3" })).slice(0, 6).map((one) => one.detail)).toEqual(["auto (kimi-k3)", "unknown", "unknown", "unknown", "unknown", "none"]);
    expect(settingsItems(snap())[0]?.detail).toBe("auto");
  });

  it("the mode row names who trusts autopilot and the write rule (IC-15)", () => {
    expect(modeDetail(snap({ mode: "autopilot", trustSource: "server", writeNeedsPlan: true }))).toBe("autopilot(policy) · writes need a plan");
    expect(modeDetail(snap({ mode: "plan" }))).toBe("plan");
    expect(modeDetail(snap())).toBe("unknown");
  });

  it("without the console's preferences the console rows keep their command and a launch row its invocation", () => {
    const rows = settingsItems(snap(), true);
    expect(rows.filter((one) => one.group === "console").map((one) => [one.title, one.detail])).toEqual([
      ["Theme", "/theme"],
      ["Rules", "/settings rules"],
      ["Status line", "/statusline"],
    ]);
    expect(rows.find((one) => one.id === "settings:accessibility:plain")).toMatchObject({ detail: "r4 console --plain", enterable: false });
    // A host that cannot run a line is offered no console row, and Web access cannot open `/web`.
    expect(settingsItems(snap()).some((one) => one.group === "console")).toBe(false);
    expect(settingsItems(snap()).find((one) => one.id === "settings:web")?.enterable).toBe(false);
  });
});

describe("settingAction", () => {
  it("model, project and venue open a page; mode and sandbox their own page; web its command", () => {
    expect(settingAction("settings:model")).toEqual({ kind: "page", page: "models" });
    expect(settingAction("settings:project")).toEqual({ kind: "page", page: "projects" });
    expect(settingAction("settings:venue")).toEqual({ kind: "page", page: "status" });
    expect(settingAction("settings:mode")).toEqual({ kind: "detail", detail: "mode" });
    expect(settingAction("settings:sandbox")).toEqual({ kind: "detail", detail: "sandbox" });
    expect(settingAction("settings:web")).toEqual({ kind: "command", line: "/web" });
    expect(settingAction("settings:toString")).toEqual({ kind: "toast", text: UNKNOWN_SETTING });
    expect(settingAction("")).toEqual({ kind: "toast", text: UNKNOWN_SETTING });
  });

  it("the console rows: commands, and the two switches", () => {
    expect(settingAction("settings:console:theme")).toEqual({ kind: "command", line: "/theme" });
    expect(settingAction("settings:console:statusline")).toEqual({ kind: "command", line: "/statusline" });
    expect(settingAction("settings:console:rules")).toEqual({ kind: "command", line: "/settings rules" });
    expect(settingAction("settings:console:bell")).toEqual({ kind: "toggle", what: "bell" });
    expect(settingAction("settings:console:mouse")).toEqual({ kind: "toggle", what: "mouse" });
    expect(settingAction("settings:accessibility:high-contrast")).toEqual({ kind: "command", line: "/theme high-contrast" });
  });

  it("every enterable row has an action that is not the unknown toast (no dead Enter)", () => {
    for (const one of settingsItems(FULL, true, PREFS).filter((row) => row.enterable !== false)) expect(settingAction(one.id)).not.toEqual({ kind: "toast", text: UNKNOWN_SETTING });
  });
});

describe("the accessibility options (settings/discovery.ts, IC-18)", () => {
  it("ASCII and the mouse are listed; an inverted setting is on when the setting is false", () => {
    expect(ACCESSIBILITY_OPTIONS.map((one) => one.id)).toEqual(["plain", "no-color", "ascii", "reduced-motion", "no-mouse", "high-contrast"]);
    const byId = (id: string) => ACCESSIBILITY_OPTIONS.find((one) => one.id === id)!;
    expect(optionOn(byId("no-mouse"), PREFS.a11y)).toBe(true);
    expect(optionOn(byId("no-color"), PREFS.a11y)).toBe(false);
    expect(optionOn(byId("ascii"), PREFS.a11y)).toBe(true);
    expect(optionOn(byId("high-contrast"), PREFS.a11y)).toBeUndefined();
  });
});

describe("projectItems", () => {
  it("one row per project in order; current and active are done; each names its gateway and offers its verbs (IC-28)", () => {
    const reply = {
      projects: [
        { project_id: "example", name: "Example video", active: false, gateway_url: "https://fx-gateway.invalid/v1?token=SECRET", model: "glm-5.3" },
        { project_id: "mouse", name: null, active: true, gateway_url: null, model: null },
        { project_id: "spring", name: "", active: false },
        { project_id: "", name: "no id" },
        { project_id: "mouse", name: "dup" },
        "x",
      ],
      current: "example",
    };
    const verbs = ["status", "register", "delete"];
    expect(projectItems(reply)).toEqual([
      { id: "projects:example", group: "projects", title: "Example video", state: "done", detail: "example · glm-5.3 · on fx-gateway.invalid", right: "current", actions: verbs },
      { id: "projects:mouse", group: "projects", title: "mouse", state: "done", detail: "", right: "", actions: verbs },
      { id: "projects:spring", group: "projects", title: "spring", state: "waiting", detail: "", right: "", actions: verbs },
    ]);
    expect(JSON.stringify(projectItems(reply))).not.toContain("SECRET");
  });

  it("a gateway is named by its host alone: no path, no query, no user part", () => {
    expect(gatewayWords("https://user:pw@fx-gateway.invalid:8443/v1?key=K")).toBe("on fx-gateway.invalid:8443");
    expect(gatewayWords("fx-gateway.invalid")).toBe("");
    expect(gatewayWords("")).toBe("");
  });

  it("wrong shapes", () => {
    for (const reply of [undefined, null, {}, { projects: "x" }, []]) expect(projectItems(reply)).toEqual([]);
  });
});

describe("projectOf", () => {
  it("the id of a projects: row", () => {
    expect(projectOf("projects:example")).toBe("example");
    expect(projectOf("projects:")).toBeNull();
    expect(projectOf("settings:project")).toBeNull();
  });
});
