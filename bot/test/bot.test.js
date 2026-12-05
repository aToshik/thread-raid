import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { createBot } from '../core/bot.js';
import { createMemoryStore } from '../core/memory-store.js';
import { buildWidgetHtml, buildWidgetPublicData, buildWidgetChatData } from '../widget/widget.js';
import { createMatch, reduce, buildBoardViewModel, utf8Bytes } from '../../engine/src/index.js';

const CHAT = -100500;
const users = [{ id: 11, first_name: 'Аня' }, { id: 22, first_name: 'Борис' }];

function harness({ fail = {} } = {}) {
  let t = Date.UTC(2026, 11, 4, 12, 0, 0);
  let msgId = 100;
  const calls = [];
  const api = async (method, params) => {
    calls.push({ method, params });
    if (fail[method]) return { ok: false, error_code: fail[method], description: 'Bad Request: INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
    if (/^send/.test(method)) {
      const eph = params.ephemeral_message_parameters ? { ephemeral_message_id: ++msgId } : {};
      return { ok: true, result: { message_id: params.ephemeral_message_parameters ? 0 : ++msgId, chat: { id: params.chat_id }, ...eph } };
    }
    return { ok: true, result: true };
  };
  const store = createMemoryStore();
  const logs = [];
  const bot = createBot({ api, store, now: () => t, log: (e) => logs.push(e), botUsername: 'threadraid_gm_bot' });
  let upd = 0;
  const msg = (from, text) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++msgId, from, chat: { id: CHAT, type: 'group' }, text } });
  const lastBoard = () => [...calls].reverse().find((c) => c.method === 'sendRichMessage' || c.method === 'sendMessage' && c.params.reply_markup && !c.params.ephemeral_message_parameters || c.method === 'editMessageText');
  const buttons = () => {
    const html = lastBoard().params.rich_message?.html ?? '';
    return [...html.matchAll(/data="([^"]+)">([^<]+)</g)].map((m) => ({ data: m[1].replace(/&amp;/g, '&'), text: m[2] }));
  };
  const click = (from, matcher, extra = {}) => {
    const b = buttons().find((x) => matcher.test(x.text));
    assert.ok(b, `нет кнопки ${matcher}: ${buttons().map((x) => x.text).join(', ')}`);
    return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, from, data: b.data, message: { message_id: msgId, chat: { id: CHAT }, ...extra } } });
  };
  const row = async () => store.get(CHAT);
  const act = async (from, id) => { const s = (await store.get(CHAT)).state; return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `a${upd}`, from, data: `t1|${s.short}|${s.phaseSeq}|O${id}`, message: { message_id: msgId, chat: { id: CHAT } } } }); };
  const accept = async (...who) => { for (const u of who) { const s = (await store.get(CHAT)).state; if (s.phase !== 'INTERMISSION') break; await bot.handleUpdate({ update_id: ++upd, callback_query: { id: `n${upd}`, from: u, data: `t1|${s.short}|${s.phaseSeq}|N`, message: { message_id: msgId, chat: { id: CHAT } } } }); } };
  return { accept, act, bot, calls, logs, msg, click, buttons, row, store, advance: (ms) => { t += ms; }, now: () => t };
}

test('полный рейд вдвоём: виджет отклонён, доска падает на rich, рейд доходит до хроники', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid@threadraid_gm_bot');
  assert.ok(h.calls.some((c) => c.method === 'sendWidget'), 'сначала пробуем виджет');
  assert.equal((await h.row()).board.mode, 'rich');

  await h.click(users[0], /Разбойник/);
  await h.click(users[1], /Воин/);
  // правки внутри фазы дебаунсятся: доску догоняет sweep
  h.advance(5000); await h.bot.sweep();
  assert.equal((await h.row()).state.players.length, 2);
  await h.click(users[0], /Старт/);
  let r = await h.row();
  assert.equal(r.state.phase, 'ROOM');
  assert.equal(r.state.scene.source, 'gm', 'сцена от GM (запасной пул без ключа)');

  // 3 комнаты: оба голосуют, фаза закрывается досрочно
  for (let k = 1; k <= 3; k++) {
    await h.act(users[0], 'STRIKE');
    await h.act(users[1], 'COVER');
    r = await h.row();
    assert.equal(r.state.history.length, k);
    assert.equal(r.state.phase, 'INTERMISSION', 'между раундами перерыв с итогом');
    await h.accept(users[0], users[1]);
  }
  r = await h.row();
  assert.equal(r.state.phase, 'BOSS');
  h.advance(61e3); await h.bot.sweep(); // бюджет чата за минуту потрачен: доска догоняет после паузы
  // босс: один выбирает пресет, второй молчит, раунд закрывает дедлайн через sweep
  while ((await h.row()).state.phase === 'BOSS') {
    await h.click(users[0], /Готов/);
    h.advance(3 * 60e3 + 1000);
    await h.bot.sweep();
    if ((await h.row()).state.phase === 'INTERMISSION') { h.advance(41e3); await h.bot.sweep(); } // никто не принял: перерыв закрывает таймаут
    h.advance(5000); await h.bot.sweep();
  }
  r = await h.row();
  assert.equal(r.state.phase, 'SUMMARY');
  assert.ok(['VICTORY', 'DEFEAT'].includes(r.state.outcome));
  const chronicle = h.calls.find((c) => c.method === 'sendMessage' && String(c.params.text).startsWith('📜'));
  assert.ok(chronicle, 'хроника отправлена');
  assert.equal(h.calls.filter((c) => c.method === 'sendRichMessage').length, 1, 'доска одна на весь рейд, фазы правят её на месте');
});

test('кнопки отвечают нажавшему, ошибки движка уходят в answerCallbackQuery', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[1], /Старт/);
  const ans = h.calls.filter((c) => c.method === 'answerCallbackQuery').pop();
  assert.match(ans.params.text, /лидер/);
});

test('личное меню уходит эфемерным сообщением, клик в нём правит его же', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Клирик/);
  await h.click(users[0], /Мой герой/);
  const eph = h.calls.filter((c) => c.method === 'sendMessage' && c.params.ephemeral_message_parameters).pop();
  assert.equal(eph.params.ephemeral_message_parameters.receiver_user_id, users[0].id);
  const presetBtn = eph.params.reply_markup.inline_keyboard[0].find((b) => /Ярость/.test(b.text));
  await h.bot.handleUpdate({ update_id: 999, callback_query: { id: 'x', from: users[0], data: presetBtn.callback_data, message: { message_id: 0, ephemeral_message_id: 77, chat: { id: CHAT } } } });
  assert.equal((await h.row()).state.players[0].preset, 'AGGRO');
  const edit = h.calls.find((c) => c.method === 'editEphemeralMessageText');
  assert.equal(edit.params.ephemeral_message_id, 77);
});

test('лобби без игроков отменяется по дедлайну, повторный /raid создаёт новый рейд', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  h.advance(5 * 60e3 + 1);
  await h.bot.sweep();
  assert.equal((await h.row()).state.outcome, 'CANCELLED');
  await h.msg(users[1], '/raid');
  const r = await h.row();
  assert.equal(r.state.phase, 'LOBBY');
  assert.equal(r.state.leaderId, String(users[1].id));
  assert.equal(r.board.mode, 'rich');
  assert.equal(h.calls.filter((c) => c.method === 'sendWidget').length, 2, 'на новом рейде виджет пробуется снова');
});

test('429 на правке откладывает доску, sweep её догоняет', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  h.advance(5000);
  await h.click(users[0], /Разбойник/); // правка сразу (пауза прошла)
  const edits = () => h.calls.filter((c) => c.method === 'editMessageText').length;
  assert.equal(edits(), 1);
  await h.click(users[1], /Воин/); // слишком рано: только помечаем
  assert.equal(edits(), 1);
  h.advance(4000);
  await h.bot.sweep();
  assert.equal(edits(), 2);
});

test('если виджет принят, доска живёт в виджете и обновляется editMessageWidgetData; клики приходят widget_query', async () => {
  const h = harness();
  await h.msg(users[0], '/raid');
  const r0 = await h.row();
  assert.equal(r0.board.mode, 'widget');
  const send = h.calls.find((c) => c.method === 'sendWidget');
  assert.ok(send.params.allow_queries);
  const data = `t1|${r0.state.short}|${r0.state.phaseSeq}|JB`;
  await h.bot.handleUpdate({ update_id: 1, widget_query: { id: 'w1', from: users[0], chat: { id: CHAT }, data } });
  const ans = h.calls.find((c) => c.method === 'answerWidgetQuery');
  assert.match(ans.params.data, /Разбойник/);
  h.advance(5000); await h.bot.sweep();
  const ed = h.calls.find((c) => c.method === 'editMessageWidgetData');
  assert.ok(ed && JSON.parse(ed.params.chat_data).h.length === 1);
});

test('HTML виджета укладывается в лимиты Telegram и рисует все фазы без ошибок', () => {
  const html = buildWidgetHtml();
  assert.ok(utf8Bytes(html) <= 32768);
  const z = deflateSync(Buffer.from(html), { level: 9 }).length;
  assert.ok(z <= 4096, `после zlib ${z} байт`);
  assert.ok(!html.includes('\u0000'));

  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  // Состояния всех фаз из настоящего движка
  let s = createMatch({ matchId: 'w', leaderId: '1', now: 0 });
  const states = [s];
  for (const [uid, arch] of [['1', 'BLADE'], ['2', 'SPARK'], ['3', 'GUARD']]) s = reduce(s, { type: 'JOIN', userId: uid, name: `Игрок с длинным именем ${uid}`, arch }, 1).state;
  states.push(s);
  s = reduce(s, { type: 'START', userId: '1' }, 2).state; states.push(s);
  let t = 3;
  while (s.phase !== 'SUMMARY') { s = reduce(s, { type: 'READY', userId: '1' }, t).state; for (const u of ['1', '2', '3']) s = reduce(s, s.phase === 'ROOM' ? { type: 'VOTE', userId: u, choice: 'A' } : { type: 'READY', userId: u }, t++).state; states.push(s); }

  for (const st of states) {
    const vm = buildBoardViewModel(st);
    const pd = buildWidgetPublicData(st, vm);
    assert.ok(utf8Bytes(pd) <= 1024, `public_data ${utf8Bytes(pd)}`);
    const cdJson = buildWidgetChatData(st);
    assert.ok(utf8Bytes(cdJson) <= 1024, `chat_data ${utf8Bytes(cdJson)}`);
    const clicks = [];
    const app = { innerHTML: '', querySelectorAll: () => clicks };
    const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } });
    const els = { app, c: { getContext: () => ctx, clientWidth: 340 } };
    const doc = { getElementById: (id) => els[id] ?? (els[id] = { style: {}, textContent: '', innerHTML: '' }) };
    const W = { chatData: cdJson, publicData: pd, viewer: { id: 2 }, onEvent() {}, ready() {}, request: async () => ({ result: 'ok' }) };
    new Function('window', 'document', 'setInterval', 'setTimeout', 'clearTimeout', script)({ TelegramWidget: W }, doc, () => 0, () => 0, () => {});
    if (st.phase === 'LOBBY') assert.match(app.innerHTML, /Начать рейд/);
    if (st.phase === 'ROOM' || st.phase === 'BOSS') {
      assert.match(app.innerHTML, /Действие/, `кнопка действия, фаза ${st.phase}`);
      if (st.phase === 'BOSS' && st.boss.intent) assert.match(app.innerHTML, /⚠️/);
      // «⚔️ Действие» открывает экран действий без сети
      const open = { getAttribute: () => '', className: 'rd', set disabled(v) {} };
      clicks.push(open); app.innerHTML = '';
      new Function('window', 'document', 'setInterval', 'setTimeout', 'clearTimeout', script)({ TelegramWidget: W }, doc, () => 0, () => 0, () => {});
      open.onclick();
      assert.match(app.innerHTML, /Стойка/, `экран действий, фаза ${st.phase}`);
      assert.match(app.innerHTML, /Назад/);
      if (st.phase === 'ROOM') assert.match(app.innerHTML, /data-c="O[A-Z_]+"/);
      if (st.phase === 'BOSS') assert.match(app.innerHTML, /data-c="K1"/);
      clicks.length = 0;
    }
  }
});

test('rich-доска в перерыве: итог на месте карточки раунда, кто принял, потом снова обычная доска', async () => {
  const { renderBoardRich } = await import('../core/render-rich.js');
  let s = createMatch({ matchId: 'r', leaderId: '1', now: 0 });
  const lobby = renderBoardRich(buildBoardViewModel(s));
  assert.match(lobby, /танк в тяжёлой броне/);
  s = reduce(s, { type: 'JOIN', userId: '1', name: 'Аня', arch: 'BLADE' }, 1).state;
  s = reduce(s, { type: 'JOIN', userId: '2', name: 'Борис', arch: 'GUARD' }, 1).state;
  s = reduce(s, { type: 'START', userId: '1' }, 2).state;
  s = reduce(s, { type: 'ROOM_ACT', userId: '1', act: 'STRIKE' }, 3).state;
  s = reduce(s, { type: 'ROOM_ACT', userId: '2', act: 'COVER' }, 4).state;
  assert.equal(s.phase, 'INTERMISSION');
  let html = renderBoardRich(buildBoardViewModel(s));
  const iLast = html.indexOf('Итог комнаты 1'); const iFoot = html.indexOf('<footer>'); const iBtn = html.indexOf('<tg-button');
  assert.ok(iLast >= 0 && iLast < iFoot && iFoot < iBtn, 'порядок: итог → системная строка → кнопки');
  assert.ok(!html.includes('<blockquote><i>'), 'сцены новой комнаты ещё нет');
  assert.match(html.slice(iFoot), /Дальше: Комната 2 из 3 · приняли 0\/2/);
  assert.match(html.slice(iBtn), /✅ Принять/);
  s = reduce(s, { type: 'NEXT', userId: '1' }, 5).state;
  html = renderBoardRich(buildBoardViewModel(s));
  assert.match(html, /⌛/, 'видно, кто ещё не принял');
  assert.match(html, /приняли 1\/2/);
  s = reduce(s, { type: 'NEXT', userId: '2' }, 6).state;
  html = renderBoardRich(buildBoardViewModel(s));
  assert.ok(!html.includes('Итог комнаты 1'), 'итог исчез, на месте появилась карточка комнаты');
  assert.match(html.slice(html.indexOf('<footer>')), /Комната 2 из 3 · ⏳/);
});

test('поток кликов втроём на Mac (deferBoard): ответ на клик первым, лимит чата не превышен, доска догоняет', async () => {
  let t = Date.UTC(2026, 11, 4, 16, 50);
  let msgId = 500;
  const calls = [];
  const chatCalls = []; // время вызовов, которые Telegram считает в лимит чата
  let got429 = 0;
  const api = async (method, params) => {
    calls.push({ method, params, t });
    if (method === 'sendWidget') return { ok: false, error_code: 400, description: 'INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
    if (!method.startsWith('answer')) {
      const recent = chatCalls.filter((x) => t - x < 60e3);
      if (recent.length >= 20) { got429++; return { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 8 } }; }
      chatCalls.push(t);
    }
    if (/^send/.test(method)) return { ok: true, result: { message_id: ++msgId } };
    return { ok: true, result: true };
  };
  const store = createMemoryStore();
  const bot = createBot({ api, store, now: () => t, config: { deferBoard: true } });
  const trio = [{ id: 1, first_name: 'Аня' }, { id: 2, first_name: 'Борис' }, { id: 3, first_name: 'Вера' }];
  let upd = 0;
  const tick = async (ms = 1000) => { t += ms; await bot.sweep(); };
  const press = async (from, cmd) => {
    const row = await store.get(CHAT);
    const before = calls.length;
    await bot.handleUpdate({ update_id: ++upd, callback_query: { id: `q${upd}`, from, data: `t1|${row.state.short}|${row.state.phaseSeq}|${cmd}`, message: { message_id: 1, chat: { id: CHAT } } } });
    const mine = calls.slice(before);
    const firstChat = mine.findIndex((c) => !c.method.startsWith('answer') && !c.params.ephemeral_message_parameters);
    const ans = mine.findIndex((c) => c.method === 'answerCallbackQuery');
    assert.ok(ans >= 0 && (firstChat === -1 || ans < firstChat), `ответ на клик ${cmd} ушёл не первым: ${mine.map((c) => c.method).join(',')}`);
  };
  await bot.handleUpdate({ update_id: ++upd, message: { message_id: 1, from: trio[0], chat: { id: CHAT, type: 'supergroup' }, text: '/raid' } });
  for (const [i, u] of trio.entries()) { await press(u, `J${'GBS'[i]}`); await press(u, 'M'); await press(u, 'PA'); await press(u, 'PD'); }
  await press(trio[0], 'S');
  let guard = 0;
  while ((await store.get(CHAT)).state.phase !== 'SUMMARY' && guard++ < 200) {
    const s = (await store.get(CHAT)).state;
    for (const u of trio) {
      await press(u, 'M');
      if (s.phase === 'ROOM') await press(u, 'VA'); else if (s.phase === 'INTERMISSION') await press(u, 'N'); else await press(u, 'PF');
      await tick(300);
    }
    await tick(2000);
  }
  for (let i = 0; i < 90; i++) await tick(1000); // дать доске и хронике дойти
  const r = await store.get(CHAT);
  assert.equal(r.state.phase, 'SUMMARY');
  assert.equal(got429, 0, 'бот сам держится в лимите, Telegram не отвечает 429');
  assert.equal(r.board.dirty, false, 'последняя доска отрисована');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && String(c.params.text).startsWith('📜')), 'хроника отправлена');
  const sends = calls.filter((c) => c.method === 'sendRichMessage').length;
  assert.equal(sends, 1, 'доска правится на месте');
});

test('закрепление доски: pinChatMessage без уведомления, отказ прав обрабатывается один раз', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  const pin = h.calls.find((c) => c.method === 'pinChatMessage');
  assert.ok(pin, 'доска закреплена');
  assert.equal(pin.params.disable_notification, true);
  assert.equal((await h.row()).board.pin, 'ok');

  const d = harness({ fail: { sendWidget: 400, pinChatMessage: 400 } });
  await d.msg(users[0], '/raid');
  assert.equal((await d.row()).board.pin, 'denied');
  d.advance(5000); await d.bot.sweep();
  assert.equal(d.calls.filter((c) => c.method === 'pinChatMessage').length, 1, 'не долбим повторно');
  const hints = d.calls.filter((c) => c.method === 'sendMessage' && /Закреплять сообщения/.test(c.params.text || ''));
  assert.equal(hints.length, 1, 'подсказка про права ровно одна');
});

test('смена фазы: баннер отдельным сообщением, затем он удаляется', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Разбойник/);
  await h.click(users[0], /Старт/);
  const banner = h.calls.find((c) => c.method === 'sendMessage' && /Комната 1 из 3/.test(c.params.text || ''));
  assert.ok(banner, 'баннер комнаты 1');
  assert.equal((await h.row()).meta.bannerMsgs[0].id > 0, true);
  h.advance(6000); await h.bot.sweep();
  assert.ok(h.calls.some((c) => c.method === 'deleteMessage'), 'баннер старта удалён за ~5,5 с');
  assert.equal((await h.row()).meta.bannerMsgs.length, 0);
});

test('«Мой герой»: кнопка Закрыть удаляет меню, повторное открытие заменяет, фаза чистит старое', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Клирик/);
  await h.click(users[0], /Мой герой/);
  const eph1 = h.calls.filter((c) => c.method === 'sendMessage' && c.params.ephemeral_message_parameters).pop();
  const flat = eph1.params.reply_markup.inline_keyboard.flat();
  const closeBtn = flat.find((b) => /Закрыть/.test(b.text));
  assert.ok(closeBtn, 'есть кнопка Закрыть');
  const id1 = (await h.row()).meta.eph[users[0].id].id;
  // повторное открытие: старое удаляется
  await h.click(users[0], /Мой герой/);
  const id2 = (await h.row()).meta.eph[users[0].id].id;
  assert.notEqual(id1, id2);
  assert.ok(h.calls.some((c) => c.method === 'deleteEphemeralMessage' && c.params.ephemeral_message_id === id1), 'прошлое меню заменено');
  // закрыть
  const closeBtn2 = h.calls.filter((c) => c.method === 'sendMessage' && c.params.ephemeral_message_parameters).pop().params.reply_markup.inline_keyboard.flat().find((b) => /Закрыть/.test(b.text));
  await h.bot.handleUpdate({ update_id: 777, callback_query: { id: 'c', from: users[0], data: closeBtn2.callback_data, message: { message_id: 0, ephemeral_message_id: id2, chat: { id: CHAT } } } });
  assert.ok(h.calls.some((c) => c.method === 'deleteEphemeralMessage' && c.params.ephemeral_message_id === id2), 'закрыто по кнопке');
  assert.equal((await h.row()).meta.eph[users[0].id], undefined);
  // автоудаление по смене фазы
  await h.click(users[0], /Мой герой/);
  const id3 = (await h.row()).meta.eph[users[0].id].id;
  await h.click(users[0], /Старт/);
  await h.bot.sweep();
  assert.ok(h.calls.some((c) => c.method === 'deleteEphemeralMessage' && c.params.ephemeral_message_id === id3), 'меню убрано при смене фазы');
});

test('итог раунда: доска сама становится итогом, все принимают, новая комната появляется на её месте, лишних карточек нет', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Разбойник/);
  await h.click(users[1], /Воин/);
  await h.click(users[0], /Старт/);
  await h.act(users[0], 'STRIKE');
  await h.act(users[1], 'COVER');
  const boardHtml = () => h.calls.filter((c) => c.method === 'sendRichMessage' || c.method === 'editMessageText').at(-1).params.rich_message.html;
  assert.match(boardHtml(), /Итог комнаты 1/, 'доска показывает итог');
  assert.match(boardHtml(), /✅ Принять/);
  assert.ok(!h.calls.some((c) => c.method === 'sendMessage' && /Итог комнаты 1/.test(c.params.text || '')), 'отдельной карточки итога нет');
  await h.accept(users[0]);
  h.advance(5000); await h.bot.sweep();
  assert.match(boardHtml(), /приняли 1\/2/);
  await h.accept(users[1]);
  assert.equal((await h.row()).state.phase, 'ROOM');
  assert.ok(!/Итог комнаты 1/.test(boardHtml()), 'итог исчез');
  const banner = h.calls.filter((c) => c.method === 'sendMessage' && /Комната 2 из 3/.test(c.params.text || '')).at(-1);
  assert.ok(banner, 'короткий баннер ради уведомления о новой комнате');
  // в комнате и в бою: кнопка «📜 Итог» открывает всплывашку ≤200 символов
  const b = [...boardHtml().matchAll(/data="([^"]+)">([^<]+)</g)].find((m) => /Итог/.test(m[2]));
  assert.ok(b, 'кнопка «📜 Итог» на доске комнаты');
  await h.bot.handleUpdate({ update_id: 9001, callback_query: { id: 'alert1', from: users[1], data: b[1].replace(/&amp;/g, '&'), message: { message_id: 1, chat: { id: CHAT } } } });
  const ans = h.calls.filter((c) => c.method === 'answerCallbackQuery' && c.params.callback_query_id === 'alert1').pop();
  assert.equal(ans.params.show_alert, true);
  assert.ok(ans.params.text.length <= 200 && /Итог комнаты 1/.test(ans.params.text));
});

test('перерыв: AFK не держит игру, таймаут открывает следующую комнату ленивым дедлайном', async () => {
  const h = harness({ fail: { sendWidget: 400 } });
  await h.msg(users[0], '/raid');
  await h.click(users[0], /Разбойник/);
  await h.click(users[1], /Воин/);
  await h.click(users[0], /Старт/);
  await h.act(users[0], 'STRIKE');
  await h.act(users[1], 'COVER');
  await h.accept(users[0]);
  assert.equal((await h.row()).state.phase, 'INTERMISSION');
  h.advance(41e3); await h.bot.sweep();
  assert.equal((await h.row()).state.phase, 'ROOM');
  assert.equal((await h.row()).state.step, 2);
});

test('rich-доска повторяет порядок виджета: враги и HP, отряд, знамение, одна кнопка «Действие», без списков стоек и вариантов', async () => {
  const { renderBoardRich } = await import('../core/render-rich.js');
  let s = createMatch({ matchId: 'ux', leaderId: '1', now: 0 });
  for (const [u, a] of [['1', 'GUARD'], ['2', 'BLADE'], ['3', 'SPARK'], ['4', 'GUARD']]) s = reduce(s, { type: 'JOIN', userId: u, name: `Игрок${u}`, arch: a }, 1).state;
  s = reduce(s, { type: 'START', userId: '1' }, 2).state;
  let html = renderBoardRich(buildBoardViewModel(s));
  assert.match(html, /×4/, 'враги комнаты с числом');
  assert.ok(html.indexOf('<table') < html.indexOf('<blockquote><i>'), 'отряд выше текста сцены');
  assert.match(html, /⚔️ Действие/);
  assert.doesNotMatch(html, /Куда идём|Стойки/);
  let g = 0;
  while (s.phase !== 'BOSS' && g++ < 30) for (const u of ['1', '2', '3', '4']) s = reduce(s, s.phase === 'ROOM' ? { type: 'ROOM_ACT', userId: u, act: 'STRIKE' } : { type: 'NEXT', userId: u }, 3).state;
  html = renderBoardRich(buildBoardViewModel(s));
  assert.match(html, /🦴[^<]*: ▰+ 30 · ▰+ 30/, 'HP каждого слуги');
  assert.ok(html.indexOf('<table') < html.indexOf('⚠️'), 'знамение под отрядом');
  assert.match(html, /«✅ Готов»/);
});
