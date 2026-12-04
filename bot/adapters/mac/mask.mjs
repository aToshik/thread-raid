// Маскирование секретов в логах. Два слоя: точные значения (токен и ключ из окружения)
// и шаблоны, на случай ключа из другой переменной или обрезанного значения в тексте ошибки.
const PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g, // ключи Anthropic
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}/g, // токены Telegram-ботов
  /AIza[0-9A-Za-z_-]{30,}/g, // ключи Google
  /(x-api-key|x-goog-api-key|authorization)["']?\s*[:=]\s*["']?(Bearer\s+)?[^\s"',}]+/gi, // заголовки с ключом
];

export function makeScrub(secrets) {
  const exact = secrets.filter((s) => s && s.length >= 6);
  return (x) => {
    let s = String(x);
    for (const k of exact) s = s.split(k).join('***');
    for (const re of PATTERNS) s = s.replace(re, (m, h) => (h ? `${h}: ***` : '***'));
    return s;
  };
}
