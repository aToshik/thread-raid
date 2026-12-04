// Проверка контента: ловит опечатки в реестрах до запуска игры. Запускается в тестах (npm test)
// и вручную: node -e "import('./src/content-check.js').then(m=>console.log(m.validateContent()))"
import * as C from './content.js';
import { ARCS, ARC_LIMITS } from './arcs.js';

const isFrac = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 2;

function checkEffect(e, where, errs, actionIds) {
  if (!C.ROOM_OPS.includes(e.op)) errs.push(`${where}: неизвестный op «${e.op}»`);
  if (!isFrac(e.value)) errs.push(`${where}: value должно быть числом от −2 до 2`);
  if (e.scope != null && e.scope !== 'party' && e.scope !== 'actor') errs.push(`${where}: scope «${e.scope}»`);
  if (e.per != null && e.per !== 'actor') errs.push(`${where}: per «${e.per}»`);
  if (e.cap != null && !(e.cap > 0 && e.cap <= 1)) errs.push(`${where}: cap вне (0, 1]`);
  if (e.when) {
    if (!actionIds.includes(e.when.action)) errs.push(`${where}: when.action «${e.when.action}» нет в ROOM_ACTIONS`);
    if (e.when.min == null && e.when.max == null) errs.push(`${where}: when без min и max`);
  }
}

/** Названия действий сцены: ключи из ROOM_ACTIONS, есть действие по умолчанию, каждому классу доступно 2–4 действия. */
function checkActs(acts, where, errs) {
  if (acts == null) return;
  if (typeof acts !== 'object') { errs.push(`${where}.acts: нужен объект {ID: 'название'}`); return; }
  for (const [id, v] of Object.entries(acts)) {
    if (!C.ROOM_ACTIONS[id]) { errs.push(`${where}.acts.${id}: нет такого действия в ROOM_ACTIONS`); continue; }
    const label = typeof v === 'string' ? v : v?.label;
    if (typeof label !== 'string' || !label.trim() || label.length > 24) errs.push(`${where}.acts.${id}: название 1–24 символа (кнопка)`);
  }
  if (!(C.DEFAULT_ROOM_ACTION in acts)) errs.push(`${where}.acts: нужно действие по умолчанию ${C.DEFAULT_ROOM_ACTION}`);
  for (const arch of Object.keys(C.ARCHETYPES)) {
    const n = C.sceneActions(acts, arch).length;
    if (n < 2 || n > 4) errs.push(`${where}.acts: классу ${arch} доступно ${n} действий, нужно 2–4`);
  }
  const labels = Object.values(acts).map((v) => (typeof v === 'string' ? v : v?.label));
  if (new Set(labels).size !== labels.length) errs.push(`${where}.acts: названия действий повторяются`);
}

/** @returns {string[]} список ошибок, пустой массив — контент в порядке */
export function validateContent() {
  const errs = [];
  const actionIds = Object.keys(C.ROOM_ACTIONS);
  for (const [id, a] of Object.entries(C.ROOM_ACTIONS)) {
    if (!a.emoji || !a.label || !a.hint) errs.push(`ROOM_ACTIONS.${id}: нужны emoji, label, hint`);
    if (a.label && a.label.length > 24) errs.push(`ROOM_ACTIONS.${id}: label длиннее 24 символов (кнопка)`);
    if (!/^[A-Z_]{2,20}$/.test(id)) errs.push(`ROOM_ACTIONS.${id}: id только A-Z и _ (идёт в callback_data)`);
    if (!Array.isArray(a.effects) || !a.effects.length) errs.push(`ROOM_ACTIONS.${id}: нет effects`);
    for (const c of a.classes ?? []) if (!C.ARCHETYPES[c]) errs.push(`ROOM_ACTIONS.${id}: неизвестный класс ${c}`);
    (a.effects ?? []).forEach((e, i) => checkEffect(e, `ROOM_ACTIONS.${id}.effects[${i}]`, errs, actionIds));
  }
  for (const arch of Object.keys(C.ARCHETYPES)) {
    if (!Object.values(C.ROOM_ACTIONS).some((a) => a.classes?.includes(arch))) errs.push(`класс ${arch}: нет своего действия в ROOM_ACTIONS`);
  }
  if (!C.ROOM_ACTIONS[C.DEFAULT_ROOM_ACTION] || C.ROOM_ACTIONS[C.DEFAULT_ROOM_ACTION].classes) errs.push('DEFAULT_ROOM_ACTION должно быть общим действием');
  C.ROOM_GLOBAL_EFFECTS.forEach((e, i) => checkEffect(e, `ROOM_GLOBAL_EFFECTS[${i}]`, errs, actionIds));
  const ids = new Set();
  for (const s of C.SCENES) {
    if (ids.has(s.id)) errs.push(`SCENES: дубль id ${s.id}`);
    ids.add(s.id);
    if (!C.ENEMIES[s.enemy]) errs.push(`SCENES.${s.id}: нет врага ${s.enemy}`);
    if (!C.MODIFIERS[s.modifier]) errs.push(`SCENES.${s.id}: нет модификатора ${s.modifier}`);
    for (const c of s.choices) if (!C.CHOICES[c]) errs.push(`SCENES.${s.id}: нет варианта ${c}`);
    if (!s.acts) errs.push(`SCENES.${s.id}: нет acts (названия действий под сцену)`);
    checkActs(s.acts, `SCENES.${s.id}`, errs);
    const sp = C.SECRET_PATHS[s.id];
    if (!sp) errs.push(`SCENES.${s.id}: нет тайного пути в SECRET_PATHS`);
    else {
      if (!sp.label || sp.label.length > 40) errs.push(`SECRET_PATHS.${s.id}: label 1–40 символов`);
      if (!sp.when) errs.push(`SECRET_PATHS.${s.id}: нужно when`);
      sp.effects.forEach((e, i) => checkEffect(e, `SECRET_PATHS.${s.id}.effects[${i}]`, errs, actionIds));
    }
  }
  for (const id of Object.keys(C.SECRET_PATHS)) if (!ids.has(id)) errs.push(`SECRET_PATHS.${id}: нет такой сцены`);
  for (const [id, m] of Object.entries(C.MODIFIERS)) if (!m.label || !m.effects) errs.push(`MODIFIERS.${id}: нужны label и effects`);
  validateArcs(errs, actionIds);
  return errs;
}

function validateArcs(errs, actionIds) {
  const txt = (v, where, max = ARC_LIMITS.text) => {
    if (typeof v !== 'string' || !v.trim()) errs.push(`${where}: нужен текст`);
    else if (v.length > max) errs.push(`${where}: ${v.length} символов, лимит ${max}`);
  };
  for (const [id, a] of Object.entries(ARCS)) {
    const w = `ARCS.${id}`;
    if (!/^[A-Z_]{2,16}$/.test(id)) errs.push(`${w}: id только A-Z и _`);
    txt(a.title, `${w}.title`, ARC_LIMITS.title);
    txt(a.hook, `${w}.hook`);
    txt(a.boss?.name, `${w}.boss.name`, 24);
    txt(a.boss?.adds, `${w}.boss.adds`, 24);
    if (!a.boss?.emoji) errs.push(`${w}.boss.emoji: нужен`);
    txt(a.boss?.motive, `${w}.boss.motive`);
    for (const i of Object.keys(C.BOSS_INTENTS)) txt(a.boss?.omens?.[i], `${w}.boss.omens.${i}`);
    if (!Array.isArray(a.beats) || a.beats.length !== C.LIMITS.rooms) errs.push(`${w}.beats: нужно ровно ${C.LIMITS.rooms}`);
    (a.beats ?? []).forEach((b, i) => {
      const bw = `${w}.beats[${i}]`;
      if (!C.ENEMIES[b.enemy]) errs.push(`${bw}: нет врага ${b.enemy}`);
      if (!C.MODIFIERS[b.modifier]) errs.push(`${bw}: нет модификатора ${b.modifier}`);
      if (b.modifier === 'MOD_BOSS_RAGE') errs.push(`${bw}: MOD_BOSS_RAGE только для босса`);
      txt(b.title, `${bw}.title`, ARC_LIMITS.title);
      if (!b.acts) errs.push(`${bw}: нет acts (названия действий под сцену)`);
      checkActs(b.acts, bw, errs);
      for (const f of ['text', 'win', 'found', 'loss']) txt(b[f], `${bw}.${f}`);
      if (!b.secret?.when || !b.secret.label || b.secret.label.length > 40) errs.push(`${bw}.secret: нужны when и label до 40 символов`);
      (b.secret?.effects ?? []).forEach((e, j) => checkEffect(e, `${bw}.secret.effects[${j}]`, errs, actionIds));
    });
    const sortie = a.sortie ?? [];
    if (sortie.length < 2 || sortie.some((x) => !a.beats?.[x])) errs.push(`${w}.sortie: минимум 2 существующих бита`);
    for (const k of ['win', 'winTrue', 'loss']) txt(a.ending?.[k], `${w}.ending.${k}`);
  }
}
