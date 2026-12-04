// Чистка и проверка текстов от LLM. Без зависимостей.

export function hash32(str) {
  // FNV-1a, детерминированный выбор шаблонов
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function pick(arr, seed, salt = '') {
  if (!arr || arr.length === 0) return undefined;
  return arr[hash32(String(seed) + '|' + salt) % arr.length];
}

// Убираем управляющие символы, разметку и лишние пробелы.
export function clean(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[<>*_`#|~\[\]\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '') // обрамляющие кавычки от модели
    .trim();
}

// Обрезка по границе слова с многоточием. Длина в UTF-16 code units —
// так же считает Telegram.
export function fit(text, limit) {
  const s = String(text ?? '');
  if (s.length <= limit) return s;
  const hard = s.slice(0, limit - 1);
  const cut = hard.lastIndexOf(' ');
  const base = cut > limit * 0.6 ? hard.slice(0, cut) : hard;
  return base.replace(/[\s,.;:—-]+$/, '') + '…';
}

export function cyrillicShare(text) {
  const letters = String(text).match(/[A-Za-zА-Яа-яЁё]/g) || [];
  if (letters.length === 0) return 0;
  const cyr = letters.filter((c) => /[А-Яа-яЁё]/.test(c)).length;
  return cyr / letters.length;
}

export function isRussian(text) {
  // Метки {p1} не считаем латиницей
  return cyrillicShare(String(text).replace(/\{p\d\}/g, '')) >= 0.7;
}

// Мат и оскорбления: проверяем начало слова, чтобы не ловить «хлеба», «тупик».
const W = '(?:^|[^а-яёa-z])';
const BAD = new RegExp(
  W + '(?:' + [
    'ху[йяеёию]', 'пизд', 'п[иі]зд', '[её]б[аеиуыл]', 'бля', 'сук[аи](?:[^а-яё]|$)', 'суч', 'муда', 'мудил',
    'пидо?р', 'гандон', 'шлюх', 'дебил', 'идиот', 'тупо[йгм]', 'тупиц', 'лох(?:[^а-яё]|$|и|а|у|ом)',
    'урод', 'дура[кч]?', 'кретин', 'чмо', 'даун', 'дауны', 'жирн', 'уёб', 'уеб',
    'fuck', 'shit', 'bitch', 'retard', 'idiot', 'stupid',
  ].join('|') + ')',
  'i',
);

export function isOffensive(text) {
  return BAD.test(' ' + String(text).toLowerCase());
}

// Метки игроков: {p1}..{p4}. Голые p1 превращаем в {p1}.
export function normalizeTokens(text) {
  return String(text).replace(/(^|[^{a-z0-9])p([1-4])(?![a-z0-9}])/gi, (m, pre, n) => `${pre}{p${n}}`);
}

export function tokensIn(text) {
  return [...String(text).matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
}

export function utf8Bytes(str) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(str).length;
  let n = 0;
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
