// Review 2026-12-30 (vscode-acp-rubric-21, vscode-bridge-persona-21): the R4
// status bar item says to what it is connected and as whom; a server that
// does not answer reads "Cannot reach" (it read "Authenticated"); it follows
// the lists instead of lagging one poll behind; a click opens a menu that
// marks the source in use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleHost, stub } from "./host-bundle.mjs";

const state = bundleHost("src/status-bar-state.ts");

const item = { show() {}, dispose() {} };
stub.StatusBarAlignment = { Left: 1, Right: 2 };
stub.window.createStatusBarItem = () => item;
const { StatusBar } = bundleHost("src/status-bar.ts");

const SIGNED_IN = { configured: true, hasClient: true, source: "fixture", account: "alice", url: "http://127.0.0.1:64992" };

test("connected: the item names the source and the account", () => {
  const view = state.statusView({ ...SIGNED_IN, reach: "ok" });
  assert.equal(view.text, "$(cloud) R4: fixture · alice");
  assert.equal(view.tooltip, "Signed in to http://127.0.0.1:64992 as alice. Click for account and source.");
  assert.equal(view.command, "r4.account");
  assert.equal(view.warning, false);
  // No source name: the address's host says to what.
  assert.equal(state.statusView({ ...SIGNED_IN, source: undefined, account: undefined, reach: "ok" }).text, "$(cloud) R4: 127.0.0.1:64992");
});

test("the server does not answer: 'Cannot reach', never 'Authenticated'", () => {
  const view = state.statusView({ ...SIGNED_IN, reach: "unreachable" });
  assert.equal(view.text, "$(warning) R4: Cannot reach fixture");
  assert.ok(!/Authenticated|Connected/.test(view.text + view.tooltip));
  assert.match(view.tooltip, /http:\/\/127\.0\.0\.1:64992 does not answer\. Click to retry/);
  assert.equal(view.warning, true);
});

test("signed out and expired are two displays, each with the sign-in as its click", () => {
  const out = state.statusView({ configured: false, hasClient: false });
  assert.equal(out.text, "$(key) R4: Sign in");
  assert.equal(out.command, "r4.login");
  const expired = state.statusView({ ...SIGNED_IN, reach: "unauthorized" });
  assert.equal(expired.text, "$(key) R4: Sign in again");
  assert.equal(expired.command, "r4.login");
  assert.match(state.statusView({ ...SIGNED_IN, hasClient: false, connecting: true }).text, /Connecting to fixture/);
});

// Second review: after "R4: Logout" the item span on "Connecting to
// fixture…" with the hover "Signed in; connecting…" for good, because the
// source file still held a key.
test("no client and none being made (after Logout): 'Sign in', never an endless 'Connecting' nor 'Signed in'", () => {
  const out = state.statusView({ ...SIGNED_IN, hasClient: false, connecting: false });
  assert.equal(out.text, "$(key) R4: Sign in");
  assert.equal(out.command, "r4.login");
  assert.equal(out.tooltip, "Not signed in to fixture. Click to sign in.");
  const connecting = state.statusView({ ...SIGNED_IN, hasClient: false, connecting: true });
  assert.equal(connecting.text, "$(sync~spin) R4: Connecting to fixture…");
  assert.ok(!/Signed in/.test(connecting.tooltip), "not yet signed in while connecting");
});

test("the item after a logout that leaves a stored key: 'Sign in'; the menu offers the sign-in alone", async () => {
  let client;
  let connecting = true;
  const auth = { ...makeBar(["ok"]).auth };
  const bar = new StatusBar(auth, () => client, { isConnecting: () => connecting });
  await bar.refresh();
  assert.equal(item.text, "$(sync~spin) R4: Connecting to fixture…");
  connecting = false;
  await bar.ask();
  assert.equal(item.text, "$(key) R4: Sign in");
  assert.equal(item.command, "r4.login");
  assert.equal(bar.signedIn, false);
  const rows = state.accountMenuItems([{ name: "fixture", url: "http://h" }], "fixture", bar.reach, bar.signedIn);
  assert.deepEqual(rows.map((r) => r.action), ["switch", "separator", "login"]);
  assert.equal(rows[2].label, "$(sign-in) Sign in");
  assert.ok(!rows[0].description.startsWith("current"), "not marked as the connection in use");
});

/** Lets a refresh the item started itself finish. */
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function makeBar(probes, options) {
  let calls = 0;
  const auth = {
    isConfigured: async () => true,
    listCliSources: () => [{ name: "fixture-b", url: "http://127.0.0.1:64992/b" }, { name: "fixture", url: "http://127.0.0.1:64992/" }],
    getActiveCliSource: async () => ({ name: "fixture-b" }),
    getAccountName: async () => "alice",
    getGatewayUrl: async () => "http://127.0.0.1:64992",
  };
  const client = { probeHealth: async () => probes[Math.min(calls++, probes.length - 1)] };
  return { bar: new StatusBar(auth, () => client, options), calls: () => calls, auth };
}

test("a list that fails is shown by the item at once, not at its next poll; and back when it loads again", async () => {
  const { bar, calls } = makeBar(["ok", "unreachable", "ok"]);
  await bar.refresh();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
  bar.noteLoad({ ok: true });
  assert.equal(calls(), 1, "a load that agrees with the item asks nothing");

  bar.noteLoad({ ok: false, status: 503 });
  await settle();
  assert.equal(calls(), 2, "asked again at once");
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  assert.equal(item.backgroundColor.id, "statusBarItem.warningBackground");
  assert.equal(bar.reach, "unreachable");

  bar.noteLoad({ ok: true });
  await settle();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
  assert.equal(item.backgroundColor, undefined);
});

test("lists refused as signed out turn the item into 'Sign in again' although the server answers", async () => {
  const { bar } = makeBar(["ok"]);
  await bar.refresh();
  bar.noteLoad({ ok: false, status: 401 });
  await settle();
  assert.equal(item.text, "$(key) R4: Sign in again");
  assert.equal(item.command, "r4.login");
  bar.noteLoad({ ok: true });
  await settle();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
});

test("the account menu marks the source in use, first, in words and with a tick", () => {
  const sources = [{ name: "fixture-b", url: "http://h/b" }, { name: "fixture", url: "http://h" }];
  const rows = state.accountMenuItems(sources, "fixture", "ok");
  assert.deepEqual(rows[0], { label: "$(check) fixture", description: "current · http://h", action: "switch", source: "fixture", current: true });
  assert.deepEqual(rows[1], { label: "fixture-b", description: "http://h/b", action: "switch", source: "fixture-b", current: false });
  assert.deepEqual(rows.slice(2).map((r) => r.action), ["separator", "login", "logout"]);
  // The server does not answer: the first entry asks it again.
  assert.equal(state.accountMenuItems(sources, "fixture", "unreachable")[0].action, "retry");
});

test("lists that fail while the health probe still answers: the item agrees with the lists", async () => {
  const { bar } = makeBar(["ok"]);
  await bar.refresh();
  bar.noteLoad({ ok: false, status: 503 });
  await settle();
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  bar.noteLoad({ ok: true });
  await settle();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
});

test("the source named is the one registered for the address in use, never another one's name", () => {
  const sources = [{ name: "a", url: "http://h/" }, { name: "b", gateway_url: "http://h" }, { name: "c", url: "http://other" }];
  assert.equal(state.sourceNameFor("http://h", sources, "b"), "b");
  assert.equal(state.sourceNameFor("http://h", sources, "c"), "a");
  assert.equal(state.sourceNameFor("http://elsewhere", sources, "c"), undefined);
  assert.equal(state.sourceNameFor(undefined, [{ name: "x" }]), undefined);
});

// Second review: with the R4 side bar closed no list loads again, so the
// failure a list had reported was never taken back: the item stayed on
// "Cannot reach" although the server answered every poll, and "Try again"
// changed nothing.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a list failure is believed only until the server next answers: the item recovers with no list on screen", async () => {
  let reloads = 0;
  const { bar } = makeBar(["ok"], { graceMs: 5, reloadLists: () => { reloads += 1; } });
  await bar.refresh();
  bar.noteLoad({ ok: false, status: 503 }, "jobs");
  await settle();
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  // The timed check: the probe answers, and no list reports again (none is on screen).
  bar.startPolling(20);
  await wait(120);
  bar.stopPolling();
  assert.ok(reloads >= 1, "the lists were asked to load again");
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
  assert.equal(bar.reach, "ok");
});

test("a list on screen that still fails keeps the item on 'Cannot reach' through the timed checks", async () => {
  const ctx = makeBar(["ok"], { graceMs: 5, reloadLists: () => ctx.bar.noteLoad({ ok: false, status: 503 }, "jobs") });
  await ctx.bar.refresh();
  ctx.bar.noteLoad({ ok: false, status: 503 }, "jobs");
  await settle();
  const texts = [];
  Object.defineProperty(item, "text", { configurable: true, get: () => texts.at(-1), set: (text) => texts.push(text) });
  ctx.bar.startPolling(20);
  await wait(120);
  ctx.bar.stopPolling();
  Object.defineProperty(item, "text", { configurable: true, writable: true, value: texts.at(-1) });
  assert.ok(texts.length > 0);
  assert.deepEqual([...new Set(texts)], ["$(warning) R4: Cannot reach fixture"], "no flicker to connected");
});

test("'Try again' asks anew: what the lists said before is forgotten", async () => {
  const { bar } = makeBar(["ok"]);
  await bar.refresh();
  bar.noteLoad({ ok: false, status: 503 }, "jobs");
  await settle();
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  await bar.ask();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
});

test("one list the server cannot serve does not make the server unreachable; all lists failing does", async () => {
  const { bar } = makeBar(["ok"]);
  await bar.refresh();
  bar.noteLoad({ ok: true }, "jobs");
  bar.noteLoad({ ok: false, status: 503 }, "workflows");
  await settle();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
  bar.noteLoad({ ok: false, status: 503 }, "jobs");
  await settle();
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  assert.equal(state.listsReach(["ok", "unauthorized"]), "unauthorized");
  assert.equal(state.listsReach([]), "ok");
});

// Third review: with several lists open, one list that failed beside others
// that had loaded earlier left the item on "R4: fixture" until every list had
// failed or the next poll ran, although the server was down.
test("several lists loaded, the server goes down, one list fails: the item says so at once, with no poll", async () => {
  const { bar, calls } = makeBar(["ok", "unreachable"]);
  await bar.refresh();
  for (const view of ["endpoints", "jobs", "models", "mcp"]) bar.noteLoad({ ok: true }, view);
  assert.equal(calls(), 1);
  bar.noteLoad({ ok: false, status: 503 }, "workflows");
  await settle();
  assert.equal(calls(), 2, "the server was asked at once");
  assert.equal(item.text, "$(warning) R4: Cannot reach fixture");
  assert.equal(bar.reach, "unreachable");
});

test("several lists loaded, one list fails without an answer while the server answers: asked at once, still connected", async () => {
  const { bar, calls } = makeBar(["ok"]);
  await bar.refresh();
  bar.noteLoad({ ok: true }, "jobs");
  bar.noteLoad({ ok: false }, "workflows");
  await settle();
  assert.equal(calls(), 2);
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
});

// A list refused with 401 left "Sign in again"; with the R4 side bar closed
// nothing took it back after the sign-in was renewed. The renewal asks anew.
// The timed check alone must not: the health route answers without a sign-in.
test("a refused list: the timed check keeps 'Sign in again'; asking anew after a renewal clears it", async () => {
  let reloads = 0;
  const { bar } = makeBar(["ok"], { graceMs: 5, reloadLists: () => { reloads += 1; } });
  await bar.refresh();
  bar.noteLoad({ ok: false, status: 401 }, "jobs");
  await settle();
  assert.equal(item.text, "$(key) R4: Sign in again");
  bar.startPolling(20);
  await wait(100);
  bar.stopPolling();
  assert.equal(item.text, "$(key) R4: Sign in again", "a health probe that answers says nothing about the sign-in");
  assert.equal(reloads, 0);
  await bar.ask();
  assert.equal(item.text, "$(cloud) R4: fixture · alice");
});
