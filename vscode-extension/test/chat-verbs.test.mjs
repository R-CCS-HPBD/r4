// The console's chat verbs over the bridge (ADR-103 VP-2c): the edit and
// /rewind (session.truncate before the resend), /btw, /bg, /explain, /quota,
// /files, /palette.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuildBin = path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
let BridgeAgentHost;
if (existsSync(esbuildBin)) {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-chat-verbs-"));
  const bundle = path.join(outDir, "host.cjs");
  execFileSync(
    esbuildBin,
    ["src/bridge/bridge-agent-host.ts", "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`],
    { stdio: "inherit", cwd: rootDir },
  );
  ({ BridgeAgentHost } = createRequire(import.meta.url)(bundle));
  process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));
} else {
  // Node 22 can execute the same host directly when dependencies are not installed.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if ((!specifier.startsWith(".") && !specifier.startsWith("/")) || !context.parentURL) throw error;
        const base = fileURLToPath(new URL(specifier, context.parentURL));
        for (const candidate of [`${base}.ts`, path.join(base, "index.ts")]) {
          if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
        throw error;
      }
    },
    load(url, context, nextLoad) {
      if (!url.endsWith(".ts")) return nextLoad(url, context);
      const source = readFileSync(new URL(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source, { mode: "transform" }), shortCircuit: true };
    },
  });
  ({ BridgeAgentHost } = await import("../src/bridge/bridge-agent-host.ts"));
}

const LOCAL = { id: "s-1", name: "One", interaction_mode: "chat", venue: "local", web_access: { mode: "none", domains: [], source: "prompt" } };
const MESSAGES = [
  { role: "user", content: "first question", metadata: { turn_id: "t-1" } },
  { role: "assistant", content: "a1", metadata: { turn_id: "t-1" } },
  { role: "user", content: "/help" },
  { role: "user", content: "second question", metadata: { turn_id: "t-2" } },
  { role: "assistant", content: "a2", metadata: { turn_id: "t-2" } },
];

class FakeBridge extends EventEmitter {
  constructor(session, handlers) {
    super();
    this.initResult = { session, bridge_protocol: 1 };
    this.calls = [];
    this.inFlight = 0;
    this.handlers = {
      list_sessions: () => ({ sessions: [] }),
      get_session_changes: () => ({ changes: [] }),
      get_session_plan: () => ({ steps: [] }),
      get_state: () => ({ messages: MESSAGES }),
      send_message: () => ({ response: "ok", turn_id: "t-3" }),
      ...handlers,
    };
  }
  get turnInFlight() {
    return this.inFlight > 0;
  }
  async ensureStarted() {}
  async reconnect() {}
  async request(method, params = {}, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    const handler = this.handlers[method];
    return handler ? await handler(params, this) : {};
  }
  respondApproval() {}
  respondAskUser() {}
  cancelTurn() {}
}

function makeHost(session, handlers = {}, hooks = {}) {
  const ctx = { posts: [], picked: [], palettes: 0, t: 0 };
  ctx.bridge = new FakeBridge(session, handlers);
  const clock = { every: () => () => undefined, sleep: async () => undefined, now: () => ctx.t };
  ctx.host = new BridgeAgentHost(
    ctx.bridge,
    (m) => ctx.posts.push(m),
    {
      pickPrompt: async (rows) => {
        ctx.picked.push(rows);
        return rows.at(-1)?.turnId ?? null;
      },
      openPalette: () => {
        ctx.palettes += 1;
      },
      shell: { running: false, run: async (command) => ((ctx.t += 3_000), { command, exitCode: 1, stdout: "", stderr: "boom", durationMs: 3 }), stop() {} },
      ...hooks,
    },
    clock,
  );
  ctx.of = (type) => ctx.posts.filter((p) => p.type === type);
  ctx.methods = () => ctx.bridge.calls.map(([m]) => m);
  ctx.card = () => ctx.of("slashOutput").at(-1);
  return ctx;
}

test("✎ then send: the history is cut at that turn first, the rows go, then the new turn runs", async () => {
  const ctx = makeHost(LOCAL);
  await ctx.host.initialize();
  ctx.host.rewindTo("t-1", "first question");
  assert.deepEqual(ctx.of("restoreDraft").at(-1), { type: "restoreDraft", sessionId: "s-1", text: "first question", force: true });
  assert.deepEqual(ctx.of("rewindPending").at(-1), { type: "rewindPending", sessionId: "s-1", turnId: "t-1" });
  assert.ok(!ctx.methods().includes("session.truncate"), "nothing is cut until the send");
  await ctx.host.send("first question, better");
  const at = ctx.methods().indexOf("session.truncate");
  assert.deepEqual(ctx.bridge.calls[at][1], { turn_id: "t-1" });
  assert.ok(at < ctx.methods().indexOf("send_message"), "cut, then send");
  assert.deepEqual(ctx.of("truncateFrom").at(-1), { type: "truncateFrom", sessionId: "s-1", turnId: "t-1" });
  await ctx.host.send("next");
  assert.equal(ctx.methods().filter((m) => m === "session.truncate").length, 1, "one cut per rewind");
});

test("/rewind lists the chat prompts newest first (no slash lines); cancel keeps the history", async () => {
  const ctx = makeHost(LOCAL);
  await ctx.host.initialize();
  await ctx.host.send("/rewind");
  assert.deepEqual(ctx.picked[0], [
    { turnId: "t-2", text: "second question" },
    { turnId: "t-1", text: "first question" },
  ]);
  assert.equal(ctx.of("rewindPending").at(-1).turnId, "t-1");
  await ctx.host.send("/rewind cancel");
  assert.equal(ctx.card().lines[0].text, "rewind cancelled — the history stays as it is");
  assert.equal(ctx.of("rewindPending").at(-1).turnId, "");
  await ctx.host.send("go on");
  assert.ok(!ctx.methods().includes("session.truncate"));
});

test("a rewind is refused on a server session and for a slash line; a failed cut sends nothing", async () => {
  const remote = makeHost({ ...LOCAL, venue: "frontend", venue_runtime: { state: "running", phase: "idle" } });
  await remote.host.initialize();
  remote.host.rewindTo("t-1", "first question");
  assert.match(remote.of("notice").at(-1).text, /^cannot rewind a remote session/);
  assert.equal(remote.of("rewindPending").length, 0);

  const ctx = makeHost(LOCAL, {
    "session.truncate": () => {
      throw new Error("turn not found");
    },
  });
  await ctx.host.initialize();
  ctx.host.rewindTo("/help", "/help");
  assert.match(ctx.of("notice").at(-1).text, /^cannot rewind: this turn|^cannot rewind to a slash command/);
  ctx.host.rewindTo("t-2", "second question");
  await ctx.host.send("second, edited");
  assert.equal(ctx.of("error").at(-1).message, "rewind failed (nothing was cut or sent): turn not found");
  assert.equal(ctx.of("restoreDraft").at(-1).text, "second, edited");
  assert.ok(!ctx.methods().includes("send_message"));
});

test("/btw answers while a turn runs and is not a turn", async () => {
  const ctx = makeHost(LOCAL, { "session.side_question": (p) => ({ answer: `side: ${p.question}` }) });
  await ctx.host.initialize();
  ctx.bridge.inFlight = 1;
  await ctx.host.send("/btw what was the file name?");
  assert.deepEqual(ctx.card(), {
    type: "slashOutput",
    sessionId: "s-1",
    command: "/btw what was the file name?",
    lines: [{ kind: "info", text: "side: what was the file name?" }],
  });
  assert.ok(!ctx.methods().includes("send_message") && !ctx.methods().includes("session.queue_remote"));
  ctx.bridge.inFlight = 0;
  await ctx.host.send("/btw");
  assert.match(ctx.card().lines[0].text, /^usage: \/btw/);
});

test("/catalog searches the science catalogue through catalog_search", async () => {
  const requests = [];
  const ctx = makeHost(LOCAL, {
    catalog_search: (params) => {
      requests.push(params);
      if (params.q === "seismic") {
        return {
          project_id: "project-a",
          query: "seismic",
          results: [{
            s3_key: "project-a/reads/seismic.txt",
            state: "COMPLETE",
            detected_modality: "text",
            relevance_score: 0.875,
            summary: "Seismic event summary",
          }],
          total: 1,
        };
      }
      return { project_id: "project-a", query: params.q, results: [], total: 0 };
    },
  });
  await ctx.host.initialize();

  await ctx.host.send("/catalog seismic");
  assert.deepEqual(requests, [{ q: "seismic" }]);
  assert.match(ctx.card().lines[0].text, /Catalog search q="seismic" project=project-a/);
  assert.match(ctx.card().lines[1].text, /project-a\/reads\/seismic\.txt/);
  assert.match(ctx.card().lines[1].text, /Seismic event summary/);

  await ctx.host.send("/catalog absent");
  assert.deepEqual(requests, [{ q: "seismic" }, { q: "absent" }]);
  assert.equal(ctx.card().lines[1].text, "(no catalog assets match)");
  assert.ok(!ctx.methods().includes("send_message"));
});

test("quota reports caller units through the bridge", async () => {
  const replies = [
    {
      user_id: "caller-a",
      cpu_process: { current: 3, limit: 4 },
      disk_bytes: { current: 5, limit: 4 },
    },
    new Error("backend unavailable"),
  ];
  const ctx = makeHost(LOCAL, {
    "quota.units": () => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  await ctx.host.initialize();
  assert.ok(ctx.of("slashCatalog").at(-1).commands.some((command) => command.name === "quota"));

  await ctx.host.send("/quota");
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "quota — caller-a\n⚠ cpu process  · 3/4\n⛔ disk bytes   · 5/4",
  }]);

  await ctx.host.send("/quota");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "quota: backend unavailable" }]);
  assert.deepEqual(ctx.bridge.calls.filter(([method]) => method === "quota.units"), [
    ["quota.units", {}, 15_000],
    ["quota.units", {}, 15_000],
  ]);
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
  assert.ok(!ctx.methods().includes("send_message"));
});

test("/bg lists `!` commands with status and time; /explain and /palette", async () => {
  const ctx = makeHost(LOCAL, {
    explain: (p) => (p.error_id === "auth.forbidden" ? { found: true, cause: "no grant", remediation: "ask an owner", exit_code: 3, retryable: false } : { found: false }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/bg");
  assert.match(ctx.card().lines[0].text, /^no background work/);
  ctx.posts.length = 0;
  await ctx.host.send("!make test");
  await ctx.host.send("/bg");
  assert.equal(ctx.card().lines[0].text, "background work (1):\nfailed    shell 3s  make test  — exit 1");
  await ctx.host.send("/explain auth.forbidden");
  assert.equal(ctx.card().lines[0].text, "explain auth.forbidden\n  cause: no grant\n  fix: ask an owner\n  exit 3 · retryable no");
  await ctx.host.send("/explain nope.nope");
  assert.equal(ctx.card().lines[0].text, "explain nope.nope: unknown error id — r4 explain --list");
  await ctx.host.send("/palette");
  assert.equal(ctx.palettes, 1);
});

test("/files upload uses the project files.upload RPC and console formatting", async () => {
  const ctx = makeHost(LOCAL, {
    "files.upload": () => ({ ok: true, key: "docs/report.pdf", bucket: "project-files", size: 1234, uri: "s3://project-files/docs/report.pdf" }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/files upload ./report.pdf");
  assert.deepEqual(
    ctx.bridge.calls.find(([method]) => method === "files.upload"),
    ["files.upload", { path: "./report.pdf" }, 120_000],
  );
  assert.deepEqual(ctx.card().lines, [{
    kind: "info",
    text: "files upload ✓ docs/report.pdf [project-files] 1234 B\n  uri: s3://project-files/docs/report.pdf",
  }]);
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("/files upload accepts an optional key and download confirms the returned key and dest", async () => {
  const ctx = makeHost(LOCAL, {
    "files.upload": () => ({ ok: true, key: "chosen-key" }),
    "files.download": () => ({ ok: true, key: "confirmed-key", dest: "downloads/confirmed.txt" }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/files upload ./report.pdf chosen-key");
  assert.deepEqual(
    ctx.bridge.calls.find(([method]) => method === "files.upload"),
    ["files.upload", { path: "./report.pdf", key: "chosen-key" }, 120_000],
  );
  assert.equal(ctx.card().lines[0].text, "files upload ✓ chosen-key");
  await ctx.host.send("/files download chosen-key downloads/report.txt");
  assert.deepEqual(
    ctx.bridge.calls.find(([method]) => method === "files.download"),
    ["files.download", { key: "chosen-key", dest: "downloads/report.txt" }, 120_000],
  );
  assert.equal(ctx.card().lines[0].text, "files download ✓ confirmed-key → downloads/confirmed.txt");
});

test("/files reports usage and named RPC failures without rejecting", async () => {
  const ctx = makeHost(LOCAL, {
    "files.upload": () => { throw new Error("gateway denied"); },
    "files.download": () => { throw new Error("object missing"); },
  });
  await ctx.host.initialize();
  await ctx.host.send("/files");
  assert.equal(ctx.card().lines[0].kind, "error");
  assert.match(ctx.card().lines[0].text, /^files — gateway file transfer:\n  \/files upload <path> \[key\]/);
  await ctx.host.send("/files upload");
  assert.equal(ctx.card().lines[0].text, "files upload: give a local path — /files upload <path> [key]");
  await ctx.host.send("/files download only-a-key");
  assert.equal(ctx.card().lines[0].text, "files download: give the object key and a local destination — /files download <key> <dest>");
  await ctx.host.send("/files upload ./report.pdf");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files upload failed: gateway denied" }]);
  await ctx.host.send("/files download a-key ./report.pdf");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files download failed: object missing" }]);
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("/files upload sends single-file bucket uploads through files.upload", async () => {
  const ctx = makeHost(LOCAL, {
    "files.upload": (params) => ({
      key: params.key ?? "demo/report.pdf",
      bucket: params.bucket,
      uri: `s3://${params.bucket}/${params.key ?? "demo/report.pdf"}`,
      size: 42,
    }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/files upload ./report.pdf --bucket my-bucket");
  let at = ctx.methods().lastIndexOf("files.upload");
  assert.deepEqual(ctx.bridge.calls[at], ["files.upload", { path: "./report.pdf", bucket: "my-bucket" }, 120_000]);
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "files upload ✓ demo/report.pdf [my-bucket] 42 B\n  uri: s3://my-bucket/demo/report.pdf" }]);
  await ctx.host.send("/files upload ./report.pdf reports/final.pdf --bucket=my-bucket");
  at = ctx.methods().lastIndexOf("files.upload");
  assert.deepEqual(ctx.bridge.calls[at], ["files.upload", { path: "./report.pdf", key: "reports/final.pdf", bucket: "my-bucket" }, 120_000]);
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "files upload ✓ reports/final.pdf [my-bucket] 42 B\n  uri: s3://my-bucket/reports/final.pdf" }]);
});

test("/files rejects incomplete or recursive bucket uploads and lists bucket objects", async () => {
  const ctx = makeHost(LOCAL, {
    "files.list": () => ({ ok: true, bucket: "my-bucket", prefix: "runs/", objects: [
      { key: "runs/a.txt", size: 12, last_modified: "2026-01-01T00:00:00Z" },
      { key: "runs/b.txt", size: 34, etag: "abc" },
    ] }),
  });
  await ctx.host.initialize();
  await ctx.host.send("/files upload ./report.pdf --bucket");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files upload: name the bucket — /files upload <path> [key] --bucket <bucket>" }]);
  await ctx.host.send("/files upload ./report.pdf --bucket=");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files upload: name the bucket — /files upload <path> [key] --bucket <bucket>" }]);
  await ctx.host.send("/files upload ./report.pdf --bucket my-bucket -r");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files upload: recursive bucket upload is not available in VS Code yet" }]);
  await ctx.host.send("/files upload ./report.pdf -r");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files upload: recursive bucket upload is not available in VS Code yet" }]);
  await ctx.host.send("/files list --bucket my-bucket --prefix runs/");
  assert.deepEqual(ctx.bridge.calls.find(([method]) => method === "files.list"), ["files.list", { bucket: "my-bucket", prefix: "runs/" }, 120_000]);
  assert.equal(ctx.card().lines[0].text, "files list my-bucket (2 object(s))");
  assert.equal(ctx.card().lines[1].text, "runs/a.txt\n  size: 12 · last_modified: 2026-01-01T00:00:00Z");
  assert.equal(ctx.card().lines[2].text, "runs/b.txt\n  size: 34 · etag: abc");
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("/files list handles empty listings, missing buckets and RPC failures as chat lines", async () => {
  const ctx = makeHost(LOCAL, {
    "files.list": (params) => {
      if (params.bucket === "broken") throw new Error("gateway unavailable");
      return { ok: true, bucket: params.bucket, prefix: params.prefix, objects: [] };
    },
  });
  await ctx.host.initialize();
  await ctx.host.send("/files list --bucket empty-bucket");
  assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "files list empty-bucket (0 object(s))" }]);
  await ctx.host.send("/files list");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files list: name the bucket — /files list --bucket <bucket> [--prefix P]" }]);
  await ctx.host.send("/files list --bucket broken");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "files list failed: gateway unavailable" }]);
  assert.equal(ctx.methods().filter((method) => method === "files.list").length, 2);
  assert.ok(!ctx.methods().includes("dispatch_slash_command"));
});

test("/infra keeps its sections and charts changing live load without sampling failures", async () => {
  const responses = [
    {
      dashboard: {
        readiness: { ready: true },
        endpoints: [
          { id: "ep-busy", model: "m", status: "starting", backend: "slurm", location: "node:1" },
          { id: "ep-ready", model: "m", status: "ready", backend: "slurm", location: "node:2" },
        ],
        jobs: [{ id: "job-run", type: "train", status: "running", attempts: 1 }],
      },
    },
    new Error("dashboard unavailable"),
    { dashboard: { readiness: { ready: true }, endpoints: [], jobs: [] } },
    {
      dashboard: {
        readiness: { ready: true },
        endpoints: [{ id: "ep-ready", model: "m", status: "ready", backend: "slurm", location: "node:2" }],
        jobs: [{ id: "job-pending", type: "train", status: "pending", attempts: 0 }],
      },
    },
  ];
  const ctx = makeHost(LOCAL, {
    get_backend_dashboard: () => {
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  });
  await ctx.host.initialize();

  await ctx.host.send("/infra");
  assert.match(ctx.card().lines[0].text, /^backend ready · project default · gateway -\n\nendpoints \(2\) — \/endpoint down <id>:\n/);
  assert.match(ctx.card().lines[0].text, /\n\njobs \(1\) — \/job describe\|cancel\|retry <id>:\n  job-run · train · running · ×1$/);
  assert.equal(ctx.card().lines[1].text, "load ▁");

  await ctx.host.send("/infra");
  assert.deepEqual(ctx.card().lines, [{ kind: "error", text: "infra: dashboard unavailable" }]);

  await ctx.host.send("/infra");
  assert.equal(ctx.card().lines[1].text, "load █▁");
  await ctx.host.send("/infra");
  assert.equal(ctx.card().lines[1].text, "load █▁▅");
  assert.equal(responses.length, 0);
});

test("/infra counts queued jobs as live load", async () => {
  const responses = [
    { dashboard: { jobs: [{ status: "queued" }], endpoints: [] } },
    { dashboard: { jobs: [], endpoints: [] } },
  ];
  const ctx = makeHost(LOCAL, { get_backend_dashboard: () => responses.shift() });
  await ctx.host.initialize();
  await ctx.host.send("/infra");
  await ctx.host.send("/infra");
  assert.equal(ctx.card().lines[1].text, "load █▁");
  assert.equal(responses.length, 0);
});

test("/infra renders an empty dashboard as zero load", async () => {
  const ctx = makeHost(LOCAL, { get_backend_dashboard: () => ({}) });
  await ctx.host.initialize();
  await ctx.host.send("/infra");
  assert.equal(ctx.card().lines[0].text, "backend not ready · project default · gateway -\n\nendpoints: none running\n\njobs: none recent");
  assert.equal(ctx.card().lines[1].text, "load ▁");
});

test("/infra retains only the latest 24 load samples", async () => {
  let dashboardCalls = 0;
  const ctx = makeHost(LOCAL, {
    get_backend_dashboard: () => {
      dashboardCalls += 1;
      return { dashboard: { jobs: dashboardCalls <= 2 ? [{ status: "pending" }] : [], endpoints: [] } };
    },
  });
  await ctx.host.initialize();
  for (let i = 0; i < 26; i += 1) await ctx.host.send("/infra");
  assert.equal(dashboardCalls, 26);
  assert.equal(ctx.card().lines[1].text, `load ${"▁".repeat(24)}`);
});
