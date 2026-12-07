/** The Settings page and the project list (task ux-s6a-07, src/shell2/pages/settings-page.ts). */

import { describe, expect, it } from "bun:test";
import {
  MODE_HINT,
  SANDBOX_HINT,
  UNKNOWN_SETTING,
  VENUE_HINT,
  WEB_HINT,
  parseSettings,
  projectItems,
  projectOf,
  settingAction,
  settingsItems,
} from "../../src/shell2/pages/settings-page";
import type { SettingsSnapshot } from "../../src/shell2/pages/types";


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
    for (const reply of [undefined, null, "x", [], {}, { session: [], config: "x" }]) expect(parseSettings(reply)).toEqual(snap());
  });
});

describe("settingsItems", () => {
  it("six session rows and four read-only accessibility options, in order", () => {
    const items = settingsItems(snap({ model: "glm-5.3", mode: "chat", venue: "local", project: "example", webAccess: "off", sandbox: "on (bwrap)" }));
    expect(items).toEqual([
      { id: "settings:model", group: "session", title: "Model", detail: "glm-5.3", right: "enter picks" },
      { id: "settings:mode", group: "session", title: "Mode", detail: "chat", right: "shift+tab cycles", enterable: false },
      { id: "settings:web", group: "session", title: "Web access", detail: "off", right: "/web changes", enterable: false },
      { id: "settings:sandbox", group: "session", title: "Local sandbox", detail: "on (bwrap)", right: "/sandbox changes", enterable: false },
      { id: "settings:venue", group: "session", title: "Venue", detail: "local", right: "", enterable: false },
      { id: "settings:project", group: "session", title: "Project", detail: "example", right: "enter picks" },
      { id: "settings:accessibility:plain", group: "accessibility", title: "Plain", detail: "r4 console --plain", right: "enter shows" },
      { id: "settings:accessibility:no-color", group: "accessibility", title: "No colour", detail: "NO_COLOR=1 r4 console --shell next", right: "enter shows" },
      {
        id: "settings:accessibility:reduced-motion",
        group: "accessibility",
        title: "Reduced motion",
        detail: "r4 console --shell next --reduced-motion",
        right: "enter shows",
      },
      { id: "settings:accessibility:high-contrast", group: "accessibility", title: "High contrast", detail: "/theme high-contrast", right: "enter shows" },
    ]);
  });

  it("empty values: auto model (with the profile default), unknown, none, then the four invocations", () => {
    expect(settingsItems(snap({ profileDefault: "kimi-k3" })).map((one) => one.detail)).toEqual([
      "auto (kimi-k3)",
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "none",
      "r4 console --plain",
      "NO_COLOR=1 r4 console --shell next",
      "r4 console --shell next --reduced-motion",
      "/theme high-contrast",
    ]);
    expect(settingsItems(snap())[0]?.detail).toBe("auto");
  });
});

describe("the console rows (shell2 parity O5, 2026-12-04)", () => {
  it("theme, rules and the status line run their command when the host can run a line", () => {
    const rows = settingsItems(snap(), true).filter((one) => one.group === "console");
    expect(rows.map((one) => [one.title, one.right, one.enterable])).toEqual([
      ["Theme", "enter opens", undefined],
      ["Rules", "enter opens", undefined],
      ["Status line", "enter opens", undefined],
    ]);
    // A host that cannot run a line is offered no such row.
    expect(settingsItems(snap()).some((one) => one.group === "console")).toBe(false);
    expect(settingAction("settings:console:theme")).toEqual({ kind: "command", line: "/theme" });
    expect(settingAction("settings:console:statusline")).toEqual({ kind: "command", line: "/statusline" });
  });
});

describe("settingAction", () => {
  it("model and project open their pickers; security settings name their command", () => {
    expect(settingAction("settings:model")).toEqual({ kind: "page", page: "models" });
    expect(settingAction("settings:project")).toEqual({ kind: "page", page: "projects" });
    expect(settingAction("settings:mode")).toEqual({ kind: "toast", text: MODE_HINT });
    expect(settingAction("settings:web")).toEqual({ kind: "toast", text: WEB_HINT });
    expect(settingAction("settings:sandbox")).toEqual({ kind: "toast", text: SANDBOX_HINT });
    expect(settingAction("settings:venue")).toEqual({ kind: "toast", text: VENUE_HINT });
    expect(settingAction("settings:toString")).toEqual({ kind: "toast", text: UNKNOWN_SETTING });
    expect(settingAction("")).toEqual({ kind: "toast", text: UNKNOWN_SETTING });
  });

  it("each accessibility row shows only its own complete invocation", () => {
    const options = [
      ["settings:accessibility:plain", "r4 console --plain"],
      ["settings:accessibility:no-color", "NO_COLOR=1 r4 console --shell next"],
      ["settings:accessibility:reduced-motion", "r4 console --shell next --reduced-motion"],
      ["settings:accessibility:high-contrast", "/theme high-contrast"],
    ] as const;
    for (const [id, invocation] of options) expect(settingAction(id)).toEqual({ kind: "toast", text: invocation });
    expect(settingAction("settings:accessibility")).toEqual({ kind: "toast", text: UNKNOWN_SETTING });
  });
});

describe("projectItems", () => {
  it("one row per project in order; current and active are done", () => {
    const reply = {
      projects: [
        { project_id: "example", name: "Example video", active: false, gateway_url: null, model: "glm-5.3" },
        { project_id: "mouse", name: null, active: true, gateway_url: null, model: null },
        { project_id: "spring", name: "", active: false },
        { project_id: "", name: "no id" },
        { project_id: "mouse", name: "dup" },
        "x",
      ],
      current: "example",
    };
    expect(projectItems(reply)).toEqual([
      { id: "projects:example", group: "projects", title: "Example video", state: "done", detail: "example · glm-5.3", right: "current" },
      { id: "projects:mouse", group: "projects", title: "mouse", state: "done", detail: "", right: "" },
      { id: "projects:spring", group: "projects", title: "spring", state: "waiting", detail: "", right: "" },
    ]);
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
