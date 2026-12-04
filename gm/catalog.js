// Справочник id и текстов для AI GM. Только тексты и id: числа эффектов живут
// в engine/src/content.js и сюда намеренно не копируются, чтобы не разъехаться.

export const LIMITS = Object.freeze({
  title: 36,   // заголовок сцены
  text: 140,   // описание сцены
  roast: 120,  // подкол по итогам раунда (после подстановки имён)
  label: 32,   // подпись кнопки варианта
  epilogue: 220,
  mvp_line: 90,
  callback_bytes: 64, // Telegram: callback_data 1-64 bytes
  name: 16,    // имя игрока в тексте GM
});

export const PHASES = Object.freeze(['ROOM', 'BOSS', 'SUMMARY']);
export const ARCHETYPES = Object.freeze({ GUARD: 'Воин', BLADE: 'Разбойник', SPARK: 'Клирик' });
export const PRESETS = Object.freeze({ AGGRO: 'Ярость', DEFEND: 'Защита', FOCUS: 'Прицел' });

// Модификаторы: что видит игрок (name/hint) и что знает LLM (tactic) — без цифр.
export const MODIFIERS = Object.freeze({
  MOD_NONE: {
    icon: '🌫', name: 'Затишье', hint: 'Без сюрпризов. Подозрительно.',
    tactic: 'нейтрально; брать, когда отряд еле жив и дилемма не нужна',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_ACID_MIST: {
    icon: '☠️', name: 'Ядовитые испарения', hint: 'Все теряют HP в начале, лечение сильнее.',
    tactic: 'наказывает отряд без Клирика, награждает лечение; хорош против здоровых отрядов; образы: яд, болотный пар, миазмы',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_OVERCHARGE: {
    icon: '🔥', name: 'Боевой транс', hint: 'Разбойник и Клирик бьют сильнее, но хуже защищены.',
    tactic: 'соблазняет на Ярость при низкой защите; дилемма для отрядов с раненым Разбойником; образы: барабаны, руны силы, жар',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_IRON_WALL: {
    icon: '✝️', name: 'Освящённая земля', hint: 'Воин почти непробиваем.',
    tactic: 'выгоден Воину в Защите; без Воина бесполезен и выглядит как насмешка; образы: святой круг, алтарь, свет',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_BOSS_RAGE: {
    icon: '🌑', name: 'Кровавая луна', hint: 'Враги бьют больнее, но и сами открываются.',
    tactic: 'только для босса; гонка урона: рискнуть Яростью или пересидеть; образы: багровая луна, вой, безумие',
    phases: ['BOSS'],
  },
});

// Варианты комнаты (голосование отряда). label — дефолт, LLM может переименовать.
// tactic обязан совпадать по смыслу с эффектами в engine/src/content.js.
export const CHOICES = Object.freeze({
  RUSH:  { icon: '⚔️', label: 'Ворваться с боем', tactic: 'больше урона, но враги бьют первыми' },
  SNEAK: { icon: '🕯', label: 'Тайный ход',       tactic: 'врагов меньше и они слабее, но трофея нет' },
  LOOT:  { icon: '💰', label: 'Вскрыть сундук',   tactic: 'большой трофей против босса, но по отряду бьют сильнее' },
  SAFE:  { icon: '🛡', label: 'Сомкнуть щиты',    tactic: 'по отряду бьют слабее, трофей маленький' },
});

// Намерения босса: GM обязан намекнуть на намерение, не называя контр-пресет прямо.
export const BOSS_INTENTS = Object.freeze({
  SMASH:   { tell: 'заносит посох, могильный удар по всем', counter: 'DEFEND' },
  BULWARK: { tell: 'закрывается костяным щитом, бить надо в одну брешь', counter: 'FOCUS' },
  CHANNEL: { tell: 'читает тёмный ритуал и лечится, стоит открытым, пока колдует', counter: 'AGGRO' },
});

export const DEFAULT_BOSS_NAME = 'Король-лич';
