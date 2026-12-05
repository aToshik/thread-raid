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
  renderBoardHtml, renderPersonalHtml, buttonToAction, decodeButton, ERRORS, content, storyContext, ARCS,
  applyRaidResult, newProfile, grantPremium, itemName,
} from '../../engine/src/index.js';
import { heroStep, heroKeyboard } from './hero-menu.js';
import { getGMAction, getEpilogue, renderChronicle, warmupGM, getBait } from '../../gm/index.js';
import {
  newDaily, isValidTz, dayKey, dayNumber, daySeed, nextMidnight, currentStreak, applyResult,
  shouldStart, raidBonus, buildCard, DEFAULT_TZ, BONUS_HP_PCT,
} from './daily.js';
import { renderBoardRich } from './render-rich.js';
import { buildWidgetHtml, buildWidgetPublicData, buildWidgetChatData, WIDGET_SIZE } from '../widget/widget.js';

export const DEFAULT_CONFIG = Object.freeze({
  /** Порядок попыток для доски: widget → rich → html. Первый, что сработал в чате, запоминается. */
  boardModes: ['widget', 'rich', 'html'],
  /** Не чаще одной правки доски за это время (лимит Telegram ≈20 отправок и правок в минуту на чат). */
  editGapMs: 4000,
  /** Сколько вызовов в минуту бот сам себе разрешает в одном чате (у Telegram около 20). */
  chatBudget: 18,
  /** Запас из бюджета под личные меню игроков: доска его не трогает. */
  reserve: 6,
  /** true: доску рисует только sweep (Mac, есть интервал); false: сразу после ответа на клик (Serverless). */
  deferBoard: false,
  tzOffsetMin: 180,
  sweepLimit: 20,
  /** Баннер смены фазы: сколько висит, и сколько доска ждёт после него (только где есть интервал, deferBoard). */
  bannerTtlMs: 5500,
  bannerHoldMs: 2500,
  /** Подкол Мастера отдельным постом: читается пару ритмов и сам удаляется. */
  baitTtlMs: 45e3,
  /** Личное меню игрока удаляется само через это время или при смене фазы. */
  ephTtlMs: 120e3,
});

const escHtml = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Короткий баннер при открытии комнаты или раунда: нужен ради уведомления, через несколько секунд удаляется.
 * Итог раунда сюда не входит: его показывает сама доска в перерыве (фаза INTERMISSION). null — баннер не нужен.
 */
export function phaseBanner(s) {
  if (s.phase !== 'ROOM' && s.phase !== 'BOSS') return null;
  const next = s.phase === 'ROOM'
    ? `🚪 Комната ${s.step} из ${s.rooms ?? content.LIMITS.rooms}`
    : `💀 Босс · раунд ${s.step} из ${s.bossRounds ?? content.LIMITS.bossRounds}`;
  const title = s.scene?.title ? `\n«${escHtml(s.scene.title)}»` : '';
  return { text: `${s.lastResult ? '' : '⚔️ Рейд начался!\n\n'}<b>${next}</b>${title}`, ttl: 'short' };
}

/** Текст всплывашки «📜 Итог»: помещается в 200 символов. */
export function lastResultAlert(s) {
  const vm = buildBoardViewModel(s);
  if (!vm.last) return 'Итогов ещё нет';
  const out = [vm.last.title];
  for (const l of vm.last.lines) { if (out.join('\n').length + l.length + 1 > 195) break; out.push(l); }
  return out.join('\n').slice(0, 200);
}

/** Короткий хэш строки, чтобы не слать правку с тем же содержимым. */
function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

const ACK = {
  JOIN: (a) => { const x = content.ARCHETYPES[a.arch]; return `Ты в отряде: ${x.emoji} ${x.label}, ${x.desc}. ${x.passive}`; },
  LEAVE: () => 'Ты вышел из отряда',
  START: () => 'Рейд начинается!',
  NEXT: () => 'Принято. Ждём остальных',
  CANCEL: () => 'Рейд отменён',
  PRESET: (a) => { const x = content.PRESETS[a.preset]; return `Стойка ${x.emoji} ${x.label}: ${x.desc} (${x.hint})`; },
  VOTE: () => 'Выбор принят',
  ROOM_ACT: (a, st) => { const x = content.sceneActions(st?.scene?.acts).find((y) => y.id === a.act) ?? content.ROOM_ACTIONS[a.act]; return `Ты: ${x.emoji} ${x.label}`; },
  READY: () => 'Готов! Ждём остальных',
  SKILL: (a) => {
    if (a.slot === '0') return 'Приём не берёшь в этом раунде';
    return 'Приём выбран, он отдохнёт раунд после боя';
  },
  TARGET: (a) => { const x = content.TARGETS[a.target]; return `Цель: ${x.emoji} ${x.label}`; },
};

const HELP = [
  '⚔️ ThreadRaid: кооперативный рейд прямо в чате.',
  '',
  '/raid — собрать отряд (фазы по 3 минуты)',
  '/raid daily — медленный рейд, фазы по 2 часа',
  '/daily — вылазка дня: одна на чат в сутки, общий сид, карточка результата и серия',
  '/streak — серия и рекорд чата',
  '/hero — твой герой: уровень, перки, сумка, лавка (в личке с ботом)',
  '/board — прислать доску заново',
  '/cancel — отменить рейд (только лидер)',
  '',
  'Как играть: выбери класс на доске (⚔️ Воин, 🗡 Разбойник, ✨ Клирик). Лидер жмёт «Старт».',
  'В трёх комнатах голосуйте за вариант A или B. Потом бой с Королём-личом: читай намёки в описании,',
  'выбирай стойку, приём класса (после него он отдыхает раунд) и цель: босс или его слуги.',
  'Кнопки «⚙️ Мой герой» и «⚙️ Мой ход» открывают личное меню, его видишь только ты, закрывается крестиком.',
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
    // Сначала сам апдейт: ответ на клик должен уйти за пару секунд, иначе Telegram его отклонит.
    // Просроченные фазы и отложенные доски догоняем после ответа.
    try {
      if (u.pre_checkout_query) await api('answerPreCheckoutQuery', { pre_checkout_query_id: u.pre_checkout_query.id, ok: true });
      else if (u.message?.successful_payment) await onPayment(u.message);
      else if (u.message?.pinned_message) await onPinnedService(u.message);
      else if (u.message?.text) await onMessage(u.message);
      else if (u.callback_query) await onCallback(u.callback_query);
      else if (u.widget_query) await onWidgetQuery(u.widget_query);
    } catch (e) {
      log({ event: 'handler_error', error: String(e?.stack || e) });
    }
    // Новый день стартует лениво: первое живое сообщение в чате после полуночи запускает вылазку
    try {
      const m = u.message;
      if (m && m.from && !m.from.is_bot && m.chat) {
        const row = await store.get(m.chat.id);
        if (row?.daily?.enabled) {
          row.daily.lastLeader = String(m.from.id);
          if (!shouldStart(row, now())) await save(row); else await maybeStartDaily(row, m.from.id);
        }
      }
    } catch (e) {
      log({ event: 'daily_error', error: String(e?.stack || e) });
    }
    await sweep();
  }

  /** Ленивые дедлайны и отложенные правки доски. Безопасно вызывать сколько угодно часто. */
  async function sweep() {
    const t = now();
    let due = [];
    try { due = await store.listDue(t, cfg.sweepLimit); } catch (e) { log({ event: 'sweep_error', error: String(e) }); return; }
    for (const row of due) {
      try {
        const dl = checkDeadlines(row.state, t);
        if (dl.changed) await commit(row, dl.state, dl.events, { inline: false });
        await flushBoard(row);
        await cleanup(row);
        await save(row);
        if (shouldStart(row, t)) await maybeStartDaily(row);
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
      case 'daily': case 'sortie': return cmdDaily(m, m.text.trim().split(/\s+/).slice(1));
      case 'streak': return cmdStreak(m);
      case 'hero': return cmdHero(m);
      case 'board': {
        const row = await store.get(chatId);
        if (!row) return say(chatId, 'Рейда ещё не было. Начни: /raid');
        await resendBoard(row);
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

  function emptyBoard() {
    // режим доски выбираем заново на каждый рейд: так виджет включится сам, когда Telegram его разрешит
    return { mode: null, msgId: null, dirty: true, force: true, hash: null, editedAt: 0, retryAt: 0, failed: [], sent: [], pin: 'pending', holdUntil: 0 };
  }

  /** Новая строка чата с матчем. daily (серия, часовой пояс) переходит от прошлого рейда. */
  async function newMatchRow(existing, chatId, chatType, leaderId, matchOpts) {
    const t = now();
    if (existing?.board.pin === 'ok' && existing.board.msgId) {
      await api('unpinChatMessage', { chat_id: chatId, message_id: existing.board.msgId }); // старая итоговая доска
    }
    const state = createMatch({ matchId: `${chatId}:${t}`, chatId, leaderId: String(leaderId), now: t, ...matchOpts });
    const row = {
      chatId: String(chatId), chatType, state,
      meta: { voters: [], lastVoters: [], recentTitles: [], recentSceneIds: [], gm: [], eph: {}, banner: null, bannerMsg: null, baitSeq: 0, baitedLow: {} },
      board: emptyBoard(),
      outbox: [],
      wakeAt: null,
    };
    if (existing?.daily) row.daily = existing.daily;
    log({ event: 'match_created', chatId: String(chatId), mode: state.mode, short: state.short });
    if (!gmOpts.disabled) warmupGM(gmOpts).catch(() => {});
    return row;
  }

  async function cmdRaid(m, mode) {
    const chatId = m.chat.id;
    const existing = await store.get(chatId);
    if (existing && existing.state.phase === 'LOBBY' && existing.state.daily) {
      // вылазку дня запускает первое сообщение дня, и она не должна мешать обычному рейду: пока в лобби, уступает
      const c = reduce(existing.state, { type: 'CANCEL', userId: existing.state.leaderId }, now());
      if (!c.error) {
        existing.state = c.state;
        if (existing.daily) existing.daily = { ...existing.daily, lastDay: existing.daily.prevDay ?? null };
        log({ event: 'sortie_yielded', chatId: String(chatId) });
      }
    }
    if (existing && existing.state.phase !== 'SUMMARY') {
      await resendBoard(existing);
      return save(existing);
    }
    const bonus = existing ? raidBonus(existing, now()) : 0;
    const row = await newMatchRow(existing, chatId, m.chat.type, m.from.id, { mode, hpBonusPct: bonus });
    if (bonus) row.outbox.push(['sendMessage', { chat_id: row.chatId, text: `🔥 Бонус вылазки дня: отряд сегодня стартует с +${Math.round(BONUS_HP_PCT * 100)}% HP` }]);
    await flushBoard(row);
    await save(row);
  }

  // ------------------------------------------------------------ вылазка дня

  /** Запустить вылазку дня в чате. Сид один на все чаты в этот день. */
  async function startSortie(existing, chatId, chatType, leaderId) {
    const base = existing ?? { daily: newDaily() };
    const d = { ...(base.daily ?? newDaily()) };
    const t = now();
    const day = dayKey(t, d.tz);
    d.prevDay = d.lastDay ?? null; // чтобы уступить вылазку обычному рейду и не сжечь день
    d.lastDay = day;
    const row = await newMatchRow({ ...(existing ?? {}), board: existing?.board ?? emptyBoard(), daily: d }, chatId, chatType, leaderId ?? 0, {
      mode: 'SORTIE', seed: daySeed(day), daily: { day, no: dayNumber(day) },
    });
    row.daily = d;
    log({ event: 'sortie_started', chatId: String(chatId), day });
    await flushBoard(row);
    await save(row);
    return row;
  }

  async function cmdDaily(m, args) {
    const chatId = m.chat.id;
    const existing = await store.get(chatId);
    const sub = (args[0] || '').toLowerCase();
    const daily = existing?.daily ?? newDaily();
    const hold = async (patch) => {
      const d = { ...daily, ...patch };
      if (existing) { existing.daily = d; await save(existing); } else {
        // чат ещё не играл: заводим «пустую» строку-хранилище серии на завершённом матче
        const state = createMatch({ matchId: `${chatId}:${now()}`, chatId, leaderId: String(m.from.id), mode: 'FAST', now: now() });
        const r = reduce(state, { type: 'CANCEL', userId: String(m.from.id) }, now());
        const row = { chatId: String(chatId), chatType: m.chat.type, state: r.state, meta: { voters: [], lastVoters: [], recentTitles: [], recentSceneIds: [], gm: [], eph: {}, banner: null, bannerMsg: null, baitSeq: 0, baitedLow: {} }, board: { ...emptyBoard(), dirty: false, force: false, pin: 'denied' }, outbox: [], daily: d, wakeAt: null };
        await save(row);
      }
    };
    if (sub === 'off') { await hold({ enabled: false }); return say(chatId, 'Вылазка дня выключена. Включить снова: /daily on'); }
    if (sub === 'tz') {
      const tz = args[1];
      if (!tz || !isValidTz(tz)) return say(chatId, `Часовой пояс чата: ${daily.tz}. Сменить: /daily tz Europe/Berlin (названия из базы IANA)`);
      await hold({ tz });
      return say(chatId, `Часовой пояс чата: ${tz}. Новый день начинается в полночь по нему.`);
    }
    if (sub === 'on' || !sub) {
      const wasOff = !daily.enabled;
      if (wasOff || !existing?.daily) await hold({ enabled: true });
      const row = await store.get(chatId);
      if (row && row.state.phase !== 'SUMMARY') {
        if (row.state.daily) { await resendBoard(row); await save(row); return null; }
        return say(chatId, 'Сейчас идёт обычный рейд. Вылазка дня подождёт, пока он закончится.');
      }
      const day = dayKey(now(), row?.daily?.tz ?? daily.tz);
      if (row?.daily?.lastDay === day) {
        return say(chatId, `Сегодняшняя вылазка уже была. Серия чата: ${currentStreak(row.daily, day)}. Следующая начнётся после полуночи (${row.daily.tz}).`);
      }
      return startSortie(row, chatId, m.chat.type, m.from.id);
    }
    return say(chatId, 'Вылазка дня: /daily, /daily off, /daily on, /daily tz <пояс>');
  }

  async function cmdStreak(m) {
    const row = await store.get(m.chat.id);
    const d = row?.daily;
    if (!d) return say(m.chat.id, 'Серии пока нет. Начни вылазку дня: /daily');
    const day = dayKey(now(), d.tz);
    return say(m.chat.id, `🔥 Серия чата: ${currentStreak(d, day)} · рекорд ${d.best} · побед ${d.wins} из ${d.plays}${d.enabled ? '' : '\nВылазка выключена: /daily on'}`);
  }

  /** Ленивый старт нового дня: на первом апдейте после полуночи и из sweep. */
  async function maybeStartDaily(row, leaderId) {
    if (!row || !shouldStart(row, now())) return null;
    return startSortie(row, row.chatId, row.chatType, leaderId ?? row.daily?.lastLeader ?? 0);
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
    if (parsed.ui === 'CLOSE') return { ui: 'CLOSE', row };
    if (parsed.ui === 'TOP') return reply(squadText(row.state), { alert: true });
    if (parsed.ui === 'LAST') return reply(lastResultAlert(row.state), { alert: true });

    if (parsed.action.type === 'JOIN') parsed.action.hero = await getHero(from.id); // постоянный герой игрока идёт в рейд снимком
    const res = reduce(row.state, parsed.action, now());
    if (res.error) {
      await reply(res.error.message);
      if (res.state !== row.state) await commit(row, res.state, res.events);
      return null;
    }
    await reply(ACK[parsed.action.type]?.(parsed.action, row.state) ?? 'Принято');
    await commit(row, res.state, res.events);
    if (ephemeral) await refreshEphemeral(row, from.id, ephemeral);
    return null;
  }

  async function onCallback(q) {
    if (typeof q.data === 'string' && q.data.startsWith('h:')) return onHeroCallback(q);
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
    if (ui?.ui === 'CLOSE') {
      await api('answerCallbackQuery', { callback_query_id: q.id });
      answered = true;
      await closePersonal(ui.row, q.from.id, ephemeralId);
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
    else if (ui?.ui === 'CLOSE') await reply('Закрыто');
    else if (!answered) await reply('Принято');
  }

  // ------------------------------------------------------------ личное меню (эфемерное)

  const withHeroButton = (msg) => {
    const kb = msg.reply_markup?.inline_keyboard ?? [];
    return { ...msg, reply_markup: { inline_keyboard: [...kb.slice(0, -1), [{ text: '🧙 Герой: перки, сумка, лавка', callback_data: 'h:m' }], ...kb.slice(-1)] } };
  };

  // ------------------------------------------------------------ постоянный герой

  const getHero = async (userId) => (await store.getHero?.(String(userId))) ?? null;
  const putHero = async (userId, profile) => store.putHero?.(String(userId), profile);

  /** Начисляет XP, золото и дроп один раз за матч и кладёт «Награды» в очередь сообщений. */
  async function settleHeroes(row) {
    const s = row.state;
    if (!store.getHero || s.outcome === 'CANCELLED' || row.meta.settled === s.matchId) return;
    row.meta.settled = s.matchId;
    const lines = [];
    const rewards = (row.meta.rewards = {});
    for (const r of s.summary?.table ?? []) {
      try {
        const before = (await getHero(r.user_id)) ?? newProfile();
        const res = applyRaidResult(before, r);
        await putHero(r.user_id, res.profile);
        const bits = [`+${res.xp} XP`, `+${res.gold} 💰`];
        if (res.levelUps) bits.push(`🆙 уровень ${res.profile.level}${res.perkPoints ? `, +${res.perkPoints} очко перка` : ''}`);
        if (res.items.length) bits.push(`добыча: ${res.items.map((it) => escHtml(itemName(it))).join(', ')}`);
        if (res.soldFull.length) bits.push(`сумка полна, продано ${res.soldFull.length}`);
        lines.push(`${escHtml(r.name)}: ${bits.join(' · ')}`);
        rewards[r.user_id] = { up: res.levelUps ? res.profile.level : null, loot: res.items.map((it) => itemName(it).replace(/^\S+\s/, '')) };
      } catch (e) { log({ event: 'settle_error', user: r.user_id, error: String(e?.stack || e) }); }
    }
    if (lines.length) row.outbox = [...(row.outbox || []), ['sendMessage', { chat_id: row.chatId, text: `🏅 <b>Награды героев</b>\n${lines.join('\n')}\n\n<i>Профиль, перки, сумка и лавка: кнопка «🧙 Герой» в личном меню или /hero в личке с ботом.</i>`, parse_mode: 'HTML' }]];
  }

  async function cmdHero(m) {
    if (m.chat.type !== 'private') return say(m.chat.id, 'Герой, перки, сумка и лавка живут в личке: напиши мне /hero там. Во время рейда они же доступны кнопкой «🧙 Герой» в личном меню.');
    const p = (await getHero(m.from.id)) ?? newProfile();
    const page = heroStep(p, 'h:m', {});
    return api('sendMessage', { chat_id: m.chat.id, text: page.text, parse_mode: 'HTML', reply_markup: heroKeyboard(page.keyboard) });
  }

  async function onHeroCallback(q) {
    const uid = q.from.id;
    const chatId = q.message?.chat?.id ?? null;
    const ephId = q.message?.ephemeral_message_id ?? null;
    const row = chatId != null ? await store.get(chatId) : null;
    const me = row && row.state.phase !== 'SUMMARY' ? row.state.players.find((p) => p.id === String(uid)) : null;
    const before = (await getHero(uid)) ?? newProfile();
    const res = heroStep(before, q.data, { arch: me?.arch, inRaid: !!me });
    const answer = (text, alert = false) => api('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text: String(text).slice(0, 200), show_alert: alert } : {}) });
    const call = (method, params) => (row ? chatApi(row, method, params) : api(method, params));
    if (JSON.stringify(res.profile) !== JSON.stringify(before)) await putHero(uid, res.profile);
    if (res.close) {
      await answer();
      if (ephId != null && row) { await closePersonal(row, uid, ephId); return; }
      return api('deleteMessage', { chat_id: chatId, message_id: q.message?.message_id });
    }
    let payload;
    if (res.back && me) payload = withHeroButton(renderPersonalHtml(buildPersonalViewModel(row.state, uid)));
    else payload = { text: res.text ?? '…', parse_mode: 'HTML', reply_markup: heroKeyboard(res.keyboard ?? []) };
    const r = ephId != null
      ? await call('editEphemeralMessageText', { chat_id: chatId, ephemeral_message_id: ephId, receiver_user_id: uid, ...payload })
      : await call('editMessageText', { chat_id: chatId, message_id: q.message?.message_id, ...payload });
    let tail = '';
    if (!r.ok && !/not modified/i.test(r.description || '')) {
      log({ event: 'hero_menu_edit_failed', code: r.error_code, description: r.description });
      if (r.error_code === 429) tail = ' Меню не успело обновиться (лимит правок чата), нажми ещё раз через пару секунд.';
      else if (/MESSAGE_NOT_FOUND/.test(r.description || '')) {
        tail = ' Это меню устарело (фаза сменилась). Открой «⚙️ Мой герой» заново.';
        if (row?.meta.eph?.[uid]) { delete row.meta.eph[uid]; await save(row); }
      }
    } else if (ephId != null && row?.meta.eph?.[uid]) { row.meta.eph[uid].at = now(); await save(row); } // пока листает меню, не удаляем
    if (tail) return answer(`${res.alert ?? res.notice ?? ''}${tail}`.trim(), true);
    if (res.invoice) {
      const inv = await api('sendInvoice', { chat_id: uid, title: res.invoice.title.slice(0, 32), description: String(res.invoice.description).slice(0, 255), payload: `prem:${res.invoice.id}`, currency: 'XTR', prices: [{ label: res.invoice.title.slice(0, 32), amount: res.invoice.stars }] });
      if (!inv.ok) return answer('Не удалось отправить счёт. Сначала напиши боту в личку /start.', true);
    }
    return answer(res.alert ?? res.notice, !!res.alert);
  }

  /** Оплата Stars прошла: выдаём премиум-вещь. */
  async function onPayment(m) {
    const pay = m.successful_payment;
    const id = String(pay.invoice_payload ?? '').replace(/^prem:/, '');
    const r = grantPremium((await getHero(m.from.id)) ?? newProfile(), id);
    if (r.error) { log({ event: 'premium_grant_failed', user: m.from.id, id, error: r.error }); return say(m.chat.id, 'Оплата прошла, но выдать вещь не вышло (сумка или запас полны). Освободи место и напиши разработчику, вернём Stars.'); }
    await putHero(m.from.id, r.profile);
    log({ event: 'premium_granted', user: m.from.id, id, stars: pay.total_amount });
    return say(m.chat.id, 'Спасибо! Покупка уже в твоём герое: /hero');
  }

  function personalText(state, userId) {
    return buildPersonalViewModel(state, userId).lines.join('\n');
  }

  async function sendPersonal(row, q) {
    const pvm = buildPersonalViewModel(row.state, q.from.id);
    const msg = withHeroButton(renderPersonalHtml(pvm));
    const r = await chatApi(row, 'sendMessage', {
      chat_id: row.chatId, ...msg,
      ephemeral_message_parameters: { receiver_user_id: q.from.id, callback_query_id: q.id },
    });
    if (r.ok) {
      const newId = r.result?.ephemeral_message_id ?? null;
      const eph = (row.meta.eph ??= {});
      const prev = eph[q.from.id];
      if (newId != null) eph[q.from.id] = { id: newId, chatId: row.chatId, at: now(), seq: row.state.phaseSeq };
      // повторное открытие заменяет прошлое меню, а не копит их
      if (prev && prev.id !== newId) await dropEphemeral(row, q.from.id, prev.id);
    }
    await save(row);
    if (r.ok) return api('answerCallbackQuery', { callback_query_id: q.id });
    log({ event: 'ephemeral_failed', code: r.error_code, description: r.description });
    if (row.chatType === 'private') {
      await api('answerCallbackQuery', { callback_query_id: q.id });
      return chatApi(row, 'sendMessage', { chat_id: row.chatId, ...msg });
    }
    return api('answerCallbackQuery', { callback_query_id: q.id, text: pvm.lines.join('\n').slice(0, 200), show_alert: true });
  }

  async function refreshEphemeral(row, userId, eph) {
    const fresh = await store.get(row.chatId);
    if (!fresh) return;
    const msg = withHeroButton(renderPersonalHtml(buildPersonalViewModel(fresh.state, userId)));
    const r = await chatApi(fresh, 'editEphemeralMessageText', {
      chat_id: eph.chatId, ephemeral_message_id: eph.id, receiver_user_id: userId, ...msg,
    });
    const e = fresh.meta.eph?.[userId];
    if (e && e.id === eph.id) e.at = now(); // пока игрок листает меню, не удаляем
    if (!r.ok && !/not modified/i.test(r.description || '')) log({ event: 'ephemeral_edit_failed', code: r.error_code, description: r.description });
    await save(fresh);
  }

  /** Удалить эфемерное меню. true — убрано или уже нет, false — не вышло из-за лимита, повторим позже. */
  async function dropEphemeral(row, userId, id) {
    const r = await chatApi(row, 'deleteEphemeralMessage', { chat_id: row.chatId, ephemeral_message_id: id, receiver_user_id: userId });
    if (r.ok) return true;
    if (r.error_code === 429) return false;
    log({ event: 'ephemeral_delete_failed', code: r.error_code, description: r.description });
    return true; // уже удалено или Telegram не даёт: не зацикливаемся
  }

  /** Кнопка «Закрыть» в личном меню. */
  async function closePersonal(row, userId, clickedId) {
    const eph = (row.meta.eph ??= {});
    const id = clickedId ?? eph[userId]?.id;
    if (id == null) return;
    if (await dropEphemeral(row, userId, id)) { if (eph[userId]?.id === id) delete eph[userId]; }
    await save(row);
  }

  /** Фоновая уборка: старые личные меню, баннер смены фазы. */
  async function cleanup(row) {
    const t = now();
    const eph = (row.meta.eph ??= {});
    for (const [uid, e] of Object.entries(eph)) {
      if (e.seq === row.state.phaseSeq && t - e.at < cfg.ephTtlMs && row.state.phase !== 'SUMMARY') continue;
      if (await dropEphemeral(row, uid, e.id)) delete eph[uid]; else break;
    }
    const list = row.meta.bannerMsgs ?? (row.meta.bannerMsg ? [row.meta.bannerMsg] : []);
    row.meta.bannerMsg = null;
    for (const bm of list.filter((x) => t >= x.deleteAt)) {
      const r = await chatApi(row, 'deleteMessage', { chat_id: row.chatId, message_id: bm.id });
      if (!r.ok && r.error_code === 429) break;
      list.splice(list.indexOf(bm), 1);
    }
    row.meta.bannerMsgs = list;
  }

  /** Служебное «бот закрепил сообщение» убираем, если хватает прав. */
  async function onPinnedService(m) {
    if (!m.from?.is_bot || (deps.botUsername && m.from.username?.toLowerCase() !== deps.botUsername.toLowerCase())) return;
    await api('deleteMessage', { chat_id: m.chat.id, message_id: m.message_id });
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

  /**
   * Новое состояние рейда. Доска только помечается «грязной»: отрисует её flushBoard
   * сразу (inline, Serverless) или следующий sweep (Mac, cfg.deferBoard), без задержки ответа на клик.
   */
  async function commit(row, newState, events, { inline = !cfg.deferBoard } = {}) {
    const old = row.state;
    row.state = newState;
    trackMeta(row, events);
    // GM пишет сцену следующей фазы уже в перерыве: подкол по итогу виден сразу, задержка LLM прячется в паузе.
    // Первая комната (из лобби) и случай, когда сцену не успели приготовить, обрабатываются при открытии фазы.
    const opened = [...events].reverse().find((e) => e.type === 'PHASE_OPENED' && e.needsGmScene && e.phaseSeq === newState.phaseSeq);
    const paused = events.some((e) => e.type === 'INTERMISSION' && e.phaseSeq === newState.phaseSeq);
    if (opened || paused) await applyGm(row);
    row.board.dirty = true;
    if (row.state.phaseSeq !== old.phaseSeq) {
      row.board.force = true; // смена фазы: без паузы editGapMs
      const bn = phaseBanner(row.state);
      if (bn) row.meta.banner = { ...bn, at: now(), seq: row.state.phaseSeq };
      log({ event: 'phase', chatId: row.chatId, phase: row.state.phase, step: row.state.step, by: events.some((e) => e.type === 'DEADLINE') ? 'deadline' : 'players' });
    }
    if (events.some((e) => e.type === 'MATCH_ENDED')) {
      await settleHeroes(row);
      await queueChronicle(row);
      if (newState.daily && row.daily) finishSortie(row);
    } else {
      await queueBait(row, old, events);
    }
    if (inline) await flushBoard(row);
    await save(row);
  }

  /** Итог вылазки дня: серия чата и карточка результата (обычный текст, её можно переслать). */
  function finishSortie(row) {
    const s = row.state;
    if (s.outcome === 'CANCELLED') return;
    const { daily, grew } = applyResult(row.daily, s.outcome, s.daily.day);
    row.daily = daily;
    log({ event: 'sortie_finished', chatId: row.chatId, outcome: s.outcome, streak: daily.streak, grew });
    row.outbox = [...(row.outbox || []), ['sendMessage', { chat_id: row.chatId, text: buildCard(s, daily, s.daily.day) }]];
  }

  /** Имя босса: из состояния, а до его появления из арки рейда (не «Король-лич» по умолчанию). */
  const bossNameOf = (s) => s.boss?.name ?? ARCS[s.arc?.id]?.boss?.name ?? content.BOSS.name;

  const mentionHtml = (uid, name) => `<a href="tg://user?id=${uid}">${escHtml(name)}</a>`;

  /**
   * Подколы AI GM: максимум одно сообщение за фазу. Сначала те, кто пропустил фазу (она закрылась по таймеру),
   * затем, один раз за рейд на игрока, те, кто на последнем издыхании. Идёт через outbox и общий бюджет чата.
   */
  async function queueBait(row, old, events) {
    const s = row.state;
    if (s.phaseSeq === old.phaseSeq || s.phase !== 'INTERMISSION') return;
    if (row.meta.baitSeq === s.phaseSeq) return;
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const fighters = s.lastResult?.report?.fighters ?? [];
    const row2t = (p, extra) => ({ user_id: p.id, archetype: p.arch, preset: p.preset, hp: p.hp, max_hp: p.maxHp, ...extra });
    let kind = null; let targets = [];
    if (events.some((e) => e.type === 'DEADLINE' && e.phase !== 'INTERMISSION')) {
      const afkIds = new Set(fighters.filter((f) => f.acted === false && !f.sat_out).map((f) => f.user_id));
      targets = s.players.filter((p) => afkIds.has(p.id)).map((p) => row2t(p, { afk: true }));
      if (targets.length) kind = 'AFK';
    }
    if (!kind) {
      const seen = (row.meta.baitedLow ??= {});
      targets = s.players.filter((p) => p.hp > 0 && p.hp / p.maxHp <= 0.25 && !seen[p.id]).slice(0, 1).map((p) => row2t(p, { low_hp: true }));
      if (targets.length) { kind = 'LOW_HP'; seen[targets[0].user_id] = true; }
    }
    if (!kind) return;
    row.meta.baitSeq = s.phaseSeq;
    let bait = null;
    try {
      bait = await getBait({ kind, targets, names, match_id: s.matchId, phaseSeq: s.phaseSeq, phase: s.phase }, gmOpts, mentionHtml);
    } catch (e) { log({ event: 'bait_error', error: String(e) }); }
    if (!bait) return;
    log({ event: 'bait', chatId: row.chatId, kind, source: bait.source });
    row.outbox = [...(row.outbox || []), ['sendMessage', { chat_id: row.chatId, text: `🎭 ${bait.html}`, parse_mode: 'HTML' }, { ttlMs: cfg.baitTtlMs }]];
  }

  function trackMeta(row, events) {
    const m = row.meta;
    for (const e of events) {
      if ((e.type === 'VOTED' || e.type === 'ROOM_ACTED') && !m.voters.includes(e.userId)) m.voters.push(e.userId);
      if (e.type === 'ROOM_RESOLVED') { m.lastVoters = m.voters; m.voters = []; }
      if (e.type === 'BOSS_ROUND_RESOLVED') { m.lastVoters = []; m.voters = []; }
    }
  }

  async function applyGm(row) {
    const s = row.state;
    const report = s.lastResult?.report ?? null;
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const ctx = {
      next: (() => { const n = s.phase === 'INTERMISSION' ? s.next : { phase: s.phase, step: s.step, intent: s.boss?.intent }; return n.phase === 'BOSS' ? { phase: 'BOSS', step: n.step, intent: n.intent ?? s.boss?.intent } : { phase: 'ROOM', step: n.step }; })(),
      party: s.players.map((p) => ({
        user_id: p.id, archetype: p.arch, preset: p.preset, hp: p.hp, max_hp: p.maxHp,
        afk: report?.fighters?.some((f) => f.user_id === p.id && f.acted === false && !f.sat_out) || undefined,
      })),
      names,
      voters: report?.phase === 'ROOM' ? row.meta.lastVoters : undefined,
      match_id: s.matchId,
      phaseSeq: s.phaseSeq,
      boss_name: bossNameOf(s),
      story: storyContext(s, { phase: s.phase, step: s.step, intent: s.boss?.intent }),
      boss_hp_pct: s.boss ? Math.round((100 * s.boss.hp) / s.boss.maxHp) : undefined,
      recent_modifiers: s.history.map((r) => r.modifier_id).slice(-3),
      recent_titles: row.meta.recentTitles,
      recent_scene_ids: row.meta.recentSceneIds,
    };
    let action;
    try { action = await getGMAction(report, ctx, gmOpts); } catch (e) { log({ event: 'gm_error', error: String(e) }); return; }
    const res = reduce(row.state, action, now());
    log({
      event: 'gm', chatId: row.chatId, phase: s.phase, step: s.step, source: action.meta?.source, voice: action.scene.voice,
      ms: action.meta?.ms, error: action.meta?.error, applied: !res.error,
      // что из ответа LLM пришлось заменить запасным текстом (поля) и подробности починки
      fallback_fields: (action.meta?.repairs ?? []).filter((x) => !x.endsWith(':trimmed')).map((x) => x.split(':')[0]),
      repairs: action.meta?.repairs,
    });
    if (res.error) return;
    row.state = res.state;
    row.board.dirty = true;
    row.meta.recentTitles = [...row.meta.recentTitles, action.scene.title].slice(-6);
    if (action.scene.scene_id) row.meta.recentSceneIds = [...row.meta.recentSceneIds, action.scene.scene_id].slice(-12);
  }

  async function queueChronicle(row) {
    const s = row.state;
    if (s.outcome === 'CANCELLED' && !s.history.length) return;
    const names = Object.fromEntries(s.players.map((p) => [p.id, p.name]));
    const ctx = { names, outcome: s.outcome, match_id: s.matchId, boss_name: bossNameOf(s), story: s.summary?.story, rewards: row.meta.rewards };
    let epilogue;
    try { epilogue = (await getEpilogue(s.history, ctx, gmOpts)).epilogue; } catch { /* шаблон */ }
    const text = renderChronicle(s.history, { ...ctx, epilogue });
    row.outbox = [...(row.outbox || []), ['sendMessage', { chat_id: row.chatId, text: text }]];
  }

  // ------------------------------------------------------------ доска

  function renderFor(mode, row) {
    const out = renderRaw(mode, row);
    out.hash = hash32(JSON.stringify(out.send[1]));
    return out;
  }

  function renderRaw(mode, row) {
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
      const html = renderBoardRich(vm, { tzOffsetMin: cfg.tzOffsetMin, tz: (row.daily && row.daily.tz) || DEFAULT_TZ });
      return {
        send: ['sendRichMessage', { chat_id: row.chatId, rich_message: { html } }],
        edit: (msgId) => ['editMessageText', { chat_id: row.chatId, message_id: msgId, rich_message: { html } }],
      };
    }
    const msg = renderBoardHtml(vm, { tzOffsetMin: cfg.tzOffsetMin, tz: (row.daily && row.daily.tz) || DEFAULT_TZ });
    return {
      send: ['sendMessage', { chat_id: row.chatId, ...msg }],
      edit: (msgId) => ['editMessageText', { chat_id: row.chatId, message_id: msgId, ...msg }],
    };
  }

  // Лимит Telegram ≈20 отправок и правок в минуту на группу, и он общий на всё: доску, эфемерные меню,
  // удаления. Поэтому все вызовы в чат идут через chatApi: он ведёт счёт за последнюю минуту,
  // а после 429 молчит до retry_after. Ответы на клики (answerCallbackQuery) в лимит чата не входят.

  function budgetLeft(row, t) {
    const b = row.board;
    b.sent = (b.sent || []).filter((x) => t - x < 60e3);
    return cfg.chatBudget - b.sent.length;
  }

  async function chatApi(row, method, params) {
    const b = row.board;
    const t = now();
    if (t < (b.retryAt || 0)) return { ok: false, error_code: 429, description: 'local: waiting retry_after', parameters: { retry_after: Math.ceil((b.retryAt - t) / 1000) } };
    if (budgetLeft(row, t) <= 0) return { ok: false, error_code: 429, description: 'local: chat budget', parameters: { retry_after: 5 } };
    b.sent.push(t);
    const r = await api(method, params);
    if (!r.ok && r.error_code === 429) {
      b.retryAt = now() + (r.parameters?.retry_after ?? 5) * 1000 + 500;
      log({ event: 'chat_429', chatId: row.chatId, method, retry_after: r.parameters?.retry_after });
    }
    return r;
  }

  /** Отрисовать доску, если она изменилась и бюджет чата позволяет. Иначе ждёт следующего sweep. */
  async function flushBoard(row) {
    const b = row.board;
    const t = now();
    if (t < (b.retryAt || 0)) return;
    // сначала очередь (хроника), потом доска
    while (row.outbox?.length && budgetLeft(row, t) > cfg.reserve) {
      const [method, params, opts] = row.outbox[0];
      const r = await chatApi(row, method, params);
      if (!r.ok && r.error_code === 429) return;
      row.outbox.shift();
      if (r.ok && opts?.ttlMs && r.result?.message_id) row.meta.bannerMsgs = [...(row.meta.bannerMsgs ?? []), { id: r.result.message_id, deleteAt: now() + opts.ttlMs }];
    }
    await flushBanner(row);
    if (b.msgId && b.pin === 'pending') await pinBoard(row);
    if (!b.dirty) return;
    if (t < (b.holdUntil || 0)) return; // пауза после баннера, чтобы смену фазы заметили
    if (!b.force && t - (b.editedAt || 0) < cfg.editGapMs) return;
    if (budgetLeft(row, t) <= cfg.reserve) return; // оставляем запас на личные меню игроков
    if (!b.msgId) { await sendBoard(row); return; }
    const view = renderFor(b.mode, row);
    if (view.hash === b.hash) { Object.assign(b, { dirty: false, force: false }); return; }
    const r = await chatApi(row, ...view.edit(b.msgId));
    if (r.ok || /not modified/i.test(r.description || '')) {
      Object.assign(b, { dirty: false, force: false, editedAt: now(), hash: view.hash });
    } else if (r.error_code !== 429) {
      log({ event: 'board_edit_failed', chatId: row.chatId, code: r.error_code, description: r.description });
      b.msgId = null; // сообщение удалили или правка невозможна: в следующий раз пришлём новую
    }
  }

  /** Баннер смены фазы: отдельное сообщение (с уведомлением), через несколько секунд само удаляется. */
  async function flushBanner(row) {
    const bn = row.meta.banner;
    if (!bn) return;
    const t = now();
    if (bn.seq !== row.state.phaseSeq || t - bn.at > 30e3 || row.state.phase === 'SUMMARY') { row.meta.banner = null; return; }
    if (budgetLeft(row, t) <= cfg.reserve) return;
    const r = await chatApi(row, 'sendMessage', { chat_id: row.chatId, text: bn.text, parse_mode: 'HTML' });
    if (r.ok) {
      row.meta.banner = null;
      // карточки итогов могут накладываться, если фазы идут быстро: у каждой своё время удаления
      row.meta.bannerMsgs = [...(row.meta.bannerMsgs ?? []), { id: r.result.message_id, deleteAt: now() + cfg.bannerTtlMs }];
      if (cfg.deferBoard) row.board.holdUntil = now() + cfg.bannerHoldMs;
    } else if (r.error_code !== 429) {
      log({ event: 'banner_failed', chatId: row.chatId, code: r.error_code, description: r.description });
      row.meta.banner = null;
    }
  }

  /** Закрепить доску без уведомления. Нужны права админа «закреплять сообщения»: при отказе просим один раз. */
  async function pinBoard(row) {
    const b = row.board;
    const r = await chatApi(row, 'pinChatMessage', { chat_id: row.chatId, message_id: b.msgId, disable_notification: true });
    if (r.ok) { b.pin = 'ok'; return; }
    if (r.error_code === 429) return; // повторим
    b.pin = 'denied';
    log({ event: 'pin_failed', chatId: row.chatId, code: r.error_code, description: r.description });
    if (row.chatType !== 'private') {
      row.outbox = [...(row.outbox || []), ['sendMessage', { chat_id: row.chatId, text: '📌 Чтобы доска сама закреплялась, сделайте меня админом с правом «Закреплять сообщения». Пока обойдёмся без этого, доска доступна по /board.' }]];
    }
  }

  /** Первая отправка доски рейда. Пробует режимы widget → rich → html, первый сработавший запоминает. */
  async function sendBoard(row) {
    const b = row.board;
    const modes = b.mode ? [b.mode] : cfg.boardModes.filter((x) => !b.failed.includes(x));
    for (const mode of modes) {
      const view = renderFor(mode, row);
      const r = await chatApi(row, ...view.send);
      if (r.ok) {
        if (b.mode !== mode) log({ event: 'board_mode', chatId: row.chatId, mode });
        Object.assign(b, { mode, msgId: r.result.message_id, dirty: false, force: false, editedAt: now(), hash: view.hash });
        return true;
      }
      if (r.error_code === 429) return false;
      log({ event: 'board_mode_failed', chatId: row.chatId, mode, code: r.error_code, description: r.description });
      if (!b.failed.includes(mode)) b.failed.push(mode);
      if (b.mode === mode) b.mode = null;
    }
    return false;
  }

  /** /board: доска заново внизу чата, старая удаляется. */
  async function resendBoard(row) {
    const oldId = row.board.msgId;
    Object.assign(row.board, { msgId: null, dirty: true, force: true, pin: row.board.pin === 'denied' ? 'denied' : 'pending' });
    if (oldId) await chatApi(row, 'deleteMessage', { chat_id: row.chatId, message_id: oldId });
    await flushBoard(row);
  }

  // ------------------------------------------------------------ хранилище

  function wakeAt(row) {
    const b = row.board;
    const ts = [];
    if (row.state.phase !== 'SUMMARY') ts.push(row.state.deadline);
    if (b.dirty || row.outbox?.length) {
      const sent = (b.sent || []).filter((x) => now() - x < 60e3);
      const budgetAt = sent.length >= cfg.chatBudget - cfg.reserve ? sent[0] + 60e3 : 0;
      const gapAt = b.force || !b.dirty ? 0 : (b.editedAt || 0) + cfg.editGapMs;
      ts.push(Math.max(b.retryAt || 0, budgetAt, gapAt, b.holdUntil || 0));
    }
    if (row.daily?.enabled && row.state.phase === 'SUMMARY') {
      // Mac: sweep по интервалу сам запустит новый день; Serverless: хватит и первого апдейта в чате
      ts.push(shouldStart(row, now()) ? now() : nextMidnight(now(), row.daily.tz));
    }
    if (row.meta.banner || (b.msgId && b.pin === 'pending')) ts.push(Math.max(b.retryAt || 0, 0));
    for (const bm of row.meta.bannerMsgs ?? (row.meta.bannerMsg ? [row.meta.bannerMsg] : [])) ts.push(bm.deleteAt);
    for (const e of Object.values(row.meta.eph || {})) {
      ts.push(Math.max(b.retryAt || 0, e.seq !== row.state.phaseSeq || row.state.phase === 'SUMMARY' ? 0 : e.at + cfg.ephTtlMs));
    }
    return ts.length ? Math.min(...ts) : null;
  }

  async function save(row) {
    row.wakeAt = wakeAt(row);
    await store.put(row);
  }

  async function say(chatId, text) {
    return api('sendMessage', { chat_id: chatId, text });
  }

  return { handleUpdate, sweep };
}

export const COMMANDS = [
  { command: 'raid', description: 'Собрать отряд и начать рейд' },
  { command: 'daily', description: 'Вылазка дня: общий сид, карточка и серия' },
  { command: 'streak', description: 'Серия вылазок чата' },
  { command: 'board', description: 'Прислать доску рейда заново' },
  { command: 'cancel', description: 'Отменить рейд (лидер)' },
  { command: 'help', description: 'Как играть' },
];
