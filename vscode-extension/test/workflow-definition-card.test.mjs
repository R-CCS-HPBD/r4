// The workflow definition card formats the describe payload without VS Code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
const { wfDefinitionRows } = await import('../webview-ui/src/lib/mgmt-card-format.ts');

const describe = {
  workflow_name: 'example-track',
  version: '1.2.0',
  description: 'Track objects in a video',
  parameter_schema: {
    type: 'object',
    properties: {
      video: { type: 'string', description: 'Video to process' },
      retries: { type: 'integer', default: 3, description: 'Retry count' },
      label: { type: 'string' },
    },
    required: ['video'],
  },
  steps: [
    { name: 'prepare' },
    { name: 'track', depends_on: ['prepare'] },
    { name: 'report', depends_on: ['prepare', 'track'] },
  ],
};

test('wf-show formats required and optional schema parameters and graph edges', () => {
  const rows = wfDefinitionRows({ workflow_name: describe.workflow_name, describe });

  assert.deepEqual(rows.header, [
    { key: 'workflow', value: 'example-track' },
    { key: 'version', value: '1.2.0' },
    { key: 'description', value: 'Track objects in a video' },
  ]);
  assert.deepEqual(rows.parameters, [
    { key: 'video', value: 'string · required · no default · Video to process' },
    { key: 'retries', value: 'integer · optional · default: 3 · Retry count' },
    { key: 'label', value: 'string · optional · no default' },
  ]);
  assert.deepEqual(rows.graph, [
    { key: 'prepare', value: 'root' },
    { key: 'track', value: 'after prepare' },
    { key: 'report', value: 'after prepare, track' },
  ]);
  assert.equal(rows.graphNote, '');
});

test('the formatter accepts the flat workflow_describe bridge payload', () => {
  const rows = wfDefinitionRows(describe);
  assert.equal(rows.header[0].value, 'example-track');
  assert.equal(rows.parameters.length, 3);
  assert.deepEqual(rows.graph[2], { key: 'report', value: 'after prepare, track' });
});

test('the graph is honest when no dependencies are declared', () => {
  const rows = wfDefinitionRows({
    steps: [{ name: 'one' }, { name: 'two' }],
  });

  assert.deepEqual(rows.graph, [
    { key: 'one', value: 'root' },
    { key: 'two', value: 'root' },
  ]);
  assert.equal(rows.graphNote, 'no dependencies declared · declaration order');
  assert.deepEqual(rows.parameters, []);
});

test('explicit empty dependency lists are not called declaration order', () => {
  const rows = wfDefinitionRows({ steps: [{ name: 'one', depends_on: [] }] });
  assert.equal(rows.graphNote, 'no dependency edges declared');
});

test('wf-show uses the pure formatter and keeps workflow_describe', () => {
  const cardSource = readFileSync(path.join(rootDir, 'webview-ui/src/components/MgmtCardRow.tsx'), 'utf8');
  assert.match(cardSource, /wfDefinitionRows\(payload\)/);
  assert.match(cardSource, /parameters\.map/);
  assert.match(cardSource, /graph\.map/);
  assert.match(cardSource, /no parameters declared/);
  assert.match(cardSource, /graphNote/);

  const querySource = readFileSync(path.join(rootDir, 'src/mgmt-card-map.ts'), 'utf8');
  assert.match(querySource, /"wf-show": \{ method: "workflow_describe"/);
});

test('parity evidence records the formatter without claiming execution parity', () => {
  const matrix = JSON.parse(readFileSync(path.join(rootDir, 'parity/console-parity.json'), 'utf8'));
  const row = matrix.rows.find((entry) => entry.id === 'interaction:workflow-definition-card');
  assert.equal(row.status, 'partial');
  assert.match(row.evidence, /MgmtCardRow\.tsx$/);
  assert.match(row.note, /parameter types/);
  assert.match(row.note, /workflow-definition-card\.test\.mjs/);
  assert.match(row.note, /run line/);
  assert.match(row.note, /execution/);
});
