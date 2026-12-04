// Баланс-симуляция: node tools/balance.js [матчей=2000]
// Политики: random — случайные пресеты и голоса; smart — в бою с боссом ставит контр-пресет.
import { createMatch, reduce } from '../src/engine.js';
import { BOSS_INTENTS } from '../src/content.js';

const N = Number(process.argv[2] || 2000);
const ARCH = ['GUARD', 'BLADE', 'SPARK'];
const PRE = ['AGGRO', 'DEFEND', 'FOCUS'];

function play(seed, n, policy) {
  let t = 0;
  const r = (i) => ((seed * 9301 + 49297 * (i + 1)) % 233280) / 233280;
  let s = createMatch({ matchId: `m${seed}`, leaderId: 'u0', now: t });
  for (let i = 0; i < n; i++) s = reduce(s, { type: 'JOIN', userId: `u${i}`, name: `P${i}`, arch: ARCH[Math.floor(r(i) * 3)] }, t).state;
  s = reduce(s, { type: 'START', userId: 'u0' }, t).state;
  let guard = 0;
  while (s.phase !== 'SUMMARY' && guard++ < 50) {
    t += 1000;
    for (const p of s.players) {
      if (s.phase === 'ROOM') {
        s = reduce(s, { type: 'PRESET', userId: p.id, preset: PRE[Math.floor(r(guard * 7 + p.id.length) * 3)] }, t).state;
        if (s.phase !== 'ROOM') break;
        s = reduce(s, { type: 'VOTE', userId: p.id, choice: r(guard * 13) < 0.5 ? 'A' : 'B' }, t).state;
      } else if (s.phase === 'BOSS') {
        const pre = policy === 'smart' ? BOSS_INTENTS[s.boss.intent].counter : PRE[Math.floor(r(guard * 11 + Number(p.id.slice(1))) * 3)];
        s = reduce(s, { type: 'PRESET', userId: p.id, preset: pre }, t).state;
      }
      if (s.phase === 'SUMMARY') break;
    }
  }
  return s;
}

for (const policy of ['random', 'smart']) {
  console.log(`\n=== policy: ${policy} ===`);
  for (const n of [1, 2, 3, 4]) {
    let wins = 0; let rooms = 0; let roomWins = 0; let rounds = 0; let hpLeft = 0; let downs = 0;
    for (let i = 0; i < N; i++) {
      const s = play(i + 1, n, policy);
      if (s.outcome === 'VICTORY') wins++;
      for (const h of s.history) { if (h.phase === 'ROOM') { rooms++; if (h.outcome === 'WIN') roomWins++; } else rounds++; }
      if (s.outcome !== 'VICTORY') hpLeft += s.boss.hp / s.boss.maxHp;
      downs += s.players.reduce((a, p) => a + p.stats.downs, 0) / n;
    }
    const lost = N - wins;
    console.log(`players=${n}  boss win ${(wins / N * 100).toFixed(1)}%  rooms won ${(roomWins / rooms * 100).toFixed(1)}%  avg boss rounds ${(rounds / N).toFixed(2)}  boss hp left on loss ${lost ? (hpLeft / lost * 100).toFixed(0) : '-'}%  downs/player ${(downs / N).toFixed(2)}`);
  }
}
