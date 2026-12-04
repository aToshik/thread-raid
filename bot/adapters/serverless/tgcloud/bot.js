// Сборка ядра под Telegram Serverless. Не проверено на живом рантайме: доступ к Serverless
// пока в листе ожидания (spikes/RESULTS.md). Ядро и движок от адаптера не зависят.
// Перед деплоем скопировать engine/src, gm/ и bot/core, bot/widget рядом (или собрать в один файл).
import { api as sdkApi, fetch } from 'sdk';
import { db, eq, sql } from 'sdk/db';
import { raids, secrets } from './schema.js';
import { createBot } from '../../../core/bot.js';

// SDK бросает исключения, ядро ждёт {ok, result|error_code}
async function api(method, params) {
  try {
    return { ok: true, result: await sdkApi[method](params) };
  } catch (e) {
    return { ok: false, error_code: e?.error_code ?? e?.code ?? 400, description: String(e?.description ?? e?.message ?? e), parameters: e?.parameters };
  }
}

const parse = (r) => (r ? JSON.parse(r.row) : null);
const store = {
  async get(chatId) { return parse(await db.select().from(raids).where(eq(raids.chat_id, String(chatId))).get()); },
  async findByShort(short) { return parse(await db.select().from(raids).where(eq(raids.short, short)).orderBy(sql`${raids.updated_at} desc`).get()); },
  async put(row) {
    const v = { chat_id: String(row.chatId), short: row.state.short, wake_at: row.wakeAt ?? null, updated_at: Date.now(), row: JSON.stringify(row) };
    await db.insert(raids).values(v).onConflictDoUpdate({ target: raids.chat_id, set: v }).run();
  },
  async listDue(now, limit = 20) {
    return (await db.select().from(raids).where(sql`${raids.wake_at} is not null and ${raids.wake_at} <= ${now}`).limit(limit).all()).map(parse);
  },
};

export async function getBot() {
  const key = await db.select().from(secrets).where(eq(secrets.name, 'anthropic')).get();
  return createBot({ api, store, gm: key ? { apiKey: key.value, fetch } : null });
}

export async function setKey(message) {
  const [, value] = (message.text || '').split(/\s+/);
  if (message.chat.type !== 'private' || !value) return false;
  await db.insert(secrets).values({ name: 'anthropic', value }).onConflictDoUpdate({ target: secrets.name, set: { value } }).run();
  try { await sdkApi.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }); } catch { /* не критично */ }
  await sdkApi.sendMessage({ chat_id: message.chat.id, text: 'Ключ AI GM сохранён, сообщение с ним удалено' });
  return true;
}
