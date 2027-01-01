// A successful workflow definition card navigates to Studio without running it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'r4-workflow-definition-open-'));
const componentPath = path.join(rootDir, 'webview-ui/src/components/MgmtCardRow.tsx');
const bundlePath = path.join(outDir, 'MgmtCardRow.mjs');
process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));

// Use the extension's normal transpiler when available, with the repository's
// source-only Bun fallback. No bundle is needed: the two imports are stubbed
// below so this test also runs without optional React dependencies.
const localEsbuild = path.join(rootDir, 'node_modules', 'esbuild', 'bin', 'esbuild');
if (existsSync(localEsbuild)) {
  execFileSync(localEsbuild, [
    componentPath,
    '--loader:.tsx=tsx',
    '--jsx=automatic',
    '--format=esm',
    `--outfile=${bundlePath}`,
  ], { cwd: rootDir, stdio: 'pipe' });
} else {
  execFileSync('bun', ['build', componentPath, '--no-bundle', '--outfile', bundlePath], {
    cwd: rootDir,
    stdio: 'pipe',
  });
}

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const jsxStubUrl = moduleUrl(`
  export const Fragment = 'fragment';
  export function jsx(type, props) { return { type, props: props ?? {} }; }
  export const jsxs = jsx;
  export const jsxDEV = jsx;
  export function createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children: children.length < 2 ? children[0] : children } };
  }
  export default { createElement };
`);
const formatStubUrl = moduleUrl(`
  export const knowledgeGraphListRows = () => [];
  export const knowledgeInventoryRows = () => ({ nodes: 0, edges: 0, patterns: 0, lessons: 0 });
  export const knowledgeStatusRows = () => [];
  export const loopIterationRows = () => [];
  export const loopListRows = () => ({ rows: [], active: 0, runtime: undefined });
  export const loopStatusRows = () => [];
  export const sessionViewRows = () => [];
  export const statusIcon = () => '';
  export const wfDefinitionRows = () => ({
    header: [], run: { command: '', required: 0 }, runHint: '', parameters: [], graph: [], graphNote: '',
  });
  export const wfDetailSteps = () => ({ header: [], steps: [] });
  export const wfListRows = () => ({ rows: [], total: 0 });
  export const wfResultsRows = () => [];
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime' || specifier === 'react/jsx-dev-runtime') {
      return { url: jsxStubUrl, shortCircuit: true };
    }
    if (specifier === '@/lib/mgmt-card-format') {
      return { url: formatStubUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  default: MgmtCardRow,
  openWorkflowDefinition,
  workflowDefinitionName,
} = await import(pathToFileURL(bundlePath).href);
const transcriptSource = readFileSync(path.join(rootDir, 'webview-ui/src/components/Transcript.tsx'), 'utf8');

function resolveElements(node) {
  if (Array.isArray(node)) return node.map(resolveElements);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return resolveElements(node.type(node.props));
  return {
    ...node,
    props: { ...node.props, children: resolveElements(node.props?.children) },
  };
}

function buttonsIn(node) {
  if (Array.isArray(node)) return node.flatMap(buttonsIn);
  if (!node || typeof node !== 'object') return [];
  const own = node.type === 'button' ? [node] : [];
  return [...own, ...buttonsIn(node.props?.children)];
}

function render(card, onOpenWorkflow = () => {}) {
  return resolveElements(MgmtCardRow({ card, onOpenWorkflow }));
}

function card(kind, status, payload) {
  return { requestId: 'request', kind, status, payload, at: 'now' };
}

test('a successful wf-show card exposes an enabled button whose activation only navigates', () => {
  const events = [];
  const tree = render(card('wf-show', 'ok', { workflow_name: 'relax' }), (name) => {
    openWorkflowDefinition((event) => events.push(event), name);
  });
  const buttons = buttonsIn(tree);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].props.type, 'button');
  assert.equal(buttons[0].props.disabled, undefined);
  assert.equal(buttons[0].props.children, 'Open in Studio');

  buttons[0].props.onClick();
  assert.deepEqual(events, [
    { type: 'ui/tab', tab: 'studio' },
    { type: 'ui/studioPanel', panel: 'executions' },
    { type: 'ui/selectWorkflow', workflowName: 'relax' },
  ]);
  assert.ok(events.every((event) => event.type.startsWith('ui/')));
  assert.doesNotMatch(events.map((event) => event.type).join(' '), /workflow\.(?:run|trigger)/);
  assert.match(transcriptSource, /<MgmtCardRow/);
  assert.match(transcriptSource, /onOpenWorkflow=\{openWorkflow\}/);
  assert.match(transcriptSource, /openWorkflowDefinition\(dispatch, workflowName\)/);
});

test('the control uses the described workflow name and rejects malformed payloads', () => {
  assert.equal(workflowDefinitionName({ workflow_name: 'relax' }), 'relax');
  assert.equal(workflowDefinitionName({ describe: { workflow_name: 'nested' } }), 'nested');
  assert.equal(workflowDefinitionName({ workflow_name: '  relax  ' }), 'relax');
  for (const payload of [
    {},
    { describe: {} },
    { workflow_name: '' },
    { workflow_name: '   ' },
    { workflow_name: null },
    { workflow_name: 42 },
    null,
  ]) {
    assert.equal(workflowDefinitionName(payload), undefined);
    assert.equal(buttonsIn(render(card('wf-show', 'ok', payload), () => {})).length, 0);
  }
});

test('pending, error, and non-wf-show cards keep their read-only paths', () => {
  const open = () => {};
  assert.equal(buttonsIn(render(card('wf-show', 'pending', { workflow_name: 'relax' }), open)).length, 0);
  assert.equal(buttonsIn(render(card('wf-show', 'error', { workflow_name: 'relax' }), open)).length, 0);
  assert.equal(buttonsIn(render(card('wf-run', 'ok', { workflow_name: 'relax' }), open)).length, 0);
});
