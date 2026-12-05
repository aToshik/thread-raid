// Слой представления. Движок ничего не знает о Telegram: отсюда выходит BoardViewModel,
// а рендереры (rich-сообщение, HTML-виджет, простой текст) превращают его в конкретный формат.
import { CONSUMABLES } from './items.js';
import { ARCHETYPES, PRESETS, MODIFIERS, CHOICES, BOSS_INTENTS, LIMITS, SKILLS, TARGETS, ADDS, addsHpOf, ENEMIES, ROOM_ACTIONS, SKILL_UNLOCK, DEFAULT_ROOM_ACTION, SECRET_PATHS, sceneActions } from './content.js';
import { arcSecret, arcOmen, beatLine, ARCS } from './arcs.js';
import { encodeButton, utf8Bytes } from './protocol.js';

const pct = (a, b) => (b > 0 ? Math.max(0, Math.min(100, Math.round((a / b) * 100))) : 0);

function badgeFor(s) {
  switch (s.phase) {
    case 'LOBBY': return 'Сбор отряда';
    case 'ROOM': return `Комната ${s.step}/${s.rooms ?? LIMITS.rooms}`;
    case 'INTERMISSION': return 'Перерыв';
    case 'BOSS': return `Босс · раунд ${s.step}/${s.bossRounds ?? LIMITS.bossRounds}`;
    default: return s.outcome === 'VICTORY' ? 'Победа' : s.outcome === 'DEFEAT' ? 'Поражение' : 'Рейд отменён';
  }
}

function partyRow(s, p) {
  const a = ARCHETYPES[p.arch];
  const pr = PRESETS[p.preset];
  return {
    id: p.id, name: p.name, arch: p.arch, archLabel: a.label, emoji: a.emoji,
    preset: p.preset, presetLabel: pr.label, presetEmoji: pr.emoji,
    hp: p.hp, maxHp: p.maxHp, pct: pct(p.hp, p.maxHp), downed: p.hp <= 0,
    acted: p.acted, sitOut: !!p.sitOut, isLeader: p.id === s.leaderId,
  };
}

function lastResultView(s) {
  const lr = s.lastResult;
  if (!lr) return null;
  const r = lr.report;
  const name = (id) => s.players.find((p) => p.id === id)?.name ?? '???';
  const lines = [];
  if (r.phase === 'ROOM') {
    if (r.no_actions) lines.push('Никто не сходил, отряд действовал по умолчанию');
    if (r.secret) lines.push(`🔭 Тайный путь: ${r.secret}`);
    if (r.modifier_cancelled) lines.push('✨ Модификатор комнаты погашен');
    for (const g of r.global_effects ?? []) if (g.label && g.op !== 'reward_add') lines.push(`⚠️ ${g.label}`);
    if (r.outcome === 'WIN') lines.push(r.reward_boss_dmg > 0 ? `Комната зачищена. Трофей: +${Math.round(r.reward_boss_dmg * 100)}% урона по боссу` : 'Комната зачищена');
    else lines.push('Отряд отступил. Босс стал крепче: +10% HP');
    // сюжетный бит: что случилось в комнате и, перед боссом, чего он хочет
    const beat = beatLine(r.scene_id, r);
    if (beat) lines.push(`📖 ${beat}`);
    const arc = ARCS[s.arc?.id];
    if (arc && r.step >= (s.rooms ?? LIMITS.rooms)) lines.push(`${arc.boss.emoji} ${arc.boss.name}: ${arc.boss.motive}`);
  } else {
    lines.push(`Босс: ${r.boss.hp_before} → ${r.boss.hp_after} HP${r.boss.enraged ? ' · в ярости' : ''}`);
    if (r.boss.adds) {
      const st = (r.boss.adds_state ?? []).map((a) => `${a.hp}/${a.max_hp} HP`).join(', ');
      lines.push(r.boss.adds_killed >= r.boss.adds
        ? `🦴 Слуги пали (${r.boss.adds_killed}/${r.boss.adds}), щит снят: босс получал полный урон`
        : `🦴 Слуг срублено ${r.boss.adds_killed}/${r.boss.adds}${st ? ` (осталось: ${st})` : ''}, босс остался под щитом: −15% урона`);
    }
  }
  for (const f of r.fighters) {
    if (f.sat_out) { lines.push(`${ARCHETYPES[f.archetype].emoji} ${name(f.user_id)}: без сознания${(r.revived ?? []).includes(f.user_id) ? ', встаёт к следующему раунду' : ''}`); continue; }
    const bits = [];
    if (f.act && ROOM_ACTIONS[f.act]) bits.push(`${ROOM_ACTIONS[f.act].emoji} ${f.act_label ?? ROOM_ACTIONS[f.act].label}${f.act_auto ? ' (по умолчанию)' : ''}`);
    bits.push(`${f.dmg_dealt} урона`);
    if (f.healed) bits.push(`${f.healed} лечения`);
    if (f.skill) { const sk = SKILLS[f.archetype].find((x) => x.id === f.skill); if (sk) bits.push(`${sk.emoji} ${sk.label}`); }
    if (f.countered) bits.push('контр!');
    if (f.downed) bits.push((r.downed_next ?? []).includes(f.user_id) ? 'пал и пропустит следующий раунд' : 'без сил');
    lines.push(`${ARCHETYPES[f.archetype].emoji} ${name(f.user_id)}: ${bits.join(', ')}`);
  }
  if (r.phase === 'BOSS' && s.phase === 'SUMMARY' && s.summary?.story?.ending) lines.push(`📖 ${s.summary.story.ending}`);
  const title = r.phase === 'ROOM'
    ? `Итог комнаты ${r.step}: ${r.outcome === 'WIN' ? 'победа' : 'провал'}`
    : `Итог раунда ${r.step}: ${r.outcome === 'WIN' ? 'босс повержен' : 'босс держится'}`;
  return { title, outcome: r.outcome, phase: r.phase, step: r.step, lines, roast: lr.roast };
}

/**
 * Общая доска рейда для всех. Не содержит ничего персонального.
 * @param {object} s MatchState
 */
export function buildBoardViewModel(s) {
  const sc = s.scene;
  const showScene = (s.phase === 'ROOM' || s.phase === 'BOSS') && sc;
  const active = s.phase === 'ROOM' || s.phase === 'BOSS';
  const vm = {
    matchId: s.matchId, short: s.short, version: s.version, phaseSeq: s.phaseSeq,
    phase: s.phase, step: s.step, outcome: s.outcome, mode: s.mode, daily: s.daily ?? null,
    limits: { rooms: s.rooms ?? LIMITS.rooms, bossRounds: s.bossRounds ?? LIMITS.bossRounds },
    header: { title: s.phase === 'INTERMISSION' ? '📜 Итог раунда' : s.phase === 'SUMMARY' ? (s.daily ? `Вылазка дня №${s.daily.no}` : 'Хроника рейда') : showScene ? sc.title : (s.daily ? `Вылазка дня №${s.daily.no}` : 'ThreadRaid'), badge: badgeFor(s) },
    pause: s.phase === 'INTERMISSION' && s.next ? {
      next: s.next.phase === 'ROOM' ? `Комната ${s.next.step} из ${s.rooms ?? LIMITS.rooms}` : `Босс, раунд ${s.next.step} из ${s.bossRounds ?? LIMITS.bossRounds}`,
      pressed: s.players.filter((p) => !p.sitOut && p.acted).length, total: s.players.filter((p) => !p.sitOut).length,
    } : null,
    deadline: s.phase === 'SUMMARY' ? null : { at: s.deadline, soft: s.phase !== 'LOBBY' },
    progress: active || s.phase === 'INTERMISSION'
      ? { acted: s.players.filter((p) => !p.sitOut && p.acted).length, total: s.players.filter((p) => !p.sitOut).length, waitingFor: s.players.filter((p) => !p.sitOut && !p.acted).map((p) => p.name) }
      : null,
    scene: showScene
      ? { title: sc.title, text: sc.text, artTag: sc.artTag, source: sc.source, voice: sc.voice ?? null, modifier: { id: sc.modifier, icon: MODIFIERS[sc.modifier].icon, label: MODIFIERS[sc.modifier].label, desc: MODIFIERS[sc.modifier].desc }, enemy: s.phase === 'ROOM' && ENEMIES[sc.enemy] ? { emoji: ENEMIES[sc.enemy].emoji ?? '👺', name: ENEMIES[sc.enemy].name, count: s.players.length } : null }
      : null,
    boss: s.boss
      ? (() => {
        const it = s.boss.intent ? BOSS_INTENTS[s.boss.intent] : null;
        return {
          name: s.boss.name, emoji: s.boss.emoji ?? '💀', hp: s.boss.hp, maxHp: s.boss.maxHp, pct: pct(s.boss.hp, s.boss.maxHp), enraged: s.boss.enraged,
          intent: it && s.phase === 'BOSS' ? { id: s.boss.intent, label: it.label, omen: arcOmen(s.arc, s.boss.intent) ?? it.omen } : null,
          adds: s.phase === 'BOSS' && addsHpOf(s.boss).some((x) => x > 0) ? { count: addsHpOf(s.boss).filter((x) => x > 0).length, name: s.boss.addsName ?? ADDS.name, hp: ADDS.hp, maxHp: ADDS.hp, hps: addsHpOf(s.boss), shield: '−15%' } : null,
        };
      })()
      : null,
    party: s.players.map((p) => partyRow(s, p)),
    vote: s.phase === 'ROOM' ? { options: roomOptions(sc.acts), secret: !!(arcSecret(sc.sceneId) ?? SECRET_PATHS[sc.sceneId]) } : null,
    buffs: { bossDmgPct: Math.round(s.buffs.bossDmg * 100), bossHpPct: Math.round(s.buffs.bossHpPct * 100) },
    story: ARCS[s.arc?.id] ? { title: ARCS[s.arc.id].title, hook: ARCS[s.arc.id].hook } : null,
    last: lastResultView(s),
    roast: s.phase === 'INTERMISSION' ? (s.lastResult?.roast ?? null) : (sc?.roast ?? s.lastResult?.roast ?? null),
    voice: s.phase === 'INTERMISSION' ? (s.lastResult?.voice ?? null) : (sc?.voice ?? null),
    summary: s.summary,
    slots: { used: s.players.length, max: LIMITS.maxPlayers },
    buttons: boardButtons(s),
  };
  return vm;
}

/** Что можно делать в комнате: общие действия под названиями сцены, классовые одной строкой. */
function roomOptions(acts) {
  const all = sceneActions(acts);
  const common = all.filter((a) => !a.classes).map((a) => ({ key: a.emoji, id: a.id, label: a.label, hint: a.hint, votes: 0 }));
  const special = all.filter((a) => a.classes).map((a) => `${ARCHETYPES[a.classes[0]].label}: ${a.label.toLowerCase()}`);
  return special.length ? [...common, { key: '✨', id: 'CLASS', label: 'Приём класса', hint: special.join(', '), votes: 0 }] : common;
}

function boardButtons(s) {
  const b = (text, cmd, arg) => ({ text, data: encodeButton(s, cmd, arg) });
  switch (s.phase) {
    case 'LOBBY': {
      const rows = [Object.entries(ARCHETYPES).map(([, a]) => b(`${a.emoji} ${a.label}`, 'J', a.code))];
      rows.push([b('⚙️ Мой герой', 'M'), b('▶️ Старт', 'S')]);
      return rows;
    }
    case 'INTERMISSION':
      return [[b('✅ Принять', 'N')], [b('⚙️ Мой герой', 'M'), b('👥 Отряд', 'T')]];
    case 'ROOM':
      return [[b('⚔️ Действие', 'M'), b('👥 Отряд', 'T')], ...(s.lastResult ? [[b('📜 Итог', 'I')]] : [])];
    case 'BOSS':
      return [
        [b('⚔️ Действие', 'M')],
        [b('✅ Готов', 'R'), b('👥 Отряд', 'T')],
        ...(s.lastResult ? [[b('📜 Итог', 'I')]] : []),
      ];
    default:
      return [];
  }
}

/**
 * Личное меню игрока (эфемерное сообщение в rich-рендере или локальная вкладка в виджете).
 */
export function buildPersonalViewModel(s, userId) {
  const me = s.players.find((p) => p.id === String(userId));
  const b = (text, cmd, arg) => ({ text, data: encodeButton(s, cmd, arg) });
  const canJoin = (s.phase === 'LOBBY' || s.phase === 'ROOM') && s.players.length < LIMITS.maxPlayers;
  if (!me) {
    return {
      joined: false,
      lines: canJoin
        ? ['Ты ещё не в отряде. Выбери класс:', ...Object.values(ARCHETYPES).map((x) => `${x.emoji} ${x.label}: ${x.desc}`)]
        : ['Отряд уже в бою, следи за доской.'],
      buttons: [...(canJoin ? [Object.values(ARCHETYPES).map((a) => b(`${a.emoji} ${a.label}`, 'J', a.code))] : []), [b('✖ Закрыть', 'C')]],
    };
  }
  const a = ARCHETYPES[me.arch];
  const cur = PRESETS[me.preset];
  const lines = [
    `${a.emoji} ${a.label} · ${me.hp}/${me.maxHp} HP`,
    `Роль: ${a.desc}. ${a.passive}.`,
    '',
    `Стойка сейчас: ${cur.emoji} ${cur.label}`,
    ...Object.values(PRESETS).map((p) => `${p.emoji} ${p.label}: ${p.desc} (${p.hint})`),
  ];
  const skills = SKILLS[me.arch].filter((x) => (me.lvl ?? 1) >= (SKILL_UNLOCK[x.slot] ?? 1));
  const lockedNext = SKILLS[me.arch].find((x) => (me.lvl ?? 1) < (SKILL_UNLOCK[x.slot] ?? 1));
  const curSkill = skills.find((x) => x.id === me.skill) ?? null;
  if (s.phase === 'ROOM') {
    lines.push('', 'Что делаешь в комнате? Исход складывается из выбора всех, кто сходил:');
    const mine = sceneActions(s.scene?.acts, me.arch);
    for (const a of mine) lines.push(`${a.emoji} ${a.label}: ${a.hint}`);
    const chosen = mine.find((a) => a.id === me.roomAct);
    const dflt = mine.find((a) => a.id === DEFAULT_ROOM_ACTION);
    lines.push(chosen ? `Ты выбрал: ${chosen.emoji} ${chosen.label} (можно поменять до закрытия)` : `Не выберешь, и отряд посчитает, что ты решил так: ${dflt ? dflt.label.toLowerCase() : 'атаковать'}.`);
  }
  if (s.phase === 'BOSS') {
    if (s.boss?.intent) lines.push('', `💀 ${BOSS_INTENTS[s.boss.intent].omen}`);
    lines.push('', `Приём: ${curSkill ? `${curSkill.emoji} ${curSkill.label}` : 'не выбран'}${me.skillCd > 0 ? ' (⏳ приёмы отдыхают в этом раунде)' : ''}`);
    for (const x of skills) lines.push(`${x.emoji} ${x.label}: ${x.desc}`);
    if (lockedNext) lines.push(`🔒 Ещё приём откроется на ${SKILL_UNLOCK[lockedNext.slot]} уровне героя.`);
    lines.push('После приёма он отдыхает раунд: решай, тратить сейчас или поберечь.');
    lines.push('', `Цель: ${TARGETS[me.target].emoji} ${TARGETS[me.target].label}`);
    for (const t of Object.values(TARGETS)) lines.push(`${t.emoji} ${t.label}: ${t.desc}`);
    if (s.boss && addsHpOf(s.boss).some((x) => x > 0)) lines.push(`Сейчас рядом с боссом: ${addsHpOf(s.boss).filter((x) => x > 0).length} × ${s.boss.addsName ?? ADDS.name}.`);
  }
  const buttons = [];
  if (s.phase !== 'SUMMARY') {
    buttons.push(Object.values(PRESETS).map((p) => b(`${p.code === cur.code ? '● ' : ''}${p.emoji} ${p.label}`, 'P', p.code)));
  }
  if (s.phase === 'ROOM') {
    buttons.push(sceneActions(s.scene?.acts, me.arch).map((a) => b(`${me.roomAct === a.id ? '● ' : ''}${a.emoji} ${a.label}`, 'O', a.id)));
  }
  if (s.phase === 'BOSS') {
    const sb = skills.map((x) => b(`${x.id === me.skill ? '● ' : ''}${me.skillCd > 0 ? '⏳ ' : ''}${x.emoji} ${x.label}`, 'K', x.slot));
    sb.push(b(`${!me.skill ? '● ' : ''}Без приёма`, 'K', '0'));
    for (let i = 0; i < sb.length; i += 3) buttons.push(sb.slice(i, i + 3));
    buttons.push(Object.values(TARGETS).map((t) => b(`${t.code === TARGETS[me.target].code ? '● ' : ''}${t.emoji} ${t.label}`, 'G', t.code)));
    buttons.push([b(me.acted ? '✅ Готов (жду остальных)' : '✅ Готов', 'R')]);
  }
  if (['ROOM', 'BOSS', 'INTERMISSION'].includes(s.phase) && !me.sitOut && me.hp > 0 && (me.belt ?? []).some((id, i) => id && !(me.beltUsed ?? []).includes(i))) {
    const row = me.belt.flatMap((id, i) => ((me.beltUsed ?? []).includes(i) ? [] : [b(`${me.item === i ? '● ' : ''}${CONSUMABLES[id].emoji} ${CONSUMABLES[id].name}`, 'U', String(i))]));
    buttons.push(row);
  }
  if (s.phase === 'LOBBY') {
    buttons.push(Object.values(ARCHETYPES).map((x) => b(`${x.code === a.code ? '● ' : ''}${x.emoji} ${x.label}`, 'J', x.code)));
    buttons.push([b('🚪 Выйти', 'L'), b('✖ Закрыть', 'C')]);
  } else {
    buttons.push([b('✖ Закрыть', 'C')]);
  }
  return { joined: true, me: partyRow(s, me), lines, buttons };
}

// ---------------------------------------------------------------- виджет

const PHASE_IDX = { LOBBY: 0, ROOM: 1, BOSS: 2, SUMMARY: 3, INTERMISSION: 4 };
const ARCH_IDX = Object.keys(ARCHETYPES);
const PRESET_IDX = Object.keys(PRESETS);
const INTENT_IDX = Object.keys(BOSS_INTENTS);
const MOD_IDX = Object.keys(MODIFIERS);
const ENEMY_IDX = Object.keys(ENEMIES);
const OUTCOME_IDX = { VICTORY: 1, DEFEAT: 2, CANCELLED: 3 };

/**
 * Компактное состояние для chatData HTML-виджета (≤1024 байт): только числа.
 * Тексты (сцена, roast) идут в подпись сообщения, имена — в publicData или подпись.
 * Индексы перечислений экспортированы как WIDGET_ENUMS, чтобы шаблон виджета их расшифровал.
 */
export function toWidgetData(s) {
  const data = {
    k: s.short, v: s.version, s: s.phaseSeq, p: PHASE_IDX[s.phase], st: s.step,
    d: Math.floor(s.deadline / 1000),
    m: s.scene ? MOD_IDX.indexOf(s.scene.modifier) : 0,
    // герой: класс, стойка, HP, макс HP, ходил, номер приёма (0 нет), приём в откате, цель (индекс TARGETS)
    h: s.players.map((p) => [
      ARCH_IDX.indexOf(p.arch), PRESET_IDX.indexOf(p.preset), p.hp, p.maxHp, p.acted ? 1 : 0,
      Math.max(0, (SKILLS[p.arch] ?? []).findIndex((x) => x.id === p.skill) + 1), p.skillCd > 0 ? 1 : 0, Math.max(0, Object.keys(TARGETS).indexOf(p.target)),
    ]),
  };
  if (s.boss) data.b = [s.boss.hp, s.boss.maxHp, s.boss.intent ? INTENT_IDX.indexOf(s.boss.intent) : -1, s.boss.enraged ? 1 : 0];
  // HP живых и павших слуг босса (по слоту), пока идёт бой с боссом
  if (s.phase === 'BOSS' && s.boss?.adds) data.a = addsHpOf(s.boss);
  // враг комнаты: [индекс в WIDGET_ENUMS.enemies, число врагов]
  if ((s.phase === 'ROOM' || s.phase === 'INTERMISSION') && ENEMIES[s.scene?.enemy]) data.e = [ENEMY_IDX.indexOf(s.scene.enemy), s.players.length];
  if (s.phase === 'ROOM') data.c = ['A', 'B'].map((k) => s.players.filter((p) => p.vote === k).length);
  if (s.outcome) data.o = OUTCOME_IDX[s.outcome];
  const json = JSON.stringify(data);
  const bytes = utf8Bytes(json);
  if (bytes > 1024) throw new Error(`widget chatData too big: ${bytes} bytes`);
  return json;
}

export const WIDGET_ENUMS = { phases: Object.keys(PHASE_IDX), archetypes: ARCH_IDX, presets: PRESET_IDX, intents: INTENT_IDX, modifiers: MOD_IDX, outcomes: [null, 'VICTORY', 'DEFEAT', 'CANCELLED'], enemies: ENEMY_IDX, targets: Object.keys(TARGETS) };
