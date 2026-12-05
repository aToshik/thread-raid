// Единый протокол кнопок: одна строка ≤64 байт и для callback_data (rich/обычное сообщение),
// и для TelegramWidget.request(data) (HTML-виджет). Пользователя берём из `from`, его ставит Telegram.
//   t1|<short>|<phaseSeq>|<cmd><arg>     пример: t1|0k3a|7|VA
import { ARCHETYPES, PRESETS, TARGETS } from './content.js';

export const PROTOCOL = 't1';
export const MAX_BYTES = 64;

const ARCH_BY_CODE = Object.fromEntries(Object.entries(ARCHETYPES).map(([k, v]) => [v.code, k]));
const TARGET_BY_CODE = Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [v.code, k]));
const PRESET_BY_CODE = Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [v.code, k]));

/** Команды: action — тип для reduce, ui — действие интерфейса, которое бот обрабатывает сам. */
const COMMANDS = {
  J: { action: 'JOIN', arg: (c) => ({ arch: ARCH_BY_CODE[c] }) },
  L: { action: 'LEAVE' },
  S: { action: 'START' },
  X: { action: 'CANCEL' },
  P: { action: 'PRESET', arg: (c) => ({ preset: PRESET_BY_CODE[c] }) },
  V: { action: 'VOTE', arg: (c) => ({ choice: c === 'A' || c === 'B' ? c : undefined }) },
  O: { action: 'ROOM_ACT', arg: (c) => ({ act: c }) }, // действие в комнате: arg = id из ROOM_ACTIONS (движок проверяет)
  R: { action: 'READY' },
  N: { action: 'NEXT' }, // «▶ Дальше» в перерыве между раундами
  K: { action: 'SKILL', arg: (c) => ({ slot: '01234'.includes(c) && c.length === 1 ? c : undefined }) },
  U: { action: 'ITEM', arg: (c) => ({ slot: c === 'x' ? 'x' : /^[0-2]$/.test(c) ? Number(c) : undefined }) }, // расходник с пояса: 0..2, x = снять выбор
  G: { action: 'TARGET', arg: (c) => ({ target: TARGET_BY_CODE[c] }) },
  M: { ui: 'MENU' }, // открыть личное эфемерное меню (класс, пресет)
  I: { ui: 'LAST' }, // всплывашка с итогом последней фазы
  T: { ui: 'TOP' }, // эфемерно «Отряд и топ»
  C: { ui: 'CLOSE' }, // закрыть личное эфемерное меню
};

/** Длина строки в байтах UTF-8 без TextEncoder (его может не быть в рантайме). */
export function utf8Bytes(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; } // суррогатная пара
    else n += 3;
  }
  return n;
}
const byteLen = utf8Bytes;

/** Собирает строку кнопки. cmd — буква из COMMANDS, arg — код (G/B/S, A/D/F, A/B) или ''. */
export function encodeButton(state, cmd, arg = '') {
  if (!COMMANDS[cmd]) throw new Error(`unknown cmd ${cmd}`);
  const data = `${PROTOCOL}|${state.short}|${state.phaseSeq}|${cmd}${arg}`;
  if (byteLen(data) > MAX_BYTES) throw new Error('button data exceeds 64 bytes');
  return data;
}

/** Разбирает строку. Возвращает null для чужих/битых данных. */
export function decodeButton(data) {
  if (typeof data !== 'string' || byteLen(data) > MAX_BYTES) return null;
  const parts = data.split('|');
  if (parts.length !== 4 || parts[0] !== PROTOCOL) return null;
  const [, short, seq, body] = parts;
  const phaseSeq = Number(seq);
  if (!/^[0-9a-z]{4}$/.test(short) || !Number.isInteger(phaseSeq) || !body) return null;
  const cmd = body[0];
  if (!COMMANDS[cmd]) return null;
  return { short, phaseSeq, cmd, arg: body.slice(1) };
}

/**
 * Превращает нажатие в действие движка.
 * @param {string} data  callback_data или data из виджета
 * @param {{id:number|string, first_name?:string, username?:string}} from  поле from из апдейта
 * @param {object} state текущий MatchState (для проверки short)
 * @returns {{action?:object, ui?:string, error?:string}}
 */
export function buttonToAction(data, from, state) {
  const d = decodeButton(data);
  if (!d) return { error: 'BAD_ACTION' };
  if (state && d.short !== state.short) return { error: 'STALE' };
  const c = COMMANDS[d.cmd];
  if (c.ui) return { ui: c.ui, phaseSeq: d.phaseSeq };
  const extra = c.arg ? c.arg(d.arg) : {};
  if (Object.values(extra).some((v) => v === undefined)) return { error: 'BAD_ARG' };
  const name = from?.first_name || from?.username || null;
  return { action: { type: c.action, userId: String(from?.id), name, phaseSeq: d.phaseSeq, ...extra } };
}
