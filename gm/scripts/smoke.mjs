// Живая проверка AI GM на реальном провайдере: задержка, доля фоллбэков, починки, токены.
// Запуск: GM_PROVIDER=gemini GEMINI_API_KEY=... node gm/scripts/smoke.mjs [кол-во вызовов, по умолчанию 10]
// Или положите ключи в gm/.env (см. .env.example): скрипт его прочитает.
import { readFileSync } from 'node:fs';
import * as GM from '../index.js';

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && env[m[1]] === undefined) env[m[1]] = m[2];
  }
} catch (_) { /* .env необязателен */ }

const N = Number(process.argv[2] || 10);
const cfg = GM.resolveLLMConfig({ env });
if (cfg.error || !cfg.apiKey) { console.error(cfg.error || `Нужен ключ для ${cfg.provider} (см. gm/.env.example)`); process.exit(1); }
console.log(`provider=${cfg.provider} model=${cfg.model} timeout=${cfg.timeoutMs}ms`);
const opts = { env };

const fighters = [
  { user_id: 'u1', archetype: 'BLADE', preset: 'AGGRO', hp_before: 80, hp_after: 18, max_hp: 100, dmg_dealt: 140, healed: 0, downed: false, countered: false },
  { user_id: 'u2', archetype: 'GUARD', preset: 'AGGRO', hp_before: 140, hp_after: 120, max_hp: 140, dmg_dealt: 60, healed: 0, downed: false, countered: false },
  { user_id: 'u3', archetype: 'SPARK', preset: 'DEFEND', hp_before: 70, hp_after: 50, max_hp: 80, dmg_dealt: 0, healed: 55, downed: false, countered: false },
];
const report = { phase: 'ROOM', step: 1, outcome: 'WIN', choice_id: 'LOOT', modifier_id: 'MOD_ACID_MIST', boss: null, fighters };
const names = { u1: 'Алекс', u2: 'Маша', u3: 'Тоша' };
const intents = ['SMASH', 'BULWARK', 'CHANNEL'];

console.log('warmup:', (await GM.warmupGM(opts)).ms, 'ms');
const rows = []; const usage = [];
for (let i = 0; i < N; i++) {
  const boss = i % 3 === 2;
  const ctx = { next: boss ? { phase: 'BOSS', step: 1, intent: intents[i % 3] } : { phase: 'ROOM', step: 1 + (i % 2) }, names, voters: ['u1', 'u2'], match_id: 'smoke' + i, phaseSeq: i, recent_modifiers: ['MOD_ACID_MIST'] };
  const a = await GM.getGMAction(report, ctx, opts);
  rows.push(a.meta);
  if (a.meta.usage) usage.push(a.meta.usage);
  console.log(`\n#${i} ${ctx.next.phase} ${a.meta.source} ${a.meta.ms}ms ${a.meta.error || ''} ${a.meta.repairs?.join(',') || ''}`);
  console.log(`  ${a.scene.title} | ${a.scene.modifier_id}\n  ${a.scene.text}\n  🗯 ${a.scene.roast}\n  ${a.scene.choices.map((c) => '[' + c.label + ']').join(' ')}`);
}
const ms = rows.map((r) => r.ms).sort((x, y) => x - y);
const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
console.log(`\np50 ${q(0.5)}ms, p95 ${q(0.95)}ms, llm ${rows.filter((r) => r.source === 'llm').length}/${N}, repaired ${rows.filter((r) => r.source === 'llm_repaired').length}, fallback ${rows.filter((r) => r.source === 'fallback').length}`);
if (usage.length) {
  const sum = (k) => usage.reduce((t, u) => t + (u[k] || 0), 0);
  const cost = GM.estimateCost(cfg.model, { input_tokens: sum('input_tokens'), output_tokens: sum('output_tokens') });
  console.log(`tokens за вызов: in ${Math.round(sum('input_tokens') / usage.length)}, out ${Math.round(sum('output_tokens') / usage.length)}${cost != null ? `; ~$${((cost / usage.length) * 7).toFixed(4)} за рейд (7 вызовов)` : ''}`);
}
