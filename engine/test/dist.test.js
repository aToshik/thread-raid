// Смоук-тест собранных файлов: тот же полный матч, что и из исходников, даёт тот же результат.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as src from '../src/index.js';

function play(api) {
  const T = Date.UTC(2026, 11, 4);
  let s = api.createMatch({ matchId: 'dist', leaderId: '1', now: T });
  s = api.reduce(s, { type: 'JOIN', userId: '1', name: 'A', arch: 'BLADE' }, T).state;
  s = api.reduce(s, { type: 'JOIN', userId: '2', name: 'B', arch: 'SPARK' }, T).state;
  s = api.reduce(s, { type: 'START', userId: '1' }, T).state;
  while (s.phase !== 'SUMMARY') s = api.checkDeadlines(s, s.deadline).state;
  return { s, html: api.renderBoardHtml(api.buildBoardViewModel(s)).text };
}

test('dist/threadraid-engine.mjs совпадает с исходниками', async () => {
  const dist = await import('../dist/threadraid-engine.mjs');
  assert.deepEqual(Object.keys(dist).sort(), Object.keys(src).sort());
  assert.deepEqual(play(dist), play(src));
});

test('dist/threadraid-engine.js работает как обычный скрипт в голом V8-контексте', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../dist/threadraid-engine.js', import.meta.url), 'utf8'), ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(play(ctx.ThreadRaid))), JSON.parse(JSON.stringify(play(src))));
});
