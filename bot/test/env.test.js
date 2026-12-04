import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv, loadEnvFiles, keyHint } from '../adapters/mac/env.mjs';

test('parseEnv: export, кавычки, комментарии, CRLF, BOM, пробелы', () => {
  const t = '﻿# комментарий\r\nexport TELEGRAM_BOT_TOKEN = "123:abc"\r\nANTHROPIC_API_KEY=\'sk-ant-xyz\'  # мой ключ\r\n  GM_MODEL=claude-haiku-5-5\nEMPTY=\nplain value=ignored';
  assert.deepEqual(parseEnv(t), { TELEGRAM_BOT_TOKEN: '123:abc', ANTHROPIC_API_KEY: 'sk-ant-xyz', GM_MODEL: 'claude-haiku-5-5', EMPTY: '' });
});

test('loadEnvFiles: читает все .env вверх по дереву, ключ из tg-game/.env не теряется', () => {
  const root = mkdtempSync(join(tmpdir(), 'tg-'));
  const repo = join(root, 'thread-raid', 'bot');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(root, '.env'), 'TELEGRAM_BOT_TOKEN=1:aaa\nANTHROPIC_API_KEY=sk-ant-secret\n');
  writeFileSync(join(root, 'thread-raid', '.env'), 'TELEGRAM_BOT_TOKEN=2:bbb\nANTHROPIC_API_KEY=\n'); // пустой ключ ближе к репозиторию
  const env = {};
  const r = loadEnvFiles([repo], env);
  assert.equal(r.files.length, 2);
  assert.equal(env.TELEGRAM_BOT_TOKEN, '2:bbb', 'ближайший файл главнее');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-secret', 'пустое значение не затирает ключ из верхнего .env');
  assert.ok(r.loaded.includes('ANTHROPIC_API_KEY'));
  assert.ok(!JSON.stringify(r).includes('secret'), 'значения не попадают в результат для лога');
  const env2 = { ANTHROPIC_API_KEY: '' };
  loadEnvFiles([repo], env2);
  assert.equal(env2.ANTHROPIC_API_KEY, 'sk-ant-secret', 'пустая переменная окружения тоже не мешает');
});

test('keyHint: подсказки без вывода ключа', () => {
  assert.equal(keyHint('sk-ant-api03-abc'), null);
  assert.match(keyHint('sk-ant-abc def'), /пробел/);
  assert.match(keyHint('abc'), /sk-ant-/);
  assert.match(keyHint('sk-ant-“abc'), /непечатные/);
  assert.ok(!keyHint('sk-ant-секрет').includes('секрет'));
});

test('makeScrub: точные значения и шаблоны ключей, заголовки и URL Telegram', async () => {
  const { makeScrub } = await import('../adapters/mac/mask.mjs');
  const scrub = makeScrub(['123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'sk-ant-api03-TESTKEY']);
  const out = scrub(JSON.stringify({
    url: 'https://api.telegram.org/bot123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/getMe',
    h: { 'x-api-key': 'sk-ant-api03-TESTKEY', authorization: 'Bearer abc.def' },
    other: 'sk-ant-api03-OTHERKEYVALUE12345 и 987654321:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  }));
  for (const bad of ['AAAAAAAA', 'TESTKEY', 'OTHERKEY', 'BBBBBBBB', 'abc.def']) assert.ok(!out.includes(bad), `утекло ${bad}: ${out}`);
});
