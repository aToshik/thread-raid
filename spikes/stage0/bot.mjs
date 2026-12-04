#!/usr/bin/env node
// Stage 0 spike: проверка гипотез платформы Telegram на живом боте.
// Без зависимостей, Node >= 18. Long polling (вебхук на боте будет снят).
//
//   node spikes/stage0/bot.mjs
//
// Токен читается из .env (TELEGRAM_BOT_TOKEN=...): ищем в текущей папке, затем вверх по дереву
// (например ~/…/tg-game/.env). Токен никогда не печатается и не пишется в лог.
//
// Команды (в группе, где бот админ, privacy mode выключен):
//   /eph            — эфемерное сообщение отправителю, правка через 3 с, удаление через 8 с
//   /board          — rich-доска с кнопками; кнопки правят доску, «Мой ход» шлёт эфемерное меню
//   /stress [N]     — N быстрых правок доски подряд, ловим 429 и retry_after (по умолчанию 30)
//   /poll [сек]     — опрос с open_period (5..600, по умолчанию 10); ждём апдейт закрытия
//   /pollclose [сек]— то же через close_date
//   /widget         — пробуем sendWidget тут и в личке отправителю
//   /all            — /eph, /board, /poll 10, /widget по очереди
//   /report         — сводка из results.jsonl
//
// Каждый вызов API пишется в spikes/stage0/results.jsonl (токен туда не попадает).

import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

function loadEnv() {
  for (const start of [process.cwd(), dirname(fileURLToPath(import.meta.url))]) {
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
if (!TOKEN || !/^\d+:[\w-]{30,}$/.test(TOKEN)) {
  console.error(`Нет корректного TELEGRAM_BOT_TOKEN (.env ${ENV_FILE ? 'найден: ' + ENV_FILE : 'не найден'})`);
  process.exit(1);
}
// Всё, что уходит в консоль или лог, прогоняем через маску токена
const scrub = (x) => String(x).split(TOKEN).join('***');
const API = `https://api.telegram.org/bot${TOKEN}`;
const LOG = join(dirname(fileURLToPath(import.meta.url)), 'results.jsonl');

const log = (rec) => {
  const line = JSON.stringify({ t: new Date().toISOString(), ...rec });
  const safe = scrub(line);
  appendFileSync(LOG, safe + '\n');
  console.log(safe.length > 400 ? safe.slice(0, 400) + '…' : safe);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, params = {}, test = '-') {
  const t0 = Date.now();
  let res;
  try {
    const r = await fetch(`${API}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    });
    res = await r.json();
  } catch (e) {
    res = { ok: false, error_code: -1, description: scrub(e) };
  }
  if (method !== 'getUpdates') {
    log({ test, method, ok: res.ok, ms: Date.now() - t0, error_code: res.error_code,
      description: res.description, retry_after: res.parameters?.retry_after,
      params_keys: Object.keys(params),
      result_keys: res.ok && res.result && typeof res.result === 'object' ? Object.keys(res.result) : undefined });
  }
  return res;
}

// Пробует несколько форм вызова (точные поля новых методов проверяем вживую).
async function tryShapes(test, variants) {
  for (const [label, method, params] of variants) {
    const r = await call(method, params, `${test}:${label}`);
    if (r.ok) return { ...r, shape: label };
  }
  return { ok: false };
}

// ---------- 1. Эфемерные сообщения ----------
async function testEphemeral(chatId, user, cbId) {
  const text = `🔒 Видно только ${user.first_name}. Это эфемерное сообщение.`;
  const ep = { receiver_user_id: user.id, ...(cbId ? { callback_query_id: cbId } : {}) };
  const sent = await tryShapes('eph.send', [
    ['ephemeral_message_parameters', 'sendMessage', { chat_id: chatId, text, ephemeral_message_parameters: ep }],
    ['receiver_user_id(10.2)', 'sendMessage', { chat_id: chatId, text, receiver_user_id: user.id }],
  ]);
  if (!sent.ok) return;
  const m = sent.result;
  log({ test: 'eph.result', ephemeral_message_id: m.ephemeral_message_id, message_id: m.message_id, receiver_user: m.receiver_user?.id });
  const eid = m.ephemeral_message_id ?? m.message_id;
  await sleep(3000);
  await tryShapes('eph.edit', [
    ['by_ephemeral_id', 'editEphemeralMessageText', { chat_id: chatId, ephemeral_message_id: eid, receiver_user_id: user.id, text: text + '\n✏️ Отредактировано.' }],
    ['by_ephemeral_id_no_user', 'editEphemeralMessageText', { chat_id: chatId, ephemeral_message_id: eid, text: text + '\n✏️ Отредактировано.' }],
  ]);
  await sleep(5000);
  await tryShapes('eph.delete', [
    ['by_ephemeral_id', 'deleteEphemeralMessage', { chat_id: chatId, ephemeral_message_id: eid, receiver_user_id: user.id }],
    ['by_ephemeral_id_no_user', 'deleteEphemeralMessage', { chat_id: chatId, ephemeral_message_id: eid }],
  ]);
}

// ---------- 2. Rich-доска ----------
const boards = new Map(); // `${chat}:${msg}` -> state
function boardHtml(s) {
  const bar = (hp, max) => '█'.repeat(Math.round((hp / max) * 10)).padEnd(10, '░');
  return `<h2>⚔️ Рейд: Каменный голем</h2>
<p><b>Раунд ${s.round}</b> · правок: ${s.edits}</p>
<table><tr><th>Кто</th><th>HP</th></tr>
<tr><td>Голем</td><td>${bar(s.boss, 100)} ${s.boss}/100</td></tr>
${Object.values(s.players).map((p) => `<tr><td>${p.name}</td><td>${p.acted ? '✅ сходил' : '⏳ ждём'}</td></tr>`).join('\n')}
</table>
<hr/>
<tg-button-row>
<tg-button type="callback_data" data="hit">🗡 Ударить</tg-button>
<tg-button type="callback_data" data="turn">🎒 Мой ход</tg-button>
</tg-button-row>`;
}
const richVariants = (chatId, html, extra = {}) => [
  ['rich_message.html', 'sendRichMessage', { chat_id: chatId, rich_message: { html }, ...extra }],
  ['html_top', 'sendRichMessage', { chat_id: chatId, html, ...extra }],
];
async function testBoard(chatId) {
  const s = { round: 1, boss: 100, edits: 0, players: {} };
  const r = await tryShapes('board.send', richVariants(chatId, boardHtml(s)));
  if (!r.ok) {
    // Запасной вариант: обычный текст + inline-клавиатура
    const f = await call('sendMessage', { chat_id: chatId, parse_mode: 'HTML', text: '<b>Рейд (fallback)</b>',
      reply_markup: { inline_keyboard: [[{ text: '🗡 Ударить', callback_data: 'hit' }, { text: '🎒 Мой ход', callback_data: 'turn' }]] } }, 'board.fallback');
    if (f.ok) boards.set(`${chatId}:${f.result.message_id}`, { ...s, fallback: true });
    return;
  }
  log({ test: 'board.result', shape: r.shape, has_rich: !!r.result.rich_message, has_reply_markup: !!r.result.reply_markup });
  boards.set(`${chatId}:${r.result.message_id}`, { ...s, shape: r.shape });
  return r.result.message_id;
}
async function editBoard(chatId, msgId, s, test = 'board.edit') {
  s.edits++;
  if (s.fallback) {
    return call('editMessageText', { chat_id: chatId, message_id: msgId, parse_mode: 'HTML', text: `<b>Рейд (fallback)</b>\nГолем ${s.boss}/100, правок ${s.edits}`,
      reply_markup: { inline_keyboard: [[{ text: '🗡 Ударить', callback_data: 'hit' }, { text: '🎒 Мой ход', callback_data: 'turn' }]] } }, test);
  }
  const html = boardHtml(s);
  const r = await tryShapes(test, [
    ['rich_message.html', 'editMessageText', { chat_id: chatId, message_id: msgId, rich_message: { html } }],
    ['editRichMessage?', 'editRichMessage', { chat_id: chatId, message_id: msgId, rich_message: { html } }],
  ]);
  return r;
}
async function testStress(chatId, n) {
  const msgId = await testBoard(chatId);
  const key = [...boards.keys()].pop();
  const s = boards.get(key);
  const id = msgId ?? Number(key.split(':')[1]);
  let ok = 0, fail = 0; const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    s.boss = Math.max(0, s.boss - 1);
    const r = await editBoard(chatId, id, s, 'stress.edit');
    if (r.ok) ok++; else {
      fail++;
      const last = readLast();
      if (last?.retry_after) { log({ test: 'stress.429', after_edits: i, retry_after: last.retry_after }); break; }
    }
  }
  log({ test: 'stress.summary', n, ok, fail, ms: Date.now() - t0, per_sec: +(ok / ((Date.now() - t0) / 1000)).toFixed(2) });
}
function readLast() {
  try { const lines = readFileSync(LOG, 'utf8').trim().split('\n'); return JSON.parse(lines[lines.length - 1]); } catch { return null; }
}

// ---------- 3. Опрос как таймер ----------
const polls = new Map(); // poll_id -> {sentAt, expectCloseAt, mode}
async function testPoll(chatId, sec, mode = 'open_period') {
  sec = Math.min(600, Math.max(5, sec || 10));
  const timing = mode === 'open_period' ? { open_period: sec } : { close_date: Math.floor(Date.now() / 1000) + sec };
  const r = await call('sendPoll', { chat_id: chatId, question: `⏱ Таймер хода: ${sec} с (${mode})`, options: [{ text: 'Атака' }, { text: 'Защита' }],
    is_anonymous: false, ...timing }, `poll.send.${mode}`);
  if (r.ok) polls.set(r.result.poll.id, { sentAt: Date.now(), expectCloseAt: Date.now() + sec * 1000, mode, chatId });
}
function onPoll(p) {
  const info = polls.get(p.id);
  log({ test: 'poll.update', poll_id: p.id, is_closed: p.is_closed, mode: info?.mode,
    late_ms: info ? Date.now() - info.expectCloseAt : undefined, total_voters: p.total_voter_count });
  if (p.is_closed && info) {
    polls.delete(p.id);
    call('sendMessage', { chat_id: info.chatId, text: `⏰ Апдейт закрытия опроса пришёл, опоздание ${Date.now() - info.expectCloseAt} мс (${info.mode})` }, 'poll.ack');
  }
}

// ---------- 4. sendWidget ----------
async function testWidget(chatId, user) {
  const html = '<!doctype html><html><body><h1>ThreadRaid widget</h1></body></html>';
  for (const [where, id] of [['group', chatId], ['private', user.id]]) {
    await tryShapes(`widget.${where}`, [
      ['widget.html', 'sendWidget', { chat_id: id, widget: { html } }],
      ['html_top', 'sendWidget', { chat_id: id, html }],
      ['url', 'sendWidget', { chat_id: id, widget: { url: 'https://example.com' } }],
    ]);
  }
}

// ---------- Отчёт ----------
async function report(chatId) {
  if (!existsSync(LOG)) return call('sendMessage', { chat_id: chatId, text: 'Пока пусто' });
  const recs = readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const by = {};
  for (const r of recs) {
    const k = r.test.split(':')[0];
    by[k] ??= { ok: 0, fail: 0, errs: new Set() };
    if (r.ok === true) by[k].ok++;
    else if (r.ok === false) { by[k].fail++; by[k].errs.add(`${r.error_code} ${r.description}`); }
  }
  const text = Object.entries(by).map(([k, v]) => `${k}: ok ${v.ok}, fail ${v.fail}${v.errs.size ? '\n   ' + [...v.errs].slice(0, 3).join('\n   ') : ''}`).join('\n');
  return call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) }, 'report');
}

// ---------- Роутинг апдейтов ----------
async function onMessage(m) {
  const [cmd, arg] = (m.text || '').split(/\s+/);
  const c = cmd?.replace(/@.*/, '');
  const chatId = m.chat.id, user = m.from;
  switch (c) {
    case '/eph': return testEphemeral(chatId, user);
    case '/board': return testBoard(chatId);
    case '/stress': return testStress(chatId, Number(arg) || 30);
    case '/poll': return testPoll(chatId, Number(arg), 'open_period');
    case '/pollclose': return testPoll(chatId, Number(arg), 'close_date');
    case '/widget': return testWidget(chatId, user);
    case '/report': return report(chatId);
    case '/all':
      await testEphemeral(chatId, user); await testBoard(chatId);
      await testPoll(chatId, 10); await testWidget(chatId, user); return;
    case '/start': case '/help':
      return call('sendMessage', { chat_id: chatId, text: 'Команды: /eph /board /stress 30 /poll 10 /pollclose 10 /widget /all /report' });
  }
}
async function onCallback(q) {
  const chatId = q.message?.chat.id;
  const key = `${chatId}:${q.message?.message_id}`;
  const s = boards.get(key);
  log({ test: 'cb.in', data: q.data, has_message: !!q.message, known_board: !!s });
  if (q.data === 'turn') {
    // Эфемерное меню в ответ на кнопку: проверяем связку с callback_query_id
    await tryShapes('eph.menu', [
      ['with_cb', 'sendMessage', { chat_id: chatId, text: `🎒 Твой ход, ${q.from.first_name}: выбери действие`,
        ephemeral_message_parameters: { receiver_user_id: q.from.id, callback_query_id: q.id },
        reply_markup: { inline_keyboard: [[{ text: '🗡 Удар', callback_data: 'act:hit' }, { text: '🛡 Блок', callback_data: 'act:block' }]] } }],
      ['cb_only(10.4)', 'sendMessage', { chat_id: chatId, text: `🎒 Твой ход, ${q.from.first_name}`,
        ephemeral_message_parameters: { callback_query_id: q.id } }],
    ]);
    return call('answerCallbackQuery', { callback_query_id: q.id }, 'cb.answer');
  }
  if (q.data?.startsWith('act:')) {
    log({ test: 'eph.menu.click', data: q.data, msg_keys: q.message ? Object.keys(q.message) : null, ephemeral_message_id: q.message?.ephemeral_message_id });
    await call('answerCallbackQuery', { callback_query_id: q.id, text: `Принято: ${q.data}` }, 'cb.answer');
    for (const [k, st] of boards) if (k.startsWith(`${chatId}:`)) {
      st.players[q.from.id] = { name: q.from.first_name, acted: true };
      await editBoard(chatId, Number(k.split(':')[1]), st);
    }
    return;
  }
  if (q.data === 'hit' && s) {
    s.boss = Math.max(0, s.boss - 7);
    s.players[q.from.id] = { name: q.from.first_name, acted: true };
    await editBoard(chatId, q.message.message_id, s);
  }
  return call('answerCallbackQuery', { callback_query_id: q.id }, 'cb.answer');
}

async function main() {
  const me = await call('getMe', {}, 'boot');
  if (!me.ok) process.exit(1);
  await call('deleteWebhook', {}, 'boot');
  console.log(`Бот @${me.result.username} запущен. Лог: ${LOG}`);
  let offset = 0;
  for (;;) {
    const r = await call('getUpdates', { offset, timeout: 30,
      allowed_updates: ['message', 'callback_query', 'poll', 'poll_answer', 'widget_query'] });
    if (!r.ok) { console.error(scrub(r.description)); await sleep(3000); continue; }
    for (const u of r.result) {
      offset = u.update_id + 1;
      const type = Object.keys(u).find((k) => k !== 'update_id');
      if (type !== 'message') log({ test: 'update', type });
      try {
        if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
        else if (u.poll) onPoll(u.poll);
        else if (u.poll_answer) log({ test: 'poll.answer', poll_id: u.poll_answer.poll_id });
      } catch (e) { log({ test: 'handler.crash', type, error: String(e) }); }
    }
  }
}
main();
