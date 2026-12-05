// Store на встроенном node:sqlite (Node ≥ 22.5): та же схема, что в Serverless (одна строка на чат).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function createSqliteStore(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS raids (
    chat_id TEXT PRIMARY KEY, short TEXT, wake_at INTEGER, updated_at INTEGER, row TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS raids_wake ON raids(wake_at);
    CREATE INDEX IF NOT EXISTS raids_short ON raids(short);
    CREATE TABLE IF NOT EXISTS heroes (user_id TEXT PRIMARY KEY, updated_at INTEGER, profile TEXT NOT NULL);`);
  const qHero = db.prepare('SELECT profile FROM heroes WHERE user_id = ?');
  const qHeroPut = db.prepare(`INSERT INTO heroes (user_id, updated_at, profile) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET updated_at = excluded.updated_at, profile = excluded.profile`);
  const qGet = db.prepare('SELECT row FROM raids WHERE chat_id = ?');
  const qShort = db.prepare('SELECT row FROM raids WHERE short = ? ORDER BY updated_at DESC LIMIT 1');
  const qPut = db.prepare(`INSERT INTO raids (chat_id, short, wake_at, updated_at, row) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET short = excluded.short, wake_at = excluded.wake_at, updated_at = excluded.updated_at, row = excluded.row`);
  const qDue = db.prepare('SELECT row FROM raids WHERE wake_at IS NOT NULL AND wake_at <= ? ORDER BY wake_at LIMIT ?');
  const parse = (r) => (r ? JSON.parse(r.row) : null);
  return {
    async get(chatId) { return parse(qGet.get(String(chatId))); },
    async findByShort(short) { return parse(qShort.get(short)); },
    async put(row) { qPut.run(String(row.chatId), row.state.short, row.wakeAt ?? null, Date.now(), JSON.stringify(row)); },
    async listDue(now, limit = 20) { return qDue.all(now, limit).map(parse); },
    async getHero(userId) { const r = qHero.get(String(userId)); return r ? JSON.parse(r.profile) : null; },
    async putHero(userId, profile) { qHeroPut.run(String(userId), Date.now(), JSON.stringify(profile)); },
    close() { db.close(); },
  };
}
