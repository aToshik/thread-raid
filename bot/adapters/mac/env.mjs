// Загрузка .env для адаптера Mac. Без зависимостей, значения секретов никуда не печатаются.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Разбирает текст .env: комментарии, `export KEY=…`, кавычки, BOM, CRLF, пробелы вокруг. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).replace(/^﻿/, '').split(/\r?\n|\r/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'" || q === '“' || q === '”') && v.length > 1) {
      const end = v.slice(1).search(/["'”“]/);
      v = end >= 0 ? v.slice(1, 1 + end) : v.slice(1);
    } else {
      v = v.replace(/\s+#.*$/, '').trim();
    }
    out[m[1]] = v;
  }
  return out;
}

/**
 * Читает ВСЕ .env от стартовых папок вверх по дереву. Ближайший файл главнее, но пустое значение
 * не затирает заданное выше или в окружении. Раньше брался только первый найденный .env, и ключ
 * из tg-game/.env терялся, если рядом с репозиторием лежал другой файл.
 * @returns {{files: string[], loaded: string[]}} пути файлов и имена переменных (без значений)
 */
export function loadEnvFiles(starts, env = process.env) {
  const files = [];
  const merged = {};
  const seen = new Set();
  for (const start of starts) {
    let dir = resolve(start);
    for (;;) {
      const f = join(dir, '.env');
      if (!seen.has(f) && existsSync(f)) {
        seen.add(f); files.push(f);
        for (const [k, v] of Object.entries(parseEnv(readFileSync(f, 'utf8')))) if (v !== '' && !(k in merged)) merged[k] = v;
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  const loaded = [];
  for (const [k, v] of Object.entries(merged)) {
    if (env[k] === undefined || env[k] === '') { env[k] = v; loaded.push(k); }
  }
  return { files, loaded };
}

/** Проверка похожести ключа Anthropic без вывода значения. Возвращает подсказку или null. */
export function keyHint(key) {
  if (!key) return null;
  if (/\s/.test(key)) return 'в ключе есть пробелы или переносы строк';
  if (/[^\x21-\x7e]/.test(key)) return 'в ключе есть непечатные или нелатинские символы (проверьте, что .env не RTF и без «умных» кавычек)';
  if (!/^sk-ant-/.test(key)) return 'ключ Anthropic обычно начинается с sk-ant-';
  return null;
}
