/**
 * A3: shared prompt history semantics — JSONL rows, cap 50, full dedup with
 * push-back, atomic tmp+rename, R4_CONFIG_HOME override, tolerant of legacy
 * plain-text rows. Ensures byte-level parity with the v3/tui-js tape.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bundle = await import('./prompt-history.bundle.cjs').then((m) => m.default ?? m);
const { appendPromptHistory, promptHistory, PROMPT_HISTORY_LIMIT, _resetPromptHistoryCache } = bundle;

function freshEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'r4-history-'));
  process.env.R4_CONFIG_HOME = dir;
  _resetPromptHistoryCache();
  return dir;
}

test('empty tape starts empty', () => {
  freshEnv();
  assert.deepEqual(promptHistory(), []);
});

test('append keeps oldest→newest order and persists JSONL rows', () => {
  const dir = freshEnv();
  appendPromptHistory('first prompt');
  appendPromptHistory('second prompt');
  _resetPromptHistoryCache();
  assert.deepEqual(promptHistory(), ['first prompt', 'second prompt']);
  // 1 row per line, JSON string shape.
  const rows = readFileSync(join(dir, 'prompt-history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(rows.length, 2);
  assert.equal(JSON.parse(rows[0]).text, 'first prompt');
});

test('dedup moves the re-typed prompt to the tail (removes all prior copies)', () => {
  freshEnv();
  appendPromptHistory('alpha');
  appendPromptHistory('beta');
  appendPromptHistory('alpha');
  assert.deepEqual(promptHistory(), ['beta', 'alpha']);
});

test('caps at the configured limit', () => {
  freshEnv();
  for (let i = 0; i < PROMPT_HISTORY_LIMIT + 10; i++) appendPromptHistory(`p-${i}`);
  const history = promptHistory();
  assert.equal(history.length, PROMPT_HISTORY_LIMIT);
  assert.equal(history[history.length - 1], `p-${PROMPT_HISTORY_LIMIT + 9}`);
  assert.equal(history[0], 'p-10'); // oldest 10 fell off the tape
});

test('whitespace-only entries skipped; legacy plain-text rows tolerated', () => {
  const dir = freshEnv();
  writeFileSync(join(dir, 'prompt-history.jsonl'), '{"text":"kept"}\nlegacy row\n\n');
  assert.deepEqual(promptHistory(), ['kept', 'legacy row']);
  appendPromptHistory('   ');
  appendPromptHistory('kept');
  assert.deepEqual(promptHistory(), ['legacy row', 'kept']);
});

test('without R4_CONFIG_HOME the tape follows XDG_CONFIG_HOME/r4; HOME stays empty', () => {
  // Hunt item 49 (2026-11-23): this module ignored XDG_CONFIG_HOME and wrote
  // ~/.config/r4 while auth.ts (sources.json) followed XDG.
  const base = mkdtempSync(join(tmpdir(), 'r4-history-xdg-'));
  const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };
  process.env.HOME = join(base, 'sentinel-home');
  process.env.XDG_CONFIG_HOME = join(base, 'xdg');
  process.env.R4_CONFIG_HOME = '';
  _resetPromptHistoryCache();
  try {
    appendPromptHistory('xdg prompt');
    const rows = readFileSync(join(base, 'xdg', 'r4', 'prompt-history.jsonl'), 'utf8');
    assert.equal(JSON.parse(rows.trim()).text, 'xdg prompt');
    assert.equal(existsSync(join(base, 'sentinel-home')), false);
  } finally {
    process.env.HOME = saved.HOME;
    if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.XDG;
  }
});

test('a quoted "~/x" R4_CONFIG_HOME lands under HOME, not in a literal "~" dir', () => {
  // Review 2026-11-23: Python expands "~" (Path.expanduser) and the extension
  // did not, so it wrote ./~/x relative to its cwd.
  const base = mkdtempSync(join(tmpdir(), 'r4-history-tilde-'));
  const saved = { HOME: process.env.HOME, cwd: process.cwd() };
  process.env.HOME = join(base, 'home');
  process.env.R4_CONFIG_HOME = '~/r4x';
  process.chdir(base);
  _resetPromptHistoryCache();
  try {
    appendPromptHistory('tilde prompt');
    const rows = readFileSync(join(base, 'home', 'r4x', 'prompt-history.jsonl'), 'utf8');
    assert.equal(JSON.parse(rows.trim()).text, 'tilde prompt');
    assert.equal(existsSync(join(base, '~')), false);
  } finally {
    process.chdir(saved.cwd);
    process.env.HOME = saved.HOME;
  }
});
