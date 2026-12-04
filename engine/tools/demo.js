// Прогон одного рейда в терминале: node tools/demo.js [seed]
// Печатает доску после каждой фазы так, как её увидит чат (HTML-теги убраны).
import { createMatch, reduce, buildBoardViewModel, renderBoardHtml, buttonToAction, buildPersonalViewModel } from '../src/index.js';

const seed = process.argv[2] || 'demo';
const strip = (h) => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const show = (s, label) => {
  const r = renderBoardHtml(buildBoardViewModel(s));
  console.log(`\n──────── ${label} (v${s.version}) ────────`);
  console.log(strip(r.text));
  console.log('Кнопки:', r.reply_markup.inline_keyboard.map((row) => row.map((b) => `[${b.text}]`).join(' ')).join(' / '));
};
const users = [{ id: 101, first_name: 'Тошик' }, { id: 102, first_name: 'Маша' }, { id: 103, first_name: 'Гриша' }];
let now = Date.UTC(2026, 11, 4, 15, 0);
let s = createMatch({ matchId: `raid_${seed}`, chatId: -100123, leaderId: 101, seed, now });
// Клик по кнопке доски: находим кнопку по префиксу cmd и прогоняем через протокол
const click = (user, cmd, arg = '') => {
  const vm = buildBoardViewModel(s);
  const pvm = buildPersonalViewModel(s, user.id);
  const btn = [...vm.buttons.flat(), ...pvm.buttons.flat()].find((b) => b.data.endsWith(`|${cmd}${arg}`));
  if (!btn) throw new Error(`no button ${cmd}${arg} in ${s.phase}`);
  const { action, error } = buttonToAction(btn.data, user, s);
  if (error) throw new Error(error);
  const r = reduce(s, action, now);
  if (r.error) console.log(`  ! ${user.first_name}: ${r.error.message}`);
  s = r.state;
};
show(s, 'Лобби');
click(users[0], 'J', 'G'); click(users[1], 'J', 'S'); click(users[2], 'J', 'B');
click(users[2], 'S'); // не лидер — ошибка
show(s, 'Отряд собран');
click(users[0], 'S');
const votes = [['A', 'A', 'B'], ['B', 'B', 'A'], ['A', 'B', 'A']];
for (let k = 0; k < 3; k++) {
  show(s, `Комната ${k + 1}`);
  now += 40e3;
  users.forEach((u, i) => click(u, 'V', votes[k][i]));
}
while (s.phase === 'BOSS') {
  show(s, `Босс, раунд ${s.step}`);
  now += 60e3;
  const counter = { SMASH: 'D', BULWARK: 'F', CHANNEL: 'A' }[s.boss.intent];
  click(users[0], 'P', counter); click(users[1], 'R'); click(users[2], 'P', counter);
}
show(s, 'Итог');
