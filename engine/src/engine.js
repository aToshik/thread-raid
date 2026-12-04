// State machine рейда. Публичные функции чистые: принимают state и время, возвращают новый state.
//   createMatch(opts)                 -> state
//   reduce(state, action, now)        -> { state, events, error }
//   checkDeadlines(state, now)        -> { state, events, changed }
// Время `now` всегда передаёт вызывающий (мс), движок не читает часы сам.
import { makeRng, seedFrom } from './rng.js';
import { simulateFight } from './combat.js';
import {
  SCHEMA_VERSION, ENGINE_VERSION, MODES, LIMITS, ARCHETYPES, PRESETS, DEFAULT_PRESET,
  MODIFIERS, CHOICES, ENEMIES, ROOM_SCALE, ROOM_RULES, SCENES, BOSS, BOSS_INTENTS, ROASTS,
  SKILLS, SKILL_COOLDOWN_ROUNDS, SKILL_NONE, TARGETS, ADDS,
} from './content.js';

export const PHASES = ['LOBBY', 'ROOM', 'BOSS', 'SUMMARY'];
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
export function createMatch({ matchId, chatId = null, leaderId, mode = 'FAST', seed, now, daily = null, hpBonusPct = 0 }) {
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
      if (s.phase === 'BOSS') return fail('WRONG_PHASE');
      if (me) {
        if (s.phase !== 'LOBBY') return fail('WRONG_PHASE'); // класс меняем только в лобби
        Object.assign(me, newPlayer(uid, action.name ?? me.name, action.arch, s.hpBonusPct));
        events.push({ type: 'PLAYER_CHANGED_CLASS', userId: uid, arch: action.arch });
        return ok();
      }
      if (s.players.length >= LIMITS.maxPlayers) return fail('FULL');
      s.players.push(newPlayer(uid, action.name, action.arch, s.hpBonusPct));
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
        if (me.skillCd > 0) return fail('COOLDOWN');
        me.skill = sk.id;
      }
      events.push({ type: 'SKILL_SET', userId: uid, skill: me.skill });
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
      me.acted = true;
      events.push({ type: 'READY', userId: uid });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'VOTE': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'ROOM') return fail('WRONG_PHASE');
      if (action.choice !== 'A' && action.choice !== 'B') return fail('BAD_ARG');
      me.vote = action.choice; me.acted = true;
      events.push({ type: 'VOTED', userId: uid, choice: action.choice });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'GM_SCENE': {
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
  if (s.phase === 'LOBBY') {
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

function newPlayer(id, name, arch, hpBonusPct = 0) {
  const a = ARCHETYPES[arch];
  const hp = Math.round(a.hp * (1 + (hpBonusPct || 0)));
  return {
    id, name: cleanName(name, id), arch, preset: DEFAULT_PRESET[arch],
    hp, maxHp: hp, acted: false, vote: null, skill: null, skillCd: 0, target: 'BOSS',
    stats: { dmg: 0, bossDmg: 0, healed: 0, taken: 0, downs: 0 },
  };
}

function beginPhase(s, phase, step, now) {
  s.phase = phase; s.step = step; s.phaseSeq++;
  s.phaseStartedAt = now; s.deadline = now + phaseMs(s, phase);
  for (const p of s.players) { p.acted = false; p.vote = null; p.skill = null; p.target = 'BOSS'; }
}

function openRoom(s, k, now, events) {
  const rng = makeRng(s);
  const pool = SCENES.filter((x) => !s.usedScenes.includes(x.id));
  const sc = rng.pick(pool.length ? pool : SCENES);
  s.usedScenes.push(sc.id);
  for (const p of s.players) if (p.hp <= 0) p.hp = Math.round(p.maxHp * ROOM_RULES.reviveHpPct);
  s.scene = {
    sceneId: sc.id, source: 'fallback', artTag: sc.artTag, enemy: sc.enemy,
    title: sc.title, text: sc.text, modifier: sc.modifier, roast: s.scene?.roast ?? null,
    choices: sc.choices.map((id) => ({ id, label: CHOICES[id].label })),
  };
  beginPhase(s, 'ROOM', k, now);
  events.push({ type: 'PHASE_OPENED', phase: 'ROOM', step: k, phaseSeq: s.phaseSeq, needsGmScene: true });
}

function openBoss(s, round, now, events) {
  const rng = makeRng(s);
  const n = s.players.length;
  if (!s.boss) {
    const maxHp = Math.round(BOSS.hpByParty[Math.min(n, BOSS.hpByParty.length - 1)] * (1 + s.buffs.bossHpPct) * (s.bossHpMult ?? 1));
    s.boss = { name: BOSS.name, hp: maxHp, maxHp, atk: BOSS.atkBase + BOSS.atkPerPlayer * n, def: BOSS.def, enraged: false, intent: null, adds: 0 };
  }
  const intents = Object.keys(BOSS_INTENTS).filter((i) => i !== s.boss.intent);
  s.boss.intent = rng.pick(intents);
  for (const p of s.players) if (p.hp <= 0) p.hp = Math.round(p.maxHp * BOSS.reviveHpPct);
  s.boss.adds = ADDS.count(n);
  const it = BOSS_INTENTS[s.boss.intent];
  s.scene = {
    sceneId: `BOSS_${s.boss.intent}`, source: 'fallback', artTag: 'boss', enemy: null,
    title: s.boss.name, text: it.omen,
    modifier: 'MOD_NONE', roast: s.scene?.roast ?? null, choices: [],
  };
  beginPhase(s, 'BOSS', round, now);
  events.push({ type: 'PHASE_OPENED', phase: 'BOSS', step: round, phaseSeq: s.phaseSeq, intent: s.boss.intent, needsGmScene: true });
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

function tallyVotes(s, rng) {
  const votes = { A: 0, B: 0 };
  for (const p of s.players) if (p.vote) votes[p.vote]++;
  let pick; let reason;
  if (votes.A === 0 && votes.B === 0) { pick = rng.chance(0.5) ? 'A' : 'B'; reason = 'NO_VOTES'; }
  else if (votes.A !== votes.B) { pick = votes.A > votes.B ? 'A' : 'B'; reason = 'MAJORITY'; }
  else {
    const leaderVote = findPlayer(s, s.leaderId)?.vote;
    if (leaderVote) { pick = leaderVote; reason = 'LEADER'; } else { pick = rng.chance(0.5) ? 'A' : 'B'; reason = 'COIN'; }
  }
  return { votes, pick, reason };
}

function heroesFromPlayers(s) {
  return s.players.filter((p) => p.hp > 0).map((p) => ({ id: p.id, arch: p.arch, preset: p.preset, hp: p.hp, maxHp: p.maxHp, skill: p.skill, target: p.target }));
}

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

function resolveRoom(s, now, events, byDeadline) {
  const rng = makeRng(s);
  const k = s.step;
  const n = Math.max(1, s.players.length);
  const t = tallyVotes(s, rng);
  const choice = s.scene.choices[t.pick === 'A' ? 0 : 1];
  const cdef = CHOICES[choice.id];
  const tmpl = ENEMIES[s.scene.enemy] ?? ENEMIES.RAT;
  const scale = ROOM_SCALE ** (k - 1);
  const enemyHpMult = cdef.effects.enemy_hp_mult ?? 1;
  const enemies = Array.from({ length: n }, (_, i) => {
    const hp = Math.round(tmpl.hp * scale * enemyHpMult);
    return { key: `E${i + 1}`, name: tmpl.name, hp, maxHp: hp, atk: Math.round(tmpl.atk * scale), def: tmpl.def, isBoss: false };
  });
  const res = simulateFight({
    heroes: heroesFromPlayers(s), enemies, effects: [MODIFIERS[s.scene.modifier].effects, cdef.effects],
    rng, ticks: LIMITS.ticksPerFight, partySize: n,
  });
  const fighters = applyFight(s, res, false);
  const outcome = res.won ? 'WIN' : 'LOSS';
  let reward = 0;
  if (res.won) { reward = cdef.effects.reward_boss_dmg ?? 0; s.buffs.bossDmg = round2(s.buffs.bossDmg + reward); }
  else s.buffs.bossHpPct = round2(s.buffs.bossHpPct + ROOM_RULES.lossBossHpPct);

  const report = {
    phase: 'ROOM', step: k, outcome, choice_id: choice.id, choice_key: t.pick, vote_reason: t.reason, votes: t.votes,
    by_deadline: byDeadline, modifier_id: s.scene.modifier, scene_id: s.scene.sceneId, boss: null,
    reward_boss_dmg: reward, wiped: res.wiped, fighters,
    enemies: res.enemies.map((e) => ({ key: e.key, name: e.name, hp: e.hp, max_hp: e.maxHp })),
  };
  // Отдых после комнаты
  for (const p of s.players) {
    if (p.hp <= 0) p.hp = Math.round(p.maxHp * ROOM_RULES.reviveHpPct);
    p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.restHealPct));
  }
  record(s, report, res.log, events, 'ROOM_RESOLVED');
  if (k < (s.rooms ?? LIMITS.rooms)) openRoom(s, k + 1, now, events);
  else {
    for (const p of s.players) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.preBossHealPct));
    openBoss(s, 1, now, events);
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
      ...Array.from({ length: b.adds || 0 }, (_, i) => ({ key: `ADD${i + 1}`, name: ADDS.name, hp: ADDS.hp, maxHp: ADDS.hp, atk: ADDS.atk, def: ADDS.def, isAdd: true })),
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
  b.hp = res.enemies[0].hp; b.enraged = res.enemies[0].enraged || false;
  const killed = b.hp <= 0;
  const report = {
    phase: 'BOSS', step: r, outcome: killed ? 'WIN' : 'LOSS', choice_id: null, by_deadline: byDeadline,
    modifier_id: s.scene.modifier, scene_id: s.scene.sceneId, wiped: res.wiped, fighters,
    boss: { intent, hp_before: hpBefore, hp_after: b.hp, max_hp: b.maxHp, enraged: b.enraged, adds: b.adds || 0, adds_killed: res.enemies.filter((e) => e.isAdd && e.hp <= 0).length },
  };
  record(s, report, res.log, events, 'BOSS_ROUND_RESOLVED');
  if (killed) finish(s, 'VICTORY', now, events);
  else if (r >= (s.bossRounds ?? LIMITS.bossRounds)) finish(s, 'DEFEAT', now, events);
  else openBoss(s, r + 1, now, events);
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
  const table = s.players.map((p) => ({
    user_id: p.id, name: p.name, archetype: p.arch,
    dmg: p.stats.dmg, boss_dmg: p.stats.bossDmg, healed: p.stats.healed, taken: p.stats.taken, downs: p.stats.downs,
    score: p.stats.bossDmg * 2 + (p.stats.dmg - p.stats.bossDmg) + p.stats.healed + Math.round(p.stats.taken / 2),
  })).sort((a, b) => b.score - a.score);
  s.summary = {
    outcome, boss_hp_left: s.boss ? s.boss.hp : null, boss_max_hp: s.boss ? s.boss.maxHp : null,
    rooms_won: s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length,
    boss_rounds: s.history.filter((r) => r.phase === 'BOSS').length,
    mvp: table[0]?.user_id ?? null, table,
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
  sc.title = g.title; sc.text = g.text;
  if (g.sceneId) sc.gmSceneId = g.sceneId;
  if (g.roast) sc.roast = g.roast;
  const untouched = s.players.every((p) => !p.acted);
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
  if (report.vote_reason === 'NO_VOTES') return ROASTS.noVotes;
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
