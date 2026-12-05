import { ARCHETYPES } from './content.js';
import { normalizeInventory, gearFx, addItem, sellItem, RARITY, CONSUMABLES, ITEM_TEMPLATES } from './items.js';
// Постоянный герой игрока: уровни, очки перков, статы. Чистые функции без хранилища.
// Профиль (то, что бот кладёт в SQLite): { v:1, level, xp, perks:[id,...] }.
// Все числа тут, чтобы крутить баланс, не трогая логику боя.

export const HERO = {
  levelCap: 10,
  hpPerLevel: 0.06, // +6% HP за уровень сверх первого
  atkPerLevel: 0.04, // +4% урона за уровень сверх первого
  perkLevels: [2, 4, 6, 8, 10], // на этих уровнях даётся очко перка
  powerCap: 2.0, // потолок усиления врагов от силы отряда
  powerWeight: 0.55, // доля превышения силы отряда над 1, которая уходит во врагов
};

/** XP до следующего уровня с уровня L: L1→L2 = 90, дальше +45. Весь путь до L10 = 2430 XP, примерно 30 рейдов. */
export const xpToNext = (level) => (level >= HERO.levelCap ? 0 : 90 + 45 * (level - 1));

export const newProfile = () => normalizeProfile({ level: 1, xp: 0, perks: [] });

/** Очки перков, заработанные на этом уровне. */
export const perkPointsEarned = (level) => HERO.perkLevels.filter((l) => l <= level).length;

/**
 * Перки: по 8 на класс в двух ветках по 4 яруса. Эффекты (складываются):
 *   hp, atk, def — процент к стату (0.08 = +8%), taken — изменение входящего урона (−0.08 = −8%),
 *   crit — шанс крита (крит ×1.8), heal — сила лечения, shield — щит в начале боя в долях maxHp.
 * Ярус N открывается, когда куплен ярус N−1 той же ветки.
 */
export const PERKS = {
  GUARD: [
    { id: 'G1', branch: 'WALL', tier: 1, emoji: '🧱', label: 'Закалка', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'G2', branch: 'WALL', tier: 2, emoji: '🛡', label: 'Тяжёлая броня', desc: '+12% защиты', fx: { def: 0.12 } },
    { id: 'G3', branch: 'WALL', tier: 3, emoji: '⛓', label: 'Несокрушимый', desc: 'входящий урон −8%', fx: { taken: -0.08 } },
    { id: 'G4', branch: 'WALL', tier: 4, emoji: '🏰', label: 'Последний рубеж', desc: 'щит на 15% HP в начале боя', fx: { shield: 0.15 } },
    { id: 'G5', branch: 'RAGE', tier: 1, emoji: '🪓', label: 'Тяжёлая рука', desc: '+6% урона', fx: { atk: 0.06 } },
    { id: 'G6', branch: 'RAGE', tier: 2, emoji: '💢', label: 'Боевой раж', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'G7', branch: 'RAGE', tier: 3, emoji: '⚔️', label: 'Закалённый клинок', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'G8', branch: 'RAGE', tier: 4, emoji: '🔥', label: 'Неудержимый', desc: '+10% шанс крита', fx: { crit: 0.1 } },
  ],
  BLADE: [
    { id: 'B1', branch: 'ASSASSIN', tier: 1, emoji: '🎯', label: 'Меткий глаз', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'B2', branch: 'ASSASSIN', tier: 2, emoji: '🗡', label: 'Заточка', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'B3', branch: 'ASSASSIN', tier: 3, emoji: '☠️', label: 'Смертельный удар', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'B4', branch: 'ASSASSIN', tier: 4, emoji: '🩸', label: 'Мастер клинка', desc: '+10% урона', fx: { atk: 0.1 } },
    { id: 'B5', branch: 'SHADOW', tier: 1, emoji: '🥷', label: 'Лёгкая поступь', desc: '+12% защиты', fx: { def: 0.12 } },
    { id: 'B6', branch: 'SHADOW', tier: 2, emoji: '🫀', label: 'Выносливость', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'B7', branch: 'SHADOW', tier: 3, emoji: '🌘', label: 'Тень', desc: 'входящий урон −8%', fx: { taken: -0.08 } },
    { id: 'B8', branch: 'SHADOW', tier: 4, emoji: '🌑', label: 'Плащ теней', desc: 'щит на 10% HP в начале боя', fx: { shield: 0.1 } },
  ],
  SPARK: [
    { id: 'S1', branch: 'MENDER', tier: 1, emoji: '💧', label: 'Тёплые ладони', desc: '+10% силы лечения', fx: { heal: 0.1 } },
    { id: 'S2', branch: 'MENDER', tier: 2, emoji: '🌿', label: 'Целебный дар', desc: '+12% силы лечения', fx: { heal: 0.12 } },
    { id: 'S3', branch: 'MENDER', tier: 3, emoji: '🕊', label: 'Чистое сердце', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'S4', branch: 'MENDER', tier: 4, emoji: '🔆', label: 'Благословение', desc: 'щит на 15% HP в начале боя', fx: { shield: 0.15 } },
    { id: 'S5', branch: 'SMITE', tier: 1, emoji: '☀️', label: 'Гнев небес', desc: '+10% урона', fx: { atk: 0.1 } },
    { id: 'S6', branch: 'SMITE', tier: 2, emoji: '⚡', label: 'Кара', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'S7', branch: 'SMITE', tier: 3, emoji: '✝️', label: 'Священный огонь', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'S8', branch: 'SMITE', tier: 4, emoji: '🌟', label: 'Ореол', desc: '+12% защиты', fx: { def: 0.12 } },
  ],
};
export const BRANCHES = {
  WALL: 'Стена', RAGE: 'Берсерк', ASSASSIN: 'Убийца', SHADOW: 'Тень', MENDER: 'Целитель', SMITE: 'Каратель',
};
const PERK_INDEX = Object.fromEntries(Object.entries(PERKS).flatMap(([arch, list]) => list.map((p) => [p.id, { ...p, arch }])));
export const perkById = (id) => PERK_INDEX[id] ?? null;

const clampInt = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(x) || 0)));

/** Приводит профиль из хранилища к безопасному виду: неизвестные перки и перерасход очков отбрасываются. */
export function normalizeProfile(raw) {
  const level = clampInt(raw?.level ?? 1, 1, HERO.levelCap);
  const xp = level >= HERO.levelCap ? 0 : clampInt(raw?.xp ?? 0, 0, xpToNext(level) - 1);
  const budget = perkPointsEarned(level);
  const perks = [];
  for (const id of Array.isArray(raw?.perks) ? raw.perks : []) {
    if (perks.length >= budget) break;
    if (PERK_INDEX[id] && !perks.includes(id)) perks.push(id);
  }
  return { v: 1, level, xp, perks, ...normalizeInventory(raw) };
}

export const perkPointsFree = (profile) => perkPointsEarned(profile.level) - profile.perks.length;

/** Можно ли взять перк прямо сейчас: { ok } или { ok:false, reason }. */
export function canLearnPerk(profile, perkId) {
  const p = PERK_INDEX[perkId];
  if (!p) return { ok: false, reason: 'UNKNOWN' };
  if (profile.perks.includes(perkId)) return { ok: false, reason: 'OWNED' };
  if (perkPointsFree(profile) <= 0) return { ok: false, reason: 'NO_POINTS' };
  if (p.tier > 1) {
    const prev = PERKS[p.arch].find((x) => x.branch === p.branch && x.tier === p.tier - 1);
    if (!profile.perks.includes(prev.id)) return { ok: false, reason: 'LOCKED' };
  }
  return { ok: true };
}

export function learnPerk(profile, perkId) {
  const c = canLearnPerk(profile, perkId);
  if (!c.ok) return { profile, error: c.reason };
  return { profile: { ...profile, perks: [...profile.perks, perkId] }, error: null };
}

/** Сброс перков (в боте за золото): очки возвращаются, уровень остаётся. */
export const respecProfile = (profile) => ({ ...profile, perks: [] });

/** Добавляет XP. levelUps — уровни, которые взяты, perkPoints — сколько очков перков дали новые уровни. */
export function addXp(profile, amount) {
  let { level, xp } = normalizeProfile(profile);
  let left = Math.max(0, Math.floor(amount) || 0);
  const from = level;
  while (left > 0 && level < HERO.levelCap) {
    const need = xpToNext(level) - xp;
    if (left >= need) { left -= need; level++; xp = 0; } else { xp += left; left = 0; }
  }
  const next = { ...profile, v: 1, level, xp: level >= HERO.levelCap ? 0 : xp, perks: [...(profile.perks ?? [])] };
  return { profile: next, levelUps: level - from, perkPoints: perkPointsEarned(level) - perkPointsEarned(from) };
}

/** XP за рейд для одного игрока. row — строка summary.table, ctx — { outcome, roomsWon, isMvp, maxScore }. */
export const XP_RULES = { base: 25, perRoom: 10, win: 40, mvp: 15, contrib: 20, cancelledFactor: 0 };
export function xpForRaid(row, ctx) {
  if (ctx.outcome === 'CANCELLED') return 0;
  let xp = XP_RULES.base + XP_RULES.perRoom * (ctx.roomsWon || 0);
  if (ctx.outcome === 'VICTORY') xp += XP_RULES.win;
  if (ctx.isMvp) xp += XP_RULES.mvp;
  if (ctx.maxScore > 0) xp += Math.round(XP_RULES.contrib * Math.max(0, row.score) / ctx.maxScore);
  return xp;
}

/**
 * Боевые модификаторы героя класса arch. Нейтральный герой (L1, без перков) даёт все множители 1 и 0.
 * Используют engine.js (HP при вступлении) и combat.js (бой).
 */
export function heroMods(profile, arch, boost = null) {
  const pr = normalizeProfile(profile);
  const m = { hp: 1 + HERO.hpPerLevel * (pr.level - 1), atk: 1 + HERO.atkPerLevel * (pr.level - 1), def: 1, taken: 1, crit: 0, heal: 1, shield: 0 };
  for (const id of pr.perks) {
    const p = PERK_INDEX[id];
    if (!p || p.arch !== arch) continue; // перки чужих классов не действуют
    const f = p.fx;
    if (f.hp) m.hp += f.hp;
    if (f.atk) m.atk += f.atk;
    if (f.def) m.def += f.def;
    if (f.taken) m.taken += f.taken;
    if (f.crit) m.crit += f.crit;
    if (f.heal) m.heal += f.heal;
    if (f.shield) m.shield += f.shield;
  }
  const g = gearFx(pr);
  m.hp += g.hp; m.atk += g.atk; m.def += g.def; m.taken += g.taken; m.crit += g.crit; m.heal += g.heal; m.shield += g.shield;
  m.taken = Math.max(0.5, m.taken);
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r4(v)]));
}
export const NEUTRAL_MODS = Object.freeze({ hp: 1, atk: 1, def: 1, taken: 1, crit: 0, heal: 1, shield: 0 });

/** Сила героя для подстройки врагов: произведение HP, урона и «живучести» от защиты и входящего. */
export const heroPower = (m) => m.hp * m.atk * (1 + (m.def - 1) * 0.5) / m.taken;
/** Множитель HP врагов от средней силы отряда. 1 для отряда без развития. */
export function powerMult(mods) {
  if (!mods.length) return 1;
  const avg = mods.reduce((a, m) => a + heroPower(m), 0) / mods.length;
  return Math.min(HERO.powerCap, Math.max(1, 1 + HERO.powerWeight * (avg - 1)));
}
export const ARCH_IDS = Object.keys(ARCHETYPES);

/** Эликсир на один бой: добавляет бонусы к уже посчитанным mods (форма как у heroMods). */
export function boostMods(mods, consumableId) {
  const fx = CONSUMABLES[consumableId]?.fx;
  if (!fx) return mods;
  const m = { ...mods };
  for (const [k, v] of Object.entries(fx)) m[k] = k === 'taken' ? Math.max(0.5, m[k] + v) : m[k] + v;
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]));
}

/**
 * Итог рейда для профиля: XP, золото, дроп, потраченные расходники. row — строка summary.table.
 * Если сумка полна, предмет сразу продаётся (soldFull).
 */
export function applyRaidResult(profile, row) {
  const xp = addXp(normalizeProfile(profile), row.xp ?? 0);
  let p = xp.profile;
  const gold0 = p.gold;
  const items = []; const soldFull = [];
  for (const drop of row.loot ?? []) {
    const r = addItem(p, drop);
    if (r.error) { const sold = RARITY[drop.r]?.sell ?? 0; p = { ...p, gold: p.gold + sold }; soldFull.push(drop); }
    else { p = r.profile; items.push(r.item); }
  }
  p = { ...p, gold: p.gold + (row.gold ?? 0) };
  const stash = { ...p.stash };
  for (const id of row.used ?? []) if (stash[id] > 0) stash[id]--;
  p = normalizeProfile({ ...p, stash });
  return { profile: p, levelUps: xp.levelUps, perkPoints: xp.perkPoints, xp: row.xp ?? 0, gold: p.gold - gold0, items, soldFull };
}
