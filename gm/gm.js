// AI GM для ThreadRaid: вход из отчёта движка -> Claude API -> проверка -> действие GM_SCENE.
// Без зависимостей. fetch передаётся снаружи (в Telegram Serverless это fetch из 'sdk').
// Ничего не бросает наружу: при любой ошибке возвращает сцену из запасного пула.

import { LIMITS, MODIFIERS, CHOICES, BOSS_INTENTS, DEFAULT_BOSS_NAME } from './catalog.js';
import { FALLBACK_SCENES, ROAST_TEMPLATES, CHRONICLE_TEMPLATES, EPILOGUE_TEMPLATES } from './content.js';
import { SYSTEM_PROMPT, SCENE_SCHEMA, EPILOGUE_SYSTEM_PROMPT, EPILOGUE_SCHEMA } from './prompt.js';
import {
  hash32, pick, clean, fit, isRussian, isOffensive, normalizeTokens, tokensIn, utf8Bytes,
} from './validate.js';

export const GM_DEFAULTS = Object.freeze({
  model: 'claude-haiku-5-5',
  timeoutMs: 3000,
  maxTokens: 600,
  effort: 'low',
  apiVersion: '2026-10-21',
  baseUrl: 'https://api.anthropic.com',
});

const TOKENS = ['p1', 'p2', 'p3', 'p4'];
const pct = (hp, max) => (max > 0 ? Math.max(0, Math.round((100 * hp) / max)) : 0);

// ---------------------------------------------------------------------------
// Факты раунда: детерминированные теги, на которые опирается подкол.
// ---------------------------------------------------------------------------
const FACT_PRIORITY = Object.keys(ROAST_TEMPLATES);

export function deriveFacts(report, tokenOf, voters) {
  if (!report || !Array.isArray(report.fighters) || report.fighters.length === 0) return [];
  const F = report.fighters;
  const facts = [];
  const add = (tag, p = 'squad') => facts.push({ tag, p });

  if (F.every((f) => f.downed)) add('WIPE');
  for (const f of F) {
    const p = tokenOf(f.user_id);
    if (!p) continue;
    const hpShare = f.max_hp > 0 ? f.hp_after / f.max_hp : 0;
    if (f.downed) add('DOWNED', p);
    else if (f.preset === 'AGGRO' && hpShare < 0.35) add('AGGRO_LOW_HP', p);
    if (f.archetype === 'SPARK' && f.preset === 'AGGRO') add('SPARK_AGGRO', p);
    if (f.archetype === 'GUARD' && f.preset === 'AGGRO') add('GUARD_AGGRO', p);
    if (f.sat_out || (Array.isArray(voters) && report.phase === 'ROOM' && !voters.includes(f.user_id))) add('NO_VOTE', p);
    if (!f.downed && (f.dmg_dealt || 0) === 0 && f.archetype !== 'SPARK') add('ZERO_DAMAGE', p);
    if (f.countered) add('COUNTERED', p);
  }
  const alive = F.filter((f) => !f.downed);
  if (report.outcome === 'WIN' && alive.some((f) => f.max_hp > 0 && f.hp_after / f.max_hp < 0.15)) add('CLOSE_CALL');
  if (F.length > 1) {
    const healer = [...F].sort((a, b) => (b.healed || 0) - (a.healed || 0))[0];
    if ((healer.healed || 0) > 0) add('BIG_HEAL', tokenOf(healer.user_id));
    const top = [...F].sort((a, b) => (b.dmg_dealt || 0) - (a.dmg_dealt || 0))[0];
    if ((top.dmg_dealt || 0) > 0) add('TOP_DAMAGE', tokenOf(top.user_id));
    if (F.every((f) => f.preset === 'DEFEND')) add('ALL_DEFEND');
  }
  if (report.outcome === 'WIN' && F.every((f) => f.max_hp > 0 && (f.hp_before - f.hp_after) / f.max_hp <= 0.1)) add('FLAWLESS');
  if (report.outcome === 'LOSS') add('LOSS');

  return facts
    .filter((x) => x.p)
    .sort((a, b) => FACT_PRIORITY.indexOf(a.tag) - FACT_PRIORITY.indexOf(b.tag));
}

// ---------------------------------------------------------------------------
// Вход для LLM. report — state.lastResult.report предыдущего раунда (или null).
// ctx: { next:{phase:'ROOM'|'BOSS', step, intent}, party:[{user_id, archetype, preset, hp, max_hp}],
//        names:{user_id:display_name}, voters:[user_id], match_id, phaseSeq,
//        recent_modifiers:[], recent_titles:[], recent_scene_ids:[],
//        allowed_modifiers?:[], allowed_choices?:[] }
// Имена игроков в LLM не уходят: вместо них метки p1..p4.
// ---------------------------------------------------------------------------
export function buildGMInput(report, ctx = {}) {
  const next = ctx.next || { phase: 'ROOM', step: 1 };
  const roster = (ctx.party && ctx.party.length ? ctx.party : (report && report.fighters) || []).slice(0, TOKENS.length);
  const tokens = {};
  const byUser = {};
  roster.forEach((m, i) => { tokens[TOKENS[i]] = m.user_id; byUser[m.user_id] = TOKENS[i]; });
  const tokenOf = (uid) => byUser[uid];

  const lastFighter = (uid) => report && report.fighters && report.fighters.find((f) => f.user_id === uid);
  const party = roster.map((m) => {
    const f = lastFighter(m.user_id);
    const hp = m.hp ?? (f && f.hp_after) ?? m.max_hp;
    const max = m.max_hp ?? (f && f.max_hp) ?? 100;
    return { p: byUser[m.user_id], class: m.archetype, preset: m.preset, hp: pct(hp, max) + '%', down: hp <= 0 };
  });

  const recentMods = ctx.recent_modifiers || [];
  let allowedMods = (ctx.allowed_modifiers || Object.keys(MODIFIERS))
    .filter((id) => MODIFIERS[id] && MODIFIERS[id].phases.includes(next.phase));
  const fresh = allowedMods.filter((id) => id === 'MOD_NONE' || !recentMods.slice(-1).includes(id));
  if (fresh.length) allowedMods = fresh;
  const allowedChoices = next.phase === 'ROOM'
    ? (ctx.allowed_choices || Object.keys(CHOICES)).filter((id) => CHOICES[id])
    : [];

  const facts = deriveFacts(report, tokenOf, ctx.voters);
  const last = report ? {
    phase: report.phase,
    step: report.step,
    outcome: report.outcome,
    choice: report.choice_id || null,
    modifier: report.modifier_id || null,
    boss_hp: report.boss ? pct(report.boss.hp_after, report.boss.max_hp) + '%' : null,
    fighters: (report.fighters || []).filter((f) => byUser[f.user_id]).map((f) => ({
      p: byUser[f.user_id], class: f.archetype, preset: f.preset,
      hp: `${pct(f.hp_before, f.max_hp)}%→${pct(f.hp_after, f.max_hp)}%`,
      dmg: f.dmg_dealt || 0, heal: f.healed || 0, down: !!f.downed, countered: !!f.countered,
    })),
  } : null;

  const input = {
    next: next.phase === 'BOSS'
      ? { phase: 'BOSS', round: next.step || 1, of: 3, boss: { name: ctx.boss_name || DEFAULT_BOSS_NAME, intent: next.intent || 'SMASH', hp: ctx.boss_hp_pct != null ? ctx.boss_hp_pct + '%' : undefined } }
      : { phase: 'ROOM', step: next.step || 1, of: 3 },
    party,
    last,
    facts: facts.map((f) => `${f.p}:${f.tag}`),
    allowed_modifiers: allowedMods,
    allowed_choices: allowedChoices,
    recent_titles: (ctx.recent_titles || []).slice(-6),
  };
  const seed = [ctx.match_id || 'm', ctx.phaseSeq ?? '', next.phase, next.step ?? '', next.intent ?? ''].join(':');
  return { input, tokens, facts, seed, recent_scene_ids: ctx.recent_scene_ids || [] };
}

// ---------------------------------------------------------------------------
// Запасной пул
// ---------------------------------------------------------------------------
export function pickFallbackScene(req) {
  const { input, seed, recent_scene_ids: recent = [] } = req;
  const phase = input.next.phase;
  const pool = FALLBACK_SCENES.filter((s) => s.phase === phase);
  const tiers = phase === 'BOSS'
    ? [(s) => s.intent === input.next.boss.intent && input.allowed_modifiers.includes(s.modifier_id), (s) => s.intent === input.next.boss.intent, () => true]
    : [(s) => s.step === input.next.step && input.allowed_modifiers.includes(s.modifier_id), (s) => s.step === input.next.step, () => true];
  for (const tier of tiers) {
    const c = pool.filter(tier);
    const notRecent = c.filter((s) => !recent.includes(s.scene_id));
    if (notRecent.length) return pick(notRecent, seed, 'scene');
    if (c.length && tier === tiers[tiers.length - 1]) return pick(c, seed, 'scene');
  }
  return pool[0];
}

export function fallbackRoast(req) {
  const top = req.facts[0];
  if (!top) {
    const key = req.input.last ? 'GENERIC' : 'FIRST';
    return { roast: pick(ROAST_TEMPLATES[key], req.seed, 'roast'), roast_target: 'squad' };
  }
  return { roast: pick(ROAST_TEMPLATES[top.tag], req.seed, 'roast').replace('{p}', `{${top.p}}`), roast_target: top.p };
}

function fallbackScene(req) {
  const fb = pickFallbackScene(req);
  const mod = req.input.allowed_modifiers.includes(fb.modifier_id) ? fb.modifier_id : pick(req.input.allowed_modifiers, req.seed, 'mod');
  return {
    scene_id: fb.scene_id,
    title: fb.title,
    text: fb.text,
    modifier_id: mod || 'MOD_NONE',
    ...fallbackRoast(req),
    choices: req.input.next.phase === 'ROOM' ? fallbackChoices(req, fb) : [],
  };
}

function fallbackChoices(req, fb) {
  const allowed = req.input.allowed_choices;
  let ch = (fb.choices || []).filter((c) => allowed.includes(c.id));
  for (const id of allowed) {
    if (ch.length >= 2) break;
    if (!ch.some((c) => c.id === id)) ch.push({ id, label: CHOICES[id].label });
  }
  return ch.slice(0, 2);
}

// ---------------------------------------------------------------------------
// Проверка и починка ответа LLM. Чиним по полям: одно плохое поле
// заменяется запасным, остальной ответ живёт.
// ---------------------------------------------------------------------------
export function validateScene(raw, req) {
  const repairs = [];
  const fb = fallbackScene(req);
  const known = new Set(Object.keys(req.tokens));
  const r = raw && typeof raw === 'object' ? raw : {};

  const textField = (value, limit, name, fbValue, { allowTokens = false } = {}) => {
    let v = clean(value);
    if (allowTokens) v = normalizeTokens(v);
    if (!v) { repairs.push(`${name}:empty`); return fbValue; }
    if (!isRussian(v)) { repairs.push(`${name}:not_russian`); return fbValue; }
    if (isOffensive(v)) { repairs.push(`${name}:offensive`); return fbValue; }
    const toks = tokensIn(v);
    if (!allowTokens && toks.length) { repairs.push(`${name}:tokens`); return fbValue; }
    if (toks.some((t) => !known.has(t))) { repairs.push(`${name}:unknown_token`); return fbValue; }
    // для roast имя может быть длиннее метки: резервируем место
    const effLimit = allowTokens ? limit - toks.length * (LIMITS.name - 4) : limit;
    if (v.length > effLimit * 1.4) { repairs.push(`${name}:too_long`); return fbValue; }
    if (v.length > effLimit) { repairs.push(`${name}:trimmed`); v = fit(v, effLimit); }
    return v;
  };

  let title = textField(r.scene_title, LIMITS.title, 'title', fb.title);
  if ((req.recentTitlesLower || []).includes(title.toLowerCase())) { repairs.push('title:repeat'); title = fb.title; }
  const text = textField(r.scene_text, LIMITS.text, 'text', fb.text);

  let roast = textField(r.roast, LIMITS.roast, 'roast', null, { allowTokens: true });
  let roast_target = TOKENS.includes(r.roast_target) && known.has(r.roast_target) ? r.roast_target : 'squad';
  if (roast === null) { roast = fb.roast; roast_target = fb.roast_target; }

  let modifier_id = r.modifier_id;
  if (!req.input.allowed_modifiers.includes(modifier_id)) {
    repairs.push('modifier:not_allowed');
    modifier_id = fb.modifier_id;
  }

  let choices = [];
  if (req.input.next.phase === 'ROOM') {
    const allowed = req.input.allowed_choices;
    const a = { id: r.choice_a_id, label: r.choice_a_label };
    const b = { id: r.choice_b_id, label: r.choice_b_label };
    if (allowed.includes(a.id) && allowed.includes(b.id) && a.id !== b.id) {
      choices = [a, b].map((c, i) => ({
        id: c.id,
        label: textField(c.label, LIMITS.label, `choice_${i}`, CHOICES[c.id].label),
      }));
    } else {
      repairs.push('choices:invalid');
      choices = fb.choices;
    }
  }

  return {
    scene: { scene_id: 'llm_' + hash32(req.seed).toString(36), title, text, modifier_id, roast, roast_target, choices },
    repairs,
  };
}

// ---------------------------------------------------------------------------
// Вызов Claude API (raw HTTP: в Serverless нет npm, SDK не подключить).
// ---------------------------------------------------------------------------
export async function callClaude({ fetch: fetchFn, apiKey, system, schema, input, model, timeoutMs, maxTokens, effort, apiVersion, baseUrl } = {}) {
  const o = { ...GM_DEFAULTS, ...Object.fromEntries(Object.entries({ model, timeoutMs, maxTokens, effort, apiVersion, baseUrl }).filter(([, v]) => v !== undefined)) };
  const started = Date.now();
  const doFetch = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, error: 'no_fetch', ms: 0 };
  if (!apiKey) return { ok: false, error: 'no_api_key', ms: 0 };

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((resolve) => {
    if (typeof setTimeout === 'function') {
      timer = setTimeout(() => { if (controller) controller.abort(); resolve({ ok: false, error: 'timeout' }); }, o.timeoutMs);
    }
  });

  const body = {
    model: o.model,
    max_tokens: o.maxTokens,
    system,
    thinking: { type: 'disabled' }, // ради скорости; у Haiku 5.5 допустимо при effort ≤ high
    output_config: { effort: o.effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: JSON.stringify(input) }],
  };

  const request = (async () => {
    try {
      const res = await doFetch(o.baseUrl.replace(/\/$/, '') + '/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': o.apiVersion },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const raw = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
      if (!res.ok) return { ok: false, error: `http_${res.status}`, detail: raw.slice(0, 300) };
      const data = JSON.parse(raw);
      if (data.stop_reason === 'refusal') return { ok: false, error: 'refusal' };
      if (data.stop_reason === 'max_tokens') return { ok: false, error: 'max_tokens' };
      const block = (data.content || []).find((b) => b.type === 'text');
      if (!block) return { ok: false, error: 'no_text' };
      return { ok: true, data: JSON.parse(block.text), usage: data.usage };
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'exception', detail: String(e && e.message || e).slice(0, 200) };
    }
  })();

  const result = await Promise.race([request, timeout]);
  if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
  return { ...result, ms: Date.now() - started };
}

// ---------------------------------------------------------------------------
// Главная точка входа для сцены. Никогда не бросает.
// opts: { fetch, apiKey, timeoutMs, model, disabled, log }
// ---------------------------------------------------------------------------
export async function getGMScene(req, opts = {}) {
  req.recentTitlesLower = (req.input.recent_titles || []).map((t) => String(t).toLowerCase());
  let result = { ok: false, error: 'disabled', ms: 0 };
  if (!opts.disabled) {
    try {
      result = await callClaude({ ...opts, system: SYSTEM_PROMPT, schema: SCENE_SCHEMA, input: req.input });
    } catch (e) {
      result = { ok: false, error: 'exception', ms: 0 };
    }
  }
  let out;
  if (result.ok) {
    const { scene, repairs } = validateScene(result.data, req);
    out = { scene, source: repairs.length ? 'llm_repaired' : 'llm', repairs, ms: result.ms, usage: result.usage };
  } else {
    out = { scene: fallbackScene(req), source: 'fallback', error: result.error, detail: result.detail, repairs: [], ms: result.ms };
  }
  if (typeof opts.log === 'function') {
    try { opts.log({ event: 'gm_scene', source: out.source, error: out.error, repairs: out.repairs, ms: out.ms }); } catch (_) { /* логгер не должен ронять игру */ }
  }
  return out;
}

// Подстановка имён: метки -> display_name, обрезка под лимиты движка.
export function nameFor(tokens, names, p) {
  const uid = tokens[p];
  const raw = clean(names && uid != null ? names[uid] : '') || 'Кто-то';
  return fit(raw, LIMITS.name);
}

export function substituteNames(text, tokens, names) {
  return String(text).replace(/\{(p[1-4])\}/g, (_, p) => nameFor(tokens, names, p));
}

// Действие для движка: { type:'GM_SCENE', phaseSeq, scene:{...} }
export function toEngineAction(result, req, names, phaseSeq) {
  const s = result.scene;
  return {
    type: 'GM_SCENE',
    phaseSeq,
    scene: {
      scene_id: s.scene_id,
      title: fit(s.title, LIMITS.title),
      text: fit(s.text, LIMITS.text),
      modifier_id: s.modifier_id,
      roast: fit(substituteNames(s.roast, req.tokens, names), LIMITS.roast),
      choices: (s.choices || []).map((c) => ({ id: c.id, label: fit(c.label, LIMITS.label) })),
    },
    meta: { source: result.source, error: result.error, repairs: result.repairs, ms: result.ms },
  };
}

// Удобная обёртка: отчёт движка -> готовое действие.
export async function getGMAction(report, ctx, opts = {}) {
  const req = buildGMInput(report, ctx);
  const res = await getGMScene(req, opts);
  return toEngineAction(res, req, ctx.names || {}, ctx.phaseSeq);
}

// Прогрев: первая схема компилируется на стороне API дольше обычного
// (затем кэш на 24 ч). Вызывать при создании лобби, результат не важен.
export async function warmupGM(opts = {}) {
  const req = buildGMInput(null, { next: { phase: 'ROOM', step: 1 }, party: [{ user_id: 'w', archetype: 'GUARD', preset: 'DEFEND', hp: 100, max_hp: 100 }], match_id: 'warmup' });
  return callClaude({ ...opts, timeoutMs: opts.timeoutMs || 15000, system: SYSTEM_PROMPT, schema: SCENE_SCHEMA, input: req.input });
}

// ---------------------------------------------------------------------------
// Хроника боя для SUMMARY
// reports: все state.lastResult.report за матч по порядку.
// ctx: { names, boss_name, outcome:'WIN'|'LOSS', match_id, epilogue? }
// ---------------------------------------------------------------------------
export function chronicleStats(reports = []) {
  const per = {};
  let downs = 0; let bossRounds = 0; let countered = 0;
  const route = [];
  for (const r of reports) {
    if (!r) continue;
    if (r.phase === 'ROOM' && r.choice_id && CHOICES[r.choice_id]) route.push(CHOICES[r.choice_id].label);
    if (r.phase === 'BOSS') { bossRounds++; if ((r.fighters || []).some((f) => f.countered)) countered++; }
    for (const f of r.fighters || []) {
      const s = per[f.user_id] || (per[f.user_id] = { user_id: f.user_id, dmg: 0, heal: 0, taken: 0, downs: 0 });
      s.dmg += f.dmg_dealt || 0;
      s.heal += f.healed || 0;
      s.taken += Math.max(0, (f.hp_before || 0) - (f.hp_after || 0)); // нетто: лечение от союзников движок уже учёл в hp_after
      if (f.downed) { s.downs++; downs++; }
    }
  }
  const list = Object.values(per);
  const top = (k) => list.filter((s) => s[k] > 0).sort((a, b) => b[k] - a[k])[0];
  return { list, downs, bossRounds, countered, route, mvp: top('dmg'), healer: top('heal'), tank: top('taken') };
}

// Итог матча движка: 'VICTORY' | 'DEFEAT' | 'CANCELLED'; итог раунда: 'WIN' | 'LOSS'.
export function normalizeOutcome(o) {
  const v = String(o || '').toUpperCase();
  if (v === 'VICTORY' || v === 'WIN') return 'WIN';
  if (v === 'CANCELLED' || v === 'CANCELED') return 'CANCELLED';
  return 'LOSS';
}

export function renderChronicle(reports, ctx = {}) {
  const T = CHRONICLE_TEMPLATES;
  const st = chronicleStats(reports);
  const boss = ctx.boss_name || DEFAULT_BOSS_NAME;
  const lastOutcome = [...reports].reverse().find((r) => r && r.phase === 'BOSS');
  const outcome = normalizeOutcome(ctx.outcome || (lastOutcome && lastOutcome.outcome));
  const seed = (ctx.match_id || 'm') + ':summary';
  const name = (uid) => fit(clean(ctx.names && ctx.names[uid]) || 'Кто-то', LIMITS.name);
  const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => (v[k] ?? ''));

  const lines = [fill(T.header, { boss })];
  const outcomeLines = { WIN: T.outcome_win, LOSS: T.outcome_loss, CANCELLED: T.outcome_cancelled }[outcome];
  lines.push(fill(pick(outcomeLines, seed, 'outcome'), { boss }));
  if (st.mvp) lines.push(fill(T.mvp_damage, { name: name(st.mvp.user_id), value: st.mvp.dmg }));
  if (st.healer) lines.push(fill(T.top_heal, { name: name(st.healer.user_id), value: st.healer.heal }));
  if (st.tank && st.list.length > 1) lines.push(fill(T.top_tank, { name: name(st.tank.user_id), value: st.tank.taken }));
  lines.push(st.downs === 0 ? T.downs_none : fill(T.downs_some, { n: st.downs }));
  if (st.bossRounds) lines.push(fill(T.counters, { n: st.countered, total: st.bossRounds }));
  if (st.route.length) lines.push(fill(T.route, { route: st.route.join(' → ') }));
  const epi = ctx.epilogue || pick(EPILOGUE_TEMPLATES[outcome] || EPILOGUE_TEMPLATES.LOSS, seed, 'epi');
  lines.push('', epi);
  return lines.join('\n');
}

// Эпилог от LLM (необязательно). Возвращает строку или шаблон при сбое.
export async function getEpilogue(reports, ctx = {}, opts = {}) {
  const st = chronicleStats(reports);
  const ids = st.list.map((s) => s.user_id).slice(0, TOKENS.length);
  const tokens = {}; const by = {};
  ids.forEach((u, i) => { tokens[TOKENS[i]] = u; by[u] = TOKENS[i]; });
  const outcome = normalizeOutcome(ctx.outcome);
  const input = {
    outcome,
    boss: ctx.boss_name || DEFAULT_BOSS_NAME,
    players: st.list.filter((s) => by[s.user_id]).map((s) => ({ p: by[s.user_id], dmg: s.dmg, heal: s.heal, taken: s.taken, downs: s.downs })),
    route: st.route,
    boss_intents_countered: `${st.countered}/${st.bossRounds}`,
  };
  const fallback = pick(EPILOGUE_TEMPLATES[outcome] || EPILOGUE_TEMPLATES.LOSS, (ctx.match_id || 'm') + ':summary', 'epi');
  if (opts.disabled) return { epilogue: fallback, source: 'fallback' };
  const res = await callClaude({ ...opts, system: EPILOGUE_SYSTEM_PROMPT, schema: EPILOGUE_SCHEMA, input });
  if (!res.ok) return { epilogue: fallback, source: 'fallback', error: res.error };
  const known = new Set(Object.keys(tokens));
  const ok = (v, limit) => {
    const s = normalizeTokens(clean(v));
    if (!s || !isRussian(s) || isOffensive(s) || tokensIn(s).some((t) => !known.has(t))) return null;
    return fit(substituteNames(s, tokens, ctx.names), limit);
  };
  const e = ok(res.data.epilogue, LIMITS.epilogue);
  const m = ok(res.data.mvp_line, LIMITS.mvp_line);
  if (!e) return { epilogue: fallback, source: 'fallback', error: 'invalid' };
  return { epilogue: m ? `${e}\n${m}` : e, source: 'llm' };
}

// ---------------------------------------------------------------------------
// callback_data: собирает движок, LLM их не видит. Telegram: 1–64 байта.
// ---------------------------------------------------------------------------
export function buildCallbackData(...parts) {
  const s = parts.map((p) => String(p).replace(/[:\s]/g, '')).join(':');
  const bytes = utf8Bytes(s);
  if (bytes < 1 || bytes > LIMITS.callback_bytes) throw new Error(`callback_data ${bytes} bytes > ${LIMITS.callback_bytes}: ${s}`);
  return s;
}

// Строка для подписи/борда: иконка + имя модификатора + подсказка.
export function modifierLine(id) {
  const m = MODIFIERS[id] || MODIFIERS.MOD_NONE;
  return `${m.icon} ${m.name}: ${m.hint}`;
}

export function choiceButtonText(choice) {
  const c = CHOICES[choice.id];
  return c ? `${c.icon} ${choice.label}` : choice.label;
}

export { BOSS_INTENTS };
