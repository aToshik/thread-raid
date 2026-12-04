// Детерминированный ГСЧ (mulberry32). Состояние — одно uint32, хранится в MatchState.rng,
// поэтому любой матч можно воспроизвести по seed и списку действий.

/** Строку или число превращает в uint32-seed (FNV-1a). */
export function seedFrom(input) {
  const s = String(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Создаёт ГСЧ поверх объекта-держателя { rng: uint32 }; меняет holder.rng. */
export function makeRng(holder) {
  const next = () => {
    holder.rng = (holder.rng + 0x6d2b79f5) >>> 0;
    let t = holder.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** true с вероятностью p */
    chance: (p) => next() < p,
    /** целое в [0, n) */
    int: (n) => Math.floor(next() * n),
    /** элемент массива */
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    /** множитель разброса урона 0.9..1.1 */
    spread: () => 0.9 + next() * 0.2,
  };
}
