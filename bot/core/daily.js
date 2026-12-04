// «Вылазка дня»: календарь, стрик и карточка результата. Чистые функции, без таймеров и файлов,
// поэтому годятся и для адаптера на Mac, и для Serverless.
//
// row.daily = { enabled, tz, streak, best, wins, plays, lastDay, lastWinDay, bonusDay }
//   lastDay    — день последней начатой вылазки; по нему «новый день» запускается один раз
//   lastWinDay — день последней победы, от него считается серия
//   bonusDay   — день победы, которая даёт +5% HP в обычном /raid (действует только в этот день)

export const DEFAULT_TZ = 'Asia/Jerusalem';
export const BONUS_HP_PCT = 0.05;
/** Вылазка №1 — день запуска режима. */
const EPOCH = Date.UTC(2026, 11, 4);

export const newDaily = () => ({ enabled: true, tz: DEFAULT_TZ, streak: 0, best: 0, wins: 0, plays: 0, lastDay: null, lastWinDay: null, bonusDay: null });

export function isValidTz(tz) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch { return false; }
}

/** 'YYYY-MM-DD' в часовом поясе чата. */
export function dayKey(ms, tz = DEFAULT_TZ) {
  const zone = isValidTz(tz) ? tz : DEFAULT_TZ;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => parts.find((p) => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

const dayToUtc = (key) => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const dayNumber = (key) => Math.round((dayToUtc(key) - EPOCH) / 864e5) + 1;
export const prevDay = (key) => new Date(dayToUtc(key) - 864e5).toISOString().slice(0, 10);

/** Миллисекунды ближайшей полуночи в часовом поясе чата (с запасом в минуту, переходы на летнее время учтены перебором). */
export function nextMidnight(ms, tz = DEFAULT_TZ) {
  const today = dayKey(ms, tz);
  let lo = ms; let hi = ms + 26 * 3600e3;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (dayKey(mid, tz) === today) lo = mid; else hi = mid;
  }
  return hi;
}

/** Сид дня: одинаковый во всех чатах, поэтому у всех та же вылазка. */
export const daySeed = (key) => `daily:${key}`;

/** Серия, которую видят сегодня: сломана, если вчера не побеждали и сегодня ещё нет. */
export function currentStreak(d, today) {
  if (!d.lastWinDay) return 0;
  return d.lastWinDay === today || d.lastWinDay === prevDay(today) ? d.streak : 0;
}

/** Применить итог вылазки. Возвращает новое daily и признак, что серия выросла. */
export function applyResult(daily, outcome, day) {
  const d = { ...daily, plays: daily.plays + 1 };
  if (outcome !== 'VICTORY') return { daily: d, grew: false };
  if (d.lastWinDay === day) return { daily: d, grew: false }; // вторая победа за день серию не растит
  d.streak = d.lastWinDay === prevDay(day) ? d.streak + 1 : 1;
  d.best = Math.max(d.best, d.streak);
  d.wins += 1; d.lastWinDay = day; d.bonusDay = day;
  return { daily: d, grew: true };
}

/** Нужно ли сейчас запускать новую вылазку. */
export function shouldStart(row, nowMs) {
  const d = row.daily;
  if (!d?.enabled) return false;
  if (row.state && row.state.phase !== 'SUMMARY') return false; // идёт другой рейд, ждём его конца
  return d.lastDay !== dayKey(nowMs, d.tz);
}

/** Бонус к HP для обычного /raid: только в день победы в вылазке. */
export function raidBonus(row, nowMs) {
  const d = row.daily;
  return d && d.bonusDay && d.bonusDay === dayKey(nowMs, d.tz) ? BONUS_HP_PCT : 0;
}

/** Квадраты по фазам: 🟩 без потерь, 🟨 с потерями, 🟥 провал. */
export function squares(history) {
  return history.map((r) => {
    if (r.outcome !== 'WIN') return '🟥';
    return r.fighters.some((f) => f.downed) ? '🟨' : '🟩';
  }).join('');
}

/** Текст карточки результата. Без имён и спойлеров: можно пересылать. Обычный текст, без HTML. */
export function buildCard(state, daily, day) {
  const s = state;
  const win = s.outcome === 'VICTORY';
  const bossRounds = s.history.filter((r) => r.phase === 'BOSS').length;
  const lines = [`Вылазка дня №${s.daily?.no ?? dayNumber(day)} · ${day}`];
  lines.push(win ? `⚔️ Победа за ${bossRounds} ${bossRounds === 1 ? 'раунд' : 'раунда'} с боссом · отряд ${s.players.length}` : `💀 Поражение · отряд ${s.players.length}`);
  lines.push(squares(s.history));
  const boss = s.boss;
  if (boss) lines.push(`${boss.name}: ${win ? 'повержен' : `осталось ${Math.max(0, Math.round((100 * boss.hp) / boss.maxHp))}% HP`}`);
  const streak = currentStreak(daily, day);
  lines.push(streak > 0 ? `🔥 Серия: ${streak}${daily.best > streak ? ` (рекорд ${daily.best})` : ''}` : `🔥 Серия: 0${daily.best ? ` (рекорд ${daily.best})` : ''}`);
  return lines.join('\n');
}
