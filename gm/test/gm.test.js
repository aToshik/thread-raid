import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as GM from '../index.js';

const { LIMITS, FALLBACK_SCENES, ROAST_TEMPLATES, MODIFIERS, CHOICES } = GM;

// --- фикстуры в формате state.lastResult.report движка ---
const fighters = [
  { user_id: 'u1', archetype: 'BLADE', preset: 'AGGRO', hp_before: 80, hp_after: 20, max_hp: 100, dmg_dealt: 140, healed: 0, downed: false, countered: false },
  { user_id: 'u2', archetype: 'GUARD', preset: 'DEFEND', hp_before: 140, hp_after: 120, max_hp: 140, dmg_dealt: 30, healed: 0, downed: false, countered: false },
  { user_id: 'u3', archetype: 'SPARK', preset: 'FOCUS', hp_before: 70, hp_after: 0, max_hp: 80, dmg_dealt: 10, healed: 45, downed: true, countered: false },
];
const roomReport = { phase: 'ROOM', step: 1, outcome: 'WIN', choice_id: 'RUSH', modifier_id: 'MOD_ACID_MIST', boss: null, fighters };
const names = { u1: 'Алекс', u2: 'Маша <b>', u3: 'Очень-очень-длинное-имя-игрока' };
const ctx = { next: { phase: 'ROOM', step: 2 }, names, voters: ['u1', 'u2'], match_id: 'raid_1', phaseSeq: 4, recent_modifiers: ['MOD_ACID_MIST'] };

const okResponse = (obj, extra = {}) => async () => ({
  ok: true, status: 200,
  text: async () => JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], usage: { input_tokens: 1, output_tokens: 1 }, ...extra }),
});
const goodLLM = {
  scene_title: 'Зал гудящих стоек', scene_text: 'Стойки гудят, дроиды скучают. Где-то за ними сундук.',
  modifier_id: 'MOD_OVERCHARGE', roast: '{p1} на Натиске с 20% HP. Смело, но хил не бесконечный.', roast_target: 'p1',
  choice_a_id: 'RUSH', choice_a_label: 'Снести дроидов', choice_b_id: 'SNEAK', choice_b_label: 'Проскользнуть за стойками',
};

test('15 запасных сцен: 9 комнат по 3 на шаг, 6 боссовых по 2 на намерение', () => {
  assert.equal(FALLBACK_SCENES.length, 15);
  for (const step of [1, 2, 3]) assert.equal(FALLBACK_SCENES.filter((s) => s.phase === 'ROOM' && s.step === step).length, 3);
  for (const intent of ['SMASH', 'BULWARK', 'CHANNEL']) assert.equal(FALLBACK_SCENES.filter((s) => s.intent === intent).length, 2);
  assert.equal(new Set(FALLBACK_SCENES.map((s) => s.scene_id)).size, 15);
});

test('запасные сцены укладываются в лимиты и правила', () => {
  for (const s of FALLBACK_SCENES) {
    assert.ok(s.title.length <= LIMITS.title, `${s.scene_id} title ${s.title.length}`);
    assert.ok(s.text.length <= LIMITS.text, `${s.scene_id} text ${s.text.length}`);
    assert.ok(MODIFIERS[s.modifier_id].phases.includes(s.phase), `${s.scene_id} modifier phase`);
    assert.ok(GM.isRussian(s.text) && !GM.isOffensive(s.text) && !GM.isOffensive(s.title), s.scene_id);
    if (s.phase === 'ROOM') {
      assert.equal(s.choices.length, 2);
      assert.notEqual(s.choices[0].id, s.choices[1].id);
      for (const c of s.choices) {
        assert.ok(CHOICES[c.id], c.id);
        assert.ok(GM.choiceButtonText(c).length <= LIMITS.label + 3, `${s.scene_id} label ${c.label}`);
      }
    } else assert.equal(s.choices.length, 0);
  }
});

test('подколы помещаются в лимит даже с самым длинным именем', () => {
  const longName = 'Я'.repeat(LIMITS.name);
  for (const [tag, arr] of Object.entries(ROAST_TEMPLATES)) {
    assert.equal(arr.length, 3, tag);
    for (const t of arr) {
      const s = t.replace('{p}', longName);
      assert.ok(s.length <= LIMITS.roast, `${tag}: ${s.length} ${s}`);
      assert.ok(!GM.isOffensive(t), `${tag}: ${t}`);
    }
  }
});

test('фильтр мата: ловит грубость, не трогает обычные слова', () => {
  for (const bad of ['ты тупой', 'Идиот на Натиске', 'блять', 'сука', 'полный лох', 'дебил']) assert.ok(GM.isOffensive(bad), bad);
  for (const okw of ['хлеба', 'тупик', 'лохмотья', 'небо', 'сукно', 'подлога', 'уступ', 'Застрахуйтесь'.slice(0, 5)]) assert.ok(!GM.isOffensive(okw), okw);
});

test('модификаторы и варианты совпадают с контрактом движка', () => {
  assert.deepEqual(Object.keys(MODIFIERS).sort(), ['MOD_ACID_MIST', 'MOD_BOSS_RAGE', 'MOD_IRON_WALL', 'MOD_NONE', 'MOD_OVERCHARGE']);
  assert.deepEqual(Object.keys(CHOICES).sort(), ['LOOT', 'RUSH', 'SAFE', 'SNEAK']);
  assert.deepEqual(MODIFIERS.MOD_BOSS_RAGE.phases, ['BOSS']);
});

test('схема для API без maxLength/minLength и с additionalProperties:false', () => {
  for (const schema of [GM.SCENE_SCHEMA, GM.EPILOGUE_SCHEMA]) {
    const s = JSON.stringify(schema);
    assert.ok(!/maxLength|minLength|minItems|maxItems/.test(s));
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
  }
});

test('buildGMInput: имена не уходят в LLM, метки и факты на месте', () => {
  const req = GM.buildGMInput(roomReport, ctx);
  const json = JSON.stringify(req.input);
  for (const n of Object.values(names)) assert.ok(!json.includes(n.slice(0, 4)), n);
  assert.ok(!json.includes('u1'));
  assert.deepEqual(req.tokens, { p1: 'u1', p2: 'u2', p3: 'u3' });
  assert.ok(req.input.facts.includes('p1:AGGRO_LOW_HP'));
  assert.ok(req.input.facts.includes('p3:DOWNED'));
  assert.ok(req.input.facts.includes('p3:NO_VOTE'));
  assert.ok(req.input.facts.includes('p1:TOP_DAMAGE'));
  assert.ok(!req.input.allowed_modifiers.includes('MOD_ACID_MIST'), 'не повторяем модификатор подряд');
  assert.ok(!req.input.allowed_modifiers.includes('MOD_BOSS_RAGE'), 'ярость только у босса');
  assert.equal(req.input.facts[0], 'p1:AGGRO_LOW_HP', 'приоритет фактов');
});

test('хороший ответ LLM -> действие GM_SCENE с именами', async () => {
  let sent;
  const fetch = async (url, init) => { sent = { url, init }; return okResponse(goodLLM)(); };
  const action = await GM.getGMAction(roomReport, ctx, { fetch, apiKey: 'k' });
  assert.equal(action.type, 'GM_SCENE');
  assert.equal(action.phaseSeq, 4);
  assert.equal(action.meta.source, 'llm');
  assert.equal(action.scene.modifier_id, 'MOD_OVERCHARGE');
  assert.ok(action.scene.roast.startsWith('Алекс на Натиске'));
  assert.deepEqual(action.scene.choices.map((c) => c.id), ['RUSH', 'SNEAK']);
  // запрос
  const body = JSON.parse(sent.init.body);
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.temperature, undefined);
  assert.equal(sent.init.headers['x-api-key'], 'k');
  assert.ok(sent.init.headers['anthropic-version']);
});

test('таймаут -> запасная сцена быстро и без исключений', async () => {
  const fetch = (url, init) => new Promise((_, reject) => { init.signal?.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }); });
  const t0 = Date.now();
  const action = await GM.getGMAction(roomReport, ctx, { fetch, apiKey: 'k', timeoutMs: 60 });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(action.meta.source, 'fallback');
  assert.equal(action.meta.error, 'timeout');
  assert.match(action.scene.scene_id, /^fb_room_0[4-6]$/, 'сцена второго шага');
  assert.notEqual(action.scene.modifier_id, 'MOD_ACID_MIST');
  assert.equal(action.scene.choices.length, 2);
  assert.ok(action.scene.roast.includes('Алекс'), 'подкол по главному факту');
});

test('ошибки API -> фоллбэк: 500, refusal, max_tokens, битый JSON, исключение, нет ключа', async () => {
  const cases = {
    http_500: async () => ({ ok: false, status: 500, text: async () => 'oops' }),
    refusal: okResponse(goodLLM, { stop_reason: 'refusal' }),
    max_tokens: okResponse(goodLLM, { stop_reason: 'max_tokens' }),
    exception: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{не json' }] }) }),
  };
  for (const [err, fetch] of Object.entries(cases)) {
    const a = await GM.getGMAction(roomReport, ctx, { fetch, apiKey: 'k' });
    assert.equal(a.meta.source, 'fallback', err);
    assert.equal(a.meta.error, err);
  }
  const a = await GM.getGMAction(roomReport, ctx, { fetch: async () => { throw new Error('net'); } });
  assert.equal(a.meta.error, 'no_api_key');
  const b = await GM.getGMAction(roomReport, ctx, { fetch: async () => { throw new Error('net'); }, apiKey: 'k' });
  assert.equal(b.meta.error, 'exception');
});

test('починка по полям: длинное, английское, грубое, чужие метки, запрещённый модификатор', async () => {
  const bad = {
    ...goodLLM,
    scene_title: 'Очень длинный заголовок сцены, который явно не влезет',
    scene_text: 'The droids are bored and the chest is right there behind the racks.',
    roast: '{p1} просто идиот, без обид.',
    modifier_id: 'MOD_BOSS_RAGE',
    choice_b_id: 'RUSH',
  };
  const a = await GM.getGMAction(roomReport, ctx, { fetch: okResponse(bad), apiKey: 'k' });
  assert.equal(a.meta.source, 'llm_repaired');
  assert.ok(a.scene.title.length <= LIMITS.title);
  assert.ok(GM.isRussian(a.scene.text));
  assert.ok(!GM.isOffensive(a.scene.roast));
  assert.notEqual(a.scene.modifier_id, 'MOD_BOSS_RAGE');
  assert.equal(new Set(a.scene.choices.map((c) => c.id)).size, 2);
  assert.ok(a.meta.repairs.includes('text:not_russian'));
  assert.ok(a.meta.repairs.includes('roast:offensive'));
  assert.ok(a.meta.repairs.includes('modifier:not_allowed'));
  assert.ok(a.meta.repairs.includes('choices:invalid'));

  const ghost = await GM.getGMAction(roomReport, ctx, { fetch: okResponse({ ...goodLLM, roast: '{p4} опять спит. Классика.' }), apiKey: 'k' });
  assert.ok(ghost.meta.repairs.includes('roast:unknown_token'));
});

test('имена чистятся от разметки и обрезаются', async () => {
  const a = await GM.getGMAction(roomReport, ctx, { fetch: okResponse({ ...goodLLM, roast: '{p2} и {p3} держат строй. Почти.' }), apiKey: 'k' });
  assert.ok(!a.scene.roast.includes('<'));
  assert.ok(a.scene.roast.includes('Маша'));
  assert.ok(a.scene.roast.includes('…'), 'длинное имя обрезано');
  assert.ok(a.scene.roast.length <= LIMITS.roast);
});

test('босс: намерение, без вариантов, ярость разрешена', async () => {
  const bossCtx = { ...ctx, next: { phase: 'BOSS', step: 1, intent: 'CHANNEL' }, recent_modifiers: [] };
  const req = GM.buildGMInput(roomReport, bossCtx);
  assert.equal(req.input.next.boss.intent, 'CHANNEL');
  assert.deepEqual(req.input.allowed_choices, []);
  assert.ok(req.input.allowed_modifiers.includes('MOD_BOSS_RAGE'));
  const fb = await GM.getGMAction(roomReport, bossCtx, { disabled: true });
  assert.match(fb.scene.scene_id, /^fb_boss_0[56]$/);
  assert.deepEqual(fb.scene.choices, []);
  const llm = await GM.getGMAction(roomReport, bossCtx, { fetch: okResponse({ ...goodLLM, modifier_id: 'MOD_BOSS_RAGE', choice_a_id: 'NONE', choice_b_id: 'NONE', choice_a_label: '', choice_b_label: '' }), apiKey: 'k' });
  assert.equal(llm.meta.source, 'llm');
  assert.deepEqual(llm.scene.choices, []);
});

test('первая комната без отчёта: роль лобби, подкол FIRST', async () => {
  const party = fighters.map(({ user_id, archetype, preset, max_hp }) => ({ user_id, archetype, preset, hp: max_hp, max_hp }));
  const a = await GM.getGMAction(null, { next: { phase: 'ROOM', step: 1 }, party, names, match_id: 'm2', phaseSeq: 1 }, { disabled: true });
  assert.match(a.scene.scene_id, /^fb_room_0[1-3]$/);
  assert.ok(ROAST_TEMPLATES.FIRST.includes(a.scene.roast));
});

test('детерминизм: одинаковый вход -> одинаковая запасная сцена', async () => {
  const a = await GM.getGMAction(roomReport, ctx, { disabled: true });
  const b = await GM.getGMAction(roomReport, ctx, { disabled: true });
  assert.deepEqual(a.scene, b.scene);
});

test('недавние сцены не повторяются', () => {
  const req = GM.buildGMInput(roomReport, { ...ctx, recent_scene_ids: ['fb_room_04', 'fb_room_05'] });
  assert.equal(GM.pickFallbackScene(req).scene_id, 'fb_room_06');
});

test('хроника боя', async () => {
  const boss1 = { phase: 'BOSS', step: 1, outcome: 'WIN', choice_id: null, modifier_id: 'MOD_NONE', boss: { intent: 'SMASH', hp_before: 1500, hp_after: 900, max_hp: 1500 }, fighters: fighters.map((f) => ({ ...f, countered: f.user_id === 'u2' })) };
  const text = GM.renderChronicle([roomReport, { ...roomReport, step: 2, choice_id: 'SNEAK' }, boss1], { names, outcome: 'WIN', match_id: 'raid_1' });
  assert.match(text, /Хроника рейда: Король-лич/);
  assert.match(text, /Больше всех урона: Алекс, 420/);
  assert.match(text, /Главный лекарь: Очень-очень-дли…, 135 HP/);
  assert.match(text, /Падений за рейд: 3/);
  assert.match(text, /угаданы: 1 из 1/);
  assert.match(text, /Ворваться с боем → Тайный ход/);
  assert.ok(text.length < 1024, 'влезает в подпись');
  const epi = await GM.getEpilogue([roomReport, boss1], { names, outcome: 'WIN' }, { fetch: okResponse({ epilogue: 'Рейд окончен, {p1} снова тащит.', mvp_line: 'Герой дня: {p1}.' }), apiKey: 'k' });
  assert.equal(epi.source, 'llm');
  assert.match(epi.epilogue, /Алекс снова тащит/);
  const epiFb = await GM.getEpilogue([roomReport], { outcome: 'LOSS' }, { disabled: true });
  assert.ok(GM.EPILOGUE_TEMPLATES.LOSS.includes(epiFb.epilogue));
});

test('callback_data ≤ 64 байт', () => {
  assert.equal(GM.buildCallbackData('v', 'raid_20261204_chat991', 3, 'RUSH'), 'v:raid_20261204_chat991:3:RUSH');
  assert.throws(() => GM.buildCallbackData('v', 'я'.repeat(40)));
});

test('лог не роняет игру', async () => {
  const a = await GM.getGMAction(roomReport, ctx, { disabled: true, log: () => { throw new Error('boom'); } });
  assert.equal(a.meta.source, 'fallback');
});

test('итог матча движка VICTORY/DEFEAT/CANCELLED', () => {
  assert.equal(GM.normalizeOutcome('VICTORY'), 'WIN');
  assert.equal(GM.normalizeOutcome('DEFEAT'), 'LOSS');
  assert.equal(GM.normalizeOutcome('CANCELLED'), 'CANCELLED');
  const win = GM.renderChronicle([roomReport], { names, outcome: 'VICTORY', match_id: 'x' });
  assert.ok(GM.CHRONICLE_TEMPLATES.outcome_win.some((t) => win.includes(t.replace('{boss}', 'Король-лич'))), win);
  assert.ok(!/отступает|устоял|цел\./.test(win));
  const cancel = GM.renderChronicle([roomReport], { names, outcome: 'CANCELLED', match_id: 'x' });
  assert.ok(GM.CHRONICLE_TEMPLATES.outcome_cancelled.some((t) => cancel.includes(t.replace('{boss}', 'Король-лич'))));
});

test('sat_out из отчёта движка считается пропуском хода', () => {
  const r = { ...roomReport, fighters: fighters.map((f) => ({ ...f, sat_out: f.user_id === 'u2' })) };
  const req = GM.buildGMInput(r, { ...ctx, voters: undefined });
  assert.ok(req.input.facts.includes('p2:NO_VOTE'));
});

// --- сюжет рейда ---
const story = {
  arc_id: 'CANDLES', title: 'Свечи Серого Брода', hook: 'Гаснут свечи.', boss: { name: 'Король-лич', motive: 'Хочет вспомнить лицо.' },
  so_far: ['У гоблинов нашли письмо.'], secrets_found: 0, stage: 'rising',
  beat: { title: 'Оружейная мёртвых', text: 'Скелеты-лучники стерегут стойки.', enemy: 'DRONE', modifier: 'MOD_OVERCHARGE' },
};

test('сюжет: блок story уходит в запрос к LLM, имена игроков не уходят', () => {
  const req = GM.buildGMInput(roomReport, { ...ctx, story });
  assert.equal(req.input.story.beat.title, 'Оружейная мёртвых');
  assert.ok(!JSON.stringify(req.input).includes('Алекс'));
  assert.ok(!('story' in GM.buildGMInput(roomReport, ctx).input));
});

test('сюжет: при сбое LLM берётся текст бита из арки, а не общий запасной пул', async () => {
  const req = GM.buildGMInput(roomReport, { ...ctx, story });
  const out = await GM.getGMScene(req, { disabled: true });
  assert.equal(out.source, 'fallback');
  assert.equal(out.scene.title, 'Оружейная мёртвых');
  assert.equal(out.scene.text, 'Скелеты-лучники стерегут стойки.');
  assert.equal(out.scene.modifier_id, 'MOD_OVERCHARGE');
  assert.equal(out.scene.choices.length, 2);
});

test('сюжет: плохое поле от LLM чинится текстом бита', () => {
  const req = GM.buildGMInput(roomReport, { ...ctx, story });
  const { scene, repairs } = GM.validateScene({ ...goodLLM, scene_text: '' }, req);
  assert.ok(repairs.includes('text:empty'));
  assert.equal(scene.text, 'Скелеты-лучники стерегут стойки.');
});

test('сюжет: хроника показывает арку, биты и финал', () => {
  const text = GM.renderChronicle([roomReport], { names, outcome: 'VICTORY', match_id: 'm', story: { title: 'Свечи Серого Брода', lines: ['Бит один.', 'Бит два.'], ending: 'Лич рассыпается.' } });
  assert.match(text, /Свечи Серого Брода/);
  assert.match(text, /• Бит один\./);
  assert.match(text, /Лич рассыпается\./);
});

test('эпилог получает повышения уровня и добычу игроков', async () => {
  let sent = null;
  const fetch = async (url, init) => { sent = JSON.parse(init.body); return okResponse({ epilogue: 'Рейд окончен, {p1} вырос.', mvp_line: '' })(url, init); };
  await GM.getEpilogue([roomReport], { names, outcome: 'WIN', rewards: { [fighters[0].user_id]: { up: 4, loot: ['Закалённый Меч'] } } }, { fetch, apiKey: 'k' });
  const body = JSON.stringify(sent);
  assert.match(body, /lvl_up/);
  assert.match(body, /Закалённый Меч/);
});
