import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../core/bot.js';
import { createMemoryStore } from '../core/memory-store.js';
import {
  dayKey, dayNumber, prevDay, nextMidnight, applyResult, currentStreak, shouldStart, raidBonus, squares, newDaily,
} from '../core/daily.js';
import { getBait } from '../../gm/index.js';

const CHAT = -777;
const A = { id: 11, first_name: 'Аня' };
const B = { id: 22, first_name: 'Борис' };
const T0 = Date.UTC(2026, 11, 4, 12, 0, 0); // 14:00 в Иерусалиме

test('день считается по часовому поясу чата, а не по UTC', () => {
  const t = Date.UTC(2026, 11, 4, 22, 30); // 00:30 5 декабря в Иерусалиме
  assert.equal(dayKey(t, 'UTC'), '2026-12-04');
  assert.equal(dayKey(t, 'Asia/Jerusalem'), '2026-12-05');
  assert.equal(dayKey(t, 'не/пояс'), '2026-12-05', 'неверный пояс заменяется стандартным');
  assert.equal(dayNumber('2026-12-04'), 1);
  assert.equal(dayNumber('2026-12-16'), 13);
  assert.equal(prevDay('2026-03-01'), '2026-02-28');
  const nm = nextMidnight(T0, 'Asia/Jerusalem');
  assert.equal(dayKey(nm, 'Asia/Jerusalem'), '2026-12-05');
  assert.equal(dayKey(nm - 1500, 'Asia/Jerusalem'), '2026-12-04');
});

test('серия: растёт по победам подряд, ломается после пропуска и поражения не растит', () => {
  let d = newDaily();
  let r = applyResult(d, 'VICTORY', '2026-12-04'); d = r.daily;
  assert.deepEqual([d.streak, r.grew, d.best], [1, true, 1]);
  r = applyResult(d, 'VICTORY', '2026-12-04'); d = r.daily;
  assert.deepEqual([d.streak, r.grew], [1, false], 'вторая победа за день не растит серию');
  r = applyResult(d, 'VICTORY', '2026-12-05'); d = r.daily;
  assert.equal(d.streak, 2);
  assert.equal(currentStreak(d, '2026-12-06'), 2, 'вчерашняя победа серию не ломает');
  assert.equal(currentStreak(d, '2026-12-07'), 0, 'пропущенный день ломает');
  r = applyResult(d, 'DEFEAT', '2026-12-06'); d = r.daily;
  assert.equal(d.streak, 2);
  assert.equal(currentStreak(d, '2026-12-07'), 0);
  r = applyResult(d, 'VICTORY', '2026-12-08'); d = r.daily;
  assert.deepEqual([d.streak, d.best], [1, 2]);
});

test('shouldStart и бонус в /raid', () => {
  const d = { ...newDaily(), lastDay: '2026-12-04' };
  assert.equal(shouldStart({ daily: d, state: { phase: 'SUMMARY' } }, T0), false, 'сегодня уже была');
  assert.equal(shouldStart({ daily: d, state: { phase: 'SUMMARY' } }, T0 + 86400e3), true);
  assert.equal(shouldStart({ daily: d, state: { phase: 'ROOM' } }, T0 + 86400e3), false, 'идёт другой рейд');
  assert.equal(shouldStart({ daily: { ...d, enabled: false }, state: { phase: 'SUMMARY' } }, T0 + 86400e3), false);
  assert.equal(raidBonus({ daily: { ...d, bonusDay: '2026-12-04' } }, T0), 0.05);
  assert.equal(raidBonus({ daily: { ...d, bonusDay: '2026-12-03' } }, T0), 0);
  assert.equal(squares([{ outcome: 'WIN', fighters: [{ downed: false }] }, { outcome: 'WIN', fighters: [{ downed: true }] }, { outcome: 'LOSS', fighters: [] }]), '🟩🟨🟥');
});

function harness() {
  let t = T0; let msgId = 100;
  const calls = [];
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === 'sendWidget') return { ok: false, error_code: 400, description: 'INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
    if (/^send/.test(method)) return { ok: true, result: { message_id: params.ephemeral_message_parameters ? 0 : ++msgId, chat: { id: params.chat_id } } };
    return { ok: true, result: true };
  };
  const store = createMemoryStore();
  const bot = createBot({ api, store, now: () => t, botUsername: 'tr_bot', config: { chatBudget: 100 } });
  let upd = 0;
  const msg = (from, text) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++msgId, from, chat: { id: CHAT, type: 'group' }, text } });
  const act = async (from, id) => { const s = (await store.get(CHAT)).state; return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `a${upd}`, from, data: `t1|${s.short}|${s.phaseSeq}|O${id}`, message: { message_id: msgId, chat: { id: CHAT } } } }); };
  const accept = async () => { const s = (await store.get(CHAT)).state; if (s.phase !== 'INTERMISSION') return; for (const u of [A, B]) await bot.handleUpdate({ update_id: ++upd, callback_query: { id: `n${upd}`, from: u, data: `t1|${s.short}|${s.phaseSeq}|N`, message: { message_id: msgId, chat: { id: CHAT } } } }); };
  const click = async (from, matcher) => {
    const html = [...calls].reverse().find((c) => c.params.rich_message || c.params.reply_markup)?.params;
    const raw = html.rich_message?.html ?? '';
    const b = [...raw.matchAll(/data="([^"]+)">([^<]+)</g)].map((m) => ({ data: m[1].replace(/&amp;/g, '&'), text: m[2] })).find((x) => matcher.test(x.text));
    assert.ok(b, `нет кнопки ${matcher}`);
    return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, from, data: b.data, message: { message_id: msgId, chat: { id: CHAT } } } });
  };
  return { accept, act, bot, calls, msg, click, store, row: () => store.get(CHAT), advance: (ms) => { t += ms; }, now: () => t, texts: () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params.text) };
}

test('/daily запускает вылазку с общим сидом дня, второй раз в день не стартует', async () => {
  const h = harness();
  await h.msg(A, '/daily');
  let r = await h.row();
  assert.equal(r.state.mode, 'SORTIE');
  assert.equal(r.state.seed, (await (async () => { const h2 = harness(); await h2.msg(B, '/daily'); return h2.row(); })()).state.seed, 'сид один у разных чатов');
  assert.equal(r.state.daily.day, '2026-12-04');
  assert.equal(r.state.rooms, 2);
  assert.equal(r.daily.tz, 'Asia/Jerusalem');
  assert.ok(h.calls.some((c) => /Вылазка дня №1/.test(JSON.stringify(c.params))), 'доска называется «Вылазка дня №1»');
  await h.msg(A, '/daily');
  assert.equal(h.calls.filter((c) => c.method === 'sendRichMessage' && /Вылазка дня №1/.test(JSON.stringify(c.params))).length, 2, 'доска пересылается (старая удаляется), новая вылазка не создаётся');
});

test('полная вылазка: серия растёт, карточка без имён, на следующий день старт ленивый на первом сообщении', async () => {
  const h = harness();
  await h.msg(A, '/daily');
  await h.click(A, /Воин/); await h.click(B, /Клирик/);
  await h.click(A, /Старт/);
  let guard = 0;
  while ((await h.row()).state.phase !== 'SUMMARY' && guard++ < 30) {
    const s = (await h.row()).state;
    if (s.phase === 'INTERMISSION') await h.accept();
    else if (s.phase === 'ROOM') { await h.act(A, 'STRIKE'); await h.act(B, 'COVER'); }
    else { await h.bot.handleUpdate({ update_id: 1e6 + guard, callback_query: { id: `x${guard}`, from: A, data: `t1|${s.short}|${s.phaseSeq}|R`, message: { message_id: 1, chat: { id: CHAT } } } });
      await h.bot.handleUpdate({ update_id: 2e6 + guard, callback_query: { id: `y${guard}`, from: B, data: `t1|${s.short}|${s.phaseSeq}|R`, message: { message_id: 1, chat: { id: CHAT } } } }); }
    h.advance(6000); await h.bot.sweep();
  }
  const r = await h.row();
  assert.equal(r.state.phase, 'SUMMARY');
  assert.equal(r.daily.plays, 1);
  await h.bot.sweep();
  const card = h.texts().find((x) => x?.startsWith('Вылазка дня №1'));
  assert.ok(card, 'карточка результата отправлена');
  assert.match(card, /[🟩🟨🟥]{3,}/u);
  assert.match(card, /Серия: \d/);
  assert.ok(!/Аня|Борис/.test(card), 'в карточке нет имён');
  if (r.state.outcome === 'VICTORY') assert.equal(r.daily.streak, 1);

  // тот же день: новая вылазка не стартует сама
  const before = h.calls.length;
  await h.msg(A, 'привет');
  assert.equal((await h.row()).state.daily.day, '2026-12-04');
  // следующий день: первое сообщение запускает вылазку №2
  h.advance(24 * 3600e3);
  await h.msg(B, 'всем привет');
  const r2 = await h.row();
  assert.equal(r2.state.daily.day, '2026-12-05');
  assert.equal(r2.state.daily.no, 2);
  assert.equal(r2.state.phase, 'LOBBY');
  assert.equal(r2.state.leaderId, '22', 'лидер новой вылазки — тот, чьё сообщение запустило день');
  assert.ok(h.calls.length > before);
});

test('вылазка ждёт конца обычного рейда и не прерывает его', async () => {
  const h = harness();
  await h.msg(A, '/daily');
  await h.click(A, /Воин/); await h.click(A, /Старт/);
  const sid = (await h.row()).state.matchId;
  h.advance(24 * 3600e3);
  await h.msg(B, 'привет');
  assert.equal((await h.row()).state.matchId, sid, 'идущая вылазка не заменяется');
});

test('AFK: пропустивший фазу получает один подкол с @mention, имя не уходит в LLM', async () => {
  const h = harness();
  await h.msg(A, '/daily');
  await h.click(A, /Воин/); await h.click(B, /Клирик/);
  await h.click(A, /Старт/);
  await h.act(A, 'STRIKE'); // Борис молчит
  h.advance(5 * 60e3); await h.bot.sweep(); await h.bot.sweep();
  const bait = h.texts().filter((x) => x?.startsWith('🎭'));
  assert.equal(bait.length, 1, 'ровно один подкол за фазу');
  assert.match(bait[0], /<a href="tg:\/\/user\?id=22">Борис<\/a>/);
  assert.ok(!bait[0].includes('id=11'), 'Аня ходила, её не тегаем');
  await h.bot.sweep();
  assert.equal(h.texts().filter((x) => x?.startsWith('🎭')).length, 1);
});

test('getBait: LLM получает метки, а не имена; чужая метка отбраковывается', async () => {
  let sent = null;
  const mention = (id, n) => `<a href="tg://user?id=${id}">${n}</a>`;
  const ctx = { kind: 'AFK', targets: [{ user_id: '7', archetype: 'BLADE', preset: 'AGGRO', hp: 30, max_hp: 100, afk: true }], names: { 7: 'СекретноеИмя' }, match_id: 'm', phaseSeq: 3, phase: 'ROOM' };
  const fetch = (line) => async (url, init) => {
    sent = init.body;
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: JSON.stringify({ line }) }], usage: {} }) };
  };
  const ok = await getBait(ctx, { apiKey: 'k', fetch: fetch('{p1}, героический Разбойник в Ярости, а ход пропустил. Босс благодарит.') }, mention);
  assert.equal(ok.source, 'llm');
  assert.match(ok.html, /tg:\/\/user\?id=7">СекретноеИмя</);
  assert.ok(!sent.includes('СекретноеИмя'), 'имя в запрос не попало');
  assert.ok(sent.includes('afk'));
  const bad = await getBait(ctx, { apiKey: 'k', fetch: fetch('{p2} опять спит') }, mention);
  assert.equal(bad.source, 'fallback');
  const off = await getBait(ctx, { disabled: true }, mention);
  assert.equal(off.source, 'fallback');
  assert.match(off.html, /tg:\/\/user\?id=7/);
});
