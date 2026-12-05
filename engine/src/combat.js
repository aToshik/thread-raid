// Детерминированная симуляция автобоя. Чистая функция: на входе копии бойцов и ГСЧ,
// на выходе новые HP, структурированный лог и статистика по каждому герою.
import { ARCHETYPES, PRESETS, BOSS, BOSS_INTENTS, COUNTER_BONUS, SKILLS, ADDS } from './content.js';

const NM = { hp: 1, atk: 1, def: 1, taken: 1, crit: 0, heal: 1, shield: 0 };
const skillFx = (h) => (h.skill ? SKILLS[h.arch].find((x) => x.id === h.skill)?.fx ?? null : null);

/** Сводит список объектов effects (модификатор + вариант) в один набор множителей. */
export function combineEffects(list) {
  const out = { dmg: {}, def: {}, heal: 1, hpOnStart: 0, enemyDmg: 1, enemyTaken: 1, enemyHp: 1, firstStrike: false };
  for (const e of list) {
    if (!e) continue;
    for (const [k, v] of Object.entries(e.dmg_mult || {})) out.dmg[k] = (out.dmg[k] ?? 1) * v;
    for (const [k, v] of Object.entries(e.def_mult || {})) out.def[k] = (out.def[k] ?? 1) * v;
    if (e.heal_mult) out.heal *= e.heal_mult;
    if (e.hp_pct_on_start) out.hpOnStart += e.hp_pct_on_start;
    if (e.boss_dmg_mult) out.enemyDmg *= e.boss_dmg_mult;
    if (e.boss_taken_mult) out.enemyTaken *= e.boss_taken_mult;
    if (e.enemy_hp_mult) out.enemyHp *= e.enemy_hp_mult;
    if (e.first_strike) out.firstStrike = true;
  }
  return out;
}
const archMult = (table, arch) => (table.ALL ?? 1) * (table[arch] ?? 1);

/**
 * @param {object} p
 * @param {Array<{id,arch,preset,hp,maxHp,skill?,target?}>} p.heroes  skill — id приёма, target — 'BOSS'|'ADDS'
 * @param {Array<{key,name,hp,maxHp,atk,def,isBoss?}>} p.enemies
 * @param {object[]} p.effects  список effects
 * @param {object} p.rng        из makeRng
 * @param {number} p.ticks
 * @param {string} [p.intent]   намерение босса (SMASH|BULWARK|CHANNEL)
 * @param {number} [p.partySize]
 */
export function simulateFight({ heroes, enemies, effects, rng, ticks, intent = null, partySize = heroes.length }) {
  const fx = combineEffects(effects);
  const H = heroes.map((h) => ({ ...h, selfHealUsed: false, shield: 0, fx: skillFx(h), mods: h.mods ?? NM }));
  const E = enemies.map((e) => ({ ...e }));
  const log = [];
  const stats = Object.fromEntries(H.map((h) => [h.id, { dmg: 0, healed: 0, taken: 0, downed: false, countered: false, skill: h.skill ?? null, target: h.target ?? null, addsKilled: 0 }]));
  const has = (f) => H.some((h) => h.fx === f && h.hp > 0);
  const hurt = (target, dmg) => { // щит впитывает урон первым
    const absorbed = Math.min(target.shield || 0, dmg);
    target.shield = (target.shield || 0) - absorbed;
    const loss = Math.min(target.hp, dmg - absorbed);
    target.hp -= loss;
    return { loss, absorbed };
  };
  const counterPreset = intent ? BOSS_INTENTS[intent].counter : null;
  for (const h of H) if (counterPreset && h.preset === counterPreset && h.hp > 0) stats[h.id].countered = true;

  const alive = (arr) => arr.filter((x) => x.hp > 0);
  const boss = E.find((e) => e.isBoss) || null;
  const bossHpStart = boss ? boss.hp : 0;
  const fightWon = () => (boss ? boss.hp <= 0 : !alive(E).length);

  // Начало боя: потеря HP от модификатора (не убивает, минимум 1 HP)
  if (fx.hpOnStart < 0) {
    for (const h of alive(H)) {
      const loss = Math.round(h.maxHp * -fx.hpOnStart);
      h.hp = Math.max(1, h.hp - loss);
      stats[h.id].taken += loss;
    }
    log.push({ t: 0, kind: 'env', amount: Math.round(-fx.hpOnStart * 100) });
  }

  // Святой щит
  if (has('ward')) for (const h of alive(H)) h.shield = Math.round(h.maxHp * 0.2);
  for (const h of alive(H)) if (h.fx === 'fortress') h.shield += Math.round(h.maxHp * 0.35);
  for (const h of alive(H)) if (h.mods.shield > 0) h.shield += Math.round(h.maxHp * h.mods.shield);

  const heroAct = (h, t) => {
    const a = ARCHETYPES[h.arch];
    const p = PRESETS[h.preset];
    const countered = counterPreset === h.preset;
    // Оборона: однократное самолечение при HP < 40%
    if (h.preset === 'DEFEND' && !h.selfHealUsed && h.hp < h.maxHp * 0.4) {
      const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.2 * fx.heal));
      h.hp += amt; h.selfHealUsed = true; stats[h.id].healed += amt;
      log.push({ t, kind: 'heal', src: h.id, dst: h.id, amount: amt });
    }
    // Искра: лечит самого раненого союзника
    if (h.arch === 'SPARK') {
      const wounded = alive(H).filter((x) => x.hp < x.maxHp).sort((x, y) => x.hp / x.maxHp - y.hp / y.maxHp)[0];
      if (wounded) {
        const amt = Math.min(wounded.maxHp - wounded.hp, Math.round(a.atk * 0.6 * fx.heal * h.mods.heal * (h.preset === 'DEFEND' ? 1.3 : 1)));
        wounded.hp += amt; stats[h.id].healed += amt;
        log.push({ t, kind: 'heal', src: h.id, dst: wounded.id, amount: amt });
      }
    }
    let targets = alive(E);
    if (!targets.length) return;
    if (h.target === 'ADDS') targets = alive(E).filter((e) => e.isAdd).length ? alive(E).filter((e) => e.isAdd) : targets;
    else if (h.target === 'BOSS') targets = alive(E).filter((e) => e.isBoss).length ? alive(E).filter((e) => e.isBoss) : targets;
    const target = h.preset === 'FOCUS' ? [...targets].sort((x, y) => x.hp - y.hp)[0] : targets[0];
    const rush = h.fx === 'rush' && t <= 2;
    let base = a.atk * h.mods.atk * p.atk * archMult(fx.dmg, h.arch) * (countered ? COUNTER_BONUS.out : 1) * rng.spread();
    if (rush) base *= 1.7;
    if (has('rally')) base *= 1.15;
    if (h.fx === 'smite') base *= 1.8;
    if (h.fx === 'execute' && target.hp < target.maxHp * 0.4) base *= 2.2;
    if (target.isBoss && E.some((e) => e.isAdd && e.hp > 0)) base *= ADDS.shieldedBossTaken;
    let crit = false;
    const critChance = (h.arch === 'BLADE' ? 0.2 : 0) + h.mods.crit;
    if (critChance > 0 && rng.chance(critChance)) { base *= 1.8; crit = true; }
    const def = rush ? 0 : target.def + (target.isBoss && intent === 'BULWARK' ? 8 : 0);
    const dmg = Math.min(target.hp, Math.max(1, Math.round(base * fx.enemyTaken) - def));
    target.hp -= dmg; stats[h.id].dmg += dmg;
    log.push({ t, kind: crit ? 'crit' : 'hit', src: h.id, dst: target.key, amount: dmg });
    if (target.hp <= 0) { log.push({ t, kind: 'enemy_down', dst: target.key }); if (target.isAdd) stats[h.id].addsKilled++; }
  };

  const enemyAct = (e, t) => {
    const n = e.isBoss ? BOSS.attacksPerTick(partySize) : 1;
    for (let i = 0; i < n; i++) {
      const targets = alive(H);
      if (!targets.length) return;
      const taunter = targets.find((x) => x.fx === 'taunt');
      const guard = targets.find((x) => x.arch === 'GUARD');
      if (has('smoke') && rng.chance(1 / 3)) { log.push({ t, kind: 'miss', src: e.key }); continue; }
      const target = taunter ?? (guard && rng.chance(0.6) ? guard : rng.pick(targets));
      const p = PRESETS[target.preset];
      const countered = counterPreset === target.preset;
      let base = e.atk * fx.enemyDmg * rng.spread();
      if (e.isBoss && intent === 'SMASH') base *= 1.4;
      if (e.isBoss && e.enraged) base *= BOSS.enrageAtk;
      if (countered) base *= COUNTER_BONUS.in;
      if (target.fx === 'taunt') base *= 0.6;
      if (target.fx === 'rush') base *= 1.25;
      if (has('stun') && t <= 2) base *= 0.5;
      base *= target.mods.taken;
      const def = ARCHETYPES[target.arch].def * target.mods.def * p.def * archMult(fx.def, target.arch);
      const dmg = Math.max(1, Math.round(base) - Math.round(def));
      const { loss } = hurt(target, dmg);
      stats[target.id].taken += loss;
      log.push({ t, kind: 'hit', src: e.key, dst: target.id, amount: dmg });
      if (target.hp <= 0) { stats[target.id].downed = true; log.push({ t, kind: 'down', dst: target.id }); }
    }
  };

  for (let t = 1; t <= ticks; t++) {
    if (t === 2) {
      for (const caster of H.filter((x) => x.fx === 'grace' && x.hp > 0)) {
        for (const h of alive(H)) {
          const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.12 * fx.heal * caster.mods.heal));
          h.hp += amt; h.shield += Math.round(h.maxHp * 0.1);
          if (amt > 0) { stats[caster.id].healed += amt; log.push({ t, kind: 'heal', src: caster.id, dst: h.id, amount: amt }); }
        }
      }
    }
    if (t === 3) {
      for (const h of alive(H)) if (h.fx === 'fortress') {
        const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.1 * fx.heal));
        h.hp += amt; stats[h.id].healed += amt;
        if (amt > 0) log.push({ t, kind: 'heal', src: h.id, dst: h.id, amount: amt });
      }
      const caster = H.find((h) => h.fx === 'hope' && h.hp > 0);
      if (caster) {
        for (const h of H) {
          const was = h.hp;
          if (h.hp <= 0) h.hp = Math.round(h.maxHp * 0.2);
          else h.hp = Math.min(h.maxHp, h.hp + Math.round(h.maxHp * 0.18 * fx.heal * caster.mods.heal));
          const amt = h.hp - was;
          if (amt > 0) { stats[caster.id].healed += amt; log.push({ t, kind: 'heal', src: caster.id, dst: h.id, amount: amt }); }
        }
      }
    }
    const order = t === 1 && fx.firstStrike ? ['E', 'H'] : ['H', 'E'];
    for (const side of order) {
      if (side === 'H') for (const h of H) { if (h.hp > 0) heroAct(h, t); }
      else for (const e of E) { if (e.hp > 0 && !(boss && boss.hp <= 0)) enemyAct(e, t); }
      if (boss && !boss.enraged && boss.hp > 0 && boss.hp <= boss.maxHp * BOSS.enrageAt) {
        boss.enraged = true; log.push({ t, kind: 'enrage', dst: boss.key });
      }
    }
    for (const h of alive(H)) {
      if (h.fx !== 'poison') continue;
      for (const e of alive(E)) {
        const dmg = Math.min(e.hp, Math.max(1, Math.round(e.maxHp * 0.03)));
        e.hp -= dmg; stats[h.id].dmg += dmg;
        log.push({ t, kind: 'hit', src: h.id, dst: e.key, amount: dmg });
        if (e.hp <= 0) { log.push({ t, kind: 'enemy_down', dst: e.key }); if (e.isAdd) stats[h.id].addsKilled++; }
      }
    }
    if (fightWon() || !alive(H).length) break;
  }

  // Перезагрузка: босс лечится, если отряд не сбил 15% его HP за раунд
  if (boss && boss.hp > 0 && intent === 'CHANNEL' && bossHpStart - boss.hp < boss.maxHp * 0.15) {
    const amt = Math.min(boss.maxHp - boss.hp, Math.round(boss.maxHp * 0.08));
    boss.hp += amt; log.push({ t: ticks, kind: 'boss_heal', dst: boss.key, amount: amt });
  }

  for (const h of H) { delete h.selfHealUsed; delete h.shield; delete h.fx; delete h.mods; }
  return { heroes: H, enemies: E, log, stats, won: fightWon(), wiped: alive(H).length === 0 };
}
