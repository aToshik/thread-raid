import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../core/bot.js';
import { createMemoryStore } from '../core/memory-store.js';
import { heroStep } from '../core/hero-menu.js';
import { newProfile, addXp, addItem, equipItem } from '../../engine/src/index.js';

const bytes = (s) => new TextEncoder().encode(s).length;
const CHAT = -100777;
const users = [{ id: 11, first_name: 'Аня' }, { id: 22, first_name: 'Борис' }];

test('меню героя: все страницы рисуются, callback до 64 байт, навигация ведёт на существующие страницы', () => {
  let p = addXp(newProfile(), 400).profile;
  p = addItem(p, { t: 'SWORD', r: 'R' }).profile;
  p = equipItem(p, 'i1').profile;
  p = { ...p, gold: 500, stash: { FLASK_S: 2, ELIX_ATK: 1 }, belt: ['FLASK_S'] };
  for (const d of ['h:m', 'h:m:B', 'h:k', 'h:k:S', 'h:i', 'h:v:i1', 'h:b', 'h:s']) {
    const r = heroStep(p, d, { arch: 'GUARD', inRaid: true });
    assert.ok(r.text.includes('<b>'), d);
    for (const row of r.keyboard) for (const b of row) assert.ok(bytes(b.data) <= 64 && /^h:[a-z]/.test(b.data), b.data);
    assert.ok(r.keyboard.flat().some((b) => b.data === 'h:q'), 'есть «К бою» в рейде');
  }
  assert.ok(!heroStep(p, 'h:m', {}).keyboard.flat().some((b) => b.data === 'h:q'));
});

test('перки, лавка, сумка, пояс: действия меняют профиль, ошибки не меняют', () => {
  let p = { ...addXp(newProfile(), 90).profile, gold: 200 }; // L2: одно очко
  let r = heroStep(p, 'h:l:G1', { arch: 'GUARD' });
  assert.deepEqual(r.profile.perks, ['G1']);
  r = heroStep(r.profile, 'h:l:G5', { arch: 'GUARD' });
  assert.match(r.alert, /очков/);
  assert.deepEqual(r.profile.perks, ['G1']);
  r = heroStep(r.profile, 'h:r', {});
  assert.deepEqual(r.profile.perks, []);
  assert.equal(r.profile.gold, 100);
  r = heroStep(r.profile, 'h:y:FLASK_S', {});
  assert.equal(r.profile.gold, 75);
  assert.equal(r.profile.stash.FLASK_S, 1);
  r = heroStep(r.profile, 'h:t:FLASK_S', {});
  assert.deepEqual(r.profile.belt, ['FLASK_S']);
  r = heroStep(r.profile, 'h:t:x', {});
  assert.deepEqual(r.profile.belt, []);
  assert.match(heroStep({ ...p, gold: 0 }, 'h:y:FLASK_L', {}).alert, /золота/);
  assert.match(heroStep(p, 'h:y:ELIX_GREAT', {}).alert, /Stars/);
  const inv = heroStep(p, 'h:z:ELIX_GREAT', {});
  assert.deepEqual([inv.invoice.id, inv.invoice.stars], ['ELIX_GREAT', 25]);
  const bag = addItem(p, { t: 'MAIL', r: 'C' }).profile;
  let e = heroStep(bag, 'h:e:i1', {});
  assert.equal(e.profile.eq.ARMOR, 'i1');
  e = heroStep(e.profile, 'h:u:A', {});
  assert.equal(e.profile.eq.ARMOR, null);
  const sold = heroStep(bag, 'h:x:i1', {});
  assert.equal(sold.profile.gold, 210);
});

function harness() {
  let t = Date.UTC(2026, 11, 5, 12, 0, 0);
  let id = 100; let upd = 0;
  const calls = [];
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === 'sendWidget') return { ok: false, error_code: 400, description: 'INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
    if (/^send/.test(method)) {
      const eph = params.ephemeral_message_parameters ? { ephemeral_message_id: ++id } : {};
      return { ok: true, result: { message_id: params.ephemeral_message_parameters ? 0 : ++id, chat: { id: params.chat_id }, ...eph } };
    }
    return { ok: true, result: true };
  };
  const store = createMemoryStore();
  const bot = createBot({ api, store, now: () => t, log: () => {}, botUsername: 'b' });
  const lastBoardButtons = () => {
    const c = [...calls].reverse().find((x) => x.method === 'sendRichMessage' || x.method === 'editMessageText');
    return [...(c.params.rich_message?.html ?? '').matchAll(/data="([^"]+)">([^<]+)</g)].map((m) => ({ data: m[1].replace(/&amp;/g, '&'), text: m[2] }));
  };
  const click = (from, re) => { const b = lastBoardButtons().find((x) => re.test(x.text)); assert.ok(b, String(re)); return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `c${++upd}`, from, data: b.data, message: { message_id: id, chat: { id: CHAT } } } }); };
  const raw = (from, data, message = {}) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `r${++upd}`, from, data, message: { message_id: id, chat: { id: CHAT }, ...message } } });
  const msg = (from, text, chat = { id: CHAT, type: 'group' }) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++id, from, chat, text } });
  return { bot, store, calls, click, raw, msg, advance: (ms) => { t += ms; }, row: () => store.get(CHAT), upd: () => ++upd };
}

test('JOIN берёт героя из хранилища, меню героя правит эфемерное сообщение и сохраняет профиль', async () => {
  const h = harness();
  await h.store.putHero('11', { ...addXp(newProfile(), 400).profile, gold: 100 }); // L3
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Воин/);
  await h.click(users[1], /Клирик/);
  const s = (await h.row()).state;
  assert.equal(s.players.find((p) => p.id === '11').lvl, 3);
  assert.equal(s.players.find((p) => p.id === '22').lvl, 1);
  // личное меню получило кнопку героя
  await h.click(users[0], /Мой герой/);
  const eph = h.calls.find((c) => c.params?.ephemeral_message_parameters);
  assert.ok(JSON.stringify(eph.params.reply_markup).includes('h:m'));
  // клик «Герой» правит это же эфемерное сообщение
  await h.raw(users[0], 'h:s', { ephemeral_message_id: 777 });
  const edit = h.calls.filter((c) => c.method === 'editEphemeralMessageText').pop();
  assert.equal(edit.params.ephemeral_message_id, 777);
  assert.match(edit.params.text, /Лавка/);
  await h.raw(users[0], 'h:y:FLASK_S', { ephemeral_message_id: 777 });
  assert.equal((await h.store.getHero('11')).stash.FLASK_S, 1);
  assert.equal((await h.store.getHero('11')).gold, 75);
  // «К бою» возвращает личное меню рейда
  await h.raw(users[0], 'h:q', { ephemeral_message_id: 777 });
  assert.match(h.calls.filter((c) => c.method === 'editEphemeralMessageText').pop().params.text, /Стойк/);
});

test('/hero в личке открывает меню обычным сообщением, в группе подсказывает', async () => {
  const h = harness();
  await h.msg(users[0], '/hero');
  assert.match(h.calls.pop().params.text, /в личке/);
  await h.msg(users[0], '/hero', { id: 11, type: 'private' });
  const m = h.calls.pop();
  assert.equal(m.method, 'sendMessage');
  assert.match(m.params.text, /Герой · уровень 1/);
  // правка в личке идёт обычным editMessageText
  await h.raw(users[0], 'h:k', { chat: { id: 11 } });
  assert.equal(h.calls.pop().method, 'answerCallbackQuery');
  assert.equal(h.calls.filter((c) => c.method === 'editMessageText').pop().params.chat_id, 11);
});

test('Stars: счёт уходит в личку, pre_checkout принимается, оплата выдаёт премиум', async () => {
  const h = harness();
  await h.raw(users[0], 'h:z:ELIX_GREAT', { chat: { id: 11 } });
  const inv = h.calls.find((c) => c.method === 'sendInvoice');
  assert.equal(inv.params.currency, 'XTR');
  assert.equal(inv.params.prices[0].amount, 25);
  assert.equal(inv.params.chat_id, 11);
  await h.bot.handleUpdate({ update_id: h.upd(), pre_checkout_query: { id: 'pq1', from: users[0], currency: 'XTR', total_amount: 25, invoice_payload: 'prem:ELIX_GREAT' } });
  assert.equal(h.calls.find((c) => c.method === 'answerPreCheckoutQuery').params.ok, true);
  await h.bot.handleUpdate({ update_id: h.upd(), message: { message_id: 5, from: users[0], chat: { id: 11, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 25, invoice_payload: 'prem:ELIX_GREAT' } } });
  assert.equal((await h.store.getHero('11')).stash.ELIX_GREAT, 1);
});

test('после рейда герои получают XP, золото и дроп один раз, в чат уходят «Награды»', async () => {
  const h = harness();
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Разбойник/);
  await h.click(users[1], /Воин/);
  await h.click(users[0], /Старт/);
  // гоним рейд по таймерам до итога
  let guard = 0;
  while ((await h.row()).state.phase !== 'SUMMARY' && guard++ < 60) { h.advance(61e3 * 3); await h.bot.sweep(); }
  const r = await h.row();
  assert.equal(r.state.phase, 'SUMMARY');
  const a = await h.store.getHero('11');
  assert.ok(a.xp > 0 || a.level > 1, 'XP начислен');
  assert.ok(a.gold > 0);
  for (let i = 0; i < 5; i++) { h.advance(61e3); await h.bot.sweep(); } // очередь сообщений
  const rewards = h.calls.filter((c) => c.method === 'sendMessage' && String(c.params.text).includes('Награды героев'));
  assert.equal(rewards.length, 1);
  assert.match(rewards[0].params.text, /Аня: \+\d+ XP/);
  const gold = a.gold;
  await h.bot.sweep();
  assert.equal((await h.store.getHero('11')).gold, gold, 'повторно не начисляется');
});

test('меню героя: устаревшее эфемерное и лимит правок объясняются игроку, а не молчат', async () => {
  const calls = [];
  let fail = null;
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === 'editEphemeralMessageText' && fail) return { ok: false, error_code: fail.code, description: fail.description };
    if (/^send/.test(method)) return { ok: true, result: { message_id: 1, chat: { id: params.chat_id } } };
    return { ok: true, result: true };
  };
  const store = createMemoryStore();
  const bot = createBot({ api, store, now: () => 1e12, log: () => {}, botUsername: 'b' });
  await bot.handleUpdate({ update_id: 1, message: { message_id: 1, from: users[0], chat: { id: CHAT, type: 'group' }, text: '/raid' } });
  const click = (data) => bot.handleUpdate({ update_id: 2, callback_query: { id: 'x', from: users[0], data, message: { message_id: 1, chat: { id: CHAT }, ephemeral_message_id: 9 } } });
  fail = { code: 400, description: 'Bad Request: MESSAGE_NOT_FOUND' };
  await click('h:s');
  const a = calls.filter((c) => c.method === 'answerCallbackQuery').pop();
  assert.match(a.params.text, /устарело/);
  fail = { code: 429, description: 'Too Many Requests' };
  await click('h:s');
  assert.match(calls.filter((c) => c.method === 'answerCallbackQuery').pop().params.text, /лимит правок/);
});

test('/raid уступает дорогу вылазке дня в лобби и не сжигает день', async () => {
  const h = harness();
  await h.msg(users[0], '/daily');
  let r = await h.row();
  assert.equal(r.state.mode, 'SORTIE');
  await h.msg(users[0], '/raid');
  r = await h.row();
  assert.equal(r.state.mode, 'FAST', 'начался обычный рейд');
  assert.notEqual(r.state.phase, 'SUMMARY');
  assert.equal(r.daily.lastDay ?? null, null, 'день вылазки не потрачен');
});
