// F-16: the server session permission mode is display-only state in the footer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Let Node resolve the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const { BridgeAgentHost } = await import("../src/bridge/bridge-agent-host.ts");
const { initialExtras, reduceExtras } = await import("../webview-ui/src/state/extras.ts");

test("permission mode follows the session snapshot into the status bar", () => {
  const posts = [];
  const host = new BridgeAgentHost({}, (message) => posts.push(message));
  host.followMode("s-1", { interaction_mode: "chat", permission_mode: "auto_safe" });
  host.followMode("s-1", { interaction_mode: "chat", permission_mode: "trust" });
  host.followMode("s-2", { interaction_mode: "chat", permission_mode: "deny" });
  assert.deepEqual(
    posts.filter((message) => message.type === "permissionModeChanged"),
    [
      { type: "permissionModeChanged", sessionId: "s-1", mode: "auto_safe" },
      { type: "permissionModeChanged", sessionId: "s-1", mode: "trust" },
      { type: "permissionModeChanged", sessionId: "s-2", mode: "deny" },
    ],
  );

  let extras = reduceExtras(initialExtras, { type: "backendInfo", backend: "bridge" });
  extras = reduceExtras(extras, { type: "permissionModeChanged", sessionId: "s-1", mode: "auto_safe" });
  extras = reduceExtras(extras, { type: "permissionModeChanged", sessionId: "s-2", mode: "deny" });
  assert.deepEqual(extras.permissionMode, { "s-1": "auto_safe", "s-2": "deny" });
  extras = reduceExtras(extras, { type: "permissionModeChanged", sessionId: "s-1", mode: "not-a-mode" });
  assert.equal(extras.permissionMode["s-1"], "unknown");
  assert.equal(extras.permissionMode["s-2"], "deny");
  extras = reduceExtras(extras, { type: "sessionSelected", sessionId: "s-3", replaced: { from: "s-1" } });
  assert.equal(extras.permissionMode["s-1"], undefined);
  assert.equal(extras.permissionMode["s-2"], "deny");
  extras = reduceExtras(extras, { type: "backendInfo", backend: "acp" });
  assert.deepEqual(extras.permissionMode, {});

  const statusBar = readFileSync(path.join(rootDir, "webview-ui/src/components/StatusBar.tsx"), "utf8");
  assert.match(statusBar, /permissionMode/);
  assert.match(statusBar, /perm:/);
  assert.match(statusBar, /unknown/);
  assert.match(statusBar, /currentId/);

  const parity = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
  const row = parity.rows.find((candidate) => candidate.id === "interaction:status-model-mode-perm");
  assert.ok(row);
  assert.ok(`${row.evidence} ${row.note}`.includes("test/f16-permission-mode.test.mjs"));
  assert.ok(!/no perm(?:ission)? (?:badge|chip)/i.test(row.note));
  assert.match(row.note, /project-rule count/);
});
