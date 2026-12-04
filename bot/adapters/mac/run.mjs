#!/usr/bin/env node
// Адаптер для Mac: long polling + setInterval для дедлайнов. Только тут есть таймеры и файлы,
// ядро (core/bot.js) остаётся совместимым с Telegram Serverless.
//
//   node bot/adapters/mac/run.mjs
//
// .env ищется в текущей папке и выше (например tg-game/.env):
//   TELEGRAM_BOT_TOKEN=...      обязательно
//   ANTHROPIC_API_KEY=...       необязательно: без него AI GM берёт запасные сцены
//   BOARD_MODES=widget,rich,html  порядок попыток доски (по умолчанию так)
// Токены не печатаются: всё, что уходит в лог, проходит через маску.
import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createBot, COMMANDS } from '../../core/bot.js';
import { createSqliteStore } from './sqlite-store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(HERE, '../../data');

function loadEnv() {
  for (const start of [process.cwd(), HERE]) {
    let dir = resolve(start);
    for (;;) {
      const f = join(dir, '.env');
      if (existsSync(f)) {
        for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
          const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
          if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
        }
        return f;
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return null;
}

const ENV_FILE = loadEnv();
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const AKEY = process.env.ANTHROPIC_API_KEY || '';
if (!TOKEN || !/^\d+:[\w-]{30,}$/.test(TOKEN)) {
  console.error(`Нет корректного TELEGRAM_BOT_TOKEN (.env ${ENV_FILE ? 'найден: ' + ENV_FILE : 'не найден'})`);
  process.exit(1);
}
const secrets = [TOKEN, AKEY].filter(Boolean);
const scrub = (x) => secrets.reduce((s, k) => s.split(k).join('***'), String(x));
mkdirSync(DATA, { recursive: true });
const LOG = join(DATA, 'bot.log');
const log = (rec) => {
  const line = scrub(JSON.stringify({ t: new Date().toISOString(), ...rec }));
  appendFileSync(LOG, line + '\n');
  console.log(line.length > 300 ? line.slice(0, 300) + '…' : line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const API = `https://api.telegram.org/bot${TOKEN}`;

async function api(method, params = {}, attempt = 0) {
  let res;
  try {
    const r = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
    res = await r.json();
  } catch (e) {
    res = { ok: false, error_code: -1, description: scrub(e) };
  }
  // Короткий 429 переждём на месте, длинный вернём ядру: оно отложит правку доски
  if (!res.ok && res.error_code === 429 && attempt === 0 && (res.parameters?.retry_after ?? 99) <= 3) {
    await sleep(res.parameters.retry_after * 1000 + 200);
    return api(method, params, 1);
  }
  if (!res.ok && method !== 'getUpdates') log({ event: 'api_error', method, code: res.error_code, description: res.description, retry_after: res.parameters?.retry_after });
  return res;
}

// Все вызовы ядра идут по очереди: апдейты и интервал не пересекаются (как один хендлер в Serverless)
let chain = Promise.resolve();
const serial = (fn) => (chain = chain.then(fn, fn).catch((e) => log({ event: 'crash', error: String(e?.stack || e) })));

const me = await api('getMe');
if (!me.ok) { console.error('getMe не прошёл:', scrub(me.description)); process.exit(1); }
await api('deleteWebhook', {});
await api('setMyCommands', { commands: COMMANDS });

const store = createSqliteStore(join(DATA, 'raids.sqlite'));
const bot = createBot({
  api, store, log, botUsername: me.result.username,
  gm: AKEY ? { apiKey: AKEY } : null,
  config: process.env.BOARD_MODES ? { boardModes: process.env.BOARD_MODES.split(',').map((s) => s.trim()) } : {},
});

log({ event: 'started', bot: me.result.username, gm: AKEY ? 'claude' : 'fallback', env: ENV_FILE });
console.log(`\n✅ @${me.result.username} запущен. Напиши /raid в группе с ботом. Остановить: Ctrl+C\n`);

setInterval(() => serial(() => bot.sweep()), 3000);

let offset = 0;
let stopping = false;
process.on('SIGINT', () => { stopping = true; console.log('\nОстанавливаюсь…'); setTimeout(() => process.exit(0), 500); });
while (!stopping) {
  const r = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'widget_query'] });
  if (!r.ok) { if (r.error_code === 409) log({ event: 'conflict', hint: 'бот уже запущен в другом месте (другой long polling или вебхук)' }); await sleep(3000); continue; }
  for (const u of r.result) {
    offset = u.update_id + 1;
    serial(() => bot.handleUpdate(u));
  }
}
