/** ADR-137 slice ST-5: a pasted key reaches `r4` on standard input, and an
 * OIDC login is read from r4's own store (tokens.json), never copied. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleDir = mkdtempSync(path.join(os.tmpdir(), "r4-auth-one-place-"));
const bundlePath = path.join(bundleDir, "auth.bundle.cjs");
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub-auth-bridge.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  ["src/auth.ts", "--bundle", "--platform=node", "--format=cjs", "--external:vscode", `--outfile=${bundlePath}`],
  { stdio: "inherit", cwd: rootDir },
);

const require = createRequire(import.meta.url);
const Module = require("node:module");
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, ...rest) {
  if (request === "vscode") return vscodeStubPath;
  return originalResolveFilename.call(this, request, ...rest);
};
const { AuthManager } = require(bundlePath);
Module._resolveFilename = originalResolveFilename;
rmSync(bundleDir, { recursive: true, force: true });
const { window } = require(vscodeStubPath);

const GATEWAY = "https://gw.example/one";
const inOneHour = () => Date.now() / 1000 + 3600;

/** An AuthManager on an empty r4 config home. */
function makeAuth(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "r4-one-place-"));
  const saved = { R4_CONFIG_HOME: process.env.R4_CONFIG_HOME, PATH: process.env.PATH, R4_API_KEY: process.env.R4_API_KEY };
  process.env.R4_CONFIG_HOME = home;
  delete process.env.R4_API_KEY;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const store = new Map();
  const auth = new AuthManager({
    get: async (k) => store.get(k),
    store: async (k, v) => void store.set(k, v),
    delete: async (k) => void store.delete(k),
  });
  const write = (name, data) => writeFileSync(path.join(home, name), JSON.stringify(data));
  return { auth, home, store, write };
}

/** What `r4 auth login --oidc` leaves: the row names the login, tokens.json holds it. */
function writeOidcLogin(write, { token = "OIDC-TOKEN", expiresAt = inOneHour(), home = GATEWAY } = {}) {
  write("sources.json", {
    sources: [{ name: "site", kind: "platform", url: GATEWAY, login_profile: "mine" }],
    active: "site",
  });
  write("config.json", { profiles: { mine: { login_gateway_url: home } } });
  write("tokens.json", { mine: { access_token: token, expires_at: expiresAt } });
}

test("a pasted key goes to r4 on standard input, never as an argument", async (t) => {
  const { auth, home } = makeAuth(t);
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "r4"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${home}/argv'\ncat > '${home}/stdin'\n`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${process.env.PATH}`;

  const original = { ...window };
  t.after(() => Object.assign(window, original));
  const answers = [GATEWAY, "PASTED-KEY", "mine"];
  window.showInputBox = async () => answers.shift();
  window.showInformationMessage = async (_text, options) =>
    options?.modal ? "Use r4 CLI (Recommended)" : undefined;

  assert.equal(await auth.login(), true);
  const argv = readFileSync(path.join(home, "argv"), "utf-8").trim().split("\n");
  assert.deepEqual(argv, ["auth", "login", "--gateway-url", GATEWAY, "--api-key-stdin", "--profile", "mine"]);
  assert.equal(readFileSync(path.join(home, "stdin"), "utf-8"), "PASTED-KEY");
});

test("an OIDC login is read from tokens.json, always the newest token", async (t) => {
  const { auth, store, write } = makeAuth(t);
  writeOidcLogin(write);
  assert.equal(await auth.getToken(), "OIDC-TOKEN");
  assert.deepEqual(auth.listPlatformSourceConfigs(), [{ name: "site", url: GATEWAY, token: "OIDC-TOKEN" }]);
  assert.equal(auth.listLlmSourceConfigs()[0].token, "OIDC-TOKEN");

  writeOidcLogin(write, { token: "NEWER-TOKEN" });
  assert.equal(await auth.getToken(), "NEWER-TOKEN");
  assert.equal(store.size, 0);
});

test("an ended login, or one made for another gateway, yields no credential", async (t) => {
  const { auth, store, write } = makeAuth(t);
  store.set("r4.gatewayToken", "ANOTHER-LOGIN");
  for (const login of [{ expiresAt: 1 }, { home: "https://gw.example/two" }]) {
    writeOidcLogin(write, login);
    assert.equal(await auth.getToken(), undefined);
    assert.deepEqual(auth.listPlatformSourceConfigs(), []);
  }
});

/** The `r4` settings, as VS Code holds them. */
function useSettings(t, values) {
  const { workspace } = require(vscodeStubPath);
  const original = workspace.getConfiguration;
  t.after(() => void (workspace.getConfiguration = original));
  workspace.getConfiguration = () => ({
    get: (name, fallback) => values[name] ?? fallback,
    update: async (name, value) => void (values[name] = value),
  });
  return values;
}

function pickFirst(t) {
  const original = window.showQuickPick;
  t.after(() => void (window.showQuickPick = original));
  window.showQuickPick = async (items) => items[0];
}

test("a source chosen in the picker is read from r4's store: no copy, no pinned gateway", async (t) => {
  for (const credential of [{ login_profile: "mine" }, { api_key: "KEY-1" }]) {
    const { auth, store, write } = makeAuth(t);
    writeOidcLogin(write);
    write("sources.json", {
      sources: [{ name: "site", kind: "platform", url: GATEWAY, ...credential }],
    });
    const settings = useSettings(t, {});
    pickFirst(t);

    assert.equal(await auth.login(), true);
    assert.deepEqual([...store.values()], ["site"]);
    assert.deepEqual(settings, {});
    assert.equal(await auth.getGatewayUrl(), GATEWAY);
    assert.equal(await auth.getToken(), credential.api_key ?? "OIDC-TOKEN");
  }
});

const SECOND = "https://gw.example/two";

/** Two sites, each with its own login or pasted key; `active` is the source in use. */
function writeTwoSites(write, active, kind) {
  const row = (name, url) => ({
    name, kind: "platform", url, ...(kind === "key" ? { api_key: `KEY-${name}` } : { login_profile: name }),
  });
  write("sources.json", { sources: [row("a", GATEWAY), row("b", SECOND)], active });
  write("config.json", { profiles: { a: { login_gateway_url: GATEWAY }, b: { login_gateway_url: SECOND } } });
  const token = (name) => ({ access_token: `LOGIN-${name}`, expires_at: inOneHour() });
  write("tokens.json", { a: token("a"), b: token("b") });
}

test("the token is the one made for the gateway in use, whichever source is active", async (t) => {
  const { auth, write } = makeAuth(t);
  const settings = useSettings(t, {});
  for (const [kind, prefix] of [["login", "LOGIN"], ["key", "KEY"]]) {
    writeTwoSites(write, "b", kind);
    settings.gatewayUrl = GATEWAY;
    assert.deepEqual([await auth.getGatewayUrl(), await auth.getToken()], [GATEWAY, `${prefix}-a`]);
    settings.gatewayUrl = "https://evil.example";
    assert.equal(await auth.getToken(), undefined);
    settings.gatewayUrl = undefined;
    assert.deepEqual([await auth.getGatewayUrl(), await auth.getToken()], [SECOND, `${prefix}-b`]);
  }
});

test("switching the source says when the gateway setting still points elsewhere", async (t) => {
  const { auth, write } = makeAuth(t);
  const shown = [];
  const original = window.showInformationMessage;
  t.after(() => void (window.showInformationMessage = original));
  window.showInformationMessage = async (text) => void shown.push(text);
  const settings = useSettings(t, { gatewayUrl: GATEWAY });
  writeTwoSites(write, "a", "key");
  await auth.switchSource("b");
  settings.gatewayUrl = undefined;
  await auth.switchSource("b");
  assert.match(shown[0], /r4\.gatewayUrl setting still points at https:\/\/gw\.example\/one/);
  assert.doesNotMatch(shown[1], /setting/);
});

test("a saved token and a profile's key go only to the gateway they record", async (t) => {
  const { auth, store, write } = makeAuth(t);
  const settings = useSettings(t, { gatewayUrl: GATEWAY });
  await auth.setToken("SAVED", SECOND);
  assert.equal(await auth.getToken(), undefined);
  settings.gatewayUrl = `${SECOND}/`;
  assert.equal(await auth.getToken(), "SAVED");
  await auth.clearToken();
  assert.equal(store.size, 0);

  write("config.json", { profiles: { default: { login_gateway_url: GATEWAY, api_key: "KEY" } } });
  assert.equal(await auth.getToken(), undefined);
  settings.gatewayUrl = GATEWAY;
  assert.equal(await auth.getToken(), "KEY");

  // Neither records a gateway: as before, they go where the setting points.
  write("config.json", { profiles: { default: { api_key: "KEY" } } });
  settings.gatewayUrl = SECOND;
  assert.equal(await auth.getToken(), "KEY");
  await auth.setToken("SAVED");
  assert.equal(await auth.getToken(), "SAVED");
});

test("a login without a recorded gateway counts by its claim, then its profile", async (t) => {
  const { auth, write } = makeAuth(t);
  const claim = Buffer.from(JSON.stringify({ gateway_url: GATEWAY })).toString("base64url");
  const local = "http://localhost:8080";
  const cases = [
    { url: local, profile: { gateway_url: local }, token: "OIDC-TOKEN", sent: true },
    { url: GATEWAY, profile: { gateway_url: local }, token: `e30.${claim}.sig`, sent: true },
    { url: local, profile: { gateway_url: local }, token: `e30.${claim}.sig`, sent: false },
    { url: GATEWAY, profile: {}, token: "OIDC-TOKEN", sent: false },
  ];
  for (const { url, profile, token, sent } of cases) {
    write("sources.json", { sources: [{ name: "site", kind: "platform", url, login_profile: "mine" }] });
    write("config.json", { profiles: { mine: profile } });
    write("tokens.json", { mine: { access_token: token, expires_at: inOneHour() } });
    assert.equal(await auth.getToken(), sent ? token : undefined, JSON.stringify({ url, profile }));
  }
});

test("spellings of one gateway are one gateway, as in r4", async (t) => {
  const { auth, write } = makeAuth(t);
  const cases = [
    ["https://GW.example:443/one/", true],
    ["gw.example/one", true],
    ["http://gw.example/one", false],
    ["https://gw.example:8443/one", false],
    ["https://gw.example.evil.test/one", false],
  ];
  for (const [home, sent] of cases) {
    writeOidcLogin(write, { home });
    assert.equal(await auth.getToken(), sent ? "OIDC-TOKEN" : undefined, home);
  }
  write("sources.json", { sources: [{ name: "site", url: "http://127.0.0.1:8080", login_profile: "mine" }] });
  write("config.json", { profiles: { mine: { login_gateway_url: "localhost:8080" } } });
  assert.equal(await auth.getToken(), "OIDC-TOKEN");
});

test("a row that names its gateway only as gateway_url is held to it", async (t) => {
  const { auth, write } = makeAuth(t);
  const settings = useSettings(t, {});
  const cases = [[{ api_key: "KEY-1" }, "KEY-1"], [{ login_profile: "mine" }, "OIDC-TOKEN"]];
  for (const [credential, token] of cases) {
    writeOidcLogin(write);
    const row = { name: "site", kind: "platform", gateway_url: GATEWAY, ...credential };
    const other = { name: "other", kind: "platform", url: SECOND };
    for (const active of ["site", "other"]) {
      write("sources.json", { sources: [row, other], active });
      settings.gatewayUrl = GATEWAY;
      assert.equal(await auth.getToken(), token, active);
      settings.gatewayUrl = "https://evil.example";
      assert.equal(await auth.getToken(), undefined, active);
    }
    settings.gatewayUrl = undefined;
    write("sources.json", { sources: [row], active: "site" });
    assert.deepEqual([await auth.getGatewayUrl(), await auth.getToken()], [GATEWAY, token]);
  }
});

test("a row that names no gateway at all goes where the setting points, as before", async (t) => {
  const { auth, write } = makeAuth(t);
  useSettings(t, { gatewayUrl: SECOND });
  write("sources.json", { sources: [{ name: "site", api_key: "KEY-1" }], active: "site" });
  assert.equal(await auth.getToken(), "KEY-1");
});

/** One login's site token (ADR-137), and an `r4` that notes how it was called. */
function writeSiteLogin({ home, write }, { left, exitCode = 0 }) {
  writeOidcLogin(write);
  const token = { access_token: "SITE-TOKEN", expires_at: Date.now() / 1000 + left, login_url: "https://gw.example/login", site: "one" };
  write("tokens.json", { mine: token });
  const r4 = path.join(home, "r4");
  writeFileSync(r4, `#!/bin/sh\necho "$@" >> '${home}/calls'\nexit ${exitCode}\n`, { mode: 0o755 });
  const calls = () => {
    try {
      return readFileSync(path.join(home, "calls"), "utf-8").trim().split("\n");
    } catch {
      return [];
    }
  };
  return { r4, calls };
}

test("a site token that ends soon is renewed by r4, once", async (t) => {
  const made = makeAuth(t);
  const { r4, calls } = writeSiteLogin(made, { left: 200 });
  assert.equal(await made.auth.renewSiteToken(r4), true);
  assert.equal(await made.auth.renewSiteToken(r4), false);
  assert.deepEqual(calls(), ["auth refresh --profile mine"]);
});

test("a site token that lasts, and any other login, is left alone", async (t) => {
  const made = makeAuth(t);
  const { r4, calls } = writeSiteLogin(made, { left: 3000 });
  assert.equal(await made.auth.renewSiteToken(r4), false);
  writeOidcLogin(made.write, { expiresAt: Date.now() / 1000 + 100 });
  assert.equal(await made.auth.renewSiteToken(r4), false);
  assert.deepEqual(calls(), []);
});

test("a renewal that fails, or a missing r4, changes nothing", async (t) => {
  const made = makeAuth(t);
  const { r4 } = writeSiteLogin(made, { left: 200, exitCode: 1 });
  assert.equal(await made.auth.renewSiteToken(r4), false);
  const other = makeAuth(t);
  writeSiteLogin(other, { left: 200 });
  assert.equal(await other.auth.renewSiteToken("/nowhere/r4"), false);
  assert.equal(await other.auth.getToken(), "SITE-TOKEN");
});
