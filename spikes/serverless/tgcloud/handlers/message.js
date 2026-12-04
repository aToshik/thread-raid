import { api, fetch } from 'sdk';
import { db, eq, sql } from 'sdk/db';
import { counters, secrets, deadlines } from '../schema.js';

// Stage 0, Serverless: SQLite, исходящий HTTP, LLM, таймеры, лимит времени.
// Команды: /db /env /http /llm /setkey <key> (только в личке) /slow <сек> /bg /poll <сек> /sweep
export default async function (message) {
  const chatId = message.chat.id;
  const [cmd, arg] = (message.text || '').split(/\s+/);
  const say = (text) => api.sendMessage({ chat_id: chatId, text: String(text).slice(0, 4000) });
  const t0 = Date.now();

  // Ленивая проверка просроченных дедлайнов на ЛЮБОЙ апдейт
  await sweep(say);

  switch (cmd?.replace(/@.*/, '')) {
    case '/db': {
      await db.insert(counters).values({ chat_id: chatId, value: 1 })
        .onConflictDoUpdate({ target: counters.chat_id, set: { value: sql`${counters.value} + 1` } }).run();
      const row = await db.select().from(counters).where(eq(counters.chat_id, chatId)).get();
      return say(`SQLite ok: счётчик = ${row.value} (${Date.now() - t0} мс)`);
    }
    case '/env': {
      return say([
        `setTimeout: ${typeof setTimeout}`, `setInterval: ${typeof setInterval}`,
        `queueMicrotask: ${typeof queueMicrotask}`, `crypto.randomUUID: ${typeof crypto?.randomUUID}`,
        `process: ${typeof process}`, `Date.now: ${Date.now()}`,
      ].join('\n'));
    }
    case '/http': {
      try {
        const r = await fetch('https://httpbin.org/post', { method: 'POST', body: fetch.body.json({ hello: 'raid' }) });
        const j = await r.json();
        return say(`HTTP ok: status ${r.status}, echo ${JSON.stringify(j.json)} (${Date.now() - t0} мс)`);
      } catch (e) { return say(`HTTP fail: ${e}`); }
    }
    case '/setkey': {
      if (message.chat.type !== 'private') return say('Только в личке');
      await db.insert(secrets).values({ name: 'anthropic', value: arg })
        .onConflictDoUpdate({ target: secrets.name, set: { value: arg } }).run();
      try { await api.deleteMessage({ chat_id: chatId, message_id: message.message_id }); } catch {}
      return say('Ключ сохранён, сообщение с ним удалено');
    }
    case '/llm': {
      const k = await db.select().from(secrets).where(eq(secrets.name, 'anthropic')).get();
      if (!k) return say('Сначала /setkey в личке');
      try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': k.value, 'anthropic-version': '2023-06-01' },
          body: fetch.body.json({ model: 'claude-haiku-5-5', max_tokens: 200,
            messages: [{ role: 'user', content: 'Ты мастер подземелья. Одной фразой опиши, как каменный голем встречает трёх героев.' }] }),
        });
        const j = await r.json();
        return say(`LLM status ${r.status} (${Date.now() - t0} мс):\n${j.content?.[0]?.text ?? JSON.stringify(j).slice(0, 500)}`);
      } catch (e) { return say(`LLM fail: ${e} (${Date.now() - t0} мс)`); }
    }
    case '/slow': {
      // Ищем лимит времени выполнения: держим хендлер N секунд через httpbin delay
      const n = Math.min(60, Number(arg) || 10);
      await say(`Старт ожидания ${n} с`);
      try { await fetch(`https://httpbin.org/delay/${Math.min(10, n)}`); } catch (e) { await say(`fetch delay fail: ${e}`); }
      let left = n - 10;
      while (left > 0) { try { await fetch(`https://httpbin.org/delay/${Math.min(10, left)}`); } catch {} left -= 10; }
      return say(`Дожили до ${Date.now() - t0} мс`);
    }
    case '/bg': {
      // Живёт ли промис после возврата из хендлера?
      fetch('https://httpbin.org/delay/3').then(() => say('bg: промис после return ДОЖИЛ')).catch((e) => say(`bg fail ${e}`));
      if (typeof setTimeout === 'function') setTimeout(() => say('bg: setTimeout 5 с сработал'), 5000);
      return say('bg: хендлер вернулся, ждём…');
    }
    case '/poll': {
      const sec = Math.min(600, Math.max(5, Number(arg) || 10));
      const r = await api.sendPoll({ chat_id: chatId, question: `⏱ Serverless таймер ${sec} с`,
        options: [{ text: 'Атака' }, { text: 'Защита' }], is_anonymous: false, open_period: sec });
      await db.insert(deadlines).values({ poll_id: r.poll.id, chat_id: chatId, due_at: Date.now() + sec * 1000 }).run();
      return;
    }
    case '/sweep': return say('sweep выполнен');
    case '/help': case '/start':
      return say('Serverless spike: /db /env /http /llm /setkey /slow 30 /bg /poll 10 /sweep');
  }
}

async function sweep(say) {
  const due = await db.select().from(deadlines).all();
  for (const d of due) if (d.due_at <= Date.now()) {
    await db.delete(deadlines).where(eq(deadlines.poll_id, d.poll_id)).run();
    await api.sendMessage({ chat_id: d.chat_id, text: `🧹 Ленивый sweep закрыл дедлайн ${d.poll_id}, опоздание ${Date.now() - d.due_at} мс` });
  }
}
