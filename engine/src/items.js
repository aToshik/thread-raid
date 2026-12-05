// Шмотки, расходники, золото. Чистые функции над профилем героя (см. hero.js).
// Профиль расширяется полями: gold, bag:[{id,t,r}], eq:{WEAPON,ARMOR,TRINKET → id|null}, stash:{CONS_ID:n}, belt:[CONS_ID], seq.
// Все числа тут, чтобы крутить баланс.

export const BAG_CAP = 12;
export const BELT_SLOTS = 3;
export const SLOTS = { WEAPON: { emoji: '🗡', label: 'Оружие' }, ARMOR: { emoji: '🛡', label: 'Броня' }, TRINKET: { emoji: '📿', label: 'Талисман' } };
/** units — множитель силы шаблона, sell — цена продажи, w — веса дропа в комнате и у босса. */
export const RARITY = {
  C: { label: 'Обычное', emoji: '⚪', units: 1, sell: 10, room: 70, boss: 45 },
  R: { label: 'Редкое', emoji: '🔵', units: 1.7, sell: 30, room: 27, boss: 42 },
  E: { label: 'Эпическое', emoji: '🟣', units: 2.6, sell: 90, room: 3, boss: 13 },
};
/** fx — бонус на единицу силы; ключи те же, что у перков (hp, atk, def, taken, crit, heal, shield). */
export const ITEM_TEMPLATES = {
  SWORD: { slot: 'WEAPON', emoji: '🗡', name: 'Меч', fx: { atk: 0.06 } },
  AXE: { slot: 'WEAPON', emoji: '🪓', name: 'Топор', fx: { atk: 0.05, crit: 0.03 } },
  STAFF: { slot: 'WEAPON', emoji: '🪄', name: 'Посох', fx: { atk: 0.04, heal: 0.05 } },
  DAGGER: { slot: 'WEAPON', emoji: '🔪', name: 'Кинжал', fx: { atk: 0.04, crit: 0.05 } },
  MAIL: { slot: 'ARMOR', emoji: '🛡', name: 'Кольчуга', fx: { def: 0.08, hp: 0.03 } },
  PLATE: { slot: 'ARMOR', emoji: '🏰', name: 'Латы', fx: { def: 0.05, hp: 0.06 } },
  ROBE: { slot: 'ARMOR', emoji: '👘', name: 'Мантия', fx: { hp: 0.05, taken: -0.02 } },
  CLOAK: { slot: 'ARMOR', emoji: '🧥', name: 'Плащ', fx: { def: 0.04, taken: -0.03 } },
  AMULET: { slot: 'TRINKET', emoji: '📿', name: 'Амулет', fx: { hp: 0.05, heal: 0.04 } },
  RING: { slot: 'TRINKET', emoji: '💍', name: 'Кольцо', fx: { atk: 0.03, crit: 0.03 } },
  RUNE: { slot: 'TRINKET', emoji: '🔮', name: 'Рунный камень', fx: { shield: 0.05, def: 0.03 } },
  SIGIL: { slot: 'TRINKET', emoji: '🧿', name: 'Знак стража', fx: { taken: -0.03, atk: 0.02 } },
  /** Премиум: покупается за Telegram Stars, в дроп не попадает. */
  STAR_BLADE: { slot: 'WEAPON', emoji: '🌟', name: 'Клинок Звезды', fx: { atk: 0.08, crit: 0.04 }, premium: true },
};
export const RARITY_PREFIX = { C: '', R: 'Закалённый ', E: 'Легендарный ' };

/** Расходники. heal — доля maxHp сразу, fx — бонус на один бой. price: gold или stars. */
export const CONSUMABLES = {
  FLASK_S: { emoji: '🧪', name: 'Малая банка HP', heal: 0.3, price: { gold: 25 }, desc: 'сразу лечит 30% HP' },
  FLASK_L: { emoji: '⚗️', name: 'Большая банка HP', heal: 0.6, price: { gold: 60 }, desc: 'сразу лечит 60% HP' },
  ELIX_ATK: { emoji: '🔥', name: 'Эликсир ярости', fx: { atk: 0.2 }, price: { gold: 45 }, desc: '+20% урона на один бой' },
  ELIX_DEF: { emoji: '🛡', name: 'Эликсир стойкости', fx: { def: 0.25, taken: -0.1 }, price: { gold: 45 }, desc: '+25% защиты и −10% входящего урона на один бой' },
  ELIX_CRIT: { emoji: '🎯', name: 'Эликсир меткости', fx: { crit: 0.15 }, price: { gold: 45 }, desc: '+15% шанс крита на один бой' },
  ELIX_GREAT: { emoji: '🌟', name: 'Великий эликсир', fx: { atk: 0.2, def: 0.2, crit: 0.1, taken: -0.1 }, price: { stars: 25 }, premium: true, desc: '+20% урона, +20% защиты, +10% крита, −10% входящего на один бой' },
};
export const SHOP = ['FLASK_S', 'FLASK_L', 'ELIX_ATK', 'ELIX_DEF', 'ELIX_CRIT', 'ELIX_GREAT', 'STAR_BLADE'];
export const STAR_PRICES = { STAR_BLADE: 50 };
export const STASH_CAP = 9; // на каждый вид
export const RESPEC_COST = 100;
export const GOLD_RULES = { perRoom: 15, win: 60, loss: 10, perBossRound: 5 };
export const DROP_RULES = { roomChance: 0.35 };

const clampN = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(x) || 0)));
const EMPTY_EQ = () => ({ WEAPON: null, ARMOR: null, TRINKET: null });

export const emptyInventory = () => ({ gold: 0, bag: [], eq: EMPTY_EQ(), stash: {}, belt: [], seq: 0 });

/** Вычищает инвентарь профиля от мусора. Возвращает только поля инвентаря. */
export function normalizeInventory(raw) {
  const bag = [];
  const ids = new Set();
  for (const it of Array.isArray(raw?.bag) ? raw.bag : []) {
    const t = ITEM_TEMPLATES[it?.t];
    if (!t || !RARITY[it?.r] || typeof it.id !== 'string' || ids.has(it.id) || bag.length >= BAG_CAP + 3) continue;
    ids.add(it.id); bag.push({ id: it.id, t: it.t, r: it.r });
  }
  const eq = EMPTY_EQ();
  for (const slot of Object.keys(eq)) {
    const it = bag.find((x) => x.id === raw?.eq?.[slot]);
    if (it && ITEM_TEMPLATES[it.t].slot === slot) eq[slot] = it.id;
  }
  const stash = {};
  for (const [id, n] of Object.entries(raw?.stash ?? {})) if (CONSUMABLES[id] && n > 0) stash[id] = clampN(n, 0, STASH_CAP);
  const left = { ...stash };
  const belt = [];
  for (const id of Array.isArray(raw?.belt) ? raw.belt : []) {
    if (belt.length >= BELT_SLOTS) break;
    if (CONSUMABLES[id] && (left[id] ?? 0) > 0) { left[id]--; belt.push(id); }
  }
  return { gold: clampN(raw?.gold, 0, 1e9), bag, eq, stash, belt, seq: clampN(raw?.seq, 0, 1e9) };
}

export const itemById = (inv, id) => inv.bag.find((x) => x.id === id) ?? null;
export const itemName = (it) => `${ITEM_TEMPLATES[it.t].emoji} ${RARITY_PREFIX[it.r]}${ITEM_TEMPLATES[it.t].name}`;
/** Бонусы предмета: fx шаблона × units редкости. */
export function itemFx(it) {
  const u = RARITY[it.r].units;
  return Object.fromEntries(Object.entries(ITEM_TEMPLATES[it.t].fx).map(([k, v]) => [k, Math.round(v * u * 1e4) / 1e4]));
}
export const itemDesc = (it) => {
  const NAMES = { atk: 'урон', def: 'защита', hp: 'HP', crit: 'крит', heal: 'лечение', shield: 'щит', taken: 'входящий урон' };
  return Object.entries(itemFx(it)).map(([k, v]) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}% ${NAMES[k]}`).join(', ');
};

/** Сумма бонусов надетых вещей: тот же вид, что у перков. */
export function gearFx(profile) {
  const inv = normalizeInventory(profile);
  const sum = { hp: 0, atk: 0, def: 0, taken: 0, crit: 0, heal: 0, shield: 0 };
  for (const id of Object.values(inv.eq)) {
    const it = id && itemById(inv, id);
    if (!it) continue;
    for (const [k, v] of Object.entries(itemFx(it))) sum[k] += v;
  }
  return sum;
}

// ---------------------------------------------------------------- операции над профилем (возвращают новый профиль)

const withInv = (profile, inv) => ({ ...profile, ...inv });
const inv = (profile) => normalizeInventory(profile);

/** Кладёт предмет { t, r } в сумку. Сумка полна: { error:'BAG_FULL' }. */
export function addItem(profile, drop) {
  const i = inv(profile);
  if (!ITEM_TEMPLATES[drop?.t] || !RARITY[drop?.r]) return { profile, error: 'BAD_ITEM' };
  if (i.bag.length >= BAG_CAP) return { profile, error: 'BAG_FULL' };
  const seq = i.seq + 1;
  const it = { id: `i${seq}`, t: drop.t, r: drop.r };
  return { profile: withInv(profile, { ...i, bag: [...i.bag, it], seq }), item: it, error: null };
}
export function equipItem(profile, id) {
  const i = inv(profile);
  const it = itemById(i, id);
  if (!it) return { profile, error: 'NO_ITEM' };
  return { profile: withInv(profile, { ...i, eq: { ...i.eq, [ITEM_TEMPLATES[it.t].slot]: id } }), error: null };
}
export function unequipSlot(profile, slot) {
  const i = inv(profile);
  if (!(slot in i.eq)) return { profile, error: 'BAD_SLOT' };
  return { profile: withInv(profile, { ...i, eq: { ...i.eq, [slot]: null } }), error: null };
}
export function sellItem(profile, id) {
  const i = inv(profile);
  const it = itemById(i, id);
  if (!it) return { profile, error: 'NO_ITEM' };
  const eq = Object.fromEntries(Object.entries(i.eq).map(([k, v]) => [k, v === id ? null : v]));
  return { profile: withInv(profile, { ...i, bag: i.bag.filter((x) => x.id !== id), eq, gold: i.gold + RARITY[it.r].sell }), gold: RARITY[it.r].sell, error: null };
}
/** Покупка за золото. Премиум-вещи (stars) тут не покупаются: их выдаёт бот после оплаты Stars через grantPremium. */
export function buyGold(profile, shopId) {
  const i = inv(profile);
  const c = CONSUMABLES[shopId];
  if (!c || !c.price.gold) return { profile, error: 'NOT_FOR_GOLD' };
  if (i.gold < c.price.gold) return { profile, error: 'NO_GOLD' };
  if ((i.stash[shopId] ?? 0) >= STASH_CAP) return { profile, error: 'STASH_FULL' };
  return { profile: withInv(profile, { ...i, gold: i.gold - c.price.gold, stash: { ...i.stash, [shopId]: (i.stash[shopId] ?? 0) + 1 } }), error: null };
}
/** Выдача оплаченного за Stars: расходник в запас или премиум-предмет в сумку. */
export function grantPremium(profile, shopId) {
  if (CONSUMABLES[shopId]?.price.stars) {
    const i = inv(profile);
    if ((i.stash[shopId] ?? 0) >= STASH_CAP) return { profile, error: 'STASH_FULL' };
    return { profile: withInv(profile, { ...i, stash: { ...i.stash, [shopId]: (i.stash[shopId] ?? 0) + 1 } }), error: null };
  }
  if (ITEM_TEMPLATES[shopId]?.premium) return addItem(profile, { t: shopId, r: 'E' });
  return { profile, error: 'NOT_PREMIUM' };
}
/** Пояс: slot 0..2, id расходника или null. Нужно, чтобы запас покрывал пояс. */
export function setBelt(profile, slot, id) {
  const i = inv(profile);
  if (!(slot >= 0 && slot < BELT_SLOTS)) return { profile, error: 'BAD_SLOT' };
  const belt = [...i.belt];
  if (id == null) belt.splice(slot, 1);
  else {
    if (!CONSUMABLES[id]) return { profile, error: 'BAD_ITEM' };
    if ((i.stash[id] ?? 0) - belt.filter((x) => x === id).length <= 0 && belt[slot] !== id) return { profile, error: 'NO_STOCK' };
    belt[Math.min(slot, belt.length)] = id;
  }
  return { profile: withInv(profile, normalizeInventory({ ...i, belt })), error: null };
}
export function spendGold(profile, amount) {
  const i = inv(profile);
  if (i.gold < amount) return { profile, error: 'NO_GOLD' };
  return { profile: withInv(profile, { ...i, gold: i.gold - amount }), error: null };
}

// ---------------------------------------------------------------- дроп и награда за рейд

const pickWeighted = (rng, key) => {
  const total = Object.values(RARITY).reduce((a, r) => a + r[key], 0);
  let x = rng.next() * total;
  for (const [id, r] of Object.entries(RARITY)) { x -= r[key]; if (x < 0) return id; }
  return 'C';
};
const DROPPABLE = Object.keys(ITEM_TEMPLATES).filter((k) => !ITEM_TEMPLATES[k].premium);
/** Один предмет из дропа комнаты (kind 'room') или босса ('boss'). rng — из makeRng. */
export function rollItem(rng, kind) {
  return { t: rng.pick(DROPPABLE), r: pickWeighted(rng, kind === 'boss' ? 'boss' : 'room') };
}
/** Золото за рейд. */
export function goldForRaid({ outcome, roomsWon, bossRounds }) {
  if (outcome === 'CANCELLED') return 0;
  return GOLD_RULES.perRoom * (roomsWon || 0) + (outcome === 'VICTORY' ? GOLD_RULES.win : GOLD_RULES.loss) + GOLD_RULES.perBossRound * (bossRounds || 0);
}
