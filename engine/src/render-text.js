// Запасной рендерер: обычное сообщение с parse_mode HTML + inline-клавиатура.
// Работает на любом клиенте и любой версии Bot API. Rich-рендерер и виджет строятся
// из того же BoardViewModel, этот нужен как гарантированный фоллбэк и для отладки.

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Полоска из символов ▰▱. */
export function bar(percent, width = 10) {
  const full = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return '▰'.repeat(full) + '▱'.repeat(width - full);
}

/** Время дедлайна текстом «до 16:30». tzOffsetMin — смещение часового пояса чата (по умолчанию МСК). */
export function formatDeadline(at, tzOffsetMin = 180) {
  const d = new Date(at + tzOffsetMin * 60e3);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `до ${hh}:${mm}`;
}

/**
 * @param {object} vm BoardViewModel
 * @param {{tzOffsetMin?:number}} [opts]
 * @returns {{text:string, parse_mode:'HTML', reply_markup:{inline_keyboard:Array}}}
 */
export function renderBoardHtml(vm, opts = {}) {
  const L = [];
  L.push(`<b>${esc(vm.header.title)}</b> · ${esc(vm.header.badge)}`);
  if (vm.deadline) {
    const tail = vm.deadline.soft ? ' или когда все походят' : '';
    L.push(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin)}${tail}`);
  }
  if (vm.scene) {
    L.push('');
    L.push(esc(vm.scene.text));
    if (vm.scene.modifier.id !== 'MOD_NONE') L.push(`🌀 <i>${esc(vm.scene.modifier.label)}: ${esc(vm.scene.modifier.desc)}</i>`);
  }
  if (vm.boss) {
    L.push('');
    L.push(`👹 <b>${esc(vm.boss.name)}</b> ${bar(vm.boss.pct)} ${vm.boss.hp}/${vm.boss.maxHp}${vm.boss.enraged ? ' 🔥' : ''}`);
    if (vm.boss.intent) L.push(`Готовит «${esc(vm.boss.intent.label)}»: ${esc(vm.boss.intent.hint)}. Контр: <b>${esc(vm.boss.intent.counterLabel)}</b>`);
  }
  L.push('');
  if (!vm.party.length) L.push('<i>Отряд пуст. Выбери класс, чтобы вступить.</i>');
  for (const p of vm.party) {
    const mark = vm.progress ? (p.acted ? '✅' : '⌛') : '';
    L.push(`${p.emoji} ${esc(p.name)}${p.isLeader ? ' 👑' : ''} ${bar(p.pct, 8)} ${p.hp}/${p.maxHp} · ${p.presetEmoji} ${esc(p.presetLabel)} ${mark}`.trim());
  }
  if (vm.phase === 'LOBBY') L.push(`<i>Мест: ${vm.slots.used}/${vm.slots.max}. Лидер жмёт «Старт».</i>`);
  if (vm.vote) {
    L.push('');
    for (const o of vm.vote.options) L.push(`<b>${o.key}</b>: ${esc(o.label)} — <i>${esc(o.hint)}</i>`);
  }
  if (vm.buffs.bossDmgPct || vm.buffs.bossHpPct) {
    const b = [];
    if (vm.buffs.bossDmgPct) b.push(`урон по боссу +${vm.buffs.bossDmgPct}%`);
    if (vm.buffs.bossHpPct) b.push(`HP босса +${vm.buffs.bossHpPct}%`);
    L.push(`🎒 ${b.join(', ')}`);
  }
  if (vm.last && vm.phase !== 'LOBBY') {
    L.push('');
    L.push(`<blockquote expandable><b>${esc(vm.last.title)}</b>\n${vm.last.lines.map(esc).join('\n')}</blockquote>`);
  }
  if (vm.roast) L.push(`🎙 <i>${esc(vm.roast)}</i>`);
  if (vm.summary) {
    L.push('');
    const s = vm.summary;
    L.push(`<b>${s.outcome === 'VICTORY' ? '🏆 Босс повержен' : s.outcome === 'DEFEAT' ? '💀 Босс устоял' : 'Рейд отменён'}</b>`);
    if (s.boss_max_hp) L.push(`Комнат зачищено: ${s.rooms_won}/3 · раундов с боссом: ${s.boss_rounds}`);
    s.table.forEach((r, i) => {
      const p = vm.party.find((x) => x.id === r.user_id);
      L.push(`${i === 0 ? '⭐' : `${i + 1}.`} ${p ? p.emoji : ''} ${esc(r.name)}: ${r.boss_dmg} по боссу, ${r.dmg} всего, ${r.healed} лечения`);
    });
  }
  return {
    text: L.join('\n'),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: vm.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
  };
}

/** Короткая подпись для виджета: текстовый минимум для старых клиентов + тексты GM. */
export function renderWidgetCaption(vm, opts = {}) {
  const parts = [`${vm.header.title} · ${vm.header.badge}`];
  if (vm.deadline) parts.push(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin)}`);
  if (vm.scene) parts.push(vm.scene.text);
  if (vm.roast) parts.push(`🎙 ${vm.roast}`);
  return parts.join('\n').slice(0, 1024);
}

/** Личное меню в виде HTML (эфемерное сообщение). */
export function renderPersonalHtml(pvm) {
  return {
    text: pvm.lines.map(esc).join('\n'),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: pvm.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
  };
}
