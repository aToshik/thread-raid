import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, reduce, simulateFight } from '../src/index.js';
import {
  HERO, PERKS, xpToNext, newProfile, normalizeProfile, addXp, learnPerk, canLearnPerk, respecProfile,
  perkPointsFree, perkPointsEarned, heroMods, heroPower, powerMult, xpForRaid, NEUTRAL_MODS,
} from '../src/hero.js';
import { makeRng } from '../src/rng.js';

const T0 = Date.UTC(2026, 11, 5, 12, 0);
const profile = (level, perks = []) => ({ v: 1, level, xp: 0, perks });

test('кривая XP: L2 после одной победы, до L10 порядка 30 рейдов', () => {
  assert.equal(xpToNext(1), 90);
  assert.equal(xpToNext(HERO.levelCap), 0);
  const total = Array.from({ length: 9 }, (_, i) => xpToNext(i + 1)).reduce((a, b) => a + b);
  assert.equal(total, 2430);
});

test('addXp переходит через несколько уровней, на капе XP не копится', () => {
  const r = addXp(newProfile(), 90 + 135 + 10);
  assert.equal(r.profile.level, 3);
  assert.equal(r.profile.xp, 10);
  assert.equal(r.levelUps, 2);
  assert.equal(r.perkPoints, 1); // очко даёт L2, L4 ещё впереди
  const cap = addXp(newProfile(), 999999);
  assert.equal(cap.profile.level, HERO.levelCap);
  assert.equal(cap.profile.xp, 0);
  assert.equal(cap.perkPoints, 5);
});

test('перки: очки по уровням, ярусы открываются по порядку, чужие данные отбрасываются', () => {
  let p = profile(2);
  assert.equal(perkPointsFree(p), 1);
  assert.equal(canLearnPerk(p, 'G2').reason, 'LOCKED');
  assert.equal(canLearnPerk(p, 'X9').reason, 'UNKNOWN');
  p = learnPerk(p, 'G1').profile;
  assert.equal(learnPerk(p, 'G5').error, 'NO_POINTS');
  p = { ...p, level: 4 };
  assert.equal(learnPerk(p, 'G2').error, null);
  assert.equal(learnPerk(p, 'G1').error, 'OWNED');
  // нормализация: лишние и неизвестные перки отрезаются по бюджету очков
  const n = normalizeProfile({ level: 2, xp: 9999, perks: ['G1', 'G2', 'nope', 'G5'] });
  assert.deepEqual(n.perks, ['G1']);
  assert.equal(n.xp, xpToNext(2) - 1);
  assert.deepEqual(respecProfile(p).perks, []);
  assert.equal(perkPointsEarned(10), 5);
});

test('все перки уникальны, у каждого класса 2 ветки по 4 яруса', () => {
  const ids = Object.values(PERKS).flat().map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const list of Object.values(PERKS)) {
    const branches = [...new Set(list.map((p) => p.branch))];
    assert.equal(branches.length, 2);
    for (const b of branches) assert.deepEqual(list.filter((p) => p.branch === b).map((p) => p.tier), [1, 2, 3, 4]);
  }
});

test('heroMods: уровни и перки своего класса, чужие перки молчат', () => {
  assert.deepEqual(heroMods(newProfile(), 'GUARD'), NEUTRAL_MODS);
  const m = heroMods(profile(10, ['G1', 'G2', 'G3', 'G4']), 'GUARD');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(m.hp, 1 + 0.06 * 9 + 0.08);
  near(m.atk, 1 + 0.04 * 9);
  assert.equal(m.def, 1.12);
  assert.equal(m.taken, 0.92);
  assert.equal(m.shield, 0.15);
  const wrong = heroMods(profile(10, ['G1']), 'BLADE');
  near(wrong.hp, 1 + 0.06 * 9);
});

test('JOIN с профилем: HP и силу отряда видно в state, без профиля всё как раньше', () => {
  let s = createMatch({ matchId: 'm', leaderId: 'a', seed: 's', now: T0 });
  s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD', hero: profile(10, ['G1']) }, T0).state;
  s = reduce(s, { type: 'JOIN', userId: 'b', name: 'B', arch: 'BLADE' }, T0).state;
  const [a, b] = s.players;
  assert.equal(b.maxHp, 100); assert.equal(b.lvl, 1);
  assert.equal(a.lvl, 10);
  assert.equal(a.maxHp, Math.round(150 * (1 + 0.06 * 9 + 0.08)));
  // смена класса в лобби пересчитывает героя
  s = reduce(s, { type: 'JOIN', userId: 'a', arch: 'SPARK', hero: profile(10, ['G1']) }, T0).state;
  assert.equal(s.players[0].maxHp, Math.round(90 * (1 + 0.06 * 9)));
});

test('бой: урон и крит растут от героя, входящий урон падает, щит перков работает', () => {
  const fight = (mods, seed = 7) => {
    const heroes = [{ id: 'h', arch: 'BLADE', preset: 'AGGRO', hp: 1000, maxHp: 1000, skill: null, target: 'BOSS', mods }];
    const enemies = [{ key: 'E1', name: 'x', hp: 5000, maxHp: 5000, atk: 20, def: 3 }];
    return simulateFight({ heroes, enemies, effects: [], rng: makeRng({ rng: seed }), ticks: 5 });
  };
  const base = fight(undefined);
  const strong = fight({ ...NEUTRAL_MODS, atk: 1.5, taken: 0.5, shield: 0.2 });
  assert.ok(strong.stats.h.dmg > base.stats.h.dmg * 1.3);
  assert.ok(strong.stats.h.taken < base.stats.h.taken * 0.6);
  assert.equal(strong.heroes[0].mods, undefined);
});

test('сила отряда: без развития 1, потолок и масштаб босса', () => {
  assert.equal(powerMult([NEUTRAL_MODS, NEUTRAL_MODS]), 1);
  const top = heroMods(profile(10, ['G1', 'G2', 'G3', 'G4']), 'GUARD');
  assert.ok(heroPower(top) > 2);
  assert.ok(powerMult([top, top]) <= HERO.powerCap && powerMult([top, top]) > 1.5);
  let s = createMatch({ matchId: 'm', leaderId: 'a', seed: 's', now: T0 });
  s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD', hero: profile(10, ['G1', 'G2', 'G3', 'G4']) }, T0).state;
  s = reduce(s, { type: 'START', userId: 'a' }, T0).state;
  assert.ok(s.phase === 'ROOM');
});

test('XP за рейд: победа, MVP и вклад; отмена не даёт XP; summary содержит xp и lvl', () => {
  const win = xpForRaid({ score: 100 }, { outcome: 'VICTORY', roomsWon: 3, isMvp: true, maxScore: 100 });
  assert.equal(win, 25 + 30 + 40 + 15 + 20);
  const loss = xpForRaid({ score: 50 }, { outcome: 'DEFEAT', roomsWon: 1, isMvp: false, maxScore: 100 });
  assert.equal(loss, 25 + 10 + 10);
  assert.equal(xpForRaid({ score: 5 }, { outcome: 'CANCELLED', roomsWon: 0, isMvp: true, maxScore: 5 }), 0);
  let s = createMatch({ matchId: 'm', leaderId: 'a', seed: 's', now: T0 });
  s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD', hero: profile(3) }, T0).state;
  s = reduce(s, { type: 'CANCEL', userId: 'a' }, T0).state;
  assert.equal(s.summary.table[0].xp, 0);
  assert.equal(s.summary.table[0].lvl, 3);
});

// ---------------------------------------------------------------- приёмы 3 и 4
import { SKILLS, SKILL_UNLOCK } from '../src/content.js';

function bossLobby(level) {
  let s = createMatch({ matchId: 'm', leaderId: 'a', seed: 's', now: T0 });
  s = reduce(s, { type: 'JOIN', userId: 'a', name: 'A', arch: 'GUARD', hero: profile(level) }, T0).state;
  s.phase = 'BOSS'; s.step = 1; s.phaseSeq = 5; // перепрыгиваем в бой: SKILL проверяется только по фазе и уровню
  return s;
}

test('приёмы 3 и 4 закрыты уровнем героя', () => {
  assert.equal(reduce(bossLobby(2), { type: 'SKILL', userId: 'a', slot: '3' }, T0).error.code, 'LOCKED');
  assert.equal(reduce(bossLobby(3), { type: 'SKILL', userId: 'a', slot: '3' }, T0).error, null);
  assert.equal(reduce(bossLobby(5), { type: 'SKILL', userId: 'a', slot: '4' }, T0).error.code, 'LOCKED');
  assert.equal(reduce(bossLobby(6), { type: 'SKILL', userId: 'a', slot: '4' }, T0).error, null);
  assert.equal(reduce(bossLobby(1), { type: 'SKILL', userId: 'a', slot: '1' }, T0).error, null);
});

test('у каждого класса 4 приёма, слоты и открытие по уровню описаны', () => {
  for (const list of Object.values(SKILLS)) {
    assert.deepEqual(list.map((x) => x.slot), ['1', '2', '3', '4']);
    for (const x of list) assert.ok(SKILL_UNLOCK[x.slot] >= 1);
  }
});

test('новые приёмы работают в бою', () => {
  const run = (arch, skill, extra = {}) => {
    const heroes = [
      { id: 'h', arch, preset: 'AGGRO', hp: 400, maxHp: 400, skill, target: 'BOSS' },
      { id: 'w', arch: 'GUARD', preset: 'DEFEND', hp: 200, maxHp: 400, skill: null, target: 'BOSS' },
    ];
    const enemies = [{ key: 'BOSS', name: 'b', hp: 3000, maxHp: 3000, atk: 40, def: 3, isBoss: true, ...extra }];
    return simulateFight({ heroes, enemies, effects: [], rng: makeRng({ rng: 11 }), ticks: 5 });
  };
  const plain = run('GUARD', null);
  assert.ok(run('GUARD', 'BASH').stats.h.taken + run('GUARD', 'BASH').stats.w.taken < plain.stats.h.taken + plain.stats.w.taken);
  assert.ok(run('GUARD', 'FORT').stats.h.taken < plain.stats.h.taken);
  assert.ok(run('BLADE', 'POISON').stats.h.dmg > run('BLADE', null).stats.h.dmg);
  assert.ok(run('BLADE', 'EXEC', { hp: 1000 }).stats.h.dmg > run('BLADE', null, { hp: 1000 }).stats.h.dmg);
  assert.ok(run('SPARK', 'SMITE').stats.h.dmg > run('SPARK', null).stats.h.dmg * 1.5);
  assert.ok(run('SPARK', 'GRACE').stats.h.healed > run('SPARK', null).stats.h.healed);
});
