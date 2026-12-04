// Rich-доска (sendRichMessage / editMessageText с rich_message.html) из BoardViewModel движка.
// Теги только из списка rich messages Bot API: h3, p, b, i, blockquote, hr, tg-button-row, tg-button.
import { bar, formatDeadline } from '../../engine/src/index.js';

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (html) => `<p>${html}</p>`;

/** @returns {string} html для rich_message */
export function renderBoardRich(vm, opts = {}) {
  const out = [];
  out.push(`<h3>${esc(vm.header.title)} · ${esc(vm.header.badge)}</h3>`);
  if (vm.deadline) {
    const tail = vm.deadline.soft ? ' или когда все походят' : '';
    const waiting = vm.progress && vm.progress.waitingFor.length ? ` · ждём: ${esc(vm.progress.waitingFor.join(', '))}` : '';
    out.push(p(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin)}${tail}${waiting}`));
  }
  if (vm.scene) {
    out.push(p(esc(vm.scene.text)));
    if (vm.scene.modifier.id !== 'MOD_NONE') out.push(p(`🌀 <i>${esc(vm.scene.modifier.label)}: ${esc(vm.scene.modifier.desc)}</i>`));
  }
  if (vm.boss) {
    out.push(p(`👹 <b>${esc(vm.boss.name)}</b> ${bar(vm.boss.pct)} ${vm.boss.hp}/${vm.boss.maxHp}${vm.boss.enraged ? ' 🔥 ярость' : ''}`));
    if (vm.boss.intent) out.push(p(`Готовит «${esc(vm.boss.intent.label)}»: ${esc(vm.boss.intent.hint)}. Контр: <b>${esc(vm.boss.intent.counterLabel)}</b>`));
  }
  if (!vm.party.length) out.push(p('<i>Отряд пуст. Выбери класс кнопкой ниже, чтобы вступить.</i>'));
  for (const m of vm.party) {
    const mark = vm.progress ? (m.acted ? ' ✅' : ' ⌛') : '';
    out.push(p(`${m.emoji} <b>${esc(m.name)}</b>${m.isLeader ? ' 👑' : ''} ${bar(m.pct, 8)} ${m.hp}/${m.maxHp} · ${m.presetEmoji} ${esc(m.presetLabel)}${mark}`));
  }
  if (vm.phase === 'LOBBY') out.push(p(`<i>Мест: ${vm.slots.used}/${vm.slots.max}. Лидер жмёт «Старт».</i>`));
  if (vm.vote) for (const o of vm.vote.options) out.push(p(`<b>${o.key}</b>: ${esc(o.label)} · <i>${esc(o.hint)}</i>`));
  if (vm.buffs.bossDmgPct || vm.buffs.bossHpPct) {
    const b = [];
    if (vm.buffs.bossDmgPct) b.push(`урон по боссу +${vm.buffs.bossDmgPct}%`);
    if (vm.buffs.bossHpPct) b.push(`HP босса +${vm.buffs.bossHpPct}%`);
    out.push(p(`🎒 ${b.join(', ')}`));
  }
  if (vm.last && vm.phase !== 'LOBBY') {
    out.push(`<blockquote expandable><b>${esc(vm.last.title)}</b><br/>${vm.last.lines.map(esc).join('<br/>')}</blockquote>`);
  }
  if (vm.roast) out.push(p(`🎙 <i>${esc(vm.roast)}</i>`));
  if (vm.summary) {
    const s = vm.summary;
    out.push('<hr/>');
    out.push(p(`<b>${s.outcome === 'VICTORY' ? '🏆 Босс повержен' : s.outcome === 'DEFEAT' ? '💀 Босс устоял' : 'Рейд отменён'}</b>`));
    if (s.boss_max_hp) out.push(p(`Комнат зачищено: ${s.rooms_won}/3 · раундов с боссом: ${s.boss_rounds}`));
    s.table.forEach((r, i) => {
      const m = vm.party.find((x) => x.id === r.user_id);
      out.push(p(`${i === 0 ? '⭐' : `${i + 1}.`} ${m ? m.emoji : ''} ${esc(r.name)}: ${r.boss_dmg} по боссу, ${r.dmg} всего, ${r.healed} лечения`));
    });
    out.push(p('<i>Новый рейд: /raid</i>'));
  }
  for (const row of vm.buttons) {
    out.push(`<tg-button-row>${row.map((b) => `<tg-button type="callback_data" data="${esc(b.data)}">${esc(b.text)}</tg-button>`).join('')}</tg-button-row>`);
  }
  return out.join('\n');
}
