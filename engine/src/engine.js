// State machine рейда. Публичные функции чистые: принимают state и время, возвращают новый state.
//   createMatch(opts)                 -> state
//   reduce(state, action, now)        -> { state, events, error }
//   checkDeadlines(state, now)        -> { state, events, changed }
// Время `now` всегда передаёт вызывающий (мс), движок не читает часы сам.
import { makeRng, seedFrom } from './rng.js';
import { ARCS, startArc, arcScene, arcSecret, arcOmen, buildStory } from './arcs.js';
import { simulateFight } from './combat.js';
import {
  SCHEMA_VERSION, ENGINE_VERSION, MODES, LIMITS, ARCHETYPES, PRESETS, DEFAULT_PRESET,
  MODIFIERS, CHOICES, ENEMIES, ROOM_SCALE, ROOM_RULES, SCENES, BOSS, BOSS_INTENTS, ROASTS,
  SKILLS, SKILL_UNLOCK, SKILL_COOLDOWN_ROUNDS, addsHpOf, SKILL_NONE, TARGETS, ADDS, ROOM_ACTIONS, DEFAULT_ROOM_ACTION, SECRET_PATHS, ROOM_GLOBAL_EFFECTS, ROOM_REWARD, sceneActions,
} from './content.js';
import { heroMods, NEUTRAL_MODS, powerMult, normalizeProfile, xpForRaid, boostMods } from './hero.js';
import { CONSUMABLES, BELT_SLOTS, DROP_RULES, rollItem, goldForRaid } from './items.js';

export const PHASES = ['LOBBY', 'ROOM', 'BOSS', 'INTERMISSION', 'SUMMARY'];
export const OUTCOMES = ['VICTORY', 'DEFEAT', 'CANCELLED'];

export const ERRORS = {
  BAD_ACTION: 'Неизвестное действие',
  BAD_ARG: 'Некорректный выбор',
  STALE: 'Кнопка устарела, доска уже обновилась',
  FINISHED: 'Рейд уже закончился',
  WRONG_PHASE: 'Сейчас это сделать нельзя',
  NOT_IN_MATCH: 'Сначала вступи в отряд',
  FULL: 'Отряд уже собран',
  NOT_LEADER: 'Это может только лидер рейда',
  NOT_ENOUGH: 'Нужен хотя бы один игрок',
  BAD_GM: 'Ответ GM не прошёл проверку',
  DOWNED: 'Герой пал и пропускает этот раунд',
  NO_ITEM: 'Такого расходника нет на поясе или он уже потрачен в этом рейде',
  LOCKED: 'Этот приём откроется с более высоким уровнем героя',
  COOLDOWN: 'Приём ещё перезаряжается, он вернётся в следующем раунде',
};

const clone = (x) => JSON.parse(JSON.stringify(x));
const isTerminal = (s) => s.phase === 'SUMMARY';
const cleanName = (name, id) => {
  const n = String(name ?? '').replace(/[\u0000-\u001f]/g, '').trim();
  return (n || `Игрок ${String(id).slice(-4)}`).slice(0, LIMITS.nameMaxChars);
};
const phaseMs = (s, phase) => {
  const m = MODES[s.mode];
  return phase === 'LOBBY' ? m.lobbyMs : phase === 'ROOM' ? m.roomMs : m.bossMs;
};
const findPlayer = (s, id) => s.players.find((p) => p.id === String(id));

/** Короткий id матча для callback_data (4 символа base36). */
function shortId(seed) {
  return (seed % 1679616).toString(36).padStart(4, '0');
}

/**
 * Новый рейд в лобби.
 * @param {{matchId:string, chatId?:string|number, leaderId:string|number, mode?:'FAST'|'DAILY', seed?:string|number, now:number}} o
 */
export function createMatch({ matchId, chatId = null, leaderId, mode = 'FAST', seed, now, daily = null, hpBonusPct = 0, arc = null }) {
  if (!MODES[mode]) throw new Error(`unknown mode ${mode}`);
  if (typeof now !== 'number') throw new Error('now (ms) is required');
  const seedNum = seedFrom(seed ?? matchId);
  return {
    schema: SCHEMA_VERSION,
    engine: ENGINE_VERSION,
    matchId: String(matchId),
    short: shortId(seedNum),
    chatId: chatId == null ? null : String(chatId),
    mode,
    rooms: MODES[mode].rooms ?? LIMITS.rooms,
    bossRounds: MODES[mode].bossRounds ?? LIMITS.bossRounds,
    bossHpMult: MODES[mode].bossHpMult ?? 1,
    hpBonusPct: Math.max(0, Math.min(0.2, Number(hpBonusPct) || 0)),
    daily: daily ? { day: String(daily.day), no: Number(daily.no) || 0 } : null,
    seed: seedNum,
    rng: seedNum,
    arc: startArc({ seed: seedNum, daily, arc }, MODES[mode].rooms ?? LIMITS.rooms),
    version: 0,
    phase: 'LOBBY',
    step: 0,
    phaseSeq: 1,
    phaseStartedAt: now,
    deadline: now + MODES[mode].lobbyMs,
    leaderId: String(leaderId),
    players: [],
    scene: null,
    boss: null,
    buffs: { bossDmg: 0, bossHpPct: 0 },
    usedScenes: [],
    next: null, // что откроется после перерыва: { phase: 'ROOM'|'BOSS', step, intent? }
    pendingGm: null, // сцена следующей фазы от GM, приготовленная в перерыве
    lastResult: null,
    history: [],
    outcome: null,
    summary: null,
  };
}

// ---------------------------------------------------------------- reduce

/**
 * Применяет действие игрока или системы.
 * Действия игроков: { type, userId, name?, phaseSeq?, ...args }
 *   JOIN {arch}, LEAVE, START, CANCEL, PRESET {preset}, VOTE {choice:'A'|'B'}, READY,
 *   SKILL {slot:'1'|'2'|'0'} и TARGET {target:'BOSS'|'ADDS'} (только бой с боссом)
 * Системные: { type:'GM_SCENE', phaseSeq, scene }
 * Перед действием движок сам закрывает просроченную фазу, поэтому поздний клик получит STALE.
 */
export function reduce(state, action, now) {
  if (typeof now !== 'number') throw new Error('now (ms) is required');
  const dl = checkDeadlines(state, now);
  const s = dl.changed ? dl.state : clone(state);
  const events = [...dl.events];
  const fail = (code) => ({ state: dl.changed ? s : state, events, error: { code, message: ERRORS[code] } });

  if (!action || typeof action.type !== 'string') return fail('BAD_ACTION');
  if (isTerminal(s)) return fail('FINISHED');
  if (action.phaseSeq != null && Number(action.phaseSeq) !== s.phaseSeq) return fail('STALE');

  const uid = action.userId == null ? null : String(action.userId);
  const me = uid ? findPlayer(s, uid) : null;
  const ok = () => { s.version++; return { state: s, events, error: null }; };

  switch (action.type) {
    case 'JOIN': {
      if (!uid) return fail('BAD_ACTION');
      if (!ARCHETYPES[action.arch]) return fail('BAD_ARG');
      if (s.phase === 'BOSS' || (s.phase === 'INTERMISSION' && s.next?.phase === 'BOSS')) return fail('WRONG_PHASE');
      if (me) {
        if (s.phase !== 'LOBBY') return fail('WRONG_PHASE'); // класс меняем только в лобби
        Object.assign(me, newPlayer(uid, action.name ?? me.name, action.arch, s.hpBonusPct, action.hero));
        events.push({ type: 'PLAYER_CHANGED_CLASS', userId: uid, arch: action.arch });
        return ok();
      }
      if (s.players.length >= LIMITS.maxPlayers) return fail('FULL');
      s.players.push(newPlayer(uid, action.name, action.arch, s.hpBonusPct, action.hero));
      if (!findPlayer(s, s.leaderId)) s.leaderId = uid; // вылазку дня открывает бот без лидера: им становится первый вступивший
      events.push({ type: 'PLAYER_JOINED', userId: uid, arch: action.arch, phase: s.phase });
      return ok();
    }
    case 'LEAVE': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'LOBBY') return fail('WRONG_PHASE');
      s.players = s.players.filter((p) => p.id !== uid);
      if (s.leaderId === uid && s.players.length) s.leaderId = s.players[0].id;
      events.push({ type: 'PLAYER_LEFT', userId: uid });
      return ok();
    }
    case 'START': {
      if (s.phase !== 'LOBBY') return fail('WRONG_PHASE');
      if (uid !== s.leaderId) return fail('NOT_LEADER');
      if (s.players.length < LIMITS.minPlayers) return fail('NOT_ENOUGH');
      openRoom(s, 1, now, events);
      return ok();
    }
    case 'CANCEL': {
      if (uid !== s.leaderId) return fail('NOT_LEADER');
      finish(s, 'CANCELLED', now, events);
      return ok();
    }
    case 'PRESET': {
      if (!me) return fail('NOT_IN_MATCH');
      if (!PRESETS[action.preset]) return fail('BAD_ARG');
      me.preset = action.preset;
      events.push({ type: 'PRESET_SET', userId: uid, preset: action.preset, phase: s.phase });
      // в бою с боссом выбор несколько (стойка, приём, цель), поэтому раунд закрывает только «Готов» (READY)
      return ok();
    }
    case 'SKILL': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      const slot = String(action.slot);
      if (slot === SKILL_NONE) me.skill = null;
      else {
        const sk = SKILLS[me.arch].find((x) => x.slot === slot);
        if (!sk) return fail('BAD_ARG');
        if ((me.lvl ?? 1) < (SKILL_UNLOCK[sk.slot] ?? 1)) return fail('LOCKED');
        if (me.skillCd > 0) return fail('COOLDOWN');
        me.skill = sk.id; me.item = null; // приём и расходник делят ход
      }
      events.push({ type: 'SKILL_SET', userId: uid, skill: me.skill });
      return ok();
    }
    case 'ITEM': {
      if (!me) return fail('NOT_IN_MATCH');
      if (!['ROOM', 'BOSS', 'INTERMISSION'].includes(s.phase)) return fail('WRONG_PHASE');
      if (me.sitOut || me.hp <= 0) return fail('WRONG_PHASE');
      if (action.slot === 'x' || action.slot === -1) { me.item = null; return ok(); }
      const i = Number(action.slot);
      const id = me.belt?.[i];
      if (!Number.isInteger(i) || !id || me.beltUsed.includes(i)) return fail('NO_ITEM');
      const c = CONSUMABLES[id];
      if (s.phase === 'INTERMISSION') { // вне боя: банка лечит сразу, эликсир ждёт следующего боя
        me.beltUsed.push(i); me.used.push(id);
        if (c.heal) me.hp = Math.min(me.maxHp, me.hp + Math.round(me.maxHp * c.heal)); else me.boost = id;
      } else {
        me.item = i;
        if (s.phase === 'BOSS') me.skill = null; // в бою с боссом расходник занимает ход вместо приёма
      }
      events.push({ type: 'ITEM_SET', userId: uid, item: id, phase: s.phase });
      return ok();
    }
    case 'TARGET': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (!TARGETS[action.target]) return fail('BAD_ARG');
      me.target = action.target;
      events.push({ type: 'TARGET_SET', userId: uid, target: me.target });
      return ok();
    }
    case 'READY': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      me.acted = true;
      events.push({ type: 'READY', userId: uid });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'ROOM_ACT': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'ROOM') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      if (!sceneActions(s.scene?.acts, me.arch).some((a) => a.id === action.act)) return fail('BAD_ARG');
      me.roomAct = action.act; me.acted = true;
      events.push({ type: 'ROOM_ACTED', userId: uid }); // что выбрал, в событие не кладём: на доске это скрыто
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'VOTE': { // устаревшее: A = атаковать, B = прикрыть
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'ROOM') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      if (action.choice !== 'A' && action.choice !== 'B') return fail('BAD_ARG');
      me.roomAct = action.choice === 'A' ? 'STRIKE' : 'COVER'; me.acted = true;
      events.push({ type: 'ROOM_ACTED', userId: uid });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'NEXT': { // «▶ Дальше» в перерыве: когда нажали все, следующая фаза открывается сразу
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'INTERMISSION') return fail('WRONG_PHASE');
      me.acted = true;
      events.push({ type: 'NEXT_PRESSED', userId: uid });
      if (s.players.every((p) => p.acted)) openNext(s, now, events);
      return ok();
    }
    case 'GM_SCENE': {
      if (s.phase === 'INTERMISSION') { // сцену следующей фазы GM готовит в перерыве, а подкол по итогу сразу виден на доске
        if (action.phaseSeq == null) return fail('STALE');
        const v = validateGmScene(action.scene, s.next?.phase ?? 'ROOM');
        if (!v.ok) { events.push({ type: 'GM_REJECTED', reason: v.reason }); return fail('BAD_GM'); }
        s.pendingGm = v.scene;
        if (v.scene.roast && s.lastResult) { s.lastResult.roast = v.scene.roast; s.lastResult.voice = v.scene.voice; }
        events.push({ type: 'GM_APPLIED', phase: 'INTERMISSION', step: s.step });
        return ok();
      }
      if (s.phase !== 'ROOM' && s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (action.phaseSeq == null) return fail('STALE');
      const v = validateGmScene(action.scene, s.phase);
      if (!v.ok) { events.push({ type: 'GM_REJECTED', reason: v.reason }); return fail('BAD_GM'); }
      applyGmScene(s, v.scene);
      events.push({ type: 'GM_APPLIED', phase: s.phase, step: s.step });
      return ok();
    }
    default:
      return fail('BAD_ACTION');
  }
}

// ---------------------------------------------------------------- дедлайны

/** Закрывает фазу, если её дедлайн прошёл. Вызывать на любом апдейте (ленивые дедлайны). */
export function checkDeadlines(state, now) {
  if (isTerminal(state) || now < state.deadline) return { state, events: [], changed: false };
  const s = clone(state);
  const events = [{ type: 'DEADLINE', phase: s.phase, step: s.step }];
  if (s.phase === 'INTERMISSION') {
    openNext(s, now, events);
  } else if (s.phase === 'LOBBY') {
    if (s.players.length >= LIMITS.minPlayers) openRoom(s, 1, now, events);
    else finish(s, 'CANCELLED', now, events);
  } else {
    resolvePhase(s, now, events, true);
  }
  s.version++;
  return { state: s, events, changed: true };
}

/** Когда движку снова нужно «проснуться» (для глобальной ленивой проверки в БД). null если матч закончен. */
export const nextDeadline = (state) => (isTerminal(state) ? null : state.deadline);

// ---------------------------------------------------------------- фазы

/** hero — профиль постоянного героя из хранилища бота (или ничего: тогда герой без развития). */
function newPlayer(id, name, arch, hpBonusPct = 0, hero = null) {
  const a = ARCHETYPES[arch];
  const prof = normalizeProfile(hero);
  const mods = hero ? heroMods(prof, arch) : { ...NEUTRAL_MODS };
  const hp = Math.round(a.hp * (1 + (hpBonusPct || 0)) * mods.hp);
  return {
    id, name: cleanName(name, id), arch, preset: DEFAULT_PRESET[arch],
    lvl: prof.level, mods, belt: prof.belt.slice(0, BELT_SLOTS), beltUsed: [], used: [], item: null, boost: null, hp, maxHp: hp, sitOut: false, acted: false, vote: null, roomAct: null, skill: null, skillCd: 0, target: 'BOSS',
    stats: { dmg: 0, bossDmg: 0, healed: 0, taken: 0, downs: 0 },
  };
}

function beginPhase(s, phase, step, now) {
  s.phase = phase; s.step = step; s.phaseSeq++;
  s.phaseStartedAt = now; s.deadline = now + phaseMs(s, phase);
  for (const p of s.players) { p.acted = !!p.sitOut; p.vote = null; p.roomAct = null; p.skill = null; p.item = null; p.target = 'BOSS'; }
}

function openRoom(s, k, now, events) {
  const rng = makeRng(s);
  const pool = SCENES.filter((x) => !s.usedScenes.includes(x.id));
  const sc = arcScene(s.arc, k) ?? rng.pick(pool.length ? pool : SCENES);
  s.usedScenes.push(sc.id);
  s.scene = {
    sceneId: sc.id, source: 'fallback', artTag: sc.artTag, enemy: sc.enemy,
    title: sc.title, text: sc.text, modifier: sc.modifier, acts: sc.acts ?? null, roast: s.scene?.roast ?? null,
    choices: sc.choices.map((id) => ({ id, label: CHOICES[id].label })),
  };
  beginPhase(s, 'ROOM', k, now);
  const prepared = takePendingGm(s);
  events.push({ type: 'PHASE_OPENED', phase: 'ROOM', step: k, phaseSeq: s.phaseSeq, needsGmScene: !prepared });
}

function openBoss(s, round, now, events, intent = null) {
  const rng = makeRng(s);
  const n = s.players.length;
  if (!s.boss) {
    const maxHp = Math.round(BOSS.hpByParty[Math.min(n, BOSS.hpByParty.length - 1)] * (1 + s.buffs.bossHpPct) * (s.bossHpMult ?? 1) * partyPower(s));
    const ab = ARCS[s.arc?.id]?.boss;
    s.boss = { name: ab?.name ?? BOSS.name, emoji: ab?.emoji ?? BOSS.emoji, addsName: ab?.adds ?? ADDS.name, hp: maxHp, maxHp, atk: BOSS.atkBase + BOSS.atkPerPlayer * n, def: BOSS.def, enraged: false, intent: null, adds: 0 };
  }
  const intents = Object.keys(BOSS_INTENTS).filter((i) => i !== s.boss.intent);
  s.boss.intent = intent && BOSS_INTENTS[intent] ? intent : rng.pick(intents);
  // HP слуг живёт в state между раундами: павшие не воскресают, раненые остаются ранеными
  if (!Array.isArray(s.boss.addsHp)) { s.boss.adds = ADDS.count(n); s.boss.addsHp = Array.from({ length: s.boss.adds }, () => ADDS.hp); }
  const it = BOSS_INTENTS[s.boss.intent];
  s.scene = {
    sceneId: `BOSS_${s.boss.intent}`, source: 'fallback', artTag: 'boss', enemy: null,
    title: s.boss.name, text: arcOmen(s.arc, s.boss.intent) ?? it.omen,
    modifier: 'MOD_NONE', roast: s.scene?.roast ?? null, choices: [],
  };
  beginPhase(s, 'BOSS', round, now);
  const prepared = takePendingGm(s);
  events.push({ type: 'PHASE_OPENED', phase: 'BOSS', step: round, phaseSeq: s.phaseSeq, intent: s.boss.intent, needsGmScene: !prepared });
}

/** Сцена, которую GM приготовил в перерыве. Без неё остаётся запасная сцена, а бот попросит GM как раньше. */
function takePendingGm(s) {
  const g = s.pendingGm;
  s.pendingGm = null;
  if (!g) return false;
  applyGmScene(s, { ...g, roast: null }); // подкол по итогу уже показан на доске в перерыве
  return true;
}

/** Перерыв между раундами: игроки видят итог, новая фаза откроется по таймеру или когда нажмут «Дальше» все. */
function enterIntermission(s, next, now, events) {
  if (next.phase === 'BOSS') { // намерение босса известно заранее: GM успеет написать под него сцену
    const rng = makeRng(s);
    next = { ...next, intent: rng.pick(Object.keys(BOSS_INTENTS).filter((i) => i !== s.boss?.intent)) };
  }
  s.pendingGm = null;
  s.phase = 'INTERMISSION'; s.next = next; s.phaseSeq++;
  s.phaseStartedAt = now; s.deadline = now + (MODES[s.mode].pauseMs ?? 10e3);
  for (const p of s.players) { p.acted = !!p.sitOut; p.vote = null; p.roomAct = null; p.skill = null; p.item = null; p.target = 'BOSS'; }
  events.push({ type: 'INTERMISSION', next, phaseSeq: s.phaseSeq });
}

function openNext(s, now, events) {
  const n = s.next;
  s.next = null;
  if (n?.phase === 'BOSS') openBoss(s, n.step, now, events, n.intent);
  else openRoom(s, n?.step ?? 1, now, events);
}

function maybeCloseEarly(s, now, events) {
  if (s.players.length && s.players.every((p) => p.acted)) {
    events.push({ type: 'EARLY_CLOSE', phase: s.phase, step: s.step });
    resolvePhase(s, now, events, false);
  }
}

function resolvePhase(s, now, events, byDeadline) {
  if (s.phase === 'ROOM') resolveRoom(s, now, events, byDeadline);
  else if (s.phase === 'BOSS') resolveBoss(s, now, events, byDeadline);
}

/** Бойцы для симуляции. Заодно применяет поставленные в очередь расходники: банка лечит, эликсир усиляет один бой. */
function heroesFromPlayers(s) {
  for (const p of s.players) {
    if (p.item == null || p.sitOut || p.hp <= 0) { p.item = null; continue; }
    const id = p.belt?.[p.item];
    if (id && !p.beltUsed.includes(p.item)) {
      p.beltUsed.push(p.item); p.used.push(id);
      const c = CONSUMABLES[id];
      if (c.heal) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * c.heal)); else p.boost = id;
    }
    p.item = null;
  }
  const out = s.players.filter((p) => p.hp > 0).map((p) => ({ id: p.id, arch: p.arch, preset: p.preset, hp: p.hp, maxHp: p.maxHp, skill: p.skill, target: p.target, mods: p.boost ? boostMods(p.mods, p.boost) : p.mods }));
  for (const p of s.players) p.boost = null; // эликсир действует один бой
  return out;
}

/** Враги крепнут вместе с отрядом: 1 для героев без развития (см. hero.js). */
const partyPower = (s) => powerMult(s.players.filter((p) => !p.sitOut).map((p) => p.mods ?? NEUTRAL_MODS));

function applyFight(s, result, isBoss) {
  const fighters = [];
  for (const p of s.players) {
    const h = result.heroes.find((x) => x.id === p.id);
    const st = result.stats[p.id] ?? { dmg: 0, healed: 0, taken: 0, downed: false, countered: false };
    const hpBefore = p.hp;
    if (h) p.hp = h.hp;
    p.stats.dmg += st.dmg; p.stats.healed += st.healed; p.stats.taken += st.taken;
    if (isBoss) p.stats.bossDmg += st.dmg;
    if (st.downed) p.stats.downs++;
    fighters.push({
      user_id: p.id, archetype: p.arch, preset: p.preset, hp_before: hpBefore, hp_after: p.hp, max_hp: p.maxHp,
      acted: !!p.acted, dmg_dealt: st.dmg, healed: st.healed, downed: st.downed || (hpBefore <= 0), countered: st.countered, sat_out: !h,
      skill: st.skill ?? null, target: isBoss ? (st.target ?? null) : null,
    });
  }
  return fighters;
}

/** Действия класса для игрока: id первого действия из реестра, доступного его классу. */
export const roomActionsFor = (arch, scene = null) => sceneActions(scene?.acts, arch).map((a) => a.id);

const inRange = (n, w) => (w.min == null || n >= w.min) && (w.max == null || n <= w.max);

/**
 * Интерпретатор эффектов комнаты. Ничего не знает про конкретные действия: берёт записи из реестров.
 * picks: [{ userId, arch, act }]. Возвращает свёрнутые множители и вклад каждого игрока.
 */
export function collectRoomEffects(picks, scene) {
  const counts = {};
  for (const p of picks) counts[p.act] = (counts[p.act] ?? 0) + 1;
  const offered = new Set(sceneActions(scene?.acts).map((a) => a.id));
  const holds = (when) => !when || ((offered.has(when.action) || (counts[when.action] ?? 0) > 0) && inRange(counts[when.action] ?? 0, when));
  const out = {
    enemyHp: 0, taken: 0, dmg: 0, def: {}, heal: 0, reward: 0, cancelModifier: false, firstStrike: false,
    secret: null, contrib: Object.fromEntries(picks.map((p) => [p.userId, []])), global: [],
  };
  const apply = (e, n, arch, who, label) => {
    if (!holds(e.when)) return false;
    const raw = e.value * (e.per === 'actor' ? n : 1);
    const v = e.cap != null ? Math.max(-e.cap, Math.min(e.cap, raw)) : raw;
    switch (e.op) {
      case 'enemy_hp_mult': out.enemyHp += v; break;
      case 'dmg_taken_mult': out.taken += v; break;
      case 'dmg_mult': out.dmg += v; break;
      case 'def_mult': if (e.scope === 'actor') out.def[arch] = (out.def[arch] ?? 0) + v; else out.def.ALL = (out.def.ALL ?? 0) + v; break;
      case 'heal_pct': out.heal += v; break;
      case 'reward_add': out.reward += v; break;
      case 'cancel_modifier': out.cancelModifier = true; break;
      case 'first_strike': out.firstStrike = true; break;
      default: return false;
    }
    if (who) for (const u of who) out.contrib[u].push({ op: e.op, value: v });
    else out.global.push({ op: e.op, value: v, label });
    return true;
  };
  for (const [act, def] of Object.entries(ROOM_ACTIONS)) {
    const actors = picks.filter((p) => p.act === act);
    if (!actors.length) continue;
    for (const e of def.effects) {
      if (e.scope === 'actor') for (const a of actors) apply({ ...e, per: undefined }, 1, a.arch, [a.userId]);
      else apply(e, actors.length, null, actors.map((a) => a.userId));
    }
  }
  for (const e of ROOM_GLOBAL_EFFECTS) apply(e, 0, null, null, e.label);
  const sp = arcSecret(scene.sceneId) ?? SECRET_PATHS[scene.sceneId];
  if (sp && holds(sp.when)) {
    let any = false;
    for (const e of sp.effects) any = apply(e, 0, null, null, sp.label) || any;
    out.secret = sp.label;
  }
  return out;
}

function resolveRoom(s, now, events, byDeadline) {
  const rng = makeRng(s);
  const k = s.step;
  const n = Math.max(1, s.players.filter((p) => !p.sitOut && p.hp > 0).length);
  const picks = s.players.filter((p) => !p.sitOut).map((p) => ({ userId: p.id, arch: p.arch, act: p.roomAct ?? DEFAULT_ROOM_ACTION, auto: !p.roomAct }));
  const fxr = collectRoomEffects(picks, s.scene);
  const mod = fxr.cancelModifier ? {} : MODIFIERS[s.scene.modifier].effects;
  const roomFx = {
    enemy_hp_mult: 1 + fxr.enemyHp, boss_dmg_mult: 1 + fxr.taken, first_strike: fxr.firstStrike,
    dmg_mult: { ALL: 1 + fxr.dmg },
    def_mult: Object.fromEntries(Object.entries(fxr.def).map(([a, v]) => [a, 1 + v])),
  };
  const tmpl = ENEMIES[s.scene.enemy] ?? ENEMIES.RAT;
  const scale = ROOM_SCALE ** (k - 1);
  const enemies = Array.from({ length: n }, (_, i) => {
    const hp = Math.max(1, Math.round(tmpl.hp * scale * roomFx.enemy_hp_mult * partyPower(s)));
    return { key: `E${i + 1}`, name: tmpl.name, hp, maxHp: hp, atk: Math.round(tmpl.atk * scale), def: tmpl.def, isBoss: false };
  });
  if (fxr.heal) for (const p of s.players) if (p.hp > 0) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * fxr.heal));
  const res = simulateFight({
    heroes: heroesFromPlayers(s), enemies, effects: [mod, { ...roomFx, enemy_hp_mult: undefined }],
    rng, ticks: LIMITS.ticksPerFight, partySize: n,
  });
  const fighters = applyFight(s, res, false);
  const acts = sceneActions(s.scene.acts);
  for (const f of fighters) {
    const pk = picks.find((x) => x.userId === f.user_id);
    f.act = pk?.act ?? null; f.act_auto = pk?.auto ?? false;
    f.act_label = pk ? (acts.find((a) => a.id === pk.act)?.label ?? ROOM_ACTIONS[pk.act]?.label ?? null) : null;
    f.contrib = fxr.contrib[f.user_id] ?? [];
  }
  const outcome = res.won ? 'WIN' : 'LOSS';
  const rewardRaw = ROOM_REWARD.base + fxr.reward;
  let reward = 0;
  if (res.won) { reward = round2(Math.max(0, Math.min(ROOM_REWARD.cap, rewardRaw))); s.buffs.bossDmg = round2(s.buffs.bossDmg + reward); }
  else s.buffs.bossHpPct = round2(s.buffs.bossHpPct + ROOM_RULES.lossBossHpPct);
  // для GM и хроники: «маршрут» комнаты одним id из старого набора вариантов
  const has = (a) => picks.some((x) => x.act === a);
  const choiceId = fxr.secret ? 'SNEAK' : has('PICK_LOCK') ? 'LOOT' : has('COVER') ? 'SAFE' : 'RUSH';
  // «маршрут» в хронике: тайный путь, иначе самое популярное действие комнаты под её названием
  const tally = {}; for (const x of picks) if (!x.auto) tally[x.act] = (tally[x.act] ?? 0) + 1;
  const topAct = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0];
  const routeLabel = fxr.secret ?? (topAct ? acts.find((a) => a.id === topAct)?.label : null) ?? null;

  const report = {
    phase: 'ROOM', step: k, outcome, choice_id: choiceId, route_label: routeLabel, secret: fxr.secret, actions: Object.fromEntries(picks.map((x) => [x.userId, x.act])),
    global_effects: fxr.global, no_actions: picks.every((x) => x.auto),
    by_deadline: byDeadline, modifier_id: s.scene.modifier, modifier_cancelled: fxr.cancelModifier, scene_id: s.scene.sceneId, boss: null,
    reward_boss_dmg: reward, wiped: res.wiped, fighters,
    enemies: res.enemies.map((e) => ({ key: e.key, name: e.name, hp: e.hp, max_hp: e.maxHp })),
  };
  // Отдых после комнаты
  const revived = settleDowned(s, ROOM_RULES.reviveHpPct);
  for (const p of s.players) if (p.hp > 0 && !revived.includes(p.id)) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.restHealPct));
  report.downed_next = s.players.filter((p) => p.sitOut).map((p) => p.id);
  report.revived = revived;
  record(s, report, res.log, events, 'ROOM_RESOLVED');
  if (s.players.every((p) => p.hp <= 0)) { finish(s, 'DEFEAT', now, events); return; }
  if (k < (s.rooms ?? LIMITS.rooms)) enterIntermission(s, { phase: 'ROOM', step: k + 1 }, now, events);
  else {
    for (const p of s.players) if (p.hp > 0) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.preBossHealPct));
    enterIntermission(s, { phase: 'BOSS', step: 1 }, now, events);
  }
}

function resolveBoss(s, now, events, byDeadline) {
  const rng = makeRng(s);
  const r = s.step;
  const b = s.boss;
  const hpBefore = b.hp;
  const intent = b.intent;
  const res = simulateFight({
    heroes: heroesFromPlayers(s),
    enemies: [
      { key: 'BOSS', name: b.name, hp: b.hp, maxHp: b.maxHp, atk: b.atk, def: b.def, isBoss: true, enraged: b.enraged },
      ...addsHpOf(b).flatMap((hp, i) => (hp > 0 ? [{ key: `ADD${i + 1}`, name: b.addsName ?? ADDS.name, hp, maxHp: ADDS.hp, atk: ADDS.atk, def: ADDS.def, isAdd: true }] : [])),
    ],
    effects: [MODIFIERS[s.scene.modifier].effects, { dmg_mult: { ALL: 1 + s.buffs.bossDmg } }],
    rng, ticks: LIMITS.ticksPerFight, intent, partySize: s.players.length,
  });
  const fighters = applyFight(s, res, true);
  // перезарядка приёмов: потратил в этом раунде — недоступен в следующем
  for (const p of s.players) {
    const used = p.skill && res.heroes.some((h) => h.id === p.id);
    p.skillCd = used ? SKILL_COOLDOWN_ROUNDS : Math.max(0, p.skillCd - 1);
  }
  b.addsHp = addsHpOf(b).map((hp, i) => Math.max(0, res.enemies.find((e) => e.key === `ADD${i + 1}`)?.hp ?? hp));
  b.hp = res.enemies[0].hp; b.enraged = res.enemies[0].enraged || false;
  const killed = b.hp <= 0;
  const report = {
    phase: 'BOSS', step: r, outcome: killed ? 'WIN' : 'LOSS', choice_id: null, by_deadline: byDeadline,
    modifier_id: s.scene.modifier, scene_id: s.scene.sceneId, wiped: res.wiped, fighters,
    boss: { intent, hp_before: hpBefore, hp_after: b.hp, max_hp: b.maxHp, enraged: b.enraged, adds: b.adds || 0, adds_killed: b.addsHp.filter((hp) => hp <= 0).length,
      adds_state: b.addsHp.map((hp) => ({ hp, max_hp: ADDS.hp })) },
  };
  const revived = killed ? [] : settleDowned(s, BOSS.reviveHpPct);
  report.downed_next = killed ? [] : s.players.filter((p) => p.sitOut).map((p) => p.id);
  report.revived = revived;
  record(s, report, res.log, events, 'BOSS_ROUND_RESOLVED');
  if (killed) finish(s, 'VICTORY', now, events);
  else if (s.players.every((p) => p.hp <= 0)) finish(s, 'DEFEAT', now, events);
  else if (r >= (s.bossRounds ?? LIMITS.bossRounds)) finish(s, 'DEFEAT', now, events);
  else enterIntermission(s, { phase: 'BOSS', step: r + 1 }, now, events);
}

/**
 * Павший в раунде пропускает следующий (sitOut, 0 HP) и возвращается после него с reviveHpPct.
 * Возвращает id воскресших. Если пали все, вызывающий завершает рейд поражением.
 */
function settleDowned(s, revivePct) {
  const revived = [];
  for (const p of s.players) {
    if (p.sitOut) { p.sitOut = false; p.hp = Math.max(1, Math.round(p.maxHp * revivePct)); revived.push(p.id); }
    else if (p.hp <= 0) { p.hp = 0; p.sitOut = true; }
  }
  return revived;
}

function record(s, report, log, events, type) {
  const roast = fallbackRoast(s, report);
  s.lastResult = { report, log: log.slice(-40), roast };
  if (s.scene) s.scene.roast = roast;
  s.history.push(report);
  events.push({ type, report });
}

function finish(s, outcome, now, events) {
  s.phase = 'SUMMARY'; s.step = 0; s.phaseSeq++; s.phaseStartedAt = now; s.deadline = now;
  s.outcome = outcome;
  for (const p of s.players) { p.acted = false; p.vote = null; }
  const roomsWonN = s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length;
  const bossRoundsN = s.history.filter((r) => r.phase === 'BOSS').length;
  const lootRng = makeRng(s);
  const table = s.players.map((p) => ({
    user_id: p.id, name: p.name, archetype: p.arch,
    dmg: p.stats.dmg, boss_dmg: p.stats.bossDmg, healed: p.stats.healed, taken: p.stats.taken, downs: p.stats.downs,
    lvl: p.lvl ?? 1,
    gold: goldForRaid({ outcome, roomsWon: roomsWonN, bossRounds: bossRoundsN }),
    loot: outcome === 'CANCELLED' ? [] : [
      ...Array.from({ length: roomsWonN }, () => (lootRng.chance(DROP_RULES.roomChance) ? rollItem(lootRng, 'room') : null)),
      ...(outcome === 'VICTORY' ? [rollItem(lootRng, 'boss')] : []),
    ].filter(Boolean),
    used: [...(p.used ?? [])],
    score: p.stats.bossDmg * 2 + (p.stats.dmg - p.stats.bossDmg) + p.stats.healed + Math.round(p.stats.taken / 2),
  })).sort((a, b) => b.score - a.score);
  const maxScore = Math.max(0, ...table.map((r) => r.score));
  const roomsWon = s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length;
  for (const r of table) r.xp = xpForRaid(r, { outcome, roomsWon, isMvp: r === table[0], maxScore });
  s.summary = {
    outcome, boss_hp_left: s.boss ? s.boss.hp : null, boss_max_hp: s.boss ? s.boss.maxHp : null,
    rooms_won: s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length,
    boss_rounds: s.history.filter((r) => r.phase === 'BOSS').length,
    mvp: table[0]?.user_id ?? null, table,
    story: buildStory(s.arc, s.history, outcome),
  };
  events.push({ type: 'MATCH_ENDED', outcome, summary: s.summary });
}

const round2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------- AI GM

const GM_LIMITS = { title: 36, text: 140, roast: 120, label: 32 };

/** Проверка ответа GM. Возвращает {ok, scene|reason}. Тексты режутся, неизвестные id отклоняются. */
export function validateGmScene(scene, phase) {
  if (!scene || typeof scene !== 'object') return { ok: false, reason: 'not_object' };
  const str = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : null);
  const out = {
    sceneId: typeof scene.scene_id === 'string' ? scene.scene_id.slice(0, 32) : null,
    title: str(scene.title, GM_LIMITS.title),
    text: str(scene.text, GM_LIMITS.text),
    roast: str(scene.roast, GM_LIMITS.roast),
    modifier: scene.modifier_id ?? null,
    choices: null,
    voice: scene.voice === 'llm' ? 'llm' : 'fallback', // от LLM или из запасного набора: нужно доске и логу
  };
  if (!out.title || !out.text) return { ok: false, reason: 'missing_text' };
  if (out.modifier != null && !MODIFIERS[out.modifier]) return { ok: false, reason: 'bad_modifier' };
  if (phase === 'ROOM' && scene.choices != null) {
    if (!Array.isArray(scene.choices) || scene.choices.length !== 2) return { ok: false, reason: 'bad_choices' };
    const ids = scene.choices.map((c) => c?.id);
    if (!ids.every((id) => CHOICES[id]) || ids[0] === ids[1]) return { ok: false, reason: 'bad_choice_id' };
    out.choices = scene.choices.map((c) => ({ id: c.id, label: str(c.label, GM_LIMITS.label) ?? CHOICES[c.id].label }));
  }
  return { ok: true, scene: out };
}

function applyGmScene(s, g) {
  const sc = s.scene;
  sc.source = 'gm';
  sc.voice = g.voice ?? 'fallback';
  sc.title = g.title; sc.text = g.text;
  if (g.sceneId) sc.gmSceneId = g.sceneId;
  if (g.roast) sc.roast = g.roast;
  const untouched = s.players.every((p) => p.sitOut || !p.acted);
  if (untouched) {
    if (g.modifier) sc.modifier = g.modifier;
    if (g.choices) sc.choices = g.choices;
  } else if (g.choices) {
    // Голоса уже есть: меняем только подписи совпадающих вариантов
    sc.choices = sc.choices.map((c, i) => (g.choices[i]?.id === c.id ? { ...c, label: g.choices[i].label } : c));
  }
}

// ---------------------------------------------------------------- roast-фоллбэк

function fallbackRoast(s, report) {
  const name = (id) => findPlayer(s, id)?.name ?? '???';
  const f = report.fighters.filter((x) => !x.sat_out);
  if (report.wiped) return ROASTS.wipe;
  if (report.no_actions) return ROASTS.noVotes;
  const reckless = f.find((x) => x.preset === 'AGGRO' && x.downed && x.hp_before < x.max_hp * 0.4);
  if (reckless) return ROASTS.aggroLowHp.replace('{name}', name(reckless.user_id)).replace('{hp}', String(Math.round((reckless.hp_before / reckless.max_hp) * 100)));
  if (report.boss && f.length && f.filter((x) => x.countered).length * 2 >= f.length) {
    return ROASTS.bossCounter.replace('{intent}', `«${BOSS_INTENTS[report.boss.intent].label}»`);
  }
  const topDmg = [...f].sort((a, b) => b.dmg_dealt - a.dmg_dealt)[0];
  const topHeal = [...f].sort((a, b) => b.healed - a.healed)[0];
  if (topHeal && topDmg && topHeal.healed > topDmg.dmg_dealt * 0.6) return ROASTS.topHeal.replace('{name}', name(topHeal.user_id)).replace('{heal}', String(topHeal.healed));
  if (topDmg && topDmg.dmg_dealt > 0) return ROASTS.topDamage.replace('{name}', name(topDmg.user_id)).replace('{dmg}', String(topDmg.dmg_dealt));
  return ROASTS.generic;
}
