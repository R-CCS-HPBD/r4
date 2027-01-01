// Native workflow result manifests share the console's bounded card rows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith('.ts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), 'utf8'), { mode: 'transform' }),
      };
    }
    return nextLoad(specifier, context);
  },
});
const { wfResultsRows } = await import('../webview-ui/src/lib/mgmt-card-format.ts');

const SHA = 'a'.repeat(64);
const LEGACY = {
  execution_id: 'exec-legacy',
  status: 'succeeded',
  artifacts: ['artifact.json'],
  outputs: ['stdout.log'],
};
const LEGACY_ROWS = [
  { key: 'execution', value: 'exec-legacy' },
  { key: 'status', value: 'succeeded' },
  { key: 'artifacts', value: '1 item(s)' },
  { key: 'outputs', value: '1 item(s)' },
];

function manifest(schemaVersion = '1.0', count = 1) {
  return {
    schema_version: schemaVersion,
    execution_id: 'exec-native',
    outputs: Array.from({ length: count }, (_, index) => ({
      bucket: 'results',
      key: `runs/${index + 1}.csv`,
    })),
  };
}

function values(payload, key) {
  return wfResultsRows(payload).filter((row) => row.key === key).map((row) => row.value);
}

test('direct schema 1 and 1.0 manifests render native output details', () => {
  for (const schemaVersion of [1, '1.0']) {
    const payload = {
      ...manifest(schemaVersion),
      outputs: [{
        bucket: 'results',
        key: 'runs/final.csv',
        size_bytes: 128,
        checksum: { algorithm: 'sha256', value: SHA, state: 'verified' },
      }],
    };
    assert.deepEqual(wfResultsRows(payload), [
      { key: 'execution', value: 'exec-native' },
      { key: 'manifest schema', value: String(schemaVersion) },
      { key: 'output 1', value: 'results/runs/final.csv' },
      { key: 'size', value: '128 bytes' },
      { key: 'sha256', value: SHA },
      { key: 'verification', value: 'verified' },
    ]);
    assert.equal(values(payload, 'output 1')[0].startsWith('http'), false);
  }
});

test('a result_manifest sibling follows the unchanged legacy rows', () => {
  const payload = { ...LEGACY, result_manifest: manifest() };
  assert.deepEqual(wfResultsRows(payload), [
    ...LEGACY_ROWS,
    { key: 'manifest execution', value: 'exec-native' },
    { key: 'manifest schema', value: '1.0' },
    { key: 'output 1', value: 'results/runs/1.csv' },
  ]);
});

test('native outputs are bounded and the hidden count includes other pages', () => {
  for (const payload of [manifest('1.0', 13), { ...LEGACY, result_manifest: manifest('1.0', 13) }]) {
    assert.deepEqual(values(payload, 'output 10'), ['results/runs/10.csv']);
    assert.deepEqual(values(payload, 'output 11'), []);
    assert.deepEqual(values(payload, 'more outputs'), ['3 not shown']);
  }
  assert.deepEqual(values(manifest('1.0', 10), 'more outputs'), []);
  assert.deepEqual(values({ ...manifest('1.0', 10), outputs_total: 250 }, 'more outputs'), ['240 not shown']);
});

test('size formatting accepts the native size aliases, including zero', () => {
  const payload = {
    ...manifest(),
    outputs: [
      { bucket: 'results', key: 'large.bin', size_bytes: 2048 },
      { bucket: 'results', key: 'empty.bin', size: 0 },
      { bucket: 'results', key: 'unknown.bin', size_bytes: null },
    ],
  };
  assert.deepEqual(values(payload, 'size'), ['2048 bytes', '0 bytes']);
});

test('an absent or unusable manifest leaves exactly the legacy rows', () => {
  for (const extra of [
    {},
    { result_manifest: null },
    { result_manifest: 'not an object' },
    { result_manifest: {} },
    { result_manifest: { schema_version: 1 } },
  ]) {
    assert.deepEqual(wfResultsRows({ ...LEGACY, ...extra }), LEGACY_ROWS);
  }
});
