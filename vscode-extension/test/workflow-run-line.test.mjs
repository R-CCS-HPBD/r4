// The workflow definition card shows the console's exact, read-only trigger line.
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

const requiredSchema = {
  type: 'object',
  properties: {
    cif: { type: 'string', description: 'input structure' },
    steps: { type: 'integer', default: 10 },
  },
  required: ['cif'],
};

test('a workflow without parameters gets the bare trigger command', () => {
  const rows = wfDefinitionRows({
    workflow_name: 'noop',
    parameter_schema: { type: 'object', properties: {} },
  });
  assert.deepEqual(rows.run, { command: '/workflow trigger noop', required: 0 });
  assert.match(rows.runHint, /No required parameters/);
  assert.match(rows.runHint, /optional defaults/);
});

test('required values stay placeholders and optional defaults stay out of the command', () => {
  const rows = wfDefinitionRows({ workflow_name: 'relax', parameter_schema: requiredSchema });
  assert.deepEqual(rows.run, { command: '/workflow trigger relax --param cif=', required: 1 });
  assert.doesNotMatch(rows.run.command, /--param steps/);
  assert.match(rows.runHint, /Fill the 1 required value/);
  assert.match(rows.runHint, /after "="/);
  assert.match(rows.runHint, /do not submit empty values/);
});

test('a selected workflow version is pinned in the trigger command', () => {
  const rows = wfDefinitionRows({
    workflow_name: 'relax',
    version: '1.1.0',
    versions: ['1.2.0', '1.1.0'],
    parameter_schema: requiredSchema,
  });
  assert.deepEqual(rows.run, { command: '/workflow trigger relax@1.1.0 --param cif=', required: 1 });
});

test('wf-show renders the run line and its fill-instruction without execution controls', () => {
  const source = readFileSync(path.join(rootDir, 'webview-ui/src/components/MgmtCardRow.tsx'), 'utf8');
  const start = source.indexOf('function WfShowBody');
  const end = source.indexOf('function WfRunBody', start);
  const body = source.slice(start, end);
  assert.match(body, /const \{ header, run, runHint, parameters, graph, graphNote \} = wfDefinitionRows\(payload\);/);
  assert.match(body, /<div className="r4-mgmt-dim">run<\/div>/);
  assert.match(body, /\{run\.command\}/);
  assert.match(body, /\{runHint\}/);
  assert.ok(body.indexOf('{run.command}') < body.indexOf('parameters ({parameters.length})'));
  assert.doesNotMatch(body, /onClick|workflow\.run|workflow\.trigger|draft\(/);
});
