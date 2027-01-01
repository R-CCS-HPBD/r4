// Native /work run accepts the console's inline workflow parameters.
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

const { WorkVerbs } = await import('../src/bridge/work-verbs.ts');
const emptySchema = { type: 'object', properties: {} };

function harness(parameterSchema = emptySchema) {
  const calls = [];
  const outputs = [];
  const drafts = [];
  const verbs = new WorkVerbs({
    async request(method, params) {
      calls.push([method, params]);
      if (method === 'workflow.package') {
        return { workflow_name: params.workflow_name, parameter_schema: parameterSchema };
      }
      if (method === 'workflow.run') return { execution_id: 'ex-1', status: 'queued' };
      throw new Error(`unexpected bridge request: ${method}`);
    },
    output(command, lines) {
      outputs.push({ command, lines });
    },
    draft(text) {
      drafts.push(text);
    },
  });
  return { verbs, calls, outputs, drafts };
}

test('repeated --param values reach workflow.run and preserve queued output', async () => {
  const h = harness();
  const args = 'run example-track --param threshold=0.8 --param mode=fast';

  await h.verbs.work(args);

  assert.deepEqual(h.calls, [
    ['workflow.package', { workflow_name: 'example-track' }],
    ['workflow.run', {
      workflow_name: 'example-track',
      parameters: { threshold: '0.8', mode: 'fast' },
      wait: false,
    }],
  ]);
  assert.deepEqual(h.outputs, [{
    command: `/work ${args}`,
    lines: [{ kind: 'info', text: '▶ example-track → ex-1 · queued' }],
  }]);
  assert.deepEqual(h.drafts, []);
});

test('versioned references stay intact and inline values override JSON values', async () => {
  const h = harness();

  await h.verbs.work(`run relax@1.2.0 --params-json '{"threshold":0.5,"mode":"slow"}' --param mode=fast`);

  assert.deepEqual(h.calls, [
    ['workflow.package', { workflow_name: 'relax@1.2.0' }],
    ['workflow.run', {
      workflow_name: 'relax@1.2.0',
      parameters: { threshold: 0.5, mode: 'fast' },
      wait: false,
    }],
  ]);
  assert.deepEqual(h.outputs[0].lines, [{ kind: 'info', text: '▶ relax@1.2.0 → ex-1 · queued' }]);
});

test('a parameterless run still sends an empty parameter object', async () => {
  const h = harness();

  await h.verbs.work('run example-track');

  assert.deepEqual(h.calls[1], ['workflow.run', {
    workflow_name: 'example-track',
    parameters: {},
    wait: false,
  }]);
});

test('malformed, incomplete, and unknown run arguments print usage without any bridge request', async (t) => {
  const cases = [
    ['run demo --param', /--param requires a value/],
    ['run demo --params-json', /--params-json requires a value/],
    ['run demo --param --params-json {}', /--param requires a value/],
    ['run demo --param threshold', /--param requires KEY=VALUE/],
    ['run demo --param =0.8', /--param requires KEY=VALUE/],
    ['run demo --params-json {"threshold":', /--params-json must be a valid JSON object/],
    ['run demo --params-json ["threshold"]', /--params-json must be a valid JSON object/],
    ['run demo --params-json null', /--params-json must be a valid JSON object/],
    ['run demo --wait', /unknown run option --wait/],
    ['run demo extra', /unexpected run argument extra/],
  ];

  for (const [args, reason] of cases) {
    await t.test(args, async () => {
      const h = harness();
      await h.verbs.work(args);

      assert.deepEqual(h.calls, []);
      assert.equal(h.outputs.length, 1);
      assert.equal(h.outputs[0].command, `/work ${args}`);
      assert.equal(h.outputs[0].lines.length, 1);
      assert.equal(h.outputs[0].lines[0].kind, 'error');
      assert.match(h.outputs[0].lines[0].text, /^usage: \/work run <workflow>/);
      assert.match(h.outputs[0].lines[0].text, reason);
      assert.deepEqual(h.drafts, []);
    });
  }
});

test('required-schema drafting remains unchanged', async () => {
  const requiredSchema = {
    type: 'object',
    properties: { video: { type: 'string' } },
    required: ['video'],
  };
  const h = harness(requiredSchema);

  await h.verbs.work('run example-track@2.0.0');

  assert.deepEqual(h.calls, [['workflow.package', { workflow_name: 'example-track@2.0.0' }]]);
  assert.deepEqual(h.drafts, ['/workflow trigger example-track@2.0.0 --param video=']);
  assert.deepEqual(h.outputs, [{
    command: '/work run example-track@2.0.0',
    lines: [{ kind: 'info', text: 'example-track@2.0.0 needs 1 value(s): the trigger line is in the composer — fill it and send' }],
  }]);
});
