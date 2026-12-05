// Меню постоянного героя: чистые функции, без api и хранилища.
//   heroStep(profile, data, ctx) -> { profile, text (HTML), keyboard, alert?, invoice?, back?, close? }
// data — callback_data вида «h:<действие>[:<арг>]» (≤64 байт). ctx: { arch? } — класс игрока в текущем рейде.
import { content, hero as H, items as I } from './engine-api.js';

const { ARCHETYPES } = content;
const ARCH_CODE = { G: 'GUARD', B: 'BLADE', S: 'SPARK' };
const CODE_OF = { GUARD: 'G', BLADE: 'B', SPARK: 'S' };
const SLOT_CODE = { W: 'WEAPON', A: 'ARMOR', T: 'TRINKET' };
const CODE_OF_SLOT = { WEAPON: 'W', ARMOR: 'A', TRINKET: 'T' };
const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const bar = (cur, max, n = 10) => { const f = max > 0 ? Math.round((cur / max) * n) : n; return '▰'.repeat(f) + '▱'.repeat(n - f); };
const btn = (text, data) => ({ text, data });
const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;

const NAV = [btn('🧙 Герой', 'h:m'), btn('🌟 Перки', 'h:k'), btn('🎒 Сумка', 'h:i'), btn('🏪 Лавка', 'h:s')];
const footer = (ctx, here) => {
  const row = [...NAV.filter((b) => b.data.slice(2) !== here)];
  const rows = [row.slice(0, 3)];
  rows.push([...(ctx.inRaid ? [btn('◀ К бою', 'h:q')] : []), btn('✖ Закрыть', 'h:c')]);
  return rows;
};

export function statLines(profile, arch) {
  const m = H.heroMods(profile, arch);
  const out = [`❤️ HP ×${m.hp.toFixed(2)} · ⚔️ урон ×${m.atk.toFixed(2)} · 🛡 защита ×${m.def.toFixed(2)}`];
  const extra = [];
  if (m.crit) extra.push(`крит +${Math.round(m.crit * 100)}%`);
  if (m.heal !== 1) extra.push(`лечение ${pct(m.heal - 1)}`);
  if (m.taken !== 1) extra.push(`входящий урон ${pct(m.taken - 1)}`);
  if (m.shield) extra.push(`щит ${Math.round(m.shield * 100)}% HP`);
  if (extra.length) out.push(extra.join(' · '));
  return out;
}

function pageMain(p, ctx, note) {
  const a = ctx.arch ?? 'GUARD';
  const lvl = p.level;
  const L = [
    `<b>🧙 Герой · уровень ${lvl}${lvl >= H.HERO.levelCap ? ' (максимум)' : ''}</b>`,
    lvl >= H.HERO.levelCap ? 'Опыт: максимум' : `Опыт: ${bar(p.xp, H.xpToNext(lvl))} ${p.xp}/${H.xpToNext(lvl)}`,
    `💰 Золото: ${p.gold}${H.perkPointsFree(p) > 0 ? ` · ⭐ очков перков: ${H.perkPointsFree(p)}` : ''}`,
    '',
    `<b>${ARCHETYPES[a].emoji} ${ARCHETYPES[a].label}</b>`,
    ...statLines(p, a),
    '',
    '<b>Надето</b>',
  ];
  for (const [slot, meta] of Object.entries(I.SLOTS)) {
    const it = p.eq[slot] && I.itemById(p, p.eq[slot]);
    L.push(`${meta.emoji} ${it ? `${I.RARITY[it.r].emoji} ${esc(I.itemName(it))} (${I.itemDesc(it)})` : '—'}`);
  }
  const skills = content.SKILLS[a].map((s) => `${s.emoji} ${s.label}${(content.SKILL_UNLOCK[s.slot] ?? 1) > lvl ? ` 🔒 ур. ${content.SKILL_UNLOCK[s.slot]}` : ''}`);
  L.push('', '<b>Приёмы</b>', skills.join(', '));
  if (note) L.push('', note);
  return { text: L.join('\n'), keyboard: [[...Object.keys(ARCH_CODE).map((c) => btn(`${c === CODE_OF[a] ? '● ' : ''}${ARCHETYPES[ARCH_CODE[c]].emoji}`, `h:m:${c}`))], ...footer(ctx, 'm')] };
}

function pagePerks(p, ctx, arg, note) {
  const code = ARCH_CODE[arg] ? arg : CODE_OF[ctx.arch ?? 'GUARD'];
  const arch = ARCH_CODE[code];
  const free = H.perkPointsFree(p);
  const L = [`<b>🌟 Перки · ${ARCHETYPES[arch].emoji} ${ARCHETYPES[arch].label}</b>`, `Свободных очков: ${free} (очко даёт каждый второй уровень, до 5 всего)`, ''];
  const keys = [];
  for (const branch of [...new Set(H.PERKS[arch].map((x) => x.branch))]) {
    L.push(`<b>${H.BRANCHES[branch]}</b>`);
    for (const pk of H.PERKS[arch].filter((x) => x.branch === branch)) {
      const own = p.perks.includes(pk.id);
      const can = H.canLearnPerk(p, pk.id).ok;
      L.push(`${own ? '✅' : can ? '🔓' : '🔒'} ${pk.emoji} ${pk.label}: ${pk.desc}`);
      if (can) keys.push(btn(`${pk.emoji} ${pk.label}`, `h:l:${pk.id}`));
    }
  }
  if (note) L.push('', note);
  const kb = [];
  for (let i = 0; i < keys.length; i += 2) kb.push(keys.slice(i, i + 2));
  kb.push([...Object.keys(ARCH_CODE).map((c) => btn(`${c === code ? '● ' : ''}${ARCHETYPES[ARCH_CODE[c]].emoji}`, `h:k:${c}`))]);
  if (p.perks.length) kb.push([btn(`↺ Сбросить перки (${I.RESPEC_COST} 💰)`, 'h:r')]);
  kb.push(...footer(ctx, 'k'));
  return { text: L.join('\n'), keyboard: kb };
}

const itemLine = (p, it) => `${I.RARITY[it.r].emoji} ${esc(I.itemName(it))}: ${I.itemDesc(it)}${Object.values(p.eq).includes(it.id) ? ' · надето' : ''}`;

function pageBag(p, ctx, note) {
  const L = [`<b>🎒 Сумка ${p.bag.length}/${I.BAG_CAP}</b> · 💰 ${p.gold}`, ''];
  if (!p.bag.length) L.push('Пусто. Предметы падают в комнатах и после босса.');
  const kb = [];
  p.bag.forEach((it, i) => {
    L.push(`${i + 1}. ${itemLine(p, it)}`);
    kb.push(btn(`${i + 1}. ${I.itemName(it)}`.slice(0, 28), `h:v:${it.id}`));
  });
  if (note) L.push('', note);
  const rows = [];
  for (let i = 0; i < kb.length; i += 2) rows.push(kb.slice(i, i + 2));
  rows.push([btn('🧪 Пояс и запас', 'h:b')]);
  return { text: L.join('\n'), keyboard: [...rows, ...footer(ctx, 'i')] };
}

function pageItem(p, ctx, id) {
  const it = I.itemById(p, id);
  if (!it) return pageBag(p, ctx, 'Предмет не найден.');
  const slot = I.ITEM_TEMPLATES[it.t].slot;
  const on = p.eq[slot] === id;
  const L = [`<b>${I.RARITY[it.r].emoji} ${esc(I.itemName(it))}</b> · ${I.RARITY[it.r].label}`, `Слот: ${I.SLOTS[slot].emoji} ${I.SLOTS[slot].label}`, `Бонусы: ${I.itemDesc(it)}`];
  const cur = p.eq[slot] && !on ? I.itemById(p, p.eq[slot]) : null;
  if (cur) L.push(`Сейчас надето: ${esc(I.itemName(cur))} (${I.itemDesc(cur)})`);
  L.push('', 'Смена снаряжения действует с нового рейда.');
  return { text: L.join('\n'), keyboard: [[on ? btn('Снять', `h:u:${CODE_OF_SLOT[slot]}`) : btn('Надеть', `h:e:${id}`), btn(`Продать (+${I.RARITY[it.r].sell} 💰)`, `h:x:${id}`)], [btn('◀ В сумку', 'h:i')], ...footer(ctx, 'v')] };
}

function pageBelt(p, ctx, note) {
  const L = [`<b>🧪 Пояс и запас</b> · 💰 ${p.gold}`, `На поясе ${p.belt.length}/${I.BELT_SLOTS}: каждый слот можно использовать один раз за рейд. В бою с боссом расходник занимает ход вместо приёма.`, ''];
  L.push(p.belt.length ? p.belt.map((id, i) => `${i + 1}. ${I.CONSUMABLES[id].emoji} ${I.CONSUMABLES[id].name}`).join('\n') : 'Пояс пуст.');
  L.push('', '<b>Запас</b>');
  const stash = Object.entries(p.stash).filter(([, n]) => n > 0);
  L.push(stash.length ? stash.map(([id, n]) => `${I.CONSUMABLES[id].emoji} ${I.CONSUMABLES[id].name} ×${n}: ${I.CONSUMABLES[id].desc}`).join('\n') : 'Пусто. Загляни в лавку.');
  if (note) L.push('', note);
  const kb = stash.map(([id]) => btn(`＋ ${I.CONSUMABLES[id].emoji} на пояс`, `h:t:${id}`));
  const rows = [];
  for (let i = 0; i < kb.length; i += 2) rows.push(kb.slice(i, i + 2));
  if (p.belt.length) rows.push([btn('Очистить пояс', 'h:t:x')]);
  return { text: L.join('\n'), keyboard: [...rows, ...footer(ctx, 'b')] };
}

function pageShop(p, ctx, note) {
  const L = [`<b>🏪 Лавка</b> · 💰 ${p.gold}`, 'Банки и эликсиры за золото. Снаряжение только падает в рейдах, кроме премиум-вещей за ⭐ Telegram Stars.', ''];
  const kb = [];
  for (const id of I.SHOP) {
    const c = I.CONSUMABLES[id]; const t = I.ITEM_TEMPLATES[id];
    if (c) {
      const price = c.price.gold ? `${c.price.gold} 💰` : `${c.price.stars} ⭐`;
      L.push(`${c.emoji} ${c.name} · ${price}: ${c.desc}${(p.stash[id] ?? 0) ? ` (есть ${p.stash[id]})` : ''}`);
      kb.push(btn(`${c.emoji} ${price}`, c.price.gold ? `h:y:${id}` : `h:z:${id}`));
    } else if (t) {
      L.push(`${t.emoji} ${t.name} (эпическое) · ${I.STAR_PRICES[id]} ⭐: ${I.itemDesc({ t: id, r: 'E' })}`);
      kb.push(btn(`${t.emoji} ${I.STAR_PRICES[id]} ⭐`, `h:z:${id}`));
    }
  }
  if (note) L.push('', note);
  const rows = [];
  for (let i = 0; i < kb.length; i += 3) rows.push(kb.slice(i, i + 3));
  return { text: L.join('\n'), keyboard: [...rows, [btn('🧪 Пояс и запас', 'h:b')], ...footer(ctx, 's')] };
}

const ERR = {
  UNKNOWN: 'Такого нет.', OWNED: 'Уже взято.', NO_POINTS: 'Нет свободных очков перков.', LOCKED: 'Сначала возьми предыдущий ярус ветки.',
  BAG_FULL: 'Сумка полна.', NO_ITEM: 'Предмет не найден.', NO_GOLD: 'Не хватает золота.', STASH_FULL: 'Запас этого расходника полон.',
  NOT_FOR_GOLD: 'Это покупается за Stars.', NO_STOCK: 'Нет в запасе.', BAD_SLOT: 'Нет такого слота.', BAD_ITEM: 'Нет такого расходника.',
};

/** Применяет нажатие data к профилю и возвращает, что показать. */
export function heroStep(profile0, data, ctx = {}) {
  let p = H.normalizeProfile(profile0 ?? H.newProfile());
  const [, act, arg] = String(data).split(':');
  const page = (fn, ...a) => ({ profile: p, ...fn(p, ctx, ...a) });
  const fail = (code, fn, ...a) => ({ ...page(fn, ...a), alert: ERR[code] ?? 'Не вышло' });
  switch (act) {
    case 'm': return { profile: p, ...pageMain(p, ARCH_CODE[arg] ? { ...ctx, arch: ARCH_CODE[arg] } : ctx) };
    case 'k': return page(pagePerks, arg);
    case 'i': return page(pageBag);
    case 'v': return page(pageItem, arg);
    case 'b': return page(pageBelt);
    case 's': return page(pageShop);
    case 'l': {
      const r = H.learnPerk(p, arg);
      if (r.error) return fail(r.error, pagePerks, CODE_OF[H.perkById(arg)?.arch] ?? undefined);
      p = r.profile;
      return { ...page(pagePerks, CODE_OF[H.perkById(arg).arch], `✅ Взят перк «${H.perkById(arg).label}»`), notice: 'Перк взят' };
    }
    case 'r': {
      const r = I.spendGold(p, I.RESPEC_COST);
      if (r.error) return fail(r.error, pagePerks, undefined);
      p = H.respecProfile(r.profile);
      return { ...page(pagePerks, undefined, `↺ Перки сброшены, очки вернулись (−${I.RESPEC_COST} 💰)`), notice: 'Перки сброшены' };
    }
    case 'e': { const r = I.equipItem(p, arg); if (r.error) return fail(r.error, pageBag); p = r.profile; return { ...page(pageItem, arg), notice: 'Надето, подействует с нового рейда' }; }
    case 'u': { const r = I.unequipSlot(p, SLOT_CODE[arg]); if (r.error) return fail(r.error, pageBag); p = r.profile; return { ...page(pageBag, 'Снято.'), notice: 'Снято' }; }
    case 'x': { const r = I.sellItem(p, arg); if (r.error) return fail(r.error, pageBag); p = r.profile; return { ...page(pageBag, `Продано за ${r.gold} 💰.`), notice: `+${r.gold} золота` }; }
    case 'y': { const r = I.buyGold(p, arg); if (r.error) return fail(r.error, pageShop); p = r.profile; return { ...page(pageShop, `Куплено: ${I.CONSUMABLES[arg].name}.`), notice: 'Куплено' }; }
    case 't': {
      if (arg === 'x') { p = H.normalizeProfile({ ...p, belt: [] }); return { ...page(pageBelt, 'Пояс очищен.'), notice: 'Пояс очищен' }; }
      if (p.belt.length >= I.BELT_SLOTS) return fail('BAD_SLOT', pageBelt);
      const r = I.setBelt(p, p.belt.length, arg);
      if (r.error) return fail(r.error, pageBelt);
      p = r.profile;
      return { ...page(pageBelt), notice: 'На поясе' };
    }
    case 'z': {
      const c = I.CONSUMABLES[arg]; const t = I.ITEM_TEMPLATES[arg];
      const stars = c?.price?.stars ?? (t?.premium ? I.STAR_PRICES[arg] : null);
      if (!stars) return fail('UNKNOWN', pageShop);
      return { ...page(pageShop, 'Счёт в Stars отправлен тебе в личные сообщения с ботом.'), invoice: { id: arg, stars, title: c?.name ?? `${t.name} (эпическое)`, description: c?.desc ?? I.itemDesc({ t: arg, r: 'E' }) }, notice: 'Счёт отправлен в личку' };
    }
    case 'q': return { profile: p, back: true };
    case 'c': return { profile: p, close: true };
    default: return page(pageMain);
  }
}

export const heroKeyboard = (kb) => ({ inline_keyboard: kb.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) });
