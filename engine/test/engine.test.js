import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch, reduce, checkDeadlines, nextDeadline, buildBoardViewModel, buildPersonalViewModel,
  toWidgetData, WIDGET_ENUMS, renderBoardHtml, buttonToAction, utf8Bytes, encodeButton, decodeButton, MAX_BYTES, content,
} from '../src/index.js';
import { simulateFight } from '../src/combat.js';
import { makeRng } from '../src/rng.js';

const { ROOM_ACTIONS } = content;
const T0 = Date.UTC(2026, 11, 4, 12, 0);
const MIN = 60e3;
const users = ['101', '102', '103', '104'];
const archs = ['GUARD', 'SPARK', 'BLADE', 'BLADE'];

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}
/** reduce, который падает на ошибке и проверяет чистоту функции */
function act(s, action, now = T0) {
  const before = JSON.stringify(s);
  const r = reduce(deepFreeze(s), action, now);
  assert.equal(JSON.stringify(s), before, 'reduce must not mutate input');
  assert.equal(r.error, null, `unexpected error ${r.error?.code} for ${action.type}`);
  checkInvariants(r.state);
  return skipPause(r, now);
}
/** Перерыв между раундами в тестах по умолчанию пропускаем: все жмут «Дальше». Событие INTERMISSION остаётся в events. */
function skipPause(r, now = T0) {
  let { state } = r;
  const events = [...r.events];
  while (state.phase === 'INTERMISSION') {
    for (const p of state.players) {
      const x = reduce(state, { type: 'NEXT', userId: p.id }, now);
      state = x.state; events.push(...x.events);
      if (state.phase !== 'INTERMISSION') break;
    }
  }
  return { ...r, state, events };
}
function checkInvariants(s) {
  assert.ok(content.LIMITS.maxPlayers >= s.players.length);
  for (const p of s.players) {
    assert.ok(Number.isInteger(p.hp) && p.hp >= 0 && p.hp <= p.maxHp, `hp out of range: ${p.hp}/${p.maxHp}`);
    assert.ok(content.PRESETS[p.preset] && content.ARCHETYPES[p.arch]);
  }
  if (s.boss) assert.ok(s.boss.hp >= 0 && s.boss.hp <= s.boss.maxHp);
  if (s.phase === 'ROOM') assert.ok(s.step >= 1 && s.step <= content.LIMITS.rooms);
  if (s.phase === 'BOSS') assert.ok(s.step >= 1 && s.step <= content.LIMITS.bossRounds);
  assert.equal(s.phase === 'SUMMARY', s.outcome !== null);
}
function lobby(n = 3, seed = 'seed-1') {
  let s = createMatch({ matchId: 'm1', chatId: -1001, leaderId: users[0], seed, now: T0 });
  for (let i = 0; i < n; i++) s = act(s, { type: 'JOIN', userId: users[i], name: `P${i}`, arch: archs[i] }).state;
  return s;
}

// ------------------------------------------------------------ лобби

test('лобби: вступление, смена класса, выход, передача лидерства, лимит мест', () => {
  let s = lobby(4);
  assert.equal(s.players.length, 4);
  const full = reduce(s, { type: 'JOIN', userId: '999', arch: 'GUARD' }, T0);
  assert.equal(full.error.code, 'FULL');
  assert.equal(full.state, s, 'на ошибке state возвращается как есть');

  s = act(s, { type: 'JOIN', userId: '102', arch: 'BLADE' }).state;
  assert.equal(s.players.find((p) => p.id === '102').arch, 'BLADE');
  assert.equal(s.players.find((p) => p.id === '102').preset, content.DEFAULT_PRESET.BLADE);

  s = act(s, { type: 'LEAVE', userId: '101' }).state;
  assert.equal(s.leaderId, '102', 'лидерство переходит первому в отряде');
  assert.equal(reduce(s, { type: 'START', userId: '103' }, T0).error.code, 'NOT_LEADER');
});

test('лобби: старт без игроков запрещён, по дедлайну пустое лобби отменяется', () => {
  const s = createMatch({ matchId: 'empty', leaderId: '1', now: T0 });
  assert.equal(reduce(s, { type: 'START', userId: '1' }, T0).error.code, 'NOT_ENOUGH');
  assert.equal(checkDeadlines(s, T0 + 4 * MIN).changed, false);
  const r = checkDeadlines(s, T0 + 5 * MIN);
  assert.equal(r.state.phase, 'SUMMARY');
  assert.equal(r.state.outcome, 'CANCELLED');
  assert.equal(nextDeadline(r.state), null);
});

test('лобби: по дедлайну с игроками рейд стартует сам', () => {
  const r = checkDeadlines(lobby(2), T0 + 5 * MIN);
  assert.equal(r.state.phase, 'ROOM');
  assert.equal(r.state.step, 1);
  assert.ok(r.events.some((e) => e.type === 'PHASE_OPENED' && e.needsGmScene));
});

// ------------------------------------------------------------ полный цикл

function playFullMatch(seed, { counter = true } = {}) {
  let s = lobby(3, seed);
  let now = T0;
  s = act(s, { type: 'START', userId: '101' }, now).state;
  const events = [];
  for (let k = 1; k <= 3; k++) {
    assert.equal(s.phase, 'ROOM'); assert.equal(s.step, k);
    now += MIN;
    s = act(s, { type: 'PRESET', userId: '103', preset: 'FOCUS' }, now).state;
    assert.equal(s.phase, 'ROOM', 'пресет в комнате не закрывает фазу');
    for (const u of users.slice(0, 3)) {
      if (s.phase !== 'ROOM' || s.players.find((p) => p.id === u)?.sitOut) continue;
      const r = act(s, { type: 'VOTE', userId: u, choice: 'A', phaseSeq: s.phaseSeq }, now);
      s = r.state; events.push(...r.events);
    }
  }
  while (s.phase === 'BOSS') {
    now += MIN;
    const pre = counter ? content.BOSS_INTENTS[s.boss.intent].counter : 'AGGRO';
    for (const u of users.slice(0, 3)) {
      if (s.phase !== 'BOSS') break;
      if (s.players.find((p) => p.id === u)?.sitOut) continue;
      if (u !== '102') { const p = act(s, { type: 'PRESET', userId: u, preset: pre }, now); s = p.state; events.push(...p.events); }
      const r = act(s, { type: 'READY', userId: u }, now);
      s = r.state; events.push(...r.events);
    }
  }
  return { s, events };
}

test('полный цикл: LOBBY → 3 комнаты → босс → SUMMARY с досрочным закрытием фаз', () => {
  const { s, events } = playFullMatch('full-1');
  assert.equal(s.phase, 'SUMMARY');
  assert.ok(['VICTORY', 'DEFEAT'].includes(s.outcome));
  assert.equal(s.history.filter((h) => h.phase === 'ROOM').length, 3);
  const bossRounds = s.history.filter((h) => h.phase === 'BOSS').length;
  assert.ok(bossRounds >= 1 && bossRounds <= 3);
  assert.equal(events.filter((e) => e.type === 'EARLY_CLOSE').length, 3 + bossRounds);
  assert.ok(events.some((e) => e.type === 'MATCH_ENDED'));
  assert.equal(s.summary.table.length, 3);
  assert.ok(s.summary.mvp);
  if (s.outcome === 'VICTORY') assert.equal(s.boss.hp, 0);
  // после конца действия отклоняются
  assert.equal(reduce(s, { type: 'VOTE', userId: '101', choice: 'A' }, T0 + 99 * MIN).error.code, 'FINISHED');
});

test('полный цикл только по дедлайнам (никто не нажал ни одной кнопки)', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  let now = T0;
  let guard = 0;
  while (s.phase !== 'SUMMARY') {
    assert.ok(guard++ < 20, 'матч должен закончиться за конечное число дедлайнов');
    assert.equal(checkDeadlines(s, s.deadline - 1).changed, false);
    now = s.deadline;
    const r = checkDeadlines(s, now);
    assert.ok(r.changed);
    checkInvariants(r.state);
    s = r.state;
  }
  const rooms = s.history.filter((h) => h.phase === 'ROOM');
  assert.equal(rooms.length, 3);
  assert.ok(rooms.every((r) => r.no_actions && r.by_deadline));
});

test('детерминизм: одинаковый seed и действия дают одинаковый результат', () => {
  const a = playFullMatch('same-seed').s;
  const b = playFullMatch('same-seed').s;
  assert.deepEqual(a, b);
  const c = playFullMatch('other-seed').s;
  assert.notDeepEqual(a.history, c.history);
});

test('контр-пресет против намерения босса помогает (на 40 сидах)', () => {
  const left = (m) => (m.s.boss ? m.s.boss.hp : 0);
  let withCounter = 0; let without = 0;
  for (let i = 0; i < 40; i++) {
    withCounter += left(playFullMatch(`cmp-${i}`, { counter: true }));
    without += left(playFullMatch(`cmp-${i}`, { counter: false }));
  }
  assert.ok(withCounter < without, `у босса осталось: с контрой ${withCounter}, без ${without}`);
});

test('поражение: босс не убит за 3 раунда', () => {
  let s = act(lobby(1), { type: 'START', userId: '101' }).state;
  while (s.phase === 'ROOM' || s.phase === 'INTERMISSION') s = checkDeadlines(s, s.deadline).state;
  s = JSON.parse(JSON.stringify(s));
  s.boss.hp = s.boss.maxHp = 99999;
  while (s.phase === 'BOSS' || s.phase === 'INTERMISSION') s = checkDeadlines(s, s.deadline).state;
  assert.equal(s.outcome, 'DEFEAT');
  assert.equal(s.history.filter((h) => h.phase === 'BOSS').length, 3);
});

test('отмена рейда лидером в любой фазе', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  assert.equal(reduce(s, { type: 'CANCEL', userId: '102' }, T0).error.code, 'NOT_LEADER');
  s = act(s, { type: 'CANCEL', userId: '101' }).state;
  assert.equal(s.outcome, 'CANCELLED');
});

// ------------------------------------------------------------ правила фаз

test('исход комнаты складывается из действий всех, а не из большинства', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  s = act(s, { type: 'ROOM_ACT', userId: '101', act: 'SCOUT' }).state;
  const r = act(s, { type: 'ROOM_ACT', userId: '102', act: 'COVER' });
  const rep = r.events.find((e) => e.type === 'ROOM_RESOLVED').report;
  assert.deepEqual(rep.actions, { 101: 'SCOUT', 102: 'COVER' });
  assert.ok(rep.secret, 'разведка открыла тайный путь');
  assert.ok(!rep.global_effects.some((g) => g.op === 'dmg_taken_mult'), 'прикрыли, штрафа нет');
  assert.equal(rep.fighters.find((f) => f.user_id === '101').act, 'SCOUT');
});

test('действие класса доступно только своему классу', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const arch = s.players[0].arch;
  const other = Object.entries(ROOM_ACTIONS).find(([, a]) => a.classes && !a.classes.includes(arch))[0];
  assert.equal(reduce(s, { type: 'ROOM_ACT', userId: '101', act: other }, T0).error.code, 'BAD_ARG');
  assert.equal(reduce(s, { type: 'ROOM_ACT', userId: '101', act: 'НЕТ' }, T0).error.code, 'BAD_ARG');
});

test('действие можно поменять до закрытия фазы', () => {
  let s = act(lobby(3), { type: 'START', userId: '101' }).state;
  s = act(s, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }).state;
  s = act(s, { type: 'ROOM_ACT', userId: '101', act: 'COVER' }).state;
  assert.equal(s.players[0].roomAct, 'COVER');
  assert.equal(s.phase, 'ROOM');
});

test('устаревшая кнопка и клик после дедлайна получают STALE', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const oldSeq = s.phaseSeq;
  s = act(s, { type: 'VOTE', userId: '101', choice: 'A' }).state;
  s = act(s, { type: 'VOTE', userId: '102', choice: 'A' }).state;
  assert.equal(reduce(s, { type: 'VOTE', userId: '101', choice: 'A', phaseSeq: oldSeq }, T0).error.code, 'STALE');
  // дедлайн прошёл: reduce сам закрывает фазу и возвращает новое состояние вместе с ошибкой
  const late = reduce(s, { type: 'VOTE', userId: '101', choice: 'A', phaseSeq: s.phaseSeq }, s.deadline + 1);
  assert.equal(late.error.code, 'STALE');
  assert.equal(late.state.phase, 'INTERMISSION', 'после дедлайна наступает перерыв, а не сразу новая фаза');
  assert.equal(late.state.next.step, s.step + 1);
  assert.ok(late.events.some((e) => e.type === 'DEADLINE'));
});

test('вход посреди рейда: можно в комнатах, нельзя в бою с боссом', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  s = act(s, { type: 'JOIN', userId: '103', name: 'Late', arch: 'SPARK' }).state;
  assert.equal(s.players.length, 3);
  assert.equal(reduce(s, { type: 'JOIN', userId: '103', arch: 'GUARD' }, T0).error.code, 'WRONG_PHASE');
  while (s.phase === 'ROOM' || s.phase === 'INTERMISSION') s = checkDeadlines(s, s.deadline).state;
  assert.equal(reduce(s, { type: 'JOIN', userId: '104', arch: 'GUARD' }, T0).error.code, 'WRONG_PHASE');
});

test('чужие и неверные действия', () => {
  const s = act(lobby(2), { type: 'START', userId: '101' }).state;
  assert.equal(reduce(s, { type: 'VOTE', userId: '555', choice: 'A' }, T0).error.code, 'NOT_IN_MATCH');
  assert.equal(reduce(s, { type: 'VOTE', userId: '101', choice: 'C' }, T0).error.code, 'BAD_ARG');
  assert.equal(reduce(s, { type: 'READY', userId: '101' }, T0).error.code, 'WRONG_PHASE');
  assert.equal(reduce(s, { type: 'PRESET', userId: '101', preset: 'YOLO' }, T0).error.code, 'BAD_ARG');
  assert.equal(reduce(s, { type: 'NUKE' }, T0).error.code, 'BAD_ACTION');
  assert.equal(reduce(s, null, T0).error.code, 'BAD_ACTION');
});

// ------------------------------------------------------------ AI GM

test('GM_SCENE: применяется, режет длинные тексты, отклоняет чужие id', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const scene = {
    scene_id: 'gm_1', title: 'Т'.repeat(60), text: 'Длинный текст '.repeat(30), modifier_id: 'MOD_IRON_WALL',
    roast: 'Ну что, герои', choices: [{ id: 'SAFE', label: 'Тихо пройти' }, { id: 'LOOT', label: 'Х'.repeat(50) }],
  };
  s = act(s, { type: 'GM_SCENE', phaseSeq: s.phaseSeq, scene }).state;
  assert.equal(s.scene.source, 'gm');
  assert.equal(s.scene.title.length, 36);
  assert.ok(s.scene.text.length <= 140);
  assert.equal(s.scene.modifier, 'MOD_IRON_WALL');
  assert.deepEqual(s.scene.choices.map((c) => c.id), ['SAFE', 'LOOT']);
  assert.equal(s.scene.choices[1].label.length, 32);

  const bad = (sc) => reduce(s, { type: 'GM_SCENE', phaseSeq: s.phaseSeq, scene: { ...scene, ...sc } }, T0).error?.code;
  assert.equal(bad({ modifier_id: 'MOD_GOD_MODE' }), 'BAD_GM');
  assert.equal(bad({ choices: [{ id: 'SAFE' }, { id: 'SAFE' }] }), 'BAD_GM');
  assert.equal(bad({ choices: [{ id: 'WIN_NOW' }, { id: 'SAFE' }] }), 'BAD_GM');
  assert.equal(bad({ title: '' }), 'BAD_GM');
  assert.equal(reduce(s, { type: 'GM_SCENE', phaseSeq: s.phaseSeq - 1, scene }, T0).error.code, 'STALE');
});

test('GM_SCENE после первого голоса меняет только тексты, механику нет', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const before = { modifier: s.scene.modifier, ids: s.scene.choices.map((c) => c.id) };
  s = act(s, { type: 'VOTE', userId: '101', choice: 'A' }).state;
  const other = Object.keys(content.MODIFIERS).find((m) => m !== before.modifier);
  s = act(s, { type: 'GM_SCENE', phaseSeq: s.phaseSeq, scene: { title: 'Новая', text: 'Текст', modifier_id: other, choices: [{ id: 'RUSH', label: 'x' }, { id: 'SNEAK', label: 'y' }] } }).state;
  assert.equal(s.scene.title, 'Новая');
  assert.equal(s.scene.modifier, before.modifier);
  assert.deepEqual(s.scene.choices.map((c) => c.id), before.ids);
});

test('отчёт раунда соответствует контракту с /gm', () => {
  const { s } = playFullMatch('report');
  const room = s.history.find((h) => h.phase === 'ROOM');
  for (const k of ['phase', 'step', 'outcome', 'choice_id', 'modifier_id', 'boss', 'fighters']) assert.ok(k in room, k);
  for (const f of room.fighters) {
    for (const k of ['user_id', 'archetype', 'preset', 'hp_before', 'hp_after', 'max_hp', 'dmg_dealt', 'healed', 'downed', 'countered']) assert.ok(k in f, k);
  }
  const boss = s.history.find((h) => h.phase === 'BOSS');
  for (const k of ['intent', 'hp_before', 'hp_after', 'max_hp']) assert.ok(k in boss.boss, k);
});

// ------------------------------------------------------------ протокол и вид

test('utf8Bytes совпадает с TextEncoder', () => {
  for (const str of ['abc', 'Привет', '🛡 Страж', 't1|0k3a|7|VA', '𝄞x']) assert.equal(utf8Bytes(str), new TextEncoder().encode(str).length);
});

test('протокол кнопок: ≤64 байт, туда-обратно, from берётся из апдейта', () => {
  const s = lobby(2);
  const data = encodeButton(s, 'J', 'S');
  assert.ok(new TextEncoder().encode(data).length <= MAX_BYTES);
  assert.deepEqual(decodeButton(data), { short: s.short, phaseSeq: s.phaseSeq, cmd: 'J', arg: 'S' });
  const { action } = buttonToAction(data, { id: 777, first_name: 'Вася' }, s);
  assert.deepEqual(action, { type: 'JOIN', userId: '777', name: 'Вася', phaseSeq: s.phaseSeq, arch: 'SPARK' });
  assert.equal(buttonToAction(data.replace(s.short, 'zzzz'), { id: 1 }, s).error, 'STALE');
  assert.equal(buttonToAction('garbage', { id: 1 }, s).error, 'BAD_ACTION');
  assert.equal(buttonToAction(`t1|${s.short}|1|PZ`, { id: 1 }, s).error, 'BAD_ARG');
  assert.equal(decodeButton('x'.repeat(65)), null);
  assert.deepEqual(buttonToAction(encodeButton(s, 'M'), { id: 1 }, s), { ui: 'MENU', phaseSeq: s.phaseSeq });
});

test('доска, личное меню и виджет укладываются в лимиты Telegram во всех фазах', () => {
  let s = lobby(4, 'limits');
  s = JSON.parse(JSON.stringify(s));
  s.players.forEach((p, i) => { p.name = `Оченьдлинноеимя${i}`.slice(0, 16); });
  const seen = new Set();
  const check = (st) => {
    seen.add(st.phase);
    const vm = buildBoardViewModel(st);
    const html = renderBoardHtml(vm);
    assert.ok(html.text.length <= 4096, `text ${html.text.length}`);
    for (const b of vm.buttons.flat()) assert.ok(new TextEncoder().encode(b.data).length <= 64);
    for (const u of [...users, '999']) for (const b of buildPersonalViewModel(st, u).buttons.flat()) assert.ok(b.data.length <= 64);
    const w = toWidgetData(st);
    assert.ok(new TextEncoder().encode(w).length <= 1024, `widget ${w.length}`);
  };
  check(s);
  s = act(s, { type: 'START', userId: '101' }).state;
  while (s.phase !== 'SUMMARY') { check(s); s = checkDeadlines(s, s.deadline).state; }
  check(s);
  assert.deepEqual([...seen].sort(), ['BOSS', 'INTERMISSION', 'LOBBY', 'ROOM', 'SUMMARY']);
});

test('доска экранирует HTML в именах игроков', () => {
  const s = act(createMatch({ matchId: 'x', leaderId: '1', now: T0 }), { type: 'JOIN', userId: '1', name: '<b>Хак</b>&', arch: 'GUARD' }).state;
  const { text } = renderBoardHtml(buildBoardViewModel(s));
  assert.ok(text.includes('&lt;b&gt;Хак&lt;/b&gt;&amp;'));
});

// ------------------------------------------------------------ фазз

test('фазз: 300 матчей со случайными действиями и временем сохраняют инварианты', () => {
  const types = ['JOIN', 'LEAVE', 'START', 'PRESET', 'VOTE', 'READY', 'CANCEL', 'SKILL', 'TARGET'];
  for (let m = 0; m < 300; m++) {
    let x = m * 7919 + 1;
    const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; };
    let s = createMatch({ matchId: `f${m}`, leaderId: users[0], seed: m, now: T0 });
    let now = T0;
    let steps = 0;
    while (s.phase !== 'SUMMARY' && steps++ < 400) {
      now += rnd(3) === 0 ? rnd(4 * MIN) : rnd(5000);
      const type = types[rnd(types.length)];
      if (type === 'CANCEL' && rnd(20) !== 0) continue;
      const a = {
        type, userId: users[rnd(4)], name: 'F', arch: Object.keys(content.ARCHETYPES)[rnd(3)],
        preset: Object.keys(content.PRESETS)[rnd(3)], choice: rnd(2) ? 'A' : 'B',
        slot: String(rnd(3)), target: rnd(2) ? 'BOSS' : 'ADDS',
        phaseSeq: rnd(5) === 0 ? s.phaseSeq - 1 : s.phaseSeq,
      };
      const r = reduce(s, a, now);
      if (r.error) assert.ok(r.state.version >= s.version);
      else assert.ok(r.state.version > s.version);
      checkInvariants(r.state);
      s = r.state;
    }
    while (s.phase !== 'SUMMARY') { s = checkDeadlines(s, s.deadline).state; checkInvariants(s); }
    assert.ok(s.outcome);
  }
});

// ------------------------------------------------------------ приёмы и цели в бою с боссом

function toBoss(n = 2) {
  let s = act(lobby(n), { type: 'START', userId: '101' }).state;
  while (s.phase === 'ROOM' || s.phase === 'INTERMISSION') s = checkDeadlines(s, s.deadline).state;
  return s;
}

test('приёмы: выбор, перезарядка на следующий раунд, только в бою с боссом', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  assert.equal(reduce(s, { type: 'SKILL', userId: '101', slot: '1' }, T0).error.code, 'WRONG_PHASE');
  s = toBoss(2);
  assert.equal(s.phase, 'BOSS');
  const arch = s.players[0].arch;
  s = act(s, { type: 'SKILL', userId: '101', slot: '1' }).state;
  assert.equal(s.players[0].skill, content.SKILLS[arch][0].id);
  assert.equal(reduce(s, { type: 'SKILL', userId: '101', slot: '9' }, T0).error.code, 'BAD_ARG');
  assert.equal(reduce(s, { type: 'TARGET', userId: '101', target: 'MOON' }, T0).error.code, 'BAD_ARG');
  // выбор не закрывает раунд, закрывает только «Готов» от всех
  s = act(s, { type: 'TARGET', userId: '101', target: 'ADDS' }).state;
  assert.equal(s.phase, 'BOSS');
  s = act(s, { type: 'READY', userId: '101' }).state;
  assert.equal(s.phase, 'BOSS');
  const seq = s.phaseSeq;
  s = act(s, { type: 'READY', userId: '102' }).state;
  assert.ok(s.phaseSeq > seq, 'раунд закрылся, когда оба готовы');
  if (s.phase === 'BOSS') {
    assert.equal(s.players[0].skill, null, 'выбор раунда сбрасывается');
    assert.equal(s.players[0].skillCd, 1, 'приём отдыхает');
    assert.equal(reduce(s, { type: 'SKILL', userId: '101', slot: '1' }, T0).error.code, 'COOLDOWN');
    assert.equal(act(s, { type: 'SKILL', userId: '101', slot: '0' }).state.players[0].skill, null);
    s = act(act(s, { type: 'READY', userId: '101' }).state, { type: 'READY', userId: '102' }).state;
    if (s.phase === 'BOSS') assert.equal(s.players[0].skillCd, 0, 'к третьему раунду приём вернулся');
  }
});

test('приёмы и цели: у каждого приёма видимый эффект в симуляции', () => {
  const mk = (arch, skill, target = 'BOSS', n = 3) => {
    const heroes = [{ id: 'a', arch, preset: 'DEFEND', hp: content.ARCHETYPES[arch].hp, maxHp: content.ARCHETYPES[arch].hp, skill, target },
      { id: 'b', arch: 'BLADE', preset: 'AGGRO', hp: 100, maxHp: 100, skill: null, target }, { id: 'c', arch: 'SPARK', preset: 'FOCUS', hp: 90, maxHp: 90, skill: null, target }];
    const enemies = [{ key: 'BOSS', hp: 500, maxHp: 500, atk: 30, def: 4, isBoss: true },
      { key: 'ADD1', hp: content.ADDS.hp, maxHp: content.ADDS.hp, atk: 9, def: 2, isAdd: true }];
    return simulateFight({ heroes, enemies, effects: [], rng: makeRng({ rng: 7 }), ticks: 5, intent: 'SMASH', partySize: n });
  };
  const base = mk('GUARD', null);
  const taunt = mk('GUARD', 'TAUNT');
  const takenBy = (r, id) => r.stats[id].taken;
  const hitsOn = (r, id) => r.log.filter((e) => e.kind === 'hit' && e.dst === id).length;
  assert.ok(hitsOn(taunt, 'a') > hitsOn(base, 'a'), 'Заслон: в Воина летит больше ударов');
  assert.ok(takenBy(taunt, 'b') + takenBy(taunt, 'c') < takenBy(base, 'b') + takenBy(base, 'c'), 'Заслон: остальные целее');
  const rally = mk('GUARD', 'RALLY');
  assert.ok(rally.stats.b.dmg > base.stats.b.dmg, 'Клич усиливает союзников');
  const early = (r) => r.log.filter((e) => (e.kind === 'hit' || e.kind === 'crit') && e.src === 'a' && e.t <= 2).reduce((x, e) => x + e.amount, 0);
  assert.ok(early(mk('BLADE', 'RUSH')) > early(mk('BLADE', null)), 'Рывок бьёт сильнее в первые такты');
  assert.ok(mk('SPARK', 'WARD').stats.a.taken < mk('SPARK', null).stats.a.taken, 'Щит снижает потери');
  assert.ok(mk('SPARK', 'HOPE').stats.a.healed > mk('SPARK', null).stats.a.healed, 'Свет надежды лечит');
  assert.ok(mk('BLADE', 'SMOKE').log.some((e) => e.kind === 'miss'), 'Завеса даёт промахи');
  const adds = mk('GUARD', null, 'ADDS');
  assert.ok(adds.enemies.find((e) => e.isAdd).hp <= 0, 'цель «Прислужники» срубает слугу');
  assert.ok(adds.stats.a.addsKilled + adds.stats.b.addsKilled + adds.stats.c.addsKilled >= 1);
});

test('меню боя: стойка, приём, цель, «Готов»; прямой подсказки контр-стойки нигде нет', () => {
  const s = toBoss(2);
  const pvm = buildPersonalViewModel(s, '101');
  const texts = pvm.buttons.flat().map((b) => b.text).join(' | ');
  for (const re of [/Ярость/, /Защита/, /Прицел/, /Без приёма/, /Король-лич/, /Прислужники/, /Готов/, /Закрыть/]) assert.match(texts, re);
  const all = [pvm.lines.join('\n'), renderBoardHtml(buildBoardViewModel(s)).text].join('\n');
  assert.doesNotMatch(all, /Лучший ответ/);
  for (const p of Object.values(content.PRESETS)) assert.ok(!all.includes(`Лучший ответ: ${p.emoji}`));
  for (const b of pvm.buttons.flat()) assert.ok(new TextEncoder().encode(b.data).length <= MAX_BYTES);
});

test('SORTIE: 2 комнаты и не больше 2 раундов босса, сид дня даёт те же сцены, бонус HP', async () => {
  const { createMatch, reduce } = await import('../src/index.js');
  const play = (bonus) => {
    let s = createMatch({ matchId: 'x', leaderId: 'a', mode: 'SORTIE', seed: 'daily:2026-12-04', now: 0, daily: { day: '2026-12-04', no: 1 }, hpBonusPct: bonus });
    s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD' }, 0).state;
    s = reduce(s, { type: 'START', userId: 'a' }, 0).state;
    const scenes = [s.scene.sceneId];
    let t = 0;
    while (s.phase !== 'SUMMARY') {
      t += 1000;
      if (s.phase === 'ROOM') s = reduce(s, { type: 'VOTE', userId: 'a', choice: 'A' }, t).state;
      else s = reduce(s, { type: 'READY', userId: 'a' }, t).state;
      scenes.push(s.scene?.sceneId);
    }
    return { s, scenes };
  };
  const a = play(0); const b = play(0);
  assert.deepEqual(a.scenes, b.scenes);
  assert.equal(a.s.history.filter((r) => r.phase === 'ROOM').length, 2);
  assert.ok(a.s.history.filter((r) => r.phase === 'BOSS').length <= 2);
  assert.equal(a.s.players[0].maxHp, 150);
  assert.equal(play(0.05).s.players[0].maxHp, 158);
});

test('контент валиден: реестры действий, комнат и тайных путей согласованы', async () => {
  const { validateContent } = await import('../src/content-check.js');
  assert.deepEqual(validateContent(), []);
});

test('validateContent ловит ошибки контента', async () => {
  const { validateContent } = await import('../src/content-check.js');
  const A = content.ROOM_ACTIONS;
  A.BAD = { emoji: '💥', label: 'Сломать', hint: 'x', effects: [{ op: 'не_op', value: 9 }, { op: 'dmg_mult', value: 0.1, when: { action: 'НЕТ', min: 1 } }] };
  try {
    const errs = validateContent().join('\n');
    assert.match(errs, /неизвестный op/);
    assert.match(errs, /value должно быть/);
    assert.match(errs, /when\.action «НЕТ»/);
  } finally { delete A.BAD; }
});

test('новое действие подхватывается без правки движка: одна запись в реестре', () => {
  const A = content.ROOM_ACTIONS;
  A.TEST_TRAP = { emoji: '🪤', label: 'Ловушка', hint: 'Враги −50% HP', effects: [{ op: 'enemy_hp_mult', value: -0.5 }] };
  try {
    let s = act(lobby(1), { type: 'START', userId: '101' }).state;
    s = JSON.parse(JSON.stringify(s)); s.scene.acts = { ...(s.scene.acts ?? {}), TEST_TRAP: 'Ловушка' }; // действие предлагает сцена (acts)
    const r = act(s, { type: 'ROOM_ACT', userId: '101', act: 'TEST_TRAP' });
    const rep = r.events.find((e) => e.type === 'ROOM_RESOLVED').report;
    assert.equal(rep.actions['101'], 'TEST_TRAP');
    assert.ok(rep.enemies.every((e) => e.max_hp <= 40), 'враги ослаблены новым действием');
  } finally { delete A.TEST_TRAP; }
});

test('отчёт босса показывает HP слуг, доска их HP и явно говорит, пали они или нет', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  let t = 0;
  while (s.phase !== 'BOSS') { t += 1000; for (const u of ['101', '102']) s = reduce(s, { type: 'ROOM_ACT', userId: u, act: 'STRIKE' }, t).state; }
  const vm = buildBoardViewModel(s);
  assert.ok(vm.boss.adds.hp > 0 && vm.boss.adds.maxHp > 0 && vm.boss.adds.shield);
  for (const u of ['101', '102']) s = reduce(s, { type: 'READY', userId: u }, t + 1).state;
  const rep = s.history.find((r) => r.phase === 'BOSS');
  assert.equal(rep.boss.adds_state.length, rep.boss.adds);
  const lines = buildBoardViewModel(s).last?.lines.join('\n') ?? '';
  assert.match(lines, /Слуги пали|Слуг срублено/);
});

test('HP слуг хранится в state между раундами и уходит в виджет (a), павшие не воскресают', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  let t = 0;
  while (s.phase !== 'BOSS') { t += 1000; for (const u of ['101', '102']) s = reduce(s, { type: 'ROOM_ACT', userId: u, act: 'STRIKE' }, t).state; }
  assert.deepEqual(s.boss.addsHp, Array(s.boss.adds).fill(content.ADDS.hp));
  assert.deepEqual(JSON.parse(toWidgetData(s)).a, s.boss.addsHp);
  for (const u of ['101', '102']) s = reduce(s, { type: 'READY', userId: u }, t + 1).state;
  const rep = s.history.find((r) => r.phase === 'BOSS');
  assert.deepEqual(s.boss.addsHp, rep.boss.adds_state.map((a) => a.hp), 'state совпадает с отчётом');
  assert.ok(s.boss.addsHp.every((hp) => hp >= 0 && hp <= content.ADDS.hp));
  if (s.phase === 'BOSS') {
    const before = [...s.boss.addsHp];
    assert.deepEqual(JSON.parse(toWidgetData(s)).a, before);
    const next = JSON.parse(JSON.stringify(s)); next.boss.addsHp = next.boss.addsHp.map(() => 0);
    assert.equal(buildBoardViewModel(next).boss.adds, null, 'все слуги пали: щита на доске нет');
  }
});

test('toWidgetData: приём/откат/цель героя и враг комнаты лежат в данных движка', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  let d = JSON.parse(toWidgetData(s));
  assert.ok(d.h.every((row) => row.length === 8));
  assert.equal(d.e.length, 2);
  assert.ok(content.ENEMIES[WIDGET_ENUMS.enemies[d.e[0]]].emoji);
  assert.equal(d.e[1], 2);
  s = JSON.parse(JSON.stringify(s)); s.players[0].skill = content.SKILLS[s.players[0].arch][1].id; s.players[0].skillCd = 1; s.players[0].target = 'ADDS';
  d = JSON.parse(toWidgetData(s));
  assert.deepEqual(d.h[0].slice(5), [2, 1, WIDGET_ENUMS.targets.indexOf('ADDS')]);
});

test('перерыв между раундами: итог сначала, новая фаза открывается по таймеру или когда все нажали «Дальше»', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const t0 = s.phaseStartedAt;
  // оба сходили: комната закрылась, но новая ещё не открыта
  let r = reduce(s, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }, t0 + 1000);
  r = reduce(r.state, { type: 'ROOM_ACT', userId: '102', act: 'COVER' }, t0 + 2000);
  s = r.state;
  assert.equal(s.phase, 'INTERMISSION');
  assert.deepEqual(s.next, { phase: 'ROOM', step: 2 });
  assert.equal(s.deadline, t0 + 2000 + content.MODES[s.mode].pauseMs);
  assert.ok(r.events.some((e) => e.type === 'ROOM_RESOLVED') && r.events.some((e) => e.type === 'INTERMISSION'));
  assert.ok(!r.events.some((e) => e.type === 'PHASE_OPENED'), 'сцена следующей комнаты ещё не открыта');
  assert.equal(buildBoardViewModel(s).scene, null, 'на доске нет сцены, только итог');
  assert.equal(reduce(s, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }, t0 + 3000).error.code, 'WRONG_PHASE', 'ходы в перерыве выключены');
  // «Дальше» от одного не открывает, от всех открывает сразу
  let x = reduce(s, { type: 'NEXT', userId: '101' }, t0 + 3000);
  assert.equal(x.state.phase, 'INTERMISSION');
  x = reduce(x.state, { type: 'NEXT', userId: '102' }, t0 + 4000);
  assert.equal(x.state.phase, 'ROOM');
  assert.equal(x.state.step, 2);
  assert.equal(x.state.deadline, t0 + 4000 + content.MODES[s.mode].roomMs, 'дедлайн новой фазы от её реального открытия');
  assert.ok(x.events.some((e) => e.type === 'PHASE_OPENED' && e.needsGmScene));
  // по таймеру
  const t = checkDeadlines(s, s.deadline);
  assert.equal(t.state.phase, 'ROOM');
  assert.equal(t.state.deadline, s.deadline + content.MODES[s.mode].roomMs);
});

// ------------------------------------------------------------ павшие и контекстные действия

/** Двигает рейд к закрытию фазы, пока не выполнится условие или не кончится guard. */
function playUntil(s, cond, pick = (st, p) => (st.phase === 'ROOM' ? { type: 'ROOM_ACT', userId: p.id, act: 'STRIKE' } : st.phase === 'BOSS' ? { type: 'READY', userId: p.id } : { type: 'NEXT', userId: p.id })) {
  let t = T0;
  for (let i = 0; i < 400 && !cond(s) && s.phase !== 'SUMMARY'; i++) {
    t += 1000;
    for (const p of s.players) { if (cond(s) || s.phase === 'SUMMARY') break; s = reduce(s, pick(s, p), t).state; }
  }
  return s;
}

test('павший пропускает следующую фазу: не ждём его, не принимаем от него действия, потом он встаёт', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  s = JSON.parse(JSON.stringify(s));
  s.players[1].hp = 0; s.players[1].sitOut = true; s.players[1].acted = true; // как после падения в прошлом раунде
  let vm = buildBoardViewModel(s);
  assert.deepEqual(vm.progress.waitingFor, ['P0'], 'павшего не ждём');
  assert.equal(vm.progress.total, 1);
  assert.equal(reduce(s, { type: 'ROOM_ACT', userId: '102', act: 'STRIKE' }, T0).error.code, 'DOWNED');
  const r = reduce(s, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }, T0);
  assert.equal(r.error, null);
  const rep = r.events.find((e) => e.type === 'ROOM_RESOLVED').report;
  assert.ok(rep.revived.includes('102'), 'после пропущенной фазы встаёт');
  s = r.state;
  assert.equal(s.players[1].sitOut, false);
  assert.ok(s.players[1].hp > 0);
  assert.equal(s.phase, 'INTERMISSION');
  assert.deepEqual(buildBoardViewModel(s).progress.waitingFor, ['P0', 'P1'], 'в перерыве просим принять всех живых');
});

test('павший в раунде пропустит следующий, а если пали все, рейд проигран сразу', () => {
  let s = act(lobby(1), { type: 'START', userId: '101' }).state;
  s = JSON.parse(JSON.stringify(s));
  s.players[0].hp = 1; // любой удар валит героя
  s.scene.enemy = 'GOLEM';
  const r = reduce(s, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }, T0);
  assert.ok(r.state.players[0].hp <= 0, 'герой с 1 HP падает');
  assert.equal(r.state.phase, 'SUMMARY'); assert.equal(r.state.outcome, 'DEFEAT');
  // двое: один пал, второй жив: рейд идёт дальше, павший отмечен
  let t = lobby(2);
  t = act(t, { type: 'START', userId: '101' }).state;
  t = JSON.parse(JSON.stringify(t));
  t.players[0].hp = 1; t.scene.enemy = 'GOLEM';
  const r2 = reduce(t, { type: 'ROOM_ACT', userId: '101', act: 'STRIKE' }, T0);
  const r3 = reduce(r2.state, { type: 'ROOM_ACT', userId: '102', act: 'COVER' }, T0);
  assert.notEqual(r3.state.phase, 'SUMMARY');
  const rep = r3.events.find((e) => e.type === 'ROOM_RESOLVED').report;
  assert.ok(r3.state.players[0].hp <= 0 && r3.state.players[0].sitOut && rep.downed_next.includes('101'));
});

test('все пали: поражение, даже если босса ещё не было', () => {
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  s = JSON.parse(JSON.stringify(s));
  for (const p of s.players) p.hp = 1;
  s.scene.enemy = 'GOLEM';
  s = playUntil(s, (st) => st.phase === 'SUMMARY' || st.phase === 'INTERMISSION', (st, p) => ({ type: 'ROOM_ACT', userId: p.id, act: 'STRIKE' }));
  assert.ok(s.players.every((p) => p.hp <= 0));
  assert.equal(s.phase, 'SUMMARY'); assert.equal(s.outcome, 'DEFEAT'); assert.equal(s.summary.boss_hp_left, null);
});

test('действия комнаты контекстные: у каждой сцены свои названия, а механика та же', () => {
  const names = new Set();
  for (const sc of content.SCENES) {
    const list = content.sceneActions(sc.acts);
    assert.ok(list.length >= 3, `${sc.id}: общие действия`);
    names.add(list.map((a) => a.label).join('|'));
  }
  assert.equal(names.size, content.SCENES.length, 'наборы названий не повторяются между сценами');
  let s = act(lobby(2), { type: 'START', userId: '101' }).state;
  const vm = buildBoardViewModel(s);
  const labels = content.sceneActions(s.scene.acts).filter((a) => !a.classes).map((a) => a.label);
  assert.deepEqual(vm.vote.options.filter((o) => o.id !== 'CLASS').map((o) => o.label), labels);
  const me = buildPersonalViewModel(s, '101');
  assert.ok(me.buttons.flat().some((b) => labels.some((l) => b.text.includes(l))), 'в меню героя те же названия');
  // действие, которого сцена не предлагает, не принимается
  const x = JSON.parse(JSON.stringify(s));
  x.scene.acts = { STRIKE: 'Бить', COVER: 'Прикрыться' };
  assert.equal(reduce(x, { type: 'ROOM_ACT', userId: '101', act: 'SCOUT' }, T0).error.code, 'BAD_ARG');
  const ok = reduce(x, { type: 'ROOM_ACT', userId: '101', act: 'COVER' }, T0);
  assert.equal(ok.error, null);
  // в отчёте остаётся название из сцены
  const done = reduce(ok.state, { type: 'ROOM_ACT', userId: '102', act: 'STRIKE' }, T0);
  const rep = done.events.find((e) => e.type === 'ROOM_RESOLVED').report;
  assert.deepEqual(rep.fighters.map((f) => f.act_label), ['Прикрыться', 'Бить']);
  assert.ok(rep.route_label);
});

test('validateContent: у сцены без acts или с чужим действием ошибка', async () => {
  const { validateContent } = await import('../src/content-check.js');
  assert.deepEqual(validateContent(), []);
  const sc = content.SCENES[0]; const keep = sc.acts;
  try {
    sc.acts = { STRIKE: 'Бить', NOPE: 'Что-то' };
    assert.match(validateContent().join('\n'), /нет такого действия/);
    sc.acts = { COVER: 'Прикрыться' };
    assert.match(validateContent().join('\n'), /по умолчанию/);
  } finally { sc.acts = keep; }
});
