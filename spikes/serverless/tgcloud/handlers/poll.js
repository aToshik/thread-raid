import { api } from 'sdk';
import { db, eq } from 'sdk/db';
import { deadlines } from '../schema.js';

// Главный вопрос: будит ли автозакрытие опроса (open_period) наш код без cron?
export default async function (poll) {
  console.log('poll update', poll.id, poll.is_closed);
  if (!poll.is_closed) return;
  const d = await db.select().from(deadlines).where(eq(deadlines.poll_id, poll.id)).get();
  if (!d) return;
  await db.delete(deadlines).where(eq(deadlines.poll_id, poll.id)).run();
  await api.sendMessage({ chat_id: d.chat_id, text: `⏰ poll-хендлер разбужен закрытием опроса, опоздание ${Date.now() - d.due_at} мс` });
}
