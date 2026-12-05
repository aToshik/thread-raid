import { actSet } from './acts.js';
// Игровой контент и баланс. Все числа здесь, чтобы крутить их после плейтеста,
// не трогая логику. AI GM меняет только тексты и modifier из белого списка.

export const ENGINE_VERSION = '0.1.0';
export const SCHEMA_VERSION = 1;

/** Тайминги фаз (мс). Дедлайн мягкий: фаза закрывается раньше, когда походили все. */
export const MODES = {
  FAST: { lobbyMs: 5 * 60e3, roomMs: 3 * 60e3, bossMs: 3 * 60e3, pauseMs: 40e3 },
  DAILY: { lobbyMs: 2 * 3600e3, roomMs: 2 * 3600e3, bossMs: 2 * 3600e3, pauseMs: 5 * 60e3 },
  /** «Вылазка дня»: короткая сессия на 5–10 минут, 2 комнаты и мини-босс. Лобби долгое: друзья подтягиваются в течение дня. */
  SORTIE: { lobbyMs: 2 * 3600e3, roomMs: 4 * 60e3, bossMs: 4 * 60e3, pauseMs: 40e3, rooms: 2, bossRounds: 2, bossHpMult: 0.65 },
};

export const LIMITS = {
  minPlayers: 1,
  maxPlayers: 4,
  rooms: 3,
  bossRounds: 3,
  ticksPerFight: 5,
  nameMaxChars: 16,
};

/** Архетипы (FR-01). Пассивки реализованы в combat.js. */
export const ARCHETYPES = {
  GUARD: { code: 'G', label: 'Воин', emoji: '⚔️', hp: 150, atk: 16, def: 10, passive: 'Провокация: враги бьют Воина в 60% случаев', desc: 'танк в тяжёлой броне, принимает удары на себя' },
  BLADE: { code: 'B', label: 'Разбойник', emoji: '🗡', hp: 100, atk: 27, def: 5, passive: 'Удар в спину: 20% шанс крита ×1.8', desc: 'мастер урона, бьёт больнее всех, но хрупкий' },
  SPARK: { code: 'S', label: 'Клирик', emoji: '✨', hp: 90, atk: 15, def: 4, passive: 'Молитва: каждый ход лечит самого раненого союзника', desc: 'лекарь, держит отряд на ногах' },
};

/** Тактические пресеты (FR-02). atk/def — множители. */
export const PRESETS = {
  AGGRO: { code: 'A', label: 'Ярость', emoji: '🔥', atk: 1.25, def: 0.85, hint: '+25% урона, −15% защиты', desc: 'бить изо всех сил, забыв про защиту' },
  DEFEND: { code: 'D', label: 'Защита', emoji: '🛡', atk: 0.85, def: 1.3, hint: '+30% защиты, самолечение при HP < 40%', desc: 'закрыться щитом и пережить удар' },
  FOCUS: { code: 'F', label: 'Прицел', emoji: '🎯', atk: 1.35, def: 1.0, hint: '+35% урона по самой слабой цели', desc: 'добивать раненых и искать брешь в броне' },
};
export const DEFAULT_PRESET = { GUARD: 'DEFEND', BLADE: 'AGGRO', SPARK: 'FOCUS' };

/**
 * Формат эффектов общий с /gm: dmg_mult/def_mult по архетипу или ALL, heal_mult,
 * hp_pct_on_start (−0.08 = минус 8% max HP в начале боя), boss_dmg_mult (урон врагов по героям),
 * boss_taken_mult (урон героев по врагам). Отсутствующее поле = 1 (или 0 для hp_pct_on_start).
 */

/** Белый список модификаторов AI GM (AI_GM_SPEC §2). */
export const MODIFIERS = {
  MOD_NONE: { icon: '🌫', label: 'Затишье', desc: 'Без особых условий', effects: {} },
  MOD_ACID_MIST: { icon: '☠️', label: 'Ядовитые испарения', desc: 'Все теряют 8% HP в начале боя, лечение +20%', effects: { hp_pct_on_start: -0.08, heal_mult: 1.2 } },
  MOD_OVERCHARGE: { icon: '🔥', label: 'Боевой транс', desc: 'Разбойник и Клирик: урон +20%, защита −15%', effects: { dmg_mult: { BLADE: 1.2, SPARK: 1.2 }, def_mult: { BLADE: 0.85, SPARK: 0.85 } } },
  MOD_IRON_WALL: { icon: '✝️', label: 'Освящённая земля', desc: 'Защита Воина +30%', effects: { def_mult: { GUARD: 1.3 } } },
  MOD_BOSS_RAGE: { icon: '🌑', label: 'Кровавая луна', desc: 'Враги бьют на 25% сильнее, но получают на 25% больше', effects: { boss_dmg_mult: 1.25, boss_taken_mult: 1.15 } },
};

/**
 * Варианты прохождения комнаты (FR-03). Механику задаёт движок, GM выбирает два id и пишет подписи.
 * Дополнительно к общим эффектам: enemy_hp_mult, first_strike (враги бьют первыми на 1-м тике),
 * reward_boss_dmg (бонус к урону по боссу при победе в комнате).
 */
export const CHOICES = {
  RUSH: { label: 'Ворваться с боем', hint: '+20% урона, но враги бьют первыми', effects: { dmg_mult: { ALL: 1.2 }, first_strike: true, reward_boss_dmg: 0.05 } },
  SNEAK: { label: 'Тайный ход', hint: 'Враги −25% HP, но без трофея', effects: { enemy_hp_mult: 0.75, reward_boss_dmg: 0 } },
  LOOT: { label: 'Вскрыть сундук', hint: 'Трофей +15% урона по боссу, но по вам +15%', effects: { boss_dmg_mult: 1.15, reward_boss_dmg: 0.15 } },
  SAFE: { label: 'Сомкнуть щиты', hint: 'По вам −20% урона', effects: { boss_dmg_mult: 0.8, reward_boss_dmg: 0.05 } },
};

/** Базовые статы врагов на одного игрока; комната k усиливает их на roomScale^(k-1). */
export const ENEMIES = {
  RAT: { emoji: '👺', name: 'Гоблин-налётчик', hp: 60, atk: 15, def: 3 },
  DRONE: { emoji: '🏹', name: 'Скелет-лучник', hp: 55, atk: 17, def: 5 },
  GOLEM: { emoji: '🗿', name: 'Каменный голем', hp: 80, atk: 13, def: 8 },
  WISP: { emoji: '👻', name: 'Блуждающий огонёк', hp: 48, atk: 19, def: 2 },
};
export const ROOM_SCALE = 1.15;

/** Последствия комнаты. */
export const ROOM_RULES = {
  lossBossHpPct: 0.1, // проиграли комнату: босс +10% HP
  reviveHpPct: 0.3, // упавшие встают с 30% HP
  restHealPct: 0.15, // после комнаты все лечатся на 15%
  preBossHealPct: 0.25, // перед боссом ещё +25%
};

/** Фоллбэк-пул сцен (ROADMAP этап 4). GM может переписать тексты через GM_SCENE. */
export const SCENES = [
  { id: 'R01', artTag: 'crypt', enemy: 'RAT', modifier: 'MOD_ACID_MIST', choices: ['RUSH', 'SAFE'], acts: actSet('Закрыться от пара', 'Найти сток воды', 'Гнать гоблинов', 'Выбить решётку', 'Тиснуть кошельки', 'Разогнать пар'), title: 'Затопленный склеп', text: 'Из канав поднимается ядовитый пар, а гоблины уже делят ваши кошельки.' },
  { id: 'R02', artTag: 'armory', enemy: 'DRONE', modifier: 'MOD_OVERCHARGE', choices: ['LOOT', 'SNEAK'], acts: actSet('Щиты вверх', 'Высмотреть лучников', 'Лезть на стойки', 'Снести стойку', 'Вскрыть сундук', 'Заговорить ржавчину'), title: 'Оружейная мёртвых', text: 'Скелеты-лучники стерегут ржавые стойки. В углу поблёскивает окованный сундук.' },
  { id: 'R03', artTag: 'gate', enemy: 'GOLEM', modifier: 'MOD_IRON_WALL', choices: ['RUSH', 'SNEAK'], acts: actSet('Встать перед големом', 'Проверить лаз', 'Разбудить кувалдой', 'Вынести ворота', 'Снять замок с ворот', 'Стереть руну голема'), title: 'Зал стражей', text: 'Каменный голем дремлет у ворот. Сбоку осыпается узкий тайный лаз.' },
  { id: 'R04', artTag: 'swamp', enemy: 'WISP', modifier: 'MOD_BOSS_RAGE', choices: ['SAFE', 'LOOT'], acts: actSet('Держаться кочек', 'Пойти за огоньком', 'Гасить огоньки', 'Прорубить тропу', 'Достать сундук из тины', 'Успокоить луну'), title: 'Болото огоньков', text: 'Огоньки манят в трясину и злятся, когда за ними не идут. Луна над болотом багровеет.' },
  { id: 'R05', artTag: 'library', enemy: 'DRONE', modifier: 'MOD_NONE', choices: ['LOOT', 'SAFE'], acts: actSet('Прикрыться стеллажами', 'Найти нужную полку', 'Бить скелетов-стражей', 'Выбить дверь хранилища', 'Вскрыть запретный том', 'Снять печать с книг'), title: 'Библиотека лича', text: 'Полки ломятся от запретных книг. Скелеты охраняют их, не умея читать.' },
  { id: 'R06', artTag: 'bridge', enemy: 'RAT', modifier: 'MOD_OVERCHARGE', choices: ['RUSH', 'LOOT'], acts: actSet('Держать мост щитами', 'Искать обход под мостом', 'Не платить, а бить', 'Сломать шлагбаум', 'Стащить кассу гоблинов', 'Заговорить канаты'), title: 'Подвесной мост', text: 'Мост скрипит над пропастью. Гоблины требуют пошлину и не принимают торг.' },
  { id: 'R07', artTag: 'mine', enemy: 'GOLEM', modifier: 'MOD_ACID_MIST', choices: ['SAFE', 'SNEAK'], acts: actSet('Подпереть кровлю', 'Идти по карнизу', 'Бить сквозь капель', 'Обрушить свод на голема', 'Открыть вентиль', 'Нейтрализовать яд'), title: 'Ядовитые копи', text: 'С потолка капает яд и точит камень голема. И ваши доспехи заодно.' },
];

/** Намерения босса: телеграфируются заранее, правильный пресет — контр (+20% урона, −20% входящего). */
export const BOSS_INTENTS = {
  SMASH: { label: 'Могильный удар', hint: 'бьёт на 40% сильнее', counter: 'DEFEND', text: 'Король-лич заносит посох, и земля под отрядом трескается.', omen: 'Воздух гудит, плиты под ногами дрожат. Что-то тяжёлое вот-вот упадёт.' },
  BULWARK: { label: 'Костяной щит', hint: 'защита +8', counter: 'FOCUS', text: 'Вокруг лича смыкаются кости. Ищите брешь в броне.', omen: 'Кости срастаются в панцирь, но между рёбер что-то блестит. Лобовая атака увязнет.' },
  CHANNEL: { label: 'Тёмный ритуал', hint: 'лечится на 8%, если не снести 15% HP', counter: 'AGGRO', text: 'Лич шепчет заклинание, и его раны затягиваются. Прервите ритуал!', omen: 'Лич шепчет, зелёное пламя в глазницах разгорается. Время работает на него.' },
};
export const COUNTER_BONUS = { out: 1.2, in: 0.8 };

/**
 * Приёмы классов в бою с боссом (второй выбор рядом со стойкой). Два на класс, слот '1' и '2'.
 * После использования приём перезаряжается один раунд (SKILL_COOLDOWN_ROUNDS), числа крутятся тут.
 * Эффекты считает combat.js по полю fx.
 */
export const SKILL_COOLDOWN_ROUNDS = 1;
/** Приёмы 3 и 4 открываются уровнем героя (hero.js); первые два есть у всех. */
export const SKILL_UNLOCK = { '1': 1, '2': 1, '3': 3, '4': 6 };
export const SKILLS = {
  GUARD: [
    { id: 'TAUNT', slot: '1', emoji: '🛡', label: 'Заслон', fx: 'taunt', desc: 'все удары врагов идут в тебя, но урон по тебе −40%' },
    { id: 'RALLY', slot: '2', emoji: '📯', label: 'Боевой клич', fx: 'rally', desc: 'весь отряд бьёт на 15% сильнее' },
    { id: 'BASH', slot: '3', emoji: '💥', label: 'Оглушающий удар', fx: 'stun', desc: 'в первые 2 такта враги бьют вполсилы' },
    { id: 'FORT', slot: '4', emoji: '🏯', label: 'Несокрушимость', fx: 'fortress', desc: 'щит на 35% твоего HP в начале боя и лечение на 10% HP на 3-м такте' },
  ],
  BLADE: [
    { id: 'RUSH', slot: '1', emoji: '⚡', label: 'Рывок', fx: 'rush', desc: 'первые 2 такта удар ×1.7 и мимо брони, но по тебе +25% урона весь раунд' },
    { id: 'SMOKE', slot: '2', emoji: '🌫', label: 'Дымовая завеса', fx: 'smoke', desc: 'каждый третий удар врагов по отряду уходит в молоко' },
    { id: 'POISON', slot: '3', emoji: '🧪', label: 'Яд на клинках', fx: 'poison', desc: 'в конце каждого такта враги теряют 3% своего HP, броня не спасает' },
    { id: 'EXEC', slot: '4', emoji: '☠️', label: 'Казнь', fx: 'execute', desc: 'удар ×2.2 по врагам с HP ниже 40%' },
  ],
  SPARK: [
    { id: 'WARD', slot: '1', emoji: '🔆', label: 'Святой щит', fx: 'ward', desc: 'в начале боя все получают щит на 20% своего HP' },
    { id: 'HOPE', slot: '2', emoji: '🙏', label: 'Свет надежды', fx: 'hope', desc: 'на 3-м такте отряд лечится на 18% HP, упавшие встают' },
    { id: 'SMITE', slot: '3', emoji: '🌩', label: 'Кара небес', fx: 'smite', desc: 'твой урон ×1.8 весь раунд' },
    { id: 'GRACE', slot: '4', emoji: '🕊', label: 'Благодать', fx: 'grace', desc: 'на 2-м такте отряд лечится на 12% HP и получает щит на 10% HP' },
  ],
};
export const SKILL_NONE = '0';

/** Цель удара героев в бою с боссом. */
export const TARGETS = {
  BOSS: { code: 'B', emoji: '💀', label: 'Король-лич', desc: 'бить самого босса' },
  ADDS: { emoji: '🦴', label: 'Прислужники', desc: 'сначала срубить костяных слуг: пока они живы, босс закрыт щитом и получает на 15% меньше' },
};
/** Костяные слуги: вызываются каждый раунд, живут только в нём. 1 слуга, 2 слуги при отряде из 4. */
export const ADDS = { name: 'Костяной слуга', hp: 30, atk: 9, def: 2, shieldedBossTaken: 0.85, count: (n) => (n >= 4 ? 2 : 1) };
/** HP слуг босса из state; для старых сохранений без addsHp все целы. */
export function addsHpOf(b) {
  return Array.isArray(b.addsHp) ? b.addsHp : Array.from({ length: b.adds || 0 }, () => ADDS.hp);
}

export const BOSS = {
  name: 'Король-лич',
  emoji: '💀',
  /** HP босса по размеру отряда (индекс = число игроков), подобрано tools/balance.js */
  hpByParty: [0, 230, 470, 740, 1030],
  atkBase: 22,
  atkPerPlayer: 3,
  def: 4,
  attacksPerTick: (n) => (n >= 3 ? 2 : 1),
  enrageAt: 0.3,
  enrageAtk: 1.25,
  reviveHpPct: 0.25, // упавшие в раунде встают к следующему с 25%
};

/** Фоллбэк-комментарии GM. {name} подставляет код, модель ников не видит. */
export const ROASTS = {
  aggroLowHp: '{name} в Ярости на {hp}% HP. Смело. Больно.',
  topDamage: '{name} сегодня главный аргумент отряда: {dmg} урона.',
  topHeal: '{name} лечит отряд на {heal} HP. Остальные, скажите спасибо.',
  wipe: 'Отряд лёг целиком. Летописец запишет это как «тактическое отступление».',
  noVotes: 'Никто не проголосовал, так что решила судьба. Судьба тоже не в восторге.',
  bossCounter: 'Лич готовил {intent}, а вы ответили правильно. Подозрительно умно.',
  generic: 'Выжили. Это уже больше, чем обещал трактирщик.',
};

// ---------------------------------------------------------------- действия в комнате (data-driven)
//
// Эффект: { op, value, scope?, per?, cap?, when? }
//   op     — один из ROOM_OPS (набор примитивов, их знает движок)
//   value  — доля: +0.1 это +10%, −0.12 это −12%. Для *_mult итоговый множитель = 1 + сумма
//   scope  — 'party' (по умолчанию), 'actor' (класс того, кто выбрал действие)
//   per    — 'actor': value умножается на число игроков, выбравших это действие
//   cap    — потолок по модулю для суммы этой записи (после per)
//   when   — условие по числу игроков с действием: { action:'COVER', min?, max? }, например «никто не прикрыл»
// Движок только читает эти записи (см. collectRoomEffects в engine.js). Чтобы добавить действие, комнату
// или класс, достаточно новой записи ниже и в SCENES: правок кода не нужно (см. engine/CONTENT.md).
export const ROOM_OPS = ['enemy_hp_mult', 'dmg_taken_mult', 'dmg_mult', 'def_mult', 'heal_pct', 'reward_add', 'cancel_modifier', 'first_strike'];

/** classes: список классов, которым доступно действие. Без classes действие общее. */
export const ROOM_ACTIONS = {
  COVER: { emoji: '🛡', label: 'Прикрыть', hint: 'Отряд получает −8% урона за каждого (до −20%). Если никто не прикрыл, на 25% больше',
    effects: [
      { op: 'dmg_taken_mult', value: -0.08, per: 'actor', cap: 0.2 },
    ] },
  SCOUT: { emoji: '🔭', label: 'Разведать', hint: 'Враги −6% HP за разведчика (до двух). Открывает тайный путь комнаты',
    effects: [{ op: 'enemy_hp_mult', value: -0.06, per: 'actor', cap: 0.12 }] },
  STRIKE: { emoji: '⚔️', label: 'Атаковать', hint: '+6% урона отряду за каждого (до +15%) и первый удар за вами',
    effects: [{ op: 'dmg_mult', value: 0.06, per: 'actor', cap: 0.15 }, { op: 'first_strike', value: 1 }] },
  BREAK_DOOR: { emoji: '🚪', label: 'Выбить дверь', classes: ['GUARD'], hint: 'Враги −15% HP, но Воин получает на 25% больше урона',
    effects: [{ op: 'enemy_hp_mult', value: -0.15 }, { op: 'def_mult', value: -0.25, scope: 'actor' }] },
  PICK_LOCK: { emoji: '🗝', label: 'Вскрыть замок', classes: ['BLADE'], hint: 'Трофей +10% урона по боссу (+4%, если никто не прикрыл)',
    effects: [{ op: 'reward_add', value: 0.1, when: { action: 'COVER', min: 1 } }, { op: 'reward_add', value: 0.04, when: { action: 'COVER', max: 0 } }] },
  LIFT_CURSE: { emoji: '✨', label: 'Снять проклятие', classes: ['SPARK'], hint: 'Гасит модификатор комнаты, отряд лечится на 10% HP',
    effects: [{ op: 'cancel_modifier', value: 1 }, { op: 'heal_pct', value: 0.1 }] },
};
/**
 * Действия комнаты в порядке показа: [{ id, emoji, label, hint, classes }]. label берётся из scene.acts (подача под сцену),
 * без acts предлагаются все общие действия со стандартными названиями. arch: оставить только доступные классу.
 */
export function sceneActions(acts, arch = null) {
  const entries = acts && Object.keys(acts).length
    ? Object.entries(acts).filter(([id]) => ROOM_ACTIONS[id])
    : Object.entries(ROOM_ACTIONS).filter(([, a]) => !a.classes).map(([id, a]) => [id, a.label]);
  return entries
    .map(([id, v]) => ({ id, emoji: (typeof v === 'object' && v.emoji) || ROOM_ACTIONS[id].emoji, label: typeof v === 'string' ? v : v.label, hint: ROOM_ACTIONS[id].hint, classes: ROOM_ACTIONS[id].classes ?? null }))
    .filter((a) => !arch || !a.classes || a.classes.includes(arch));
}

/** Правила комнаты, которые действуют всегда (условия смотрят на выбор отряда). */
export const ROOM_GLOBAL_EFFECTS = [
  { op: 'dmg_taken_mult', value: 0.25, when: { action: 'COVER', max: 0 }, label: 'Никто не прикрыл отряд' },
];
/** Действие по умолчанию, если игрок не сходил к дедлайну. */
export const DEFAULT_ROOM_ACTION = 'STRIKE';
/** Базовый трофей за зачищенную комнату и потолок суммы. */
export const ROOM_REWARD = { base: 0.02, cap: 0.12 };

/** Тайный путь комнаты: открывается условием when, эффекты в той же схеме. Нужен у каждой сцены из SCENES. */
export const SECRET_PATHS = {
  R01: { label: 'Спустить воду из склепа', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R02: { label: 'Обрушить стойки на стражу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R03: { label: 'Пройти лазом за спину голему', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.15 }, { op: 'reward_add', value: 0.04 }] },
  R04: { label: 'Пойти за огоньками по кочкам', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R05: { label: 'Поджечь полку и обойти стражу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R06: { label: 'Пробраться под мостом', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R07: { label: 'Обойти капли по карнизу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
};
