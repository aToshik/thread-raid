import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, reduce, checkDeadlines } from '../src/index.js';
import {
  addItem, equipItem, sellItem, buyGold, grantPremium, setBelt, normalizeInventory, gearFx, itemFx, rollItem, goldForRaid,
  BAG_CAP, RARITY, ITEM_TEMPLATES, CONSUMABLES, RESPEC_COST, spendGold,
} from '../src/items.js';
import { newProfile, heroMods, applyRaidResult, boostMods, NEUTRAL_MODS } from '../src/hero.js';
import { makeRng } from '../src/rng.js';

const T0 = Date.UTC(2026, 11, 5, 12, 0);

test('предметы: шаблоны корректны, сила растёт с редкостью', () => {
  for (const [id, t] of Object.entries(ITEM_TEMPLATES)) assert.ok(['WEAPON', 'ARMOR', 'TRINKET'].includes(t.slot), id);
  const sword = { t: 'SWORD' };
  assert.ok(itemFx({ ...sword, r: 'E' }).atk > itemFx({ ...sword, r: 'R' }).atk);
  assert.ok(itemFx({ ...sword, r: 'R' }).atk > itemFx({ ...sword, r: 'C' }).atk);
});

test('сумка: добавить, надеть, продать, лимит', () => {
  let p = newProfile();
  const a = addItem(p, { t: 'SWORD', r: 'R' });
  p = a.profile;
  assert.equal(a.item.id, 'i1');
  p = equipItem(p, 'i1').profile;
  assert.equal(p.eq.WEAPON, 'i1');
  assert.ok(gearFx(p).atk > 0.09);
  assert.ok(heroMods(p, 'GUARD').atk > heroMods(newProfile(), 'GUARD').atk);
  const sold = sellItem(p, 'i1');
  assert.equal(sold.profile.gold, RARITY.R.sell);
  assert.equal(sold.profile.eq.WEAPON, null);
  assert.equal(sold.profile.bag.length, 0);
  for (let i = 0; i < BAG_CAP; i++) p = addItem(p, { t: 'RING', r: 'C' }).profile;
  assert.equal(addItem(p, { t: 'RING', r: 'C' }).error, 'BAG_FULL');
  assert.equal(equipItem(p, 'nope').error, 'NO_ITEM');
});

test('нормализация вычищает мусор: чужой слот, неизвестные предметы, пояс без запаса', () => {
  const inv = normalizeInventory({
    bag: [{ id: 'a', t: 'SWORD', r: 'C' }, { id: 'b', t: 'XXX', r: 'C' }, { id: 'c', t: 'MAIL', r: 'Z' }],
    eq: { WEAPON: 'a', ARMOR: 'a', TRINKET: 'zzz' },
    stash: { FLASK_S: 1, NOPE: 5 }, belt: ['FLASK_S', 'FLASK_S', 'ELIX_ATK'], gold: -5,
  });
  assert.equal(inv.bag.length, 1);
  assert.deepEqual(inv.eq, { WEAPON: 'a', ARMOR: null, TRINKET: null });
  assert.deepEqual(inv.belt, ['FLASK_S']);
  assert.equal(inv.gold, 0);
});

test('лавка: золото и Stars, пояс требует запас', () => {
  let p = { ...newProfile(), gold: 100 };
  p = buyGold(p, 'FLASK_S').profile;
  assert.equal(p.gold, 75);
  assert.equal(buyGold({ ...p, gold: 1 }, 'FLASK_L').error, 'NO_GOLD');
  assert.equal(buyGold(p, 'ELIX_GREAT').error, 'NOT_FOR_GOLD');
  assert.equal(setBelt(p, 0, 'ELIX_ATK').error, 'NO_STOCK');
  p = setBelt(p, 0, 'FLASK_S').profile;
  assert.deepEqual(p.belt, ['FLASK_S']);
  p = grantPremium(p, 'ELIX_GREAT').profile;
  assert.equal(p.stash.ELIX_GREAT, 1);
  p = grantPremium(p, 'STAR_BLADE').profile;
  assert.equal(p.bag[0].r, 'E');
  assert.equal(grantPremium(p, 'SWORD').error, 'NOT_PREMIUM');
  assert.equal(spendGold({ ...p, gold: RESPEC_COST }, RESPEC_COST).profile.gold, 0);
});

test('дроп: премиум не выпадает, веса и сид детерминированы', () => {
  const rng = makeRng({ rng: 5 });
  const drops = Array.from({ length: 300 }, () => rollItem(rng, 'room'));
  assert.ok(drops.every((d) => !ITEM_TEMPLATES[d.t].premium));
  const e = drops.filter((d) => d.r === 'E').length;
  assert.ok(e < 30);
  const a = rollItem(makeRng({ rng: 9 }), 'boss'); const b = rollItem(makeRng({ rng: 9 }), 'boss');
  assert.deepEqual(a, b);
  assert.equal(goldForRaid({ outcome: 'CANCELLED' }), 0);
  assert.equal(goldForRaid({ outcome: 'VICTORY', roomsWon: 3, bossRounds: 2 }), 45 + 60 + 10);
});

test('эликсир усиливает mods, но не ломает пол входящего урона', () => {
  const m = boostMods(NEUTRAL_MODS, 'ELIX_DEF');
  assert.equal(m.def, 1.25); assert.equal(m.taken, 0.9);
  assert.equal(boostMods({ ...NEUTRAL_MODS, taken: 0.52 }, 'ELIX_GREAT').taken, 0.5);
  assert.equal(boostMods(NEUTRAL_MODS, 'FLASK_S'), NEUTRAL_MODS);
});

// ---------------------------------------------------------------- расходники в матче

const withBelt = (belt) => {
  let p = { ...newProfile(), stash: Object.fromEntries(belt.map((id) => [id, 2])), belt };
  return p;
};
function lobby(belt) {
  let s = createMatch({ matchId: 'm', leaderId: 'a', seed: 'items', now: T0 });
  s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD', hero: withBelt(belt) }, T0).state;
  s = reduce(s, { type: 'JOIN', userId: 'b', name: 'B', arch: 'SPARK' }, T0).state;
  return s;
}

test('ITEM: банка в комнате ставится в очередь и лечит при закрытии, повторно нельзя', () => {
  let s = reduce(lobby(['FLASK_L', 'ELIX_ATK']), { type: 'START', userId: 'a' }, T0).state;
  s.players[0].hp = 50;
  assert.equal(reduce(s, { type: 'ITEM', userId: 'a', slot: 2 }, T0).error.code, 'NO_ITEM');
  assert.equal(reduce(s, { type: 'ITEM', userId: 'b', slot: 0 }, T0).error.code, 'NO_ITEM');
  s = reduce(s, { type: 'ITEM', userId: 'a', slot: 0 }, T0).state;
  assert.equal(s.players[0].item, 0);
  s = reduce(s, { type: 'ROOM_ACT', userId: 'a', act: 'STRIKE' }, T0).state;
  s = reduce(s, { type: 'ROOM_ACT', userId: 'b', act: 'STRIKE' }, T0).state;
  assert.ok(s.players[0].used.includes('FLASK_L'));
  assert.deepEqual(s.players[0].beltUsed, [0]);
  assert.equal(reduce(s, { type: 'ITEM', userId: 'a', slot: 0 }, T0).error?.code, 'NO_ITEM');
});

test('ITEM: в бою с боссом расходник и приём делят ход, в перерыве банка лечит сразу', () => {
  let s = lobby(['FLASK_S']);
  s = reduce(s, { type: 'START', userId: 'a' }, T0).state;
  s.phase = 'BOSS'; s.step = 1; s.players[0].skill = 'TAUNT';
  s = reduce(s, { type: 'ITEM', userId: 'a', slot: 0 }, T0).state;
  assert.equal(s.players[0].skill, null);
  s = reduce(s, { type: 'SKILL', userId: 'a', slot: '1' }, T0).state;
  assert.equal(s.players[0].item, null);
  let t = lobby(['FLASK_S']);
  t = reduce(t, { type: 'START', userId: 'a' }, T0).state;
  t.phase = 'INTERMISSION'; t.next = { phase: 'ROOM', step: 2 }; t.players[0].hp = 10;
  t = reduce(t, { type: 'ITEM', userId: 'a', slot: 0 }, T0).state;
  assert.equal(t.players[0].hp, 10 + Math.round(t.players[0].maxHp * 0.3));
  assert.deepEqual(t.players[0].used, ['FLASK_S']);
});

test('итог рейда: золото, дроп и потраченное попадают в summary, профиль принимает их', () => {
  let s = lobby(['FLASK_S']);
  s = reduce(s, { type: 'START', userId: 'a' }, T0).state;
  s.players[0].item = 0; s.players[0].belt = ['FLASK_S']; // как будто поставил в очередь
  let now = T0; let guard = 0;
  while (s.phase !== 'SUMMARY' && guard++ < 60) { now += 30 * 60e3; s = checkDeadlines(s, now).state; if (s.phase === 'INTERMISSION') for (const p of s.players) s = reduce(s, { type: 'NEXT', userId: p.id }, now).state; }
  assert.equal(s.phase, 'SUMMARY');
  const row = s.summary.table.find((r) => r.user_id === 'a');
  assert.ok(row.gold > 0);
  assert.ok(Array.isArray(row.loot));
  assert.ok(row.used.length <= 1);
  const base = { ...newProfile(), stash: { FLASK_S: 2 }, belt: ['FLASK_S'] };
  const r = applyRaidResult(base, { ...row, used: ['FLASK_S'], loot: [{ t: 'SWORD', r: 'C' }] });
  assert.equal(r.profile.gold, row.gold);
  assert.equal(r.items.length, 1);
  assert.equal(r.profile.stash.FLASK_S, 1);
  const full = applyRaidResult(Array.from({ length: BAG_CAP }).reduce((p) => addItem(p, { t: 'RING', r: 'C' }).profile, newProfile()), { xp: 0, gold: 0, loot: [{ t: 'SWORD', r: 'E' }] });
  assert.equal(full.soldFull.length, 1);
  assert.equal(full.profile.gold, RARITY.E.sell);
});

test('отмена рейда не даёт ни золота, ни дропа', () => {
  let s = lobby([]);
  s = reduce(s, { type: 'CANCEL', userId: 'a' }, T0).state;
  const r = s.summary.table[0];
  assert.equal(r.gold, 0); assert.deepEqual(r.loot, []);
});
