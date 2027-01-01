import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const vscodeStubUrl = pathToFileURL(vscodeStubPath).href;
const vscodeStub = require(vscodeStubPath);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") {
      return { url: `${vscodeStubUrl}?esm`, shortCircuit: true };
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
        const url = new URL(candidate, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
      throw error;
    }
  },
  load(specifier, context, nextLoad) {
    if (specifier === `${vscodeStubUrl}?esm`) {
      const exports = Object.keys(vscodeStub)
        .map((key) => `export const ${key} = stub[${JSON.stringify(key)}];`)
        .join("\n");
      return {
        format: "module",
        shortCircuit: true,
        source: `import stub from ${JSON.stringify(vscodeStubUrl)};\n${exports}`,
      };
    }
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

const { R4AgentViewProvider } = await import(pathToFileURL(path.join(rootDir, "src/agent-view.ts")).href);
const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));

function bridgeBackendOn(configuredBackend) {
  const original = vscodeStub.workspace.getConfiguration;
  vscodeStub.workspace.getConfiguration = () => ({
    get: (_key, fallback) => configuredBackend === undefined ? fallback : configuredBackend,
  });
  try {
    return R4AgentViewProvider.prototype.bridgeBackendOn.call({ bridgeFactory: () => {} });
  } finally {
    vscodeStub.workspace.getConfiguration = original;
  }
}

test("packages bridge as the default while retaining explicit ACP", () => {
  const setting = manifest.contributes.configuration.properties["r4.agent.backend"];
  assert.equal(setting.default, "bridge");
  assert.deepEqual(setting.enum, ["acp", "bridge"]);
});

test("an unset workspace configuration selects the bridge at runtime", () => {
  assert.equal(bridgeBackendOn(undefined), true);
});

test("an explicit acp workspace configuration keeps ACP selected", () => {
  assert.equal(bridgeBackendOn("acp"), false);
});
