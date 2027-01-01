// Pure chat projection for the bridge's three governance overview sections.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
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

const { governanceOverviewLines } = await import('../src/bridge/governance-overview.ts');
const sourceUrl = new URL('../src/bridge/governance-overview.ts', import.meta.url);

function texts(lines) {
  return lines.map((line) => line.text);
}

test('governance overview renders the real records, quotas, and rows shapes with every field', () => {
  const lines = governanceOverviewLines({
    ownership: {
      records: [{ resource_type: 'model', resource_id: 'model-1', owner_id: 'alice', tier: 'project' }],
    },
    quotas: {
      quotas: [{
        resource_type: 'endpoint',
        resource_id: 'endpoint-1',
        tier: 'project',
        max_count: 4,
        warn_count: 3,
        current_count: 2,
      }],
    },
    audit: {
      rows: [{ timestamp: '2026-01-02T03:04:05Z', actor: 'alice', action: 'read', detail: 'allowed' }],
    },
  });
  assert.deepEqual(lines, [
    { kind: 'info', text: 'Ownership (1)' },
    { kind: 'info', text: '  resource_type=model · resource_id=model-1 · owner_id=alice · tier=project' },
    { kind: 'info', text: 'Quotas (1)' },
    { kind: 'info', text: '  resource_type=endpoint · resource_id=endpoint-1 · tier=project · max_count=4 · warn_count=3 · current_count=2' },
    { kind: 'info', text: 'Recent audit (1)' },
    { kind: 'info', text: '  timestamp=2026-01-02T03:04:05Z · actor=alice · action=read · detail=allowed' },
  ]);
});

test('governance overview tolerates legacy ownership aliases, quota aliases, audit events, and direct arrays', () => {
  for (const alias of ['records', 'entries', 'ownership']) {
    const lines = governanceOverviewLines({
      ownership: { [alias]: [{ resource_type: 'dataset', resource_id: 'data-1', owner: 'bob', tier: 'user' }] },
      quotas: { quotas: [{ resource_type: 'model', limit: 8, warn_count: 6, current: 1 }] },
      audit: { events: [{ timestamp: 'then', actor: 'bob', action: 'share', detail: 'granted' }] },
    });
    assert.match(lines[1].text, /owner=bob/);
    assert.match(lines[3].text, /limit=8 .*current=1/);
    assert.match(lines[5].text, /action=share/);
  }
  const legacyFields = governanceOverviewLines({
    ownership: { entries: [{ type: 'model', id: 'm1', owner: 'alice' }] },
    quotas: { quotas: [{ project_id: 'p1', resource_type: 'endpoint', max: 4, current: 2 }] },
    audit: { events: [{ created_at: 'now', user_id: 'alice', event: 'read', detail: 'ok' }] },
  });
  assert.equal(legacyFields[1].text, '  type=model · id=m1 · owner=alice');
  assert.equal(legacyFields[3].text, '  project_id=p1 · resource_type=endpoint · max=4 · current=2');
  assert.equal(legacyFields[5].text, '  created_at=now · user_id=alice · event=read · detail=ok');
  const direct = governanceOverviewLines({
    ownership: [{ resource_id: 'direct-owner' }],
    quotas: [{ resource_id: 'direct-quota', max: 2 }],
    audit: [{ action: 'direct-audit' }],
  });
  assert.match(direct[1].text, /resource_id=direct-owner/);
  assert.match(direct[3].text, /max=2/);
  assert.match(direct[5].text, /action=direct-audit/);
});

test('governance overview says when each valid section is empty', () => {
  assert.deepEqual(governanceOverviewLines({
    ownership: { records: [] },
    quotas: { quotas: [] },
    audit: { rows: [] },
  }), [
    { kind: 'info', text: 'Ownership: empty' },
    { kind: 'info', text: 'Quotas: empty' },
    { kind: 'info', text: 'Recent audit: empty' },
  ]);
});

test('governance overview renders only the first 15 rows of each section', () => {
  const ownership = Array.from({ length: 17 }, (_, index) => ({ resource_id: `ownership-${index}` }));
  const quotas = Array.from({ length: 16 }, (_, index) => ({ resource_id: `quota-${index}` }));
  const audit = Array.from({ length: 18 }, (_, index) => ({ action: `audit-${index}` }));
  const lines = governanceOverviewLines({
    ownership: { records: ownership },
    quotas: { quotas },
    audit: { rows: audit },
  });
  const output = texts(lines);
  assert.equal(lines.filter((line) => line.text.startsWith('  ')).length, 45);
  assert.equal(output[0], 'Ownership (showing first 15 of 17)');
  assert.equal(output[16], 'Quotas (showing first 15 of 16)');
  assert.equal(output[32], 'Recent audit (showing first 15 of 18)');
  for (const [name, last] of [['ownership', 17], ['quota', 16], ['audit', 18]]) {
    assert.ok(output.some((text) => text.includes(`${name}-14`)));
    for (let index = 15; index < last; index += 1) {
      assert.ok(!output.some((text) => text.includes(`${name}-${index}`)));
    }
  }
});

test('governance overview clips long fields and collapses multiline values to bounded lines', () => {
  const long = 'x'.repeat(500);
  const lines = governanceOverviewLines({
    ownership: { records: [{ resource_type: long, resource_id: 'id', owner_id: 'owner', tier: 'tier' }] },
    quotas: { quotas: [] },
    audit: { rows: [{ timestamp: 'now', actor: 'actor', action: 'update', detail: `first\nsecond\r\n${long}` }] },
  });
  for (const line of lines) {
    assert.ok(line.text.length <= 400, `unbounded line: ${line.text.length}`);
    assert.doesNotMatch(line.text, /[\r\n\t]/);
  }
  assert.match(lines[1].text, /…/);
  assert.match(lines[4].text, /detail=first second/);
  assert.ok(!lines[4].text.includes(long));
});

test('governance overview shows section errors and malformed sections without hiding valid siblings', () => {
  const lines = governanceOverviewLines({
    ownership: { error: 'ownership denied' },
    quotas: { quotas: 'not-an-array' },
    audit: { events: [{ timestamp: 'now', actor: 'alice', action: 'read', detail: 'ok' }] },
  });
  assert.deepEqual(lines[0], { kind: 'error', text: 'Ownership: ownership denied' });
  assert.deepEqual(lines[1], { kind: 'error', text: 'Quotas: malformed section' });
  assert.deepEqual(lines[2], { kind: 'info', text: 'Recent audit (1)' });
  assert.match(lines[3].text, /actor=alice/);

  const malformedRow = governanceOverviewLines({
    ownership: { entries: [] },
    quotas: { quotas: [null] },
    audit: { rows: [] },
  });
  assert.equal(malformedRow[0].text, 'Ownership: empty');
  assert.deepEqual(malformedRow[1], { kind: 'error', text: 'Quotas: malformed section' });
  assert.equal(malformedRow[2].text, 'Recent audit: empty');

  const sparse = governanceOverviewLines({
    ownership: { records: Array(1) }, quotas: { quotas: [] }, audit: { rows: [] },
  });
  assert.deepEqual(sparse[0], { kind: 'error', text: 'Ownership: malformed section' });
  assert.ok(sparse.every((line) => line && typeof line.text === 'string'));

  const malformedError = governanceOverviewLines({
    ownership: { records: [] }, quotas: { error: {} }, audit: { rows: [] },
  });
  assert.deepEqual(malformedError[1], { kind: 'error', text: 'Quotas: malformed section' });
});

test('governance overview throws a descriptive error for a wholly malformed reply', () => {
  for (const reply of [null, undefined, [], 'bad', 42, {}, {
    ownership: 'bad', quotas: 'bad', audit: 'bad',
  }, {
    ownership: { error: {} }, quotas: { error: null }, audit: { error: [] },
  }]) {
    assert.throws(() => governanceOverviewLines(reply), /governance overview: malformed reply/);
  }
});

test('governance overview is host-independent and registered with test:unit', () => {
  const source = readFileSync(sourceUrl, 'utf8');
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /(?:from\s*['"]vscode['"]|require\(\s*['"]vscode['"]\))/);
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(packageJson.scripts['test:unit'], /test\/governance-overview\.test\.mjs/);
});
