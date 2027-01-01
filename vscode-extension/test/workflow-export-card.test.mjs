// /workflow export is a management card over the companion bridge, not a model turn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'r4-workflow-export-card-'));
const bundle = path.join(outDir, 'workflow-export-card.cjs');
const esbuildBin = path.join(rootDir, 'node_modules', 'esbuild', 'bin', 'esbuild');
const esbuildArgs = [
  'src/bridge/mgmt-cards.ts',
  '--bundle',
  '--platform=node',
  '--format=cjs',
  `--outfile=${bundle}`,
];
if (existsSync(esbuildBin)) {
  execFileSync(esbuildBin, esbuildArgs, { cwd: rootDir, stdio: 'inherit' });
} else {
  execFileSync('bun', ['build', ...esbuildArgs], { cwd: rootDir, stdio: 'inherit' });
}
const { bridgeMgmtCard } = createRequire(import.meta.url)(bundle);
const { acpCardMethod, buildMgmtCardParams, MGMT_CARD_QUERY_MAP } =
  await import('../src/mgmt-card-map.ts');
const { resolveMgmtVerb } = await import('../webview-ui/src/lib/mgmt-slash.ts');
process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));

const QUERY = { requestId: 'req-export', sessionId: 'session-1', kind: 'wf-export', arg: 'example-track' };

test('/workflow export NAME routes to workflow.export with workflow_name', () => {
  assert.deepEqual(resolveMgmtVerb('/workflow export example-track'), {
    kind: 'wf-export',
    arg: 'example-track',
  });
  assert.deepEqual(MGMT_CARD_QUERY_MAP['wf-export'], {
    method: 'workflow.export',
    argParam: 'workflow_name',
  });
  assert.deepEqual(buildMgmtCardParams('wf-export', 'example-track'), { workflow_name: 'example-track' });
  assert.throws(() => acpCardMethod('wf-export'), /r4\.agent\.backend/);
});

test('the export card returns the bridge payload without a model request', async () => {
  const calls = [];
  const payload = {
    ok: true,
    workflow_name: 'example-track',
    path: '/work/example-track.zip',
    files: 4,
    excluded: 1,
  };
  const card = await bridgeMgmtCard(async (method, params, timeoutMs) => {
    calls.push({ method, params, timeoutMs });
    return payload;
  }, QUERY);

  assert.deepEqual(calls, [{
    method: 'workflow.export',
    params: { workflow_name: 'example-track' },
    timeoutMs: 30_000,
  }]);
  assert.equal(card.type, 'mgmtCard');
  assert.equal(card.kind, 'wf-export');
  assert.equal(card.status, 'ok');
  assert.deepEqual(card.payload, payload);
});

test('a missing export name is a card argument error and makes no request', async () => {
  assert.deepEqual(resolveMgmtVerb('/workflow export'), { kind: 'wf-export' });
  const calls = [];
  const card = await bridgeMgmtCard(async (...args) => {
    calls.push(args);
    return {};
  }, { ...QUERY, arg: undefined });

  assert.deepEqual(calls, []);
  assert.equal(card.kind, 'wf-export');
  assert.equal(card.status, 'error');
  assert.match(card.error, /wf-export needs an argument \(workflow_name\)/);
});

test('an export failure remains an error card', async () => {
  const card = await bridgeMgmtCard(async () => {
    throw new Error('export destination is not writable');
  }, QUERY);

  assert.equal(card.kind, 'wf-export');
  assert.equal(card.status, 'error');
  assert.equal(card.error, 'export destination is not writable');
  assert.equal(card.payload, undefined);
});
