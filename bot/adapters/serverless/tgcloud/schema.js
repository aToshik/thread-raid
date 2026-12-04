import { table, text, integer } from 'sdk/db';

// Одна строка на чат: состояние рейда целиком в JSON + колонки для поиска.
export const raids = table('raids', {
  chat_id: text().primaryKey(),
  short: text(),
  wake_at: integer(),
  updated_at: integer().notNull(),
  row: text().notNull(),
});

// Секреты: в Serverless нет env, ключ кладёт владелец командой /setkey в личке.
export const secrets = table('secrets', {
  name: text().primaryKey(),
  value: text().notNull(),
});
