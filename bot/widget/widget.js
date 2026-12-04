// HTML-виджет доски рейда (sendWidget, Bot API 10.4): тёмная пиксельная сцена на canvas.
// HTML неизменяем: после отправки меняются только chat_data и public_data (editMessageWidgetData).
// Вёрстка и скрипт лежат в widget.src.js/.css (читаемо) и widget.min.js (собрано build.mjs, иначе не влезть в 4096 Б).
//   chat_data   — числа и короткие таблицы (≤1024 байт): HP, фаза, выбор героев, E (перечисления), a (HP слуг), e (враг комнаты)
//   public_data — тексты (≤1024 байт): сцена, знамение босса, имена, действия комнаты
// Экран «⚔️ Действие» переключается внутри виджета без сети. Нажатия идут через TelegramWidget.request(data)
// протоколом t1|..., ответ бота — короткий текст. Спрайты: Kenney Tiny Dungeon (CC0), см. CREDITS.md.
import { content, toWidgetData, utf8Bytes } from '../../engine/src/index.js';
import { SCRIPT, CSS } from './widget.min.js';

const { ARCHETYPES, PRESETS, SKILLS, TARGETS, ADDS, LIMITS, sceneActions } = content;

const ARCH_KEYS = Object.keys(ARCHETYPES);
const TARGET_KEYS = Object.keys(TARGETS);
const ENEMY_EMOJI = { RAT: '👺', DRONE: '🏹', GOLEM: '🗿', WISP: '👻' };

/** Таблицы перечислений для chat_data: A классы, P стойки, K приёмы по классам, AH HP слуги, R комнат, B раундов босса. */
function enums() {
  return {
    A: Object.values(ARCHETYPES).map((a) => [a.code, a.emoji, a.label]),
    P: Object.values(PRESETS).map((p) => [p.code, p.emoji, p.label]),
    K: ARCH_KEYS.map((a) => SKILLS[a].map((x) => x.label)),
    AH: ADDS.hp, R: LIMITS.rooms, B: LIMITS.bossRounds,
  };
}

/** Полный HTML виджета (неизменяемый, ≤32 КБ и ≤4 КБ после zlib). */
export function buildWidgetHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS}</style></head><body><div class="sc"><div id="hd"></div><canvas id="c"></canvas><div id="app"></div></div><script>${SCRIPT}</script></body></html>`;
}

export const WIDGET_SIZE = { height: 600 }; // максимум Telegram, контент без прокрутки

/**
 * Тексты для public_data. Режем по приоритету, пока не влезет в 1024 байта:
 * сначала итог прошлой фазы, потом подкол, потом укорачиваем сцену.
 * Действия комнаты (ac) общие для всех: классовые доступны через личное меню «Мой герой».
 */
export function buildWidgetPublicData(state, vm) {
  const boss = state.phase === 'BOSS' && state.boss?.intent;
  const d = {
    t: vm.header.title,
    bn: state.boss?.name ?? content.BOSS.name,
    x: boss ? '' : vm.scene?.text ?? '',
    r: vm.roast ?? '',
    n: state.players.map((pl) => pl.name),
    i: state.players.map((pl) => pl.id),
    lt: vm.last?.title ?? '',
  };
  if (boss && vm.boss?.intent) { d.ol = vm.boss.intent.label; d.om = vm.boss.intent.omen; d.an = state.boss.addsName ?? ADDS.name; }
  if (state.phase === 'ROOM') d.ac = sceneActions(state.scene?.acts).filter((a) => !a.classes).map((a) => [a.id, a.emoji, a.label]);
  const size = () => utf8Bytes(JSON.stringify(d));
  if (size() > 1024) d.lt = '';
  if (size() > 1024) d.r = '';
  while (size() > 1024 && d.x.length > 20) d.x = `${d.x.slice(0, d.x.length - 20)}…`;
  if (size() > 1024) d.n = d.n.map((nm) => nm.slice(0, 6));
  return JSON.stringify(d);
}

/**
 * chat_data = числа движка (toWidgetData) + то, что нужно сцене: h[5..7] приём/откат/цель героя,
 * a HP слуг босса, e враг комнаты [emoji, имя, число], E таблицы перечислений.
 */
export function buildWidgetChatData(state) {
  const d = JSON.parse(toWidgetData(state));
  d.h = d.h.map((row, i) => {
    const p = state.players[i];
    const slot = Math.max(0, SKILLS[p.arch].findIndex((x) => x.id === p.skill) + 1);
    return [...row, slot, p.skillCd > 0 ? 1 : 0, Math.max(0, TARGET_KEYS.indexOf(p.target))];
  });
  if (state.phase === 'BOSS' && state.boss?.adds) d.a = Array.from({ length: state.boss.adds }, () => ADDS.hp);
  const en = state.scene?.enemy;
  if ((state.phase === 'ROOM' || state.phase === 'INTERMISSION') && en && content.ENEMIES[en]) d.e = [ENEMY_EMOJI[en] ?? '👺', content.ENEMIES[en].name, state.players.length];
  d.E = enums();
  const json = JSON.stringify(d);
  if (utf8Bytes(json) > 1024) throw new Error(`widget chatData too big: ${utf8Bytes(json)} bytes`);
  return json;
}
