import { api } from 'sdk';
export default async function (q) {
  await api.answerCallbackQuery({ callback_query_id: q.id, text: 'ok' });
}
