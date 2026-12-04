// Ядро бота ThreadRaid. Не знает, где запущено: никаких таймеров, файлов, process и npm.
// Всё внешнее приходит через deps, поэтому один и тот же код работает
// в адаптере long polling на Mac и в хендлерах Telegram Serverless (tgcloud).
//
//   const bot = createBot({ api, store, now, gm, log, config });
//   await bot.handleUpdate(update);   // на каждый апдейт (внутри сначала ленивый sweep)
//   await bot.sweep();                // дедлайны и отложенные перерисовки; на Mac ещё и по интервалу
//
// api(method, params) -> Promise<{ok, result?, error_code?, description?, parameters?}>, не бросает.
import {
  createMatch, reduce, checkDeadlines, buildBoardViewModel, buildPersonalViewModel,
  renderBoardHtml, renderPersonalHtml, buttonToAction, decodeButton, ERRORS, content,
} from '../../engine/src/index.js';
import { getGMAction, getEpilogue, renderChronicle, warmupGM } from '../../gm/index.js';
import { renderBoardRich } from './render-rich.js';
import { buildWidgetHtml, buildWidgetPublicData, buildWidgetChatData, WIDGET_SIZE } from '../widget/widget.js';

export const DEFAULT_CONFIG = Object.freeze({
  /** Порядок попыток для доски: widget → rich → html. Первый, что сработал в чате, запоминается. */
  boardModes: ['widget', 'rich', 'html'],
  /** Не чаще одной правки доски за это время (лимит Telegram ≈20 отправок и правок в минуту на чат). */
  editGapMs: 4000,
  tzOffsetMin: 180,
  sweepLimit: 20,
});

const ACK = {
  JOIN: (a) => { const x = content.ARCHETYPES[a.arch]; return `Ты в отряде: ${x.emoji} ${x.label}, ${x.desc}. ${x.passive}`; },
  LEAVE: () => 'Ты вышел из отряда',
  START: () => 'Рейд начинается!',
  CANCEL: () => 'Рейд отменён',
  PRESET: (a) => { const x = content.PRESETS[a.preset]; return `Стойка ${x.emoji} ${x.label}: ${x.desc} (${x.hint})`; },
  VOTE: (a) => `Голос за ${a.choice} принят`,
  READY: () => 'Оставляешь стойку, ждём остальных',
};

const HELP = [
  '⚔️ ThreadRaid: кооперативный рейд прямо в чате.',
  '',
  '/raid — собрать отряд (фазы по 3 минуты)',
  '/raid daily — медленный рейд, фазы по 2 часа',
  '/board — прислать доску заново',
  '/cancel — отменить рейд (только лидер)',
  '',
  'Как играть: выбери класс на доске (⚔️ Воин, 🗡 Разбойник, ✨ Клирик). Лидер жмёт «Старт».',
  'В трёх комнатах голосуйте за вариант A или B. Потом бой с Королём-личом: он заранее показывает,',
  'что готовит, и правильная стойка (🔥 Ярость, 🛡 Защита, 🎯 Прицел) даёт бонус.',
  'Кнопка «⚙️ Мой герой» открывает личное меню, его видишь только ты.',
].join('\n');

export function createBot(deps) {
  const { api, store } = deps;
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? (() => {});
  const cfg = { ...DEFAULT_CONFIG, ...(deps.config || {}) };
  const gmOpts = { apiKey: deps.gm?.apiKey, fetch: deps.gm?.fetch, disabled: !deps.gm?.apiKey, log: (e) => log(e) };
  let widgetHtml = null;
  const widget = () => (widgetHtml ??= buildWidgetHtml());

  // ------------------------------------------------------------ входная точка

  async function handleUpdate(u) {
    await sweep();
    try {
      if (u.message?.text) return await onMessage(u.message);
      if (u.callback_query) return await onCallback(u.callback_query);
      if (u.widget_query) return await onWidgetQuery(u.widget_query);
    } catch (e) {
      log({ event: 'handler_error', error: String(e?.stack || e) });
    }
  }

  /** Ленивые дедлайны и отложенные правки доски. Безопасно вызывать сколько угодно часто. */
  async function sweep() {
    const t = now();
    let due = [];
    try { due = await store.listDue(t, cfg.sweepLimit); } catch (e) { log({ event: 'sweep_error', error: String(e) }); return; }
    for (const row of due) {
      try {
        const dl = checkDeadlines(row.state, t);
        if (dl.changed) await commit(row, dl.state, dl.events);
        else if (row.board?.dirty) { await flushBoard(row, true); await save(row); }
        else await save(row); // пересчитать wakeAt
      } catch (e) { log({ event: 'sweep_row_error', chatId: row.chatId, error: String(e?.stack || e) }); }
    }
  }

  // ------------------------------------------------------------ команды

  async function onMessage(m) {
    const [rawCmd, arg] = m.text.trim().split(/\s+/);
    if (!rawCmd.startsWith('/')) return;
    const [cmd, at] = rawCmd.slice(1).split('@');
    if (at && deps.botUsername && at.toLowerCase() !== deps.botUsername.toLowerCase()) return;
    const chatId = m.chat.id;
    switch (cmd.toLowerCase()) {
      case 'start': case 'help':
        return say(chatId, m.chat.type === 'private'
          ? `${HELP}\n\nДобавь меня в группу с друзьями и напиши там /raid. Можно и тут, в одиночку.`
          : HELP);
      case 'raid': return cmdRaid(m, (arg || '').toLowerCase() === 'daily' ? 'DAILY' : 'FAST');
      case 'board': {
        const row = await store.get(chatId);
        if (!row) return say(chatId, 'Рейда ещё не было. Начни: /raid');
        await postBoard(row);
        return save(row);
      }
      case 'cancel': {
        const row = await store.get(chatId);
        if (!row || row.state.phase === 'SUMMARY') return say(chatId, 'Сейчас нет активного рейда.');
        const res = reduce(row.state, { type: 'CANCEL', userId: String(m.from.id) }, now());
        if (res.error) return say(chatId, res.error.message);
        return commit(row, res.state, res.events);
      }
      default:
    }
  }

  async function cmdRaid(m, mode) {
    const chatId = m.chat.id;
    const existing = await store.get(chatId);
    if (existing && existing.state.phase !== 'SUMMARY') {
      await say(chatId, 'Рейд уже идёт, вот доска 👇');
      await postBoard(existing);
      return save(existing);
    }
    const t = now();
    const state = createMatch({ matchId: `${chatId}:${t}`, chatId, leaderId: String(m.from.id), mode, now: t });
    const row = {
      chatId: String(chatId), chatType: m.chat.type, state,
      meta: { voters: [], lastVoters: [], recentTitles: [], recentSceneIds: [], gm: [] },
      // режим доски выбираем заново на каждый рейд: так виджет включится сам, когда Telegram его разрешит
      board: { mode: null, msgId: null, dirty: false, editedAt: 0, retryAt: 0, failed: [] },
      wakeAt: null,
    };
    log({ event: 'match_created', chatId: String(chatId), mode, short: state.short });
    if (!gmOpts.disabled) warmupGM(gmOpts).catch(() => {});
    await postBoard(row);
    await save(row);
  }

  // ------------------------------------------------------------ кнопки

  /** Общая обработка нажатия (callback_query и widget_query). reply(text, {alert}) отвечает нажавшему. */
  async function onButton({ data, from, chatId, reply, ephemeral }) {
    const d = decodeButton(data);
    if (!d) return reply('Кнопка не распознана');
    let row = chatId != null ? await store.get(chatId) : null;
    if (!row || row.state.short !== d.short) row = await store.findByShort(d.short);
    if (!row) return reply('Этот рейд уже не найден. Начни новый: /raid');

    const parsed = buttonToAction(data, from, row.state);
    if (parsed.error) return reply(ERRORS[parsed.error] ?? 'Ошибка');
    if (parsed.ui === 'MENU') return { ui: 'MENU', row };
    if (parsed.ui === 'TOP') return reply(squadText(row.state), { alert: true });

    const res = reduce(row.state, parsed.action, now());
    if (res.error) {
      await reply(res.error.message);
      if (res.state !== row.state) await commit(row, res.state, res.events);
      return null;
    }
    await reply(ACK[parsed.action.type]?.(parsed.action) ?? 'Принято');
    await commit(row, res.state, res.events);
    if (ephemeral) await refreshEphemeral(row, from.id, ephemeral);
    return null;
  }

  async function onCallback(q) {
    const chatId = q.message?.chat?.id ?? null;
    const ephemeralId = q.message?.ephemeral_message_id ?? null;
    let answered = false;
    const reply = async (text, o = {}) => {
      answered = true;
      return api('answerCallbackQuery', { callback_query_id: q.id, text: String(text).slice(0, 200), show_alert: !!o.alert });
    };
    const ui = await onButton({ data: q.data, from: q.from, chatId, reply, ephemeral: ephemeralId && chatId ? { chatId, id: ephemeralId } : null });
    if (ui?.ui === 'MENU') {
      await sendPersonal(ui.row, q);
      answered = true;
    }
    if (!answered) await api('answerCallbackQuery', { callback_query_id: q.id });
  }

  async function onWidgetQuery(w) {
    let answered = false;
    const reply = async (text) => {
      answered = true;
      return api('answerWidgetQuery', { widget_query_id: w.id, data: String(text).slice(0, 300) });
    };
    const ui = await onButton({ data: w.data, from: w.from, chatId: w.chat?.id ?? null, reply });
    if (ui?.ui === 'MENU') await reply(personalText(ui.row.state, w.from.id));
    else if (!answered) await reply('Принято');
  }

  // ------------------------------------------------------------ личное меню (эфемерное)

  function personalText(state, userId) {
    return buildPersonalViewModel(state, userId).lines.join('\n');
  }

  async function sendPersonal(row, q) {
    const pvm = buildPersonalViewModel(row.state, q.from.id);
    const msg = renderPersonalHtml(pvm);
    const r = await api('sendMessage', {
      chat_id: row.chatId, ...msg,
      ephemeral_message_parameters: { receiver_user_id: q.from.id, callback_query_id: q.id },
    });
    if (r.ok) return api('answerCallbackQuery', { callback_query_id: q.id });
    log({ event: 'ephemeral_failed', code: r.error_code, description: r.description });
    if (row.chatType === 'private') {
      await api('answerCallbackQuery', { callback_query_id: q.id });
      return api('sendMessage', { chat_id: row.chatId, ...msg });
    }
    return api('answerCallbackQuery', { callback_query_id: q.id, text: pvm.lines.join('\n').slice(0, 200), show_alert: true });
  }

  async function refreshEphemeral(row, userId, eph) {
    const fresh = await store.get(row.chatId);
    if (!fresh) return;
    const msg = renderPersonalHtml(buildPersonalViewModel(fresh.state, userId));
    const r = await api('editEphemeralMessageText', {
      chat_id: eph.chatId, ephemeral_message_id: eph.id, receiver_user_id: userId, ...msg,
    });
    if (!r.ok && !/not modified/i.test(r.description || '')) log({ event: 'ephemeral_edit_failed', code: r.error_code, description: r.description });
  }

  function squadText(s) {
    if (!s.players.length) return 'Отряд пуст';
    const lines = s.players.map((p) => {
      const a = content.ARCHETYPES[p.arch];
      return `${a.emoji} ${p.name}${p.id === s.leaderId ? ' 👑' : ''}: ${p.hp}/${p.maxHp}, урон ${p.stats.dmg}`;
    });
    return lines.join('\n').slice(0, 200);
  }

  // ------------------------------------------------------------ применение нового состояния

  async function commit(row, newState, events) {
    const old = row.state;
    row.state = newState;
    trackMeta(row, events);
    const opened = [...events].reverse().find((e) => e.type === 'PHASE_OPENED' && e.needsGmScene && e.phaseSeq === newState.phaseSeq);
    if (opened) await applyGm(row);
    const phaseChanged = row.state.phaseSeq !== old.phaseSeq;
    const ended = events.find((e) => e.type === 'MATCH_ENDED');
    if (phaseChanged) {
      log({ event: 'phase', chatId: row.chatId, phase: row.state.phase, step: row.state.step, by: events.some((e) => e.type === 'DEADLINE') ? 'deadline' : 'players' });
      await postBoard(row);
    } else {
      row.board.dirty = true;
      await flushBoard(row, false);
    }
    await save(row);
    if (ended) await sendChronicle(row);
  }

  function trackMeta(row, events) {
    const m = row.meta;
    for (const e of events) {
      if (e.type === 'VOTED' && !m.voters.includes(e.userId)) m.voters.push(e.userId);
      if (e.type === 'ROOM_RESOLVED') { m.lastVoters = m.voters; m.voters = []; }
      if (e.type === 'BOSS_ROUND_RESOLVED') { m.lastVoters = []; m.voters = []; }
    }
  }

  async function applyGm(row) {
    const s = row.state;
    const report = s.lastResult?.report ?? null;
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const ctx = {
      next: s.phase === 'BOSS' ? { phase: 'BOSS', step: s.step, intent: s.boss?.intent } : { phase: 'ROOM', step: s.step },
      party: s.players.map((p) => ({ user_id: p.id, archetype: p.arch, preset: p.preset, hp: p.hp, max_hp: p.maxHp })),
      names,
      voters: report?.phase === 'ROOM' ? row.meta.lastVoters : undefined,
      match_id: s.matchId,
      phaseSeq: s.phaseSeq,
      boss_name: s.boss?.name ?? content.BOSS.name,
      boss_hp_pct: s.boss ? Math.round((100 * s.boss.hp) / s.boss.maxHp) : undefined,
      recent_modifiers: s.history.map((r) => r.modifier_id).slice(-3),
      recent_titles: row.meta.recentTitles,
      recent_scene_ids: row.meta.recentSceneIds,
    };
    let action;
    try { action = await getGMAction(report, ctx, gmOpts); } catch (e) { log({ event: 'gm_error', error: String(e) }); return; }
    const res = reduce(row.state, action, now());
    log({ event: 'gm', chatId: row.chatId, phase: s.phase, step: s.step, source: action.meta?.source, ms: action.meta?.ms, error: action.meta?.error, applied: !res.error });
    if (res.error) return;
    row.state = res.state;
    row.meta.recentTitles = [...row.meta.recentTitles, action.scene.title].slice(-6);
    if (action.scene.scene_id) row.meta.recentSceneIds = [...row.meta.recentSceneIds, action.scene.scene_id].slice(-12);
  }

  async function sendChronicle(row) {
    const s = row.state;
    if (s.outcome === 'CANCELLED' && !s.history.length) return;
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const ctx = { names, outcome: s.outcome, match_id: s.matchId, boss_name: s.boss?.name ?? content.BOSS.name };
    let epilogue;
    try { epilogue = (await getEpilogue(s.history, ctx, gmOpts)).epilogue; } catch { /* шаблон */ }
    const text = renderChronicle(s.history, { ...ctx, epilogue });
    await say(row.chatId, `📜 ${text}`);
  }

  // ------------------------------------------------------------ доска

  function renderFor(mode, row) {
    const vm = buildBoardViewModel(row.state);
    if (mode === 'widget') {
      return {
        send: ['sendWidget', {
          chat_id: row.chatId, html: widget(), height: WIDGET_SIZE.height, allow_queries: true,
          chat_data: buildWidgetChatData(row.state), public_data: buildWidgetPublicData(row.state, vm),
        }],
        edit: (msgId) => ['editMessageWidgetData', {
          chat_id: row.chatId, message_id: msgId,
          chat_data: buildWidgetChatData(row.state), public_data: buildWidgetPublicData(row.state, vm),
        }],
      };
    }
    if (mode === 'rich') {
      const html = renderBoardRich(vm, { tzOffsetMin: cfg.tzOffsetMin });
      return {
        send: ['sendRichMessage', { chat_id: row.chatId, rich_message: { html } }],
        edit: (msgId) => ['editMessageText', { chat_id: row.chatId, message_id: msgId, rich_message: { html } }],
      };
    }
    const msg = renderBoardHtml(vm, { tzOffsetMin: cfg.tzOffsetMin });
    return {
      send: ['sendMessage', { chat_id: row.chatId, ...msg }],
      edit: (msgId) => ['editMessageText', { chat_id: row.chatId, message_id: msgId, ...msg }],
    };
  }

  /** Новая доска внизу чата (смена фазы, /raid, /board). Старую удаляем, её кнопки и так устарели. */
  async function postBoard(row) {
    const b = row.board;
    const modes = b.mode ? [b.mode, ...cfg.boardModes.filter((x) => x !== b.mode)] : cfg.boardModes.filter((x) => !b.failed.includes(x));
    const oldId = b.msgId;
    for (const mode of modes) {
      const r = await api(...renderFor(mode, row).send);
      if (r.ok) {
        if (b.mode !== mode) log({ event: 'board_mode', chatId: row.chatId, mode });
        Object.assign(b, { mode, msgId: r.result.message_id, dirty: false, editedAt: now(), retryAt: 0 });
        if (oldId && oldId !== b.msgId) await api('deleteMessage', { chat_id: row.chatId, message_id: oldId });
        return true;
      }
      if (r.error_code === 429) { // лимит чата: попробуем позже тем же режимом
        Object.assign(b, { dirty: true, retryAt: now() + (r.parameters?.retry_after ?? 5) * 1000, pendingNew: true });
        log({ event: 'board_429', chatId: row.chatId, retry_after: r.parameters?.retry_after });
        return false;
      }
      log({ event: 'board_mode_failed', chatId: row.chatId, mode, code: r.error_code, description: r.description });
      if (!b.failed.includes(mode)) b.failed.push(mode);
      if (b.mode === mode) b.mode = null;
    }
    return false;
  }

  /** Правка текущей доски не чаще editGapMs. force — из sweep, когда пауза уже прошла. */
  async function flushBoard(row, force) {
    const b = row.board;
    if (!b.dirty) return;
    const t = now();
    if (t < b.retryAt) return;
    if (b.pendingNew || !b.msgId) { b.pendingNew = false; await postBoard(row); return; }
    if (!force && t - b.editedAt < cfg.editGapMs) return; // разбудит sweep
    const r = await api(...renderFor(b.mode, row).edit(b.msgId));
    if (r.ok || /not modified/i.test(r.description || '')) {
      Object.assign(b, { dirty: false, editedAt: t, retryAt: 0 });
    } else if (r.error_code === 429) {
      b.retryAt = t + (r.parameters?.retry_after ?? 5) * 1000;
    } else {
      log({ event: 'board_edit_failed', chatId: row.chatId, code: r.error_code, description: r.description });
      await postBoard(row); // сообщение удалили или правка невозможна: шлём новую
    }
  }

  // ------------------------------------------------------------ хранилище

  function wakeAt(row) {
    const ts = [];
    if (row.state.phase !== 'SUMMARY') ts.push(row.state.deadline);
    if (row.board.dirty) ts.push(Math.max(row.board.retryAt || 0, (row.board.editedAt || 0) + cfg.editGapMs));
    return ts.length ? Math.min(...ts) : null;
  }

  async function save(row) {
    row.wakeAt = wakeAt(row);
    await store.put(row);
  }

  async function say(chatId, text) {
    return api('sendMessage', { chat_id: chatId, text });
  }

  return { handleUpdate, sweep, _commit: commit };
}

export const COMMANDS = [
  { command: 'raid', description: 'Собрать отряд и начать рейд' },
  { command: 'board', description: 'Прислать доску рейда заново' },
  { command: 'cancel', description: 'Отменить рейд (лидер)' },
  { command: 'help', description: 'Как играть' },
];
