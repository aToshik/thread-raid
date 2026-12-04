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
export const ARCHETYPES = Object.freeze({ GUARD: 'Страж', BLADE: 'Клинок', SPARK: 'Искра' });
export const PRESETS = Object.freeze({ AGGRO: 'Натиск', DEFEND: 'Оборона', FOCUS: 'Фокус' });

// Модификаторы: что видит игрок (name/hint) и что знает LLM (tactic) — без цифр.
export const MODIFIERS = Object.freeze({
  MOD_NONE: {
    icon: '⚪', name: 'Тишина', hint: 'Без сюрпризов. Подозрительно.',
    tactic: 'нейтрально; брать, когда отряд еле жив и дилемма не нужна',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_ACID_MIST: {
    icon: '🧪', name: 'Кислотный туман', hint: 'Все теряют HP в начале, лечение сильнее.',
    tactic: 'наказывает отряд без Искры, награждает лечение; хорош против здоровых отрядов',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_OVERCHARGE: {
    icon: '⚡', name: 'Перегрузка', hint: 'Клинок и Искра бьют сильнее, защита ниже у всех.',
    tactic: 'соблазняет на Натиск при низкой защите; дилемма для отрядов с раненым Клинком',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_IRON_WALL: {
    icon: '🛡', name: 'Железная стена', hint: 'Страж почти непробиваем.',
    tactic: 'выгоден Стражу на Обороне; без Стража бесполезен и выглядит как насмешка',
    phases: ['ROOM', 'BOSS'],
  },
  MOD_BOSS_RAGE: {
    icon: '😡', name: 'Ярость босса', hint: 'Босс бьёт больнее, но и сам открывается.',
    tactic: 'только для босса; гонка урона: рискнуть Натиском или пересидеть',
    phases: ['BOSS'],
  },
});

// Варианты комнаты (голосование отряда). label — дефолт, LLM может переименовать.
export const CHOICES = Object.freeze({
  RUSH:  { icon: '⚔️', label: 'Прорваться напролом',  tactic: 'больше урона, больше полученного урона' },
  SNEAK: { icon: '🥷', label: 'Прокрасться в обход',  tactic: 'первый удар, но меньше урона' },
  LOOT:  { icon: '💰', label: 'Обчистить сундук',     tactic: 'бонус к урону по боссу, враги крепче' },
  SAFE:  { icon: '🛡', label: 'Идти осторожно',       tactic: 'меньше урона по отряду, бой дольше' },
});

// Намерения босса: GM обязан намекнуть на намерение, не называя контр-пресет прямо.
export const BOSS_INTENTS = Object.freeze({
  SMASH:   { tell: 'замах, тяжёлый удар по всем', counter: 'DEFEND' },
  BULWARK: { tell: 'закрывается бронёй, ищет слабое место не он, а вы', counter: 'FOCUS' },
  CHANNEL: { tell: 'копит силу, стоит открытым, пока заряжается', counter: 'AGGRO' },
});

export const DEFAULT_BOSS_NAME = 'Архитектор Сбоев';
