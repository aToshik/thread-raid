// Баланс-симуляция: node tools/balance.js [матчей=2000]
// Политики (бой с боссом):
//   random — случайные стойка, приём и цель;
//   blind  — не знает контр-стойку (подсказки убраны), стойка по умолчанию, приём тратит сразу, бьёт босса;
//   smart  — читает намёк: контр-стойка, приём под намерение, срубает слуг, когда они мешают.
import { createMatch, reduce } from '../src/engine.js';
import { BOSS_INTENTS, SKILLS, ROOM_ACTIONS } from '../src/content.js';
import { PERKS, learnPerk } from '../src/hero.js';
import { addItem, equipItem } from '../src/items.js';
// HERO_GEAR=C|R|E: полный комплект редкости (меч, кольчуга, кольцо).
const GEAR = process.env.HERO_GEAR;
// HERO_LV=1..10: все герои отряда этого уровня, перки берутся по порядку списка (сначала первая ветка), чётко по очкам.
const HERO_LV = Number(process.env.HERO_LV || 0);
const heroFor = (arch) => {
  let pr = { v: 1, level: HERO_LV, xp: 0, perks: [] };
  for (const p of PERKS[arch]) { const r = learnPerk(pr, p.id); if (!r.error) pr = r.profile; }
  if (GEAR) for (const t of ['SWORD', 'MAIL', 'RING']) { const a = addItem(pr, { t, r: GEAR }); pr = equipItem(a.profile, a.item.id).profile; }
  return pr;
};

const N = Number(process.argv[2] || 2000);
const ARCH = ['GUARD', 'BLADE', 'SPARK'];
const PRE = ['AGGRO', 'DEFEND', 'FOCUS'];

function play(seed, n, policy) {
  let t = 0;
  const r = (i) => ((seed * 9301 + 49297 * (i + 1)) % 233280) / 233280;
  let s = createMatch({ matchId: `m${seed}`, leaderId: 'u0', now: t, mode: process.env.MODE || 'FAST' });
  for (let i = 0; i < n; i++) s = reduce(s, { type: 'JOIN', userId: `u${i}`, name: `P${i}`, arch: ARCH[Math.floor(r(i) * 3)], ...(HERO_LV ? { hero: heroFor(ARCH[Math.floor(r(i) * 3)]) } : {}) }, t).state;
  s = reduce(s, { type: 'START', userId: 'u0' }, t).state;
  let guard = 0;
  while (s.phase !== 'SUMMARY' && guard++ < 80) {
    t += 1000;
    for (const p of s.players) {
      if (s.phase === 'INTERMISSION') { s = reduce(s, { type: 'NEXT', userId: p.id }, t).state; if (s.phase !== 'INTERMISSION') break; continue; }
      if (p.sitOut) continue;
      if (s.phase === 'ROOM') {
        const mine = Object.entries(ROOM_ACTIONS).filter(([, a]) => !a.classes || a.classes.includes(p.arch)).map(([id]) => id);
        const special = mine.find((id) => ROOM_ACTIONS[id].classes);
        const k = Number(p.id.slice(1));
        const smart = s.players.length === 1 ? ['SCOUT'] : ['SCOUT', 'COVER', special, 'STRIKE'];
        const act = policy === 'random' ? mine[Math.floor(r(guard * 13 + k) * mine.length)] : policy === 'blind' ? 'STRIKE' : smart[k % smart.length];
        s = reduce(s, { type: 'ROOM_ACT', userId: p.id, act }, t).state;
      } else if (s.phase === 'BOSS') {
        const me = s.players.find((x) => x.id === p.id);
        const k = Number(p.id.slice(1));
        const intent = s.boss.intent;
        let pre; let slot = '0'; let target = 'BOSS';
        if (policy === 'random') {
          pre = PRE[Math.floor(r(guard * 11 + k) * 3)];
          if (me.skillCd === 0) slot = ['0', '1', '2'][Math.floor(r(guard * 5 + k * 3) * 3)];
          target = r(guard * 17 + k) < 0.5 ? 'BOSS' : 'ADDS';
        } else if (policy === 'blind') {
          pre = me.preset;
          if (me.skillCd === 0) slot = '1';
        } else {
          pre = BOSS_INTENTS[intent].counter;
          const pick = { GUARD: { SMASH: '1', BULWARK: '2', CHANNEL: '2' }, BLADE: { SMASH: '2', BULWARK: '1', CHANNEL: '1' }, SPARK: { SMASH: '1', BULWARK: '1', CHANNEL: '2' } };
          if (me.skillCd === 0) slot = pick[me.arch][intent];
          target = s.boss.adds && s.boss.hp > s.boss.maxHp * 0.25 && k % 2 === 0 ? 'ADDS' : 'BOSS';
        }
        s = reduce(s, { type: 'PRESET', userId: p.id, preset: pre }, t).state;
        s = reduce(s, { type: 'SKILL', userId: p.id, slot }, t).state;
        s = reduce(s, { type: 'TARGET', userId: p.id, target }, t).state;
        s = reduce(s, { type: 'READY', userId: p.id }, t).state;
      }
      if (s.phase === 'SUMMARY') break;
    }
  }
  return s;
}

for (const policy of ['random', 'blind', 'smart']) {
  console.log(`\n=== policy: ${policy} ===`);
  for (const n of [1, 2, 3, 4]) {
    let wins = 0; let rooms = 0; let roomWins = 0; let rounds = 0; let hpLeft = 0; let downs = 0;
    for (let i = 0; i < N; i++) {
      const s = play(i + 1, n, policy);
      if (s.outcome === 'VICTORY') wins++;
      for (const h of s.history) { if (h.phase === 'ROOM') { rooms++; if (h.outcome === 'WIN') roomWins++; } else rounds++; }
      if (s.outcome !== 'VICTORY') hpLeft += s.boss ? s.boss.hp / s.boss.maxHp : 1;
      downs += s.players.reduce((a, p) => a + p.stats.downs, 0) / n;
    }
    const lost = N - wins;
    console.log(`players=${n}  boss win ${(wins / N * 100).toFixed(1)}%  rooms won ${(roomWins / rooms * 100).toFixed(1)}%  avg boss rounds ${(rounds / N).toFixed(2)}  boss hp left on loss ${lost ? (hpLeft / lost * 100).toFixed(0) : '-'}%  downs/player ${(downs / N).toFixed(2)}`);
  }
}
