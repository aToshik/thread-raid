import { table, text, integer } from 'sdk/db';

// Простейшие таблицы для проверки SQLite в Telegram Serverless
export const counters = table('counters', {
  chat_id: integer().primaryKey(),
  value: integer().notNull().default(0),
});

// Обходной путь для секретов: ключ LLM кладётся командой /setkey в личке
export const secrets = table('secrets', {
  name: text().primaryKey(),
  value: text().notNull(),
});

// Отложенные дедлайны (вместо таймеров): проверяем «ленивую» обработку
export const deadlines = table('deadlines', {
  poll_id: text().primaryKey(),
  chat_id: integer().notNull(),
  due_at: integer().notNull(),
});
