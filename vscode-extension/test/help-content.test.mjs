// Help that covers the stuck state (review 2026-12-30, D8;
// vscode-acp-rubric-14, -03): what "not running" means and how to restart,
// the backend and its setting, where the logs are; true per backend; and an
// overlay that scrolls inside the view.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readStylesheet } from "./css-rules.mjs";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";
import { bundleWebviewRenderer } from "./webview-render.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { declared } = readStylesheet(path.join(rootDir, "webview-ui/src/index.css"));
const { helpSections, commandListHeading } = bundleWebviewModule("webview-ui/src/lib/help-content.ts");
const ui = bundleWebviewRenderer();

const text = (sections) => sections.flatMap((s) => [s.area, ...s.rows.flatMap((r) => [r.label, r.text])]).join("\n");

test("help has a section for the agent not running: what it means, Restart, the cause, the backend setting", () => {
  for (const backend of ["bridge", "acp"]) {
    const sections = helpSections(backend, "ready");
    const agent = sections.find((s) => /not running/.test(s.area));
    assert.ok(agent, `a not-running section on ${backend}`);
    const rows = Object.fromEntries(agent.rows.map((r) => [r.label, r]));
    assert.equal(rows["Restart agent"].action, "restart");
    assert.match(rows["Restart agent"].text, /R4: Restart Agent/);
    assert.equal(rows["Reload"].action, "reload");
    // Session logs are kept by the bridge only: on acp Help does not send the reader there.
    assert.equal(/Session logs/.test(rows["The cause"].text), backend === "bridge");
    assert.match(rows["The cause"].text, /status line/);
    assert.equal(rows[`Agent (${backend})`].action, "backendSetting");
    assert.match(rows[`Agent (${backend})`].text, /r4\.agent\.backend/);
    assert.match(rows["Platform"].text, /Sign in/);
  }
});

test("with the agent down, what to do about it comes first", () => {
  assert.match(helpSections("acp", "disconnected")[0].area, /not running: what to do/);
  assert.equal(helpSections("acp", "ready")[0].area, "Chat");
});

test("help says only what is true on the backend, in plain words", () => {
  const bridge = text(helpSections("bridge", "ready"));
  const acp = text(helpSections("acp", "ready"));
  assert.ok(!/companion terminal/.test(bridge), "slash commands run here on bridge");
  assert.match(bridge, /Slash commands run here/);
  assert.match(bridge, /Approval cards/);
  assert.match(acp, /VS Code asks in a dialog/);
  assert.match(acp, /Chat tabs in the editor always use bridge/);
  for (const words of [bridge, acp]) {
    for (const jargon of ["step DAG", "idempotent", "KG chip", "parity", "VP-", "ADR-"]) assert.ok(!words.includes(jargon), jargon);
    assert.match(words, /Stop/);
  }
  assert.match(commandListHeading("bridge"), /they run here/);
  assert.match(commandListHeading("acp"), /do not run in this view/);
});

function state(events) {
  return events.reduce((s, e) => ui.applyEventForTest(s, e), ui.initialStateForTest());
}

test("the overlay lists the commands that run here, and offers Restart where it says so", () => {
  const bridge = ui.renderHelp(
    state([
      { type: "backendInfo", backend: "bridge" },
      { type: "status", status: "disconnected" },
      { type: "slashCatalog", commands: [{ name: "help", hint: "list the commands" }] },
    ]),
  );
  assert.match(bridge, /<code>\/help<\/code>/);
  assert.match(bridge, />Restart agent<\/button>/);
  assert.match(bridge, />Open the setting<\/button>/);
  assert.ok(bridge.indexOf("not running: what to do") < bridge.indexOf(">Chat<"));
  assert.ok(!bridge.includes("companion"));
});

test("the overlay is never taller than the view and its body scrolls", () => {
  assert.equal(declared(".r4-help-modal", "max-height"), "calc(100% - 16px)");
  assert.equal(declared(".r4-help-body", "overflow-y"), "auto");
  assert.equal(declared(".r4-help-body", "min-height"), "0");
  const markup = ui.renderHelp(state([]));
  assert.match(markup, /class="r4-help-body" tabindex="0"/, "the body takes the keyboard, so arrow keys scroll it");
});

// ── Repair after review (slice 4, round 1) ──────────────────────────────────

test("on acp, Help does not point to Session logs, which that program does not keep", () => {
  assert.ok(!text(helpSections("acp", "ready")).includes("Session logs"));
  assert.ok(!text(helpSections("acp", "disconnected")).includes("Session logs"));
  const system = helpSections("bridge", "ready").find((s) => s.area === "System");
  assert.ok(system.rows.some((r) => r.label === "Session logs"));
});

test("the text a chat tab shows says the backend setting does not change a tab", () => {
  const bridge = helpSections("bridge", "ready").flatMap((s) => s.rows).find((r) => r.label === "Agent (bridge)");
  assert.match(bridge.text, /Chat tabs in the editor always use bridge; the setting changes the side bar's Agent view/);
});

test("a Help heading is a line of its own, not Studio's 70 px key column", () => {
  const markup = ui.renderHelp(state([{ type: "backendInfo", backend: "acp" }, { type: "status", status: "disconnected" }]));
  assert.match(markup, /<div class="r4-help-heading">The agent is not running: what to do<\/div>/);
  assert.ok(!markup.includes("r4-studio-key"));
  assert.equal(declared(".r4-help-heading", "display"), "block");
  assert.equal(declared(".r4-help-heading", "width"), undefined);
});
