// Rich-доска (sendRichMessage / editMessageText с rich_message.html) из BoardViewModel движка.
// Три слоя сверху вниз:
//   1. что было: итог прошлой фазы и подкол GM (свёрнутая цитата)
//   2. что происходит: сцена (атмосфера курсивом в цитате), модификатор, босс, отряд, варианты
//   3. что делать: системная строка в footer (фаза, дедлайн, кого ждём) и кнопки
// Теги только из списка rich messages Bot API: h3, p, b, i, blockquote, hr, ul/li, table, footer, tg-button.
import { bar, formatDeadline, content } from '../../engine/src/index.js';

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (html) => `<p>${html}</p>`;

function heading(vm) {
  if (vm.phase === 'INTERMISSION') return `📜 ${esc(vm.last?.title ?? 'Итог раунда')}`;
  if (vm.phase === 'LOBBY') return vm.daily ? `📅 Вылазка дня №${vm.daily.no}` : '⚔️ Сбор отряда';
  if (vm.phase === 'ROOM') return `🚪 ${esc(vm.scene?.title ?? 'Комната')}`;
  if (vm.phase === 'BOSS') return `💀 ${esc(vm.scene?.title ?? vm.boss?.name ?? 'Босс')}`;
  const o = vm.summary?.outcome;
  if (vm.daily) return `${o === 'VICTORY' ? '🏆' : o === 'DEFEAT' ? '🪦' : '📅'} Вылазка дня №${vm.daily.no}`;
  return o === 'VICTORY' ? `🏆 ${esc(vm.boss?.name ?? 'Босс')} повержен` : o === 'DEFEAT' ? `🪦 ${esc(vm.boss?.name ?? 'Босс')} устоял` : 'Рейд отменён';
}

function systemLine(vm, opts) {
  const bits = [];
  if (vm.phase === 'LOBBY') bits.push(`Мест ${vm.slots.used}/${vm.slots.max}`);
  else if (vm.phase === 'ROOM') bits.push(`Комната ${vm.step} из ${vm.limits?.rooms ?? content.LIMITS.rooms}`);
  else if (vm.phase === 'BOSS') bits.push(`Босс, раунд ${vm.step} из ${vm.limits?.bossRounds ?? content.LIMITS.bossRounds}`);
  else if (vm.phase === 'INTERMISSION') bits.push(`Дальше: ${vm.pause?.next ?? ''} · приняли ${vm.pause?.pressed ?? 0}/${vm.pause?.total ?? 0}`);
  else if (vm.phase === 'INTERMISSION') bits.push(`Дальше: ${vm.pause?.next ?? ''} · приняли ${vm.pause?.pressed ?? 0}/${vm.pause?.total ?? 0}`);
  else bits.push('Рейд окончен');
  if (vm.deadline) bits.push(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin, opts.tz)}${vm.deadline.soft ? ' или когда сходят все' : ''}`);
  if (vm.progress?.waitingFor.length) bits.push(`ждём: ${vm.progress.waitingFor.map(esc).join(', ')}`);
  if (vm.phase === 'LOBBY') bits.push('лидер жмёт «Старт»');
  if (vm.phase === 'SUMMARY') bits.push(vm.daily ? 'серия чата: /streak, рейд: /raid' : 'новый рейд: /raid');
  return bits.join(' · ');
}

function partyTable(vm) {
  if (!vm.party.length) return p('<i>Отряд пуст. Выбери класс кнопкой ниже, чтобы вступить.</i>');
  const turn = !!vm.progress;
  const head = `<tr><th>Герой</th><th>HP</th><th>Стойка</th>${turn ? '<th>Ход</th>' : ''}</tr>`;
  const rows = vm.party.map((m) => `<tr><td>${m.emoji} ${m.isLeader ? '<b>' : ''}${esc(m.name)}${m.isLeader ? '</b> 👑' : ''}</td>`
    + `<td>${m.downed ? '💤 0' : `${bar(m.pct, 5)} ${m.hp}`}</td><td>${m.presetEmoji} ${esc(m.presetLabel)}</td>`
    + `${turn ? `<td>${m.sitOut ? '💤' : m.acted ? '✅' : '⌛'}</td>` : ''}</tr>`);
  return `<table compact>${head}${rows.join('')}</table>`;
}

/** @returns {string} html для rich_message */
export function renderBoardRich(vm, opts = {}) {
  const out = [];

  // 1. Что было
  // итог раунда уходит отдельной карточкой (см. phaseBanner в bot.js); на доске остаётся кнопка «📜 Итог»
  if (vm.last && (vm.phase === 'SUMMARY' || vm.phase === 'INTERMISSION')) {
    const roast = vm.roast ? `<br/>🎙 ${vm.voice === 'llm' ? '<b>Мастер:</b> ' : ''}<i>${esc(vm.roast)}</i>` : '';
    // в перерыве заголовок итога уже стоит в шапке доски: в цитате его не повторяем и не прячем под спойлер
    const inBreak = vm.phase === 'INTERMISSION';
    out.push(`<blockquote${inBreak ? '' : ' expandable'}>${inBreak ? '' : `<b>📜 ${esc(vm.last.title)}</b><br/>`}${vm.last.lines.map(esc).join('<br/>')}${roast}</blockquote>`);
    out.push('<hr/>');
  }

  // 2. Что происходит. Завязка сюжета висит в лобби и в первой комнате
  out.push(`<h3>${heading(vm)}</h3>`);
  if (vm.story && (vm.phase === 'LOBBY' || (vm.phase === 'ROOM' && vm.step === 1 && !vm.last))) out.push(`<blockquote>📖 <b>${esc(vm.story.title)}</b><br/>${esc(vm.story.hook)}</blockquote>`);
  // Сцена в том же порядке, что в виджете: враги и HP, отряд, знамение или текст сцены, потом одна кнопка «Действие»
  if (vm.scene?.enemy && vm.phase === 'ROOM') out.push(p(`${esc(vm.scene.enemy.emoji).repeat(Math.min(vm.scene.enemy.count, 4))} <b>${esc(vm.scene.enemy.name)}</b> ×${vm.scene.enemy.count}`));
  if (vm.phase === 'LOBBY') {
    out.push(p(vm.daily
      ? `Одна общая вылазка в сутки: у всех чатов те же комнаты и тот же босс. ${vm.limits.rooms} комнаты и мини-босс, минут на 10. Выберите класс:`
      : `Кооперативный рейд: ${vm.limits.rooms} комнаты подземелья и бой с боссом. Выберите класс:`));
    out.push(`<ul>${Object.values(content.ARCHETYPES).map((a) => `<li>${a.emoji} <b>${esc(a.label)}</b>: ${esc(a.desc)}</li>`).join('')}</ul>`);
  }
  if (vm.boss && vm.phase !== 'LOBBY') {
    out.push(p(`${vm.boss.emoji ?? '💀'} <b>${esc(vm.boss.name)}</b> ${bar(vm.boss.pct)} ${vm.boss.hp}/${vm.boss.maxHp}${vm.boss.enraged ? ' 🔥 ярость' : ''}`));
    if (vm.boss.adds) out.push(p(`🦴 ${esc(vm.boss.adds.name)}: ${vm.boss.adds.hps.filter((x) => x > 0).map((x) => `${bar(Math.round((x / vm.boss.adds.maxHp) * 100), 3)} ${x}`).join(' · ')}<br/><i>пока живы, босс прикрыт щитом (${vm.boss.adds.shield} урона)</i>`));
  }
  if (vm.phase !== 'SUMMARY') out.push(partyTable(vm));
  if (vm.boss?.intent) out.push(`<blockquote>⚠️ <b>«${esc(vm.boss.intent.label)}»</b><br/><i>${esc(vm.boss.intent.omen)}</i></blockquote>`);
  else if (vm.scene && vm.phase !== 'SUMMARY') out.push(`<blockquote><i>${esc(vm.scene.text)}</i></blockquote>`);
  if (vm.scene && vm.phase !== 'SUMMARY' && vm.scene.modifier.id !== 'MOD_NONE') out.push(p(`${vm.scene.modifier.icon ?? '🌀'} <b>${esc(vm.scene.modifier.label)}</b>: ${esc(vm.scene.modifier.desc)}`));
  if (vm.phase === 'ROOM' || vm.phase === 'BOSS') out.push(p(`<b>⚔️ Действие</b>: ${vm.phase === 'ROOM' ? 'что делаешь в комнате' : 'приём, цель и стойка, потом «✅ Готов»'}. Меню видишь только ты`));
  if (vm.phase === 'LOBBY') out.push(p('Стойку и героя можно сменить в любой момент: «⚙️ Мой герой»'));
  if ((vm.buffs.bossDmgPct || vm.buffs.bossHpPct) && vm.phase !== 'SUMMARY') {
    const b = [];
    if (vm.buffs.bossDmgPct) b.push(`урон по боссу +${vm.buffs.bossDmgPct}%`);
    if (vm.buffs.bossHpPct) b.push(`HP босса +${vm.buffs.bossHpPct}%`);
    out.push(p(`🎒 Трофеи: ${b.join(', ')}`));
  }
  if (vm.summary) {
    const s = vm.summary;
    if (s.boss_max_hp) out.push(p(`Комнат зачищено: ${s.rooms_won} из ${vm.limits?.rooms ?? content.LIMITS.rooms} · раундов с боссом: ${s.boss_rounds}`));
    if (s.table.length) {
      const rows = s.table.map((r, i) => {
        const m = vm.party.find((x) => x.id === r.user_id);
        return `<tr><td>${i === 0 ? '⭐' : i + 1}</td><td>${m ? m.emoji : ''} ${esc(r.name)}</td><td>${r.boss_dmg}</td><td>${r.dmg}</td><td>${r.healed}</td></tr>`;
      });
      out.push(`<table compact><tr><th></th><th>Герой</th><th>По боссу</th><th>Урон</th><th>Лечение</th></tr>${rows.join('')}</table>`);
    }
  }

  // 3. Что делать
  out.push(`<footer>${systemLine(vm, opts)}</footer>`);
  for (const row of vm.buttons) {
    out.push(`<tg-button-row>${row.map((b) => `<tg-button type="callback_data" data="${esc(b.data)}">${esc(b.text)}</tg-button>`).join('')}</tg-button-row>`);
  }
  return out.join('\n');
}
