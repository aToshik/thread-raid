import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../core/bot.js';
import { createMemoryStore } from '../core/memory-store.js';
import { callLLM, validateScene, buildGMInput } from '../../gm/index.js';

const CHAT = -4242;
const A = { id: 11, first_name: 'Аня' };
const B = { id: 22, first_name: 'Борис' };

function setup() {
  let t = Date.UTC(2026, 11, 4, 12, 0, 0); let msgId = 100;
  const calls = []; const llm = [];
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === 'sendWidget') return { ok: false, error_code: 400, description: 'INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
    if (/^send/.test(method)) return { ok: true, result: { message_id: ++msgId, chat: { id: params.chat_id } } };
    return { ok: true, result: true };
  };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); llm.push(body);
    const boss = /BOSS/.test(body.messages[0].content) && /"phase":"BOSS"/.test(body.messages[0].content);
    const answer = { scene_title: boss ? 'Склеп короля' : 'Оружейная костей', scene_text: boss ? 'Король-лич заносит посох над залом.' : 'Скелеты стерегут ржавые стойки.', modifier_id: 'MOD_NONE', roast: '{p1} прикрыл всех собой, а у {p2} почти не осталось здоровья. Героизм налицо.', roast_target: 'p1' };
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 10 } }) };
  };
  const store = createMemoryStore(); const logs = [];
  const bot = createBot({ api, store, now: () => t, log: (e) => logs.push(e), gm: { apiKey: 'sk-ant-test', fetch }, config: { chatBudget: 100 } });
  let upd = 0;
  const msg = (from, text) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++msgId, from, chat: { id: CHAT, type: 'group' }, text } });
  const press = async (from, cmd) => { const s = (await store.get(CHAT)).state; return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `c${upd}`, from, data: `t1|${s.short}|${s.phaseSeq}|${cmd}`, message: { message_id: msgId, chat: { id: CHAT } } } }); };
  const board = () => calls.filter((c) => c.method === 'sendRichMessage' || c.method === 'editMessageText').at(-1).params.rich_message.html;
  return { bot, calls, llm, logs, msg, press, store, board, advance: (ms) => { t += ms; } };
}

test('GM пишет сцену следующей фазы в перерыве: подкол с «🎙 Мастер:» виден на доске итога, после открытия второй вызов не нужен', async () => {
  const h = setup();
  await h.msg(A, '/raid');
  await h.press(A, 'JG'); await h.press(B, 'JS'); await h.press(A, 'S');
  const base = h.llm.length;
  await h.press(A, 'OSTRIKE'); await h.press(B, 'OCOVER');
  assert.equal((await h.store.get(CHAT)).state.phase, 'INTERMISSION');
  assert.equal(h.llm.length, base + 1, 'вторая сцена приготовлена уже в перерыве');
  h.advance(5000); await h.bot.sweep();
  assert.match(h.board(), /🎙 <b>Мастер:<\/b> <i>Аня прикрыл всех собой, а у Борис почти не осталось здоровья/, 'подкол по итогу с метками, заменёнными на имена');
  assert.ok(!JSON.stringify(h.llm).includes('Аня') && !JSON.stringify(h.llm).includes('Борис'), 'имена в LLM не уходят');
  await h.press(A, 'N'); await h.press(B, 'N');
  const s = (await h.store.get(CHAT)).state;
  assert.equal(s.phase, 'ROOM');
  assert.equal(h.llm.length, base + 1, 'при открытии комнаты LLM повторно не зовём');
  assert.equal(s.scene.text, 'Скелеты стерегут ржавые стойки.');
  assert.equal(s.scene.voice, 'llm');
  h.advance(5000); await h.bot.sweep();
  assert.match(h.board(), /🎙 <b>Мастер:<\/b> <i>Скелеты стерегут/, 'сцена помечена голосом мастера');
  const gmLog = h.logs.filter((e) => e.event === 'gm');
  assert.ok(gmLog.every((e) => e.voice === 'llm' && Array.isArray(e.fallback_fields)));
});

test('системный промпт кешируется, а ответ без вариантов комнаты не считается починкой', async () => {
  let body;
  const fetch = async (u, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{}' }], usage: {} }) }; };
  await callLLM({ apiKey: 'k', fetch, system: 'сис', schema: { type: 'object' }, input: {} });
  assert.deepEqual(body.system, [{ type: 'text', text: 'сис', cache_control: { type: 'ephemeral' } }]);
  const req = buildGMInput(null, { next: { phase: 'ROOM', step: 1 }, party: [{ user_id: 'a', archetype: 'GUARD', preset: 'DEFEND', hp: 50, max_hp: 100, afk: true }], match_id: 'm' });
  assert.equal(req.input.party[0].afk, true);
  const { scene, repairs } = validateScene({ scene_title: 'Склеп', scene_text: 'Тут тихо и сыро.', modifier_id: 'MOD_NONE', roast: 'Отряд идёт вперёд.', roast_target: 'squad' }, req);
  assert.deepEqual(repairs, []);
  assert.equal(scene.choices.length, 2, 'варианты берутся из движка');
});
