// Хранилище в памяти: для тестов и как эталон интерфейса Store.
// Интерфейс (все методы async, чтобы подошли SQLite в Serverless и node:sqlite на Mac):
//   get(chatId) -> row|null
//   findByShort(short) -> row|null      (короткий id матча из callback_data)
//   put(row)                            (row.chatId — ключ, row.wakeAt — когда разбудить)
//   listDue(now, limit) -> row[]        (wakeAt <= now)
// row = { chatId, state, meta, board, wakeAt }
const copy = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

export function createMemoryStore() {
  const rows = new Map();
  const heroes = new Map(); // постоянные герои игроков: userId -> профиль
  return {
    async get(chatId) { return copy(rows.get(String(chatId)) ?? null); },
    async findByShort(short) {
      let best = null;
      for (const r of rows.values()) if (r.state?.short === short && (!best || r.state.phaseStartedAt > best.state.phaseStartedAt)) best = r;
      return copy(best);
    },
    async put(row) { rows.set(String(row.chatId), copy(row)); },
    async listDue(now, limit = 20) {
      return [...rows.values()].filter((r) => r.wakeAt != null && r.wakeAt <= now).slice(0, limit).map(copy);
    },
    async getHero(userId) { return copy(heroes.get(String(userId)) ?? null); },
    async putHero(userId, profile) { heroes.set(String(userId), copy(profile)); },
    _rows: rows,
    _heroes: heroes,
  };
}
