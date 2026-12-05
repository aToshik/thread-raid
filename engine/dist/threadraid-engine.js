// ThreadRaid engine v0.1.0. Собрано tools/build.js из engine/src, не редактировать руками.
'use strict';
(function (g) {

// ---- src/rng.js
// Детерминированный ГСЧ (mulberry32). Состояние — одно uint32, хранится в MatchState.rng,
// поэтому любой матч можно воспроизвести по seed и списку действий.

/** Строку или число превращает в uint32-seed (FNV-1a). */
function seedFrom(input) {
  const s = String(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Создаёт ГСЧ поверх объекта-держателя { rng: uint32 }; меняет holder.rng. */
function makeRng(holder) {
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

// ---- src/acts.js
// Названия действий комнаты под конкретную сцену. Чистые данные, без импортов.
//
// Сцена (запись SCENES или бит арки) может иметь поле acts: { <id действия из ROOM_ACTIONS>: 'Название под сцену' }.
// Действие остаётся примитивом с теми же эффектами, меняется только подача: «Прикрыть» в склепе
// становится «Задуть огарки». Набор ключей и есть набор действий комнаты. Без acts комната предлагает общие
// действия с их стандартными названиями.

/** actSet(прикрыть, разведать, атаковать, приём воина, приём разбойника, приём клирика) → acts. */
const actSet = (cover, scout, strike, door, lock, curse) => ({
  COVER: cover, SCOUT: scout, STRIKE: strike, BREAK_DOOR: door, PICK_LOCK: lock, LIFT_CURSE: curse,
});

// ---- src/content.js
// Игровой контент и баланс. Все числа здесь, чтобы крутить их после плейтеста,
// не трогая логику. AI GM меняет только тексты и modifier из белого списка.

const ENGINE_VERSION = '0.1.0';
const SCHEMA_VERSION = 1;

/** Тайминги фаз (мс). Дедлайн мягкий: фаза закрывается раньше, когда походили все. */
const MODES = {
  FAST: { lobbyMs: 5 * 60e3, roomMs: 3 * 60e3, bossMs: 3 * 60e3, pauseMs: 40e3 },
  DAILY: { lobbyMs: 2 * 3600e3, roomMs: 2 * 3600e3, bossMs: 2 * 3600e3, pauseMs: 5 * 60e3 },
  /** «Вылазка дня»: короткая сессия на 5–10 минут, 2 комнаты и мини-босс. Лобби долгое: друзья подтягиваются в течение дня. */
  SORTIE: { lobbyMs: 2 * 3600e3, roomMs: 4 * 60e3, bossMs: 4 * 60e3, pauseMs: 40e3, rooms: 2, bossRounds: 2, bossHpMult: 0.65 },
};

const LIMITS = {
  minPlayers: 1,
  maxPlayers: 4,
  rooms: 3,
  bossRounds: 3,
  ticksPerFight: 5,
  nameMaxChars: 16,
};

/** Архетипы (FR-01). Пассивки реализованы в combat.js. */
const ARCHETYPES = {
  GUARD: { code: 'G', label: 'Воин', emoji: '⚔️', hp: 150, atk: 16, def: 10, passive: 'Провокация: враги бьют Воина в 60% случаев', desc: 'танк в тяжёлой броне, принимает удары на себя' },
  BLADE: { code: 'B', label: 'Разбойник', emoji: '🗡', hp: 100, atk: 27, def: 5, passive: 'Удар в спину: 20% шанс крита ×1.8', desc: 'мастер урона, бьёт больнее всех, но хрупкий' },
  SPARK: { code: 'S', label: 'Клирик', emoji: '✨', hp: 90, atk: 15, def: 4, passive: 'Молитва: каждый ход лечит самого раненого союзника', desc: 'лекарь, держит отряд на ногах' },
};

/** Тактические пресеты (FR-02). atk/def — множители. */
const PRESETS = {
  AGGRO: { code: 'A', label: 'Ярость', emoji: '🔥', atk: 1.25, def: 0.85, hint: '+25% урона, −15% защиты', desc: 'бить изо всех сил, забыв про защиту' },
  DEFEND: { code: 'D', label: 'Защита', emoji: '🛡', atk: 0.85, def: 1.3, hint: '+30% защиты, самолечение при HP < 40%', desc: 'закрыться щитом и пережить удар' },
  FOCUS: { code: 'F', label: 'Прицел', emoji: '🎯', atk: 1.35, def: 1.0, hint: '+35% урона по самой слабой цели', desc: 'добивать раненых и искать брешь в броне' },
};
const DEFAULT_PRESET = { GUARD: 'DEFEND', BLADE: 'AGGRO', SPARK: 'FOCUS' };

/**
 * Формат эффектов общий с /gm: dmg_mult/def_mult по архетипу или ALL, heal_mult,
 * hp_pct_on_start (−0.08 = минус 8% max HP в начале боя), boss_dmg_mult (урон врагов по героям),
 * boss_taken_mult (урон героев по врагам). Отсутствующее поле = 1 (или 0 для hp_pct_on_start).
 */

/** Белый список модификаторов AI GM (AI_GM_SPEC §2). */
const MODIFIERS = {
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
const CHOICES = {
  RUSH: { label: 'Ворваться с боем', hint: '+20% урона, но враги бьют первыми', effects: { dmg_mult: { ALL: 1.2 }, first_strike: true, reward_boss_dmg: 0.05 } },
  SNEAK: { label: 'Тайный ход', hint: 'Враги −25% HP, но без трофея', effects: { enemy_hp_mult: 0.75, reward_boss_dmg: 0 } },
  LOOT: { label: 'Вскрыть сундук', hint: 'Трофей +15% урона по боссу, но по вам +15%', effects: { boss_dmg_mult: 1.15, reward_boss_dmg: 0.15 } },
  SAFE: { label: 'Сомкнуть щиты', hint: 'По вам −20% урона', effects: { boss_dmg_mult: 0.8, reward_boss_dmg: 0.05 } },
};

/** Базовые статы врагов на одного игрока; комната k усиливает их на roomScale^(k-1). */
const ENEMIES = {
  RAT: { emoji: '👺', name: 'Гоблин-налётчик', hp: 60, atk: 15, def: 3 },
  DRONE: { emoji: '🏹', name: 'Скелет-лучник', hp: 55, atk: 17, def: 5 },
  GOLEM: { emoji: '🗿', name: 'Каменный голем', hp: 80, atk: 13, def: 8 },
  WISP: { emoji: '👻', name: 'Блуждающий огонёк', hp: 48, atk: 19, def: 2 },
};
const ROOM_SCALE = 1.15;

/** Последствия комнаты. */
const ROOM_RULES = {
  lossBossHpPct: 0.1, // проиграли комнату: босс +10% HP
  reviveHpPct: 0.3, // упавшие встают с 30% HP
  restHealPct: 0.15, // после комнаты все лечатся на 15%
  preBossHealPct: 0.25, // перед боссом ещё +25%
};

/** Фоллбэк-пул сцен (ROADMAP этап 4). GM может переписать тексты через GM_SCENE. */
const SCENES = [
  { id: 'R01', artTag: 'crypt', enemy: 'RAT', modifier: 'MOD_ACID_MIST', choices: ['RUSH', 'SAFE'], acts: actSet('Закрыться от пара', 'Найти сток воды', 'Гнать гоблинов', 'Выбить решётку', 'Тиснуть кошельки', 'Разогнать пар'), title: 'Затопленный склеп', text: 'Из канав поднимается ядовитый пар, а гоблины уже делят ваши кошельки.' },
  { id: 'R02', artTag: 'armory', enemy: 'DRONE', modifier: 'MOD_OVERCHARGE', choices: ['LOOT', 'SNEAK'], acts: actSet('Щиты вверх', 'Высмотреть лучников', 'Лезть на стойки', 'Снести стойку', 'Вскрыть сундук', 'Заговорить ржавчину'), title: 'Оружейная мёртвых', text: 'Скелеты-лучники стерегут ржавые стойки. В углу поблёскивает окованный сундук.' },
  { id: 'R03', artTag: 'gate', enemy: 'GOLEM', modifier: 'MOD_IRON_WALL', choices: ['RUSH', 'SNEAK'], acts: actSet('Встать перед големом', 'Проверить лаз', 'Разбудить кувалдой', 'Вынести ворота', 'Снять замок с ворот', 'Стереть руну голема'), title: 'Зал стражей', text: 'Каменный голем дремлет у ворот. Сбоку осыпается узкий тайный лаз.' },
  { id: 'R04', artTag: 'swamp', enemy: 'WISP', modifier: 'MOD_BOSS_RAGE', choices: ['SAFE', 'LOOT'], acts: actSet('Держаться кочек', 'Пойти за огоньком', 'Гасить огоньки', 'Прорубить тропу', 'Достать сундук из тины', 'Успокоить луну'), title: 'Болото огоньков', text: 'Огоньки манят в трясину и злятся, когда за ними не идут. Луна над болотом багровеет.' },
  { id: 'R05', artTag: 'library', enemy: 'DRONE', modifier: 'MOD_NONE', choices: ['LOOT', 'SAFE'], acts: actSet('Прикрыться стеллажами', 'Найти нужную полку', 'Бить скелетов-стражей', 'Выбить дверь хранилища', 'Вскрыть запретный том', 'Снять печать с книг'), title: 'Библиотека лича', text: 'Полки ломятся от запретных книг. Скелеты охраняют их, не умея читать.' },
  { id: 'R06', artTag: 'bridge', enemy: 'RAT', modifier: 'MOD_OVERCHARGE', choices: ['RUSH', 'LOOT'], acts: actSet('Держать мост щитами', 'Искать обход под мостом', 'Не платить, а бить', 'Сломать шлагбаум', 'Стащить кассу гоблинов', 'Заговорить канаты'), title: 'Подвесной мост', text: 'Мост скрипит над пропастью. Гоблины требуют пошлину и не принимают торг.' },
  { id: 'R07', artTag: 'mine', enemy: 'GOLEM', modifier: 'MOD_ACID_MIST', choices: ['SAFE', 'SNEAK'], acts: actSet('Подпереть кровлю', 'Идти по карнизу', 'Бить сквозь капель', 'Обрушить свод на голема', 'Открыть вентиль', 'Нейтрализовать яд'), title: 'Ядовитые копи', text: 'С потолка капает яд и точит камень голема. И ваши доспехи заодно.' },
];

/** Намерения босса: телеграфируются заранее, правильный пресет — контр (+20% урона, −20% входящего). */
const BOSS_INTENTS = {
  SMASH: { label: 'Могильный удар', hint: 'бьёт на 40% сильнее', counter: 'DEFEND', text: 'Король-лич заносит посох, и земля под отрядом трескается.', omen: 'Воздух гудит, плиты под ногами дрожат. Что-то тяжёлое вот-вот упадёт.' },
  BULWARK: { label: 'Костяной щит', hint: 'защита +8', counter: 'FOCUS', text: 'Вокруг лича смыкаются кости. Ищите брешь в броне.', omen: 'Кости срастаются в панцирь, но между рёбер что-то блестит. Лобовая атака увязнет.' },
  CHANNEL: { label: 'Тёмный ритуал', hint: 'лечится на 8%, если не снести 15% HP', counter: 'AGGRO', text: 'Лич шепчет заклинание, и его раны затягиваются. Прервите ритуал!', omen: 'Лич шепчет, зелёное пламя в глазницах разгорается. Время работает на него.' },
};
const COUNTER_BONUS = { out: 1.2, in: 0.8 };

/**
 * Приёмы классов в бою с боссом (второй выбор рядом со стойкой). Два на класс, слот '1' и '2'.
 * После использования приём перезаряжается один раунд (SKILL_COOLDOWN_ROUNDS), числа крутятся тут.
 * Эффекты считает combat.js по полю fx.
 */
const SKILL_COOLDOWN_ROUNDS = 1;
/** Приёмы 3 и 4 открываются уровнем героя (hero.js); первые два есть у всех. */
const SKILL_UNLOCK = { '1': 1, '2': 1, '3': 3, '4': 6 };
const SKILLS = {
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
const SKILL_NONE = '0';

/** Цель удара героев в бою с боссом. */
const TARGETS = {
  BOSS: { code: 'B', emoji: '💀', label: 'Король-лич', desc: 'бить самого босса' },
  ADDS: { emoji: '🦴', label: 'Прислужники', desc: 'сначала срубить костяных слуг: пока они живы, босс закрыт щитом и получает на 15% меньше' },
};
/** Костяные слуги: вызываются каждый раунд, живут только в нём. 1 слуга, 2 слуги при отряде из 4. */
const ADDS = { name: 'Костяной слуга', hp: 30, atk: 9, def: 2, shieldedBossTaken: 0.85, count: (n) => (n >= 4 ? 2 : 1) };
/** HP слуг босса из state; для старых сохранений без addsHp все целы. */
function addsHpOf(b) {
  return Array.isArray(b.addsHp) ? b.addsHp : Array.from({ length: b.adds || 0 }, () => ADDS.hp);
}

const BOSS = {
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
const ROASTS = {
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
const ROOM_OPS = ['enemy_hp_mult', 'dmg_taken_mult', 'dmg_mult', 'def_mult', 'heal_pct', 'reward_add', 'cancel_modifier', 'first_strike'];

/** classes: список классов, которым доступно действие. Без classes действие общее. */
const ROOM_ACTIONS = {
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
function sceneActions(acts, arch = null) {
  const entries = acts && Object.keys(acts).length
    ? Object.entries(acts).filter(([id]) => ROOM_ACTIONS[id])
    : Object.entries(ROOM_ACTIONS).filter(([, a]) => !a.classes).map(([id, a]) => [id, a.label]);
  return entries
    .map(([id, v]) => ({ id, emoji: (typeof v === 'object' && v.emoji) || ROOM_ACTIONS[id].emoji, label: typeof v === 'string' ? v : v.label, hint: ROOM_ACTIONS[id].hint, classes: ROOM_ACTIONS[id].classes ?? null }))
    .filter((a) => !arch || !a.classes || a.classes.includes(arch));
}

/** Правила комнаты, которые действуют всегда (условия смотрят на выбор отряда). */
const ROOM_GLOBAL_EFFECTS = [
  { op: 'dmg_taken_mult', value: 0.25, when: { action: 'COVER', max: 0 }, label: 'Никто не прикрыл отряд' },
];
/** Действие по умолчанию, если игрок не сходил к дедлайну. */
const DEFAULT_ROOM_ACTION = 'STRIKE';
/** Базовый трофей за зачищенную комнату и потолок суммы. */
const ROOM_REWARD = { base: 0.02, cap: 0.12 };

/** Тайный путь комнаты: открывается условием when, эффекты в той же схеме. Нужен у каждой сцены из SCENES. */
const SECRET_PATHS = {
  R01: { label: 'Спустить воду из склепа', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R02: { label: 'Обрушить стойки на стражу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R03: { label: 'Пройти лазом за спину голему', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.15 }, { op: 'reward_add', value: 0.04 }] },
  R04: { label: 'Пойти за огоньками по кочкам', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R05: { label: 'Поджечь полку и обойти стражу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R06: { label: 'Пробраться под мостом', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
  R07: { label: 'Обойти капли по карнизу', when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: -0.06 }, { op: 'reward_add', value: 0.04 }] },
};

// ---- src/items.js
// Шмотки, расходники, золото. Чистые функции над профилем героя (см. hero.js).
// Профиль расширяется полями: gold, bag:[{id,t,r}], eq:{WEAPON,ARMOR,TRINKET → id|null}, stash:{CONS_ID:n}, belt:[CONS_ID], seq.
// Все числа тут, чтобы крутить баланс.

const BAG_CAP = 12;
const BELT_SLOTS = 3;
const SLOTS = { WEAPON: { emoji: '🗡', label: 'Оружие' }, ARMOR: { emoji: '🛡', label: 'Броня' }, TRINKET: { emoji: '📿', label: 'Талисман' } };
/** units — множитель силы шаблона, sell — цена продажи, w — веса дропа в комнате и у босса. */
const RARITY = {
  C: { label: 'Обычное', emoji: '⚪', units: 1, sell: 10, room: 70, boss: 45 },
  R: { label: 'Редкое', emoji: '🔵', units: 1.7, sell: 30, room: 27, boss: 42 },
  E: { label: 'Эпическое', emoji: '🟣', units: 2.6, sell: 90, room: 3, boss: 13 },
};
/** fx — бонус на единицу силы; ключи те же, что у перков (hp, atk, def, taken, crit, heal, shield). */
const ITEM_TEMPLATES = {
  SWORD: { slot: 'WEAPON', emoji: '🗡', name: 'Меч', fx: { atk: 0.06 } },
  AXE: { slot: 'WEAPON', emoji: '🪓', name: 'Топор', fx: { atk: 0.05, crit: 0.03 } },
  STAFF: { slot: 'WEAPON', emoji: '🪄', name: 'Посох', fx: { atk: 0.04, heal: 0.05 } },
  DAGGER: { slot: 'WEAPON', emoji: '🔪', name: 'Кинжал', fx: { atk: 0.04, crit: 0.05 } },
  MAIL: { slot: 'ARMOR', emoji: '🛡', name: 'Кольчуга', fx: { def: 0.08, hp: 0.03 } },
  PLATE: { slot: 'ARMOR', emoji: '🏰', name: 'Латы', fx: { def: 0.05, hp: 0.06 } },
  ROBE: { slot: 'ARMOR', emoji: '👘', name: 'Мантия', fx: { hp: 0.05, taken: -0.02 } },
  CLOAK: { slot: 'ARMOR', emoji: '🧥', name: 'Плащ', fx: { def: 0.04, taken: -0.03 } },
  AMULET: { slot: 'TRINKET', emoji: '📿', name: 'Амулет', fx: { hp: 0.05, heal: 0.04 } },
  RING: { slot: 'TRINKET', emoji: '💍', name: 'Кольцо', fx: { atk: 0.03, crit: 0.03 } },
  RUNE: { slot: 'TRINKET', emoji: '🔮', name: 'Рунный камень', fx: { shield: 0.05, def: 0.03 } },
  SIGIL: { slot: 'TRINKET', emoji: '🧿', name: 'Знак стража', fx: { taken: -0.03, atk: 0.02 } },
  /** Премиум: покупается за Telegram Stars, в дроп не попадает. */
  STAR_BLADE: { slot: 'WEAPON', emoji: '🌟', name: 'Клинок Звезды', fx: { atk: 0.08, crit: 0.04 }, premium: true },
};
const RARITY_PREFIX = { C: '', R: 'Закалённый ', E: 'Легендарный ' };

/** Расходники. heal — доля maxHp сразу, fx — бонус на один бой. price: gold или stars. */
const CONSUMABLES = {
  FLASK_S: { emoji: '🧪', name: 'Малая банка HP', heal: 0.3, price: { gold: 25 }, desc: 'сразу лечит 30% HP' },
  FLASK_L: { emoji: '⚗️', name: 'Большая банка HP', heal: 0.6, price: { gold: 60 }, desc: 'сразу лечит 60% HP' },
  ELIX_ATK: { emoji: '🔥', name: 'Эликсир ярости', fx: { atk: 0.2 }, price: { gold: 45 }, desc: '+20% урона на один бой' },
  ELIX_DEF: { emoji: '🛡', name: 'Эликсир стойкости', fx: { def: 0.25, taken: -0.1 }, price: { gold: 45 }, desc: '+25% защиты и −10% входящего урона на один бой' },
  ELIX_CRIT: { emoji: '🎯', name: 'Эликсир меткости', fx: { crit: 0.15 }, price: { gold: 45 }, desc: '+15% шанс крита на один бой' },
  ELIX_GREAT: { emoji: '🌟', name: 'Великий эликсир', fx: { atk: 0.2, def: 0.2, crit: 0.1, taken: -0.1 }, price: { stars: 25 }, premium: true, desc: '+20% урона, +20% защиты, +10% крита, −10% входящего на один бой' },
};
const SHOP = ['FLASK_S', 'FLASK_L', 'ELIX_ATK', 'ELIX_DEF', 'ELIX_CRIT', 'ELIX_GREAT', 'STAR_BLADE'];
const STAR_PRICES = { STAR_BLADE: 50 };
const STASH_CAP = 9; // на каждый вид
const RESPEC_COST = 100;
const GOLD_RULES = { perRoom: 15, win: 60, loss: 10, perBossRound: 5 };
const DROP_RULES = { roomChance: 0.35 };

const clampN = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(x) || 0)));
const EMPTY_EQ = () => ({ WEAPON: null, ARMOR: null, TRINKET: null });

const emptyInventory = () => ({ gold: 0, bag: [], eq: EMPTY_EQ(), stash: {}, belt: [], seq: 0 });

/** Вычищает инвентарь профиля от мусора. Возвращает только поля инвентаря. */
function normalizeInventory(raw) {
  const bag = [];
  const ids = new Set();
  for (const it of Array.isArray(raw?.bag) ? raw.bag : []) {
    const t = ITEM_TEMPLATES[it?.t];
    if (!t || !RARITY[it?.r] || typeof it.id !== 'string' || ids.has(it.id) || bag.length >= BAG_CAP + 3) continue;
    ids.add(it.id); bag.push({ id: it.id, t: it.t, r: it.r });
  }
  const eq = EMPTY_EQ();
  for (const slot of Object.keys(eq)) {
    const it = bag.find((x) => x.id === raw?.eq?.[slot]);
    if (it && ITEM_TEMPLATES[it.t].slot === slot) eq[slot] = it.id;
  }
  const stash = {};
  for (const [id, n] of Object.entries(raw?.stash ?? {})) if (CONSUMABLES[id] && n > 0) stash[id] = clampN(n, 0, STASH_CAP);
  const left = { ...stash };
  const belt = [];
  for (const id of Array.isArray(raw?.belt) ? raw.belt : []) {
    if (belt.length >= BELT_SLOTS) break;
    if (CONSUMABLES[id] && (left[id] ?? 0) > 0) { left[id]--; belt.push(id); }
  }
  return { gold: clampN(raw?.gold, 0, 1e9), bag, eq, stash, belt, seq: clampN(raw?.seq, 0, 1e9) };
}

const itemById = (inv, id) => inv.bag.find((x) => x.id === id) ?? null;
const itemName = (it) => `${ITEM_TEMPLATES[it.t].emoji} ${RARITY_PREFIX[it.r]}${ITEM_TEMPLATES[it.t].name}`;
/** Бонусы предмета: fx шаблона × units редкости. */
function itemFx(it) {
  const u = RARITY[it.r].units;
  return Object.fromEntries(Object.entries(ITEM_TEMPLATES[it.t].fx).map(([k, v]) => [k, Math.round(v * u * 1e4) / 1e4]));
}
const itemDesc = (it) => {
  const NAMES = { atk: 'урон', def: 'защита', hp: 'HP', crit: 'крит', heal: 'лечение', shield: 'щит', taken: 'входящий урон' };
  return Object.entries(itemFx(it)).map(([k, v]) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}% ${NAMES[k]}`).join(', ');
};

/** Сумма бонусов надетых вещей: тот же вид, что у перков. */
function gearFx(profile) {
  const inv = normalizeInventory(profile);
  const sum = { hp: 0, atk: 0, def: 0, taken: 0, crit: 0, heal: 0, shield: 0 };
  for (const id of Object.values(inv.eq)) {
    const it = id && itemById(inv, id);
    if (!it) continue;
    for (const [k, v] of Object.entries(itemFx(it))) sum[k] += v;
  }
  return sum;
}

// ---------------------------------------------------------------- операции над профилем (возвращают новый профиль)

const withInv = (profile, inv) => ({ ...profile, ...inv });
const inv = (profile) => normalizeInventory(profile);

/** Кладёт предмет { t, r } в сумку. Сумка полна: { error:'BAG_FULL' }. */
function addItem(profile, drop) {
  const i = inv(profile);
  if (!ITEM_TEMPLATES[drop?.t] || !RARITY[drop?.r]) return { profile, error: 'BAD_ITEM' };
  if (i.bag.length >= BAG_CAP) return { profile, error: 'BAG_FULL' };
  const seq = i.seq + 1;
  const it = { id: `i${seq}`, t: drop.t, r: drop.r };
  return { profile: withInv(profile, { ...i, bag: [...i.bag, it], seq }), item: it, error: null };
}
function equipItem(profile, id) {
  const i = inv(profile);
  const it = itemById(i, id);
  if (!it) return { profile, error: 'NO_ITEM' };
  return { profile: withInv(profile, { ...i, eq: { ...i.eq, [ITEM_TEMPLATES[it.t].slot]: id } }), error: null };
}
function unequipSlot(profile, slot) {
  const i = inv(profile);
  if (!(slot in i.eq)) return { profile, error: 'BAD_SLOT' };
  return { profile: withInv(profile, { ...i, eq: { ...i.eq, [slot]: null } }), error: null };
}
function sellItem(profile, id) {
  const i = inv(profile);
  const it = itemById(i, id);
  if (!it) return { profile, error: 'NO_ITEM' };
  const eq = Object.fromEntries(Object.entries(i.eq).map(([k, v]) => [k, v === id ? null : v]));
  return { profile: withInv(profile, { ...i, bag: i.bag.filter((x) => x.id !== id), eq, gold: i.gold + RARITY[it.r].sell }), gold: RARITY[it.r].sell, error: null };
}
/** Покупка за золото. Премиум-вещи (stars) тут не покупаются: их выдаёт бот после оплаты Stars через grantPremium. */
function buyGold(profile, shopId) {
  const i = inv(profile);
  const c = CONSUMABLES[shopId];
  if (!c || !c.price.gold) return { profile, error: 'NOT_FOR_GOLD' };
  if (i.gold < c.price.gold) return { profile, error: 'NO_GOLD' };
  if ((i.stash[shopId] ?? 0) >= STASH_CAP) return { profile, error: 'STASH_FULL' };
  return { profile: withInv(profile, { ...i, gold: i.gold - c.price.gold, stash: { ...i.stash, [shopId]: (i.stash[shopId] ?? 0) + 1 } }), error: null };
}
/** Выдача оплаченного за Stars: расходник в запас или премиум-предмет в сумку. */
function grantPremium(profile, shopId) {
  if (CONSUMABLES[shopId]?.price.stars) {
    const i = inv(profile);
    if ((i.stash[shopId] ?? 0) >= STASH_CAP) return { profile, error: 'STASH_FULL' };
    return { profile: withInv(profile, { ...i, stash: { ...i.stash, [shopId]: (i.stash[shopId] ?? 0) + 1 } }), error: null };
  }
  if (ITEM_TEMPLATES[shopId]?.premium) return addItem(profile, { t: shopId, r: 'E' });
  return { profile, error: 'NOT_PREMIUM' };
}
/** Пояс: slot 0..2, id расходника или null. Нужно, чтобы запас покрывал пояс. */
function setBelt(profile, slot, id) {
  const i = inv(profile);
  if (!(slot >= 0 && slot < BELT_SLOTS)) return { profile, error: 'BAD_SLOT' };
  const belt = [...i.belt];
  if (id == null) belt.splice(slot, 1);
  else {
    if (!CONSUMABLES[id]) return { profile, error: 'BAD_ITEM' };
    if ((i.stash[id] ?? 0) - belt.filter((x) => x === id).length <= 0 && belt[slot] !== id) return { profile, error: 'NO_STOCK' };
    belt[Math.min(slot, belt.length)] = id;
  }
  return { profile: withInv(profile, normalizeInventory({ ...i, belt })), error: null };
}
function spendGold(profile, amount) {
  const i = inv(profile);
  if (i.gold < amount) return { profile, error: 'NO_GOLD' };
  return { profile: withInv(profile, { ...i, gold: i.gold - amount }), error: null };
}

// ---------------------------------------------------------------- дроп и награда за рейд

const pickWeighted = (rng, key) => {
  const total = Object.values(RARITY).reduce((a, r) => a + r[key], 0);
  let x = rng.next() * total;
  for (const [id, r] of Object.entries(RARITY)) { x -= r[key]; if (x < 0) return id; }
  return 'C';
};
const DROPPABLE = Object.keys(ITEM_TEMPLATES).filter((k) => !ITEM_TEMPLATES[k].premium);
/** Один предмет из дропа комнаты (kind 'room') или босса ('boss'). rng — из makeRng. */
function rollItem(rng, kind) {
  return { t: rng.pick(DROPPABLE), r: pickWeighted(rng, kind === 'boss' ? 'boss' : 'room') };
}
/** Золото за рейд. */
function goldForRaid({ outcome, roomsWon, bossRounds }) {
  if (outcome === 'CANCELLED') return 0;
  return GOLD_RULES.perRoom * (roomsWon || 0) + (outcome === 'VICTORY' ? GOLD_RULES.win : GOLD_RULES.loss) + GOLD_RULES.perBossRound * (bossRounds || 0);
}

// ---- src/hero.js
// Постоянный герой игрока: уровни, очки перков, статы. Чистые функции без хранилища.
// Профиль (то, что бот кладёт в SQLite): { v:1, level, xp, perks:[id,...] }.
// Все числа тут, чтобы крутить баланс, не трогая логику боя.

const HERO = {
  levelCap: 10,
  hpPerLevel: 0.06, // +6% HP за уровень сверх первого
  atkPerLevel: 0.04, // +4% урона за уровень сверх первого
  perkLevels: [2, 4, 6, 8, 10], // на этих уровнях даётся очко перка
  powerCap: 2.0, // потолок усиления врагов от силы отряда
  powerWeight: 0.55, // доля превышения силы отряда над 1, которая уходит во врагов
};

/** XP до следующего уровня с уровня L: L1→L2 = 90, дальше +45. Весь путь до L10 = 2430 XP, примерно 30 рейдов. */
const xpToNext = (level) => (level >= HERO.levelCap ? 0 : 90 + 45 * (level - 1));

const newProfile = () => normalizeProfile({ level: 1, xp: 0, perks: [] });

/** Очки перков, заработанные на этом уровне. */
const perkPointsEarned = (level) => HERO.perkLevels.filter((l) => l <= level).length;

/**
 * Перки: по 8 на класс в двух ветках по 4 яруса. Эффекты (складываются):
 *   hp, atk, def — процент к стату (0.08 = +8%), taken — изменение входящего урона (−0.08 = −8%),
 *   crit — шанс крита (крит ×1.8), heal — сила лечения, shield — щит в начале боя в долях maxHp.
 * Ярус N открывается, когда куплен ярус N−1 той же ветки.
 */
const PERKS = {
  GUARD: [
    { id: 'G1', branch: 'WALL', tier: 1, emoji: '🧱', label: 'Закалка', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'G2', branch: 'WALL', tier: 2, emoji: '🛡', label: 'Тяжёлая броня', desc: '+12% защиты', fx: { def: 0.12 } },
    { id: 'G3', branch: 'WALL', tier: 3, emoji: '⛓', label: 'Несокрушимый', desc: 'входящий урон −8%', fx: { taken: -0.08 } },
    { id: 'G4', branch: 'WALL', tier: 4, emoji: '🏰', label: 'Последний рубеж', desc: 'щит на 15% HP в начале боя', fx: { shield: 0.15 } },
    { id: 'G5', branch: 'RAGE', tier: 1, emoji: '🪓', label: 'Тяжёлая рука', desc: '+6% урона', fx: { atk: 0.06 } },
    { id: 'G6', branch: 'RAGE', tier: 2, emoji: '💢', label: 'Боевой раж', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'G7', branch: 'RAGE', tier: 3, emoji: '⚔️', label: 'Закалённый клинок', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'G8', branch: 'RAGE', tier: 4, emoji: '🔥', label: 'Неудержимый', desc: '+10% шанс крита', fx: { crit: 0.1 } },
  ],
  BLADE: [
    { id: 'B1', branch: 'ASSASSIN', tier: 1, emoji: '🎯', label: 'Меткий глаз', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'B2', branch: 'ASSASSIN', tier: 2, emoji: '🗡', label: 'Заточка', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'B3', branch: 'ASSASSIN', tier: 3, emoji: '☠️', label: 'Смертельный удар', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'B4', branch: 'ASSASSIN', tier: 4, emoji: '🩸', label: 'Мастер клинка', desc: '+10% урона', fx: { atk: 0.1 } },
    { id: 'B5', branch: 'SHADOW', tier: 1, emoji: '🥷', label: 'Лёгкая поступь', desc: '+12% защиты', fx: { def: 0.12 } },
    { id: 'B6', branch: 'SHADOW', tier: 2, emoji: '🫀', label: 'Выносливость', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'B7', branch: 'SHADOW', tier: 3, emoji: '🌘', label: 'Тень', desc: 'входящий урон −8%', fx: { taken: -0.08 } },
    { id: 'B8', branch: 'SHADOW', tier: 4, emoji: '🌑', label: 'Плащ теней', desc: 'щит на 10% HP в начале боя', fx: { shield: 0.1 } },
  ],
  SPARK: [
    { id: 'S1', branch: 'MENDER', tier: 1, emoji: '💧', label: 'Тёплые ладони', desc: '+10% силы лечения', fx: { heal: 0.1 } },
    { id: 'S2', branch: 'MENDER', tier: 2, emoji: '🌿', label: 'Целебный дар', desc: '+12% силы лечения', fx: { heal: 0.12 } },
    { id: 'S3', branch: 'MENDER', tier: 3, emoji: '🕊', label: 'Чистое сердце', desc: '+8% HP', fx: { hp: 0.08 } },
    { id: 'S4', branch: 'MENDER', tier: 4, emoji: '🔆', label: 'Благословение', desc: 'щит на 15% HP в начале боя', fx: { shield: 0.15 } },
    { id: 'S5', branch: 'SMITE', tier: 1, emoji: '☀️', label: 'Гнев небес', desc: '+10% урона', fx: { atk: 0.1 } },
    { id: 'S6', branch: 'SMITE', tier: 2, emoji: '⚡', label: 'Кара', desc: '+8% шанс крита', fx: { crit: 0.08 } },
    { id: 'S7', branch: 'SMITE', tier: 3, emoji: '✝️', label: 'Священный огонь', desc: '+8% урона', fx: { atk: 0.08 } },
    { id: 'S8', branch: 'SMITE', tier: 4, emoji: '🌟', label: 'Ореол', desc: '+12% защиты', fx: { def: 0.12 } },
  ],
};
const BRANCHES = {
  WALL: 'Стена', RAGE: 'Берсерк', ASSASSIN: 'Убийца', SHADOW: 'Тень', MENDER: 'Целитель', SMITE: 'Каратель',
};
const PERK_INDEX = Object.fromEntries(Object.entries(PERKS).flatMap(([arch, list]) => list.map((p) => [p.id, { ...p, arch }])));
const perkById = (id) => PERK_INDEX[id] ?? null;

const clampInt = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(x) || 0)));

/** Приводит профиль из хранилища к безопасному виду: неизвестные перки и перерасход очков отбрасываются. */
function normalizeProfile(raw) {
  const level = clampInt(raw?.level ?? 1, 1, HERO.levelCap);
  const xp = level >= HERO.levelCap ? 0 : clampInt(raw?.xp ?? 0, 0, xpToNext(level) - 1);
  const budget = perkPointsEarned(level);
  const perks = [];
  for (const id of Array.isArray(raw?.perks) ? raw.perks : []) {
    if (perks.length >= budget) break;
    if (PERK_INDEX[id] && !perks.includes(id)) perks.push(id);
  }
  return { v: 1, level, xp, perks, ...normalizeInventory(raw) };
}

const perkPointsFree = (profile) => perkPointsEarned(profile.level) - profile.perks.length;

/** Можно ли взять перк прямо сейчас: { ok } или { ok:false, reason }. */
function canLearnPerk(profile, perkId) {
  const p = PERK_INDEX[perkId];
  if (!p) return { ok: false, reason: 'UNKNOWN' };
  if (profile.perks.includes(perkId)) return { ok: false, reason: 'OWNED' };
  if (perkPointsFree(profile) <= 0) return { ok: false, reason: 'NO_POINTS' };
  if (p.tier > 1) {
    const prev = PERKS[p.arch].find((x) => x.branch === p.branch && x.tier === p.tier - 1);
    if (!profile.perks.includes(prev.id)) return { ok: false, reason: 'LOCKED' };
  }
  return { ok: true };
}

function learnPerk(profile, perkId) {
  const c = canLearnPerk(profile, perkId);
  if (!c.ok) return { profile, error: c.reason };
  return { profile: { ...profile, perks: [...profile.perks, perkId] }, error: null };
}

/** Сброс перков (в боте за золото): очки возвращаются, уровень остаётся. */
const respecProfile = (profile) => ({ ...profile, perks: [] });

/** Добавляет XP. levelUps — уровни, которые взяты, perkPoints — сколько очков перков дали новые уровни. */
function addXp(profile, amount) {
  let { level, xp } = normalizeProfile(profile);
  let left = Math.max(0, Math.floor(amount) || 0);
  const from = level;
  while (left > 0 && level < HERO.levelCap) {
    const need = xpToNext(level) - xp;
    if (left >= need) { left -= need; level++; xp = 0; } else { xp += left; left = 0; }
  }
  const next = { ...profile, v: 1, level, xp: level >= HERO.levelCap ? 0 : xp, perks: [...(profile.perks ?? [])] };
  return { profile: next, levelUps: level - from, perkPoints: perkPointsEarned(level) - perkPointsEarned(from) };
}

/** XP за рейд для одного игрока. row — строка summary.table, ctx — { outcome, roomsWon, isMvp, maxScore }. */
const XP_RULES = { base: 25, perRoom: 10, win: 40, mvp: 15, contrib: 20, cancelledFactor: 0 };
function xpForRaid(row, ctx) {
  if (ctx.outcome === 'CANCELLED') return 0;
  let xp = XP_RULES.base + XP_RULES.perRoom * (ctx.roomsWon || 0);
  if (ctx.outcome === 'VICTORY') xp += XP_RULES.win;
  if (ctx.isMvp) xp += XP_RULES.mvp;
  if (ctx.maxScore > 0) xp += Math.round(XP_RULES.contrib * Math.max(0, row.score) / ctx.maxScore);
  return xp;
}

/**
 * Боевые модификаторы героя класса arch. Нейтральный герой (L1, без перков) даёт все множители 1 и 0.
 * Используют engine.js (HP при вступлении) и combat.js (бой).
 */
function heroMods(profile, arch, boost = null) {
  const pr = normalizeProfile(profile);
  const m = { hp: 1 + HERO.hpPerLevel * (pr.level - 1), atk: 1 + HERO.atkPerLevel * (pr.level - 1), def: 1, taken: 1, crit: 0, heal: 1, shield: 0 };
  for (const id of pr.perks) {
    const p = PERK_INDEX[id];
    if (!p || p.arch !== arch) continue; // перки чужих классов не действуют
    const f = p.fx;
    if (f.hp) m.hp += f.hp;
    if (f.atk) m.atk += f.atk;
    if (f.def) m.def += f.def;
    if (f.taken) m.taken += f.taken;
    if (f.crit) m.crit += f.crit;
    if (f.heal) m.heal += f.heal;
    if (f.shield) m.shield += f.shield;
  }
  const g = gearFx(pr);
  m.hp += g.hp; m.atk += g.atk; m.def += g.def; m.taken += g.taken; m.crit += g.crit; m.heal += g.heal; m.shield += g.shield;
  m.taken = Math.max(0.5, m.taken);
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r4(v)]));
}
const NEUTRAL_MODS = Object.freeze({ hp: 1, atk: 1, def: 1, taken: 1, crit: 0, heal: 1, shield: 0 });

/** Сила героя для подстройки врагов: произведение HP, урона и «живучести» от защиты и входящего. */
const heroPower = (m) => m.hp * m.atk * (1 + (m.def - 1) * 0.5) / m.taken;
/** Множитель HP врагов от средней силы отряда. 1 для отряда без развития. */
function powerMult(mods) {
  if (!mods.length) return 1;
  const avg = mods.reduce((a, m) => a + heroPower(m), 0) / mods.length;
  return Math.min(HERO.powerCap, Math.max(1, 1 + HERO.powerWeight * (avg - 1)));
}
const ARCH_IDS = Object.keys(ARCHETYPES);

/** Эликсир на один бой: добавляет бонусы к уже посчитанным mods (форма как у heroMods). */
function boostMods(mods, consumableId) {
  const fx = CONSUMABLES[consumableId]?.fx;
  if (!fx) return mods;
  const m = { ...mods };
  for (const [k, v] of Object.entries(fx)) m[k] = k === 'taken' ? Math.max(0.5, m[k] + v) : m[k] + v;
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4]));
}

/**
 * Итог рейда для профиля: XP, золото, дроп, потраченные расходники. row — строка summary.table.
 * Если сумка полна, предмет сразу продаётся (soldFull).
 */
function applyRaidResult(profile, row) {
  const xp = addXp(normalizeProfile(profile), row.xp ?? 0);
  let p = xp.profile;
  const gold0 = p.gold;
  const items = []; const soldFull = [];
  for (const drop of row.loot ?? []) {
    const r = addItem(p, drop);
    if (r.error) { const sold = RARITY[drop.r]?.sell ?? 0; p = { ...p, gold: p.gold + sold }; soldFull.push(drop); }
    else { p = r.profile; items.push(r.item); }
  }
  p = { ...p, gold: p.gold + (row.gold ?? 0) };
  const stash = { ...p.stash };
  for (const id of row.used ?? []) if (stash[id] > 0) stash[id]--;
  p = normalizeProfile({ ...p, stash });
  return { profile: p, levelUps: xp.levelUps, perkPoints: xp.perkPoints, xp: row.xp ?? 0, gold: p.gold - gold0, items, soldFull };
}

// ---- src/arcs.js
// Сюжеты рейда (арки). Чистые данные: движок только читает их (см. engine/CONTENT.md, раздел «Сюжеты»).
//
// Арка связывает рейд в историю: завязка (hook) → комнаты с нарастанием (beats) → мотив босса → финал.
// Лимиты (проверяет validateContent): title ≤ 36, любой текст ≤ 140 символов.
//
// {
//   title, hook,
//   boss:  { name, emoji, adds, motive, omens: { SMASH, BULWARK, CHANNEL } }  // механика босса общая, меняются имя и подача
//   beats: [3 сцены по нарастанию: 0 — завязка, 1 — поворот, 2 — подступ к боссу]
//     { artTag, enemy, modifier, title, text,                   // сцена комнаты; enemy/modifier из ENEMIES/MODIFIERS
//       secret: { label, when, effects },                       // тайный путь, его открывает разведка (как в SECRET_PATHS)
//       win, found, loss }                                      // сюжетный бит после комнаты: победа / победа через тайный путь / провал
//   sortie: [0, 2],                                             // какие биты берёт «Вылазка дня» (2 комнаты)
//   ending: { win, winTrue, loss }                              // winTrue — если открыто ≥ 2 тайных путей («вся правда»)
// }
//
// Решение игроков влияет на сюжет: тайный путь меняет бит комнаты (found вместо win), а число найденных
// путей решает, какой финал победы увидит отряд.


const SECRET = (label, hp = -0.06) => ({ label, when: { action: 'SCOUT', min: 1 }, effects: [{ op: 'enemy_hp_mult', value: hp }, { op: 'reward_add', value: 0.04 }] });

const ARCS = {
  CANDLES: {
    title: 'Свечи Серого Брода',
    hook: 'В Сером Броде гаснут свечи, а с ними и память жителей. След ведёт в склеп под часовней.',
    boss: {
      name: 'Король-лич', emoji: '💀', adds: 'Костяной слуга',
      motive: 'Лич забыл своё лицо и крадёт пламя свечей: надеется вспомнить его по чужим воспоминаниям.',
      omens: {
        SMASH: 'Свечи у трона гаснут разом. В темноте лич поднимает посох, и что-то тяжёлое вот-вот упадёт.',
        BULWARK: 'Лич кутается в кости, как в плащ. Между рёбер мерцает огарок: туда и надо бить.',
        CHANNEL: 'Лич шепчет над украденным пламенем, раны затягиваются. Прервите ритуал, пока он не вспомнил.',
      },
    },
    beats: [
      { artTag: 'crypt', enemy: 'RAT', modifier: 'MOD_ACID_MIST', title: 'Склеп под часовней',
        acts: actSet('Задуть огарки', 'Подкупить гоблинов', 'Ворваться с боем', 'Выломать крышку склепа', 'Забрать мешок свечей', 'Погасить чад заклятием'),
        text: 'В склепе чадят огарки. Гоблины таскают мешки со свечами, будто их кто-то послал.',
        secret: SECRET('Спустить воду и найти ход'),
        win: 'У гоблинов нашли письмо: «Всё пламя Брода к трону». Кто-то собирает свечи.',
        found: 'Тайный ход ведёт вниз: по нему носят свечи к трону. Кто-то собирает пламя.',
        loss: 'Гоблины ушли с мешками. Свечей в Броде стало ещё меньше.' },
      { artTag: 'armory', enemy: 'DRONE', modifier: 'MOD_OVERCHARGE', title: 'Оружейная мёртвых',
        acts: actSet('Укрыться за щитами', 'Читать гербы', 'Ломать строй стражи', 'Вынести стойку с гербами', 'Вскрыть тайник', 'Вернуть страже память'),
        text: 'Скелеты-лучники стерегут стойки. На каждом щите огарок: стража забыла, кого защищает.',
        secret: SECRET('Обрушить стойки на стражу'),
        win: 'На щитах стёрто имя, но герб остался: стража служила королю этих земель.',
        found: 'В тайнике дневник короля: «Я забываю лицо. Чужие свечи помогают вспомнить».',
        loss: 'Стража не пустила вас к дневнику. Герб на щитах прочесть не вышло.' },
      { artTag: 'gate', enemy: 'GOLEM', modifier: 'MOD_IRON_WALL', title: 'Зал пустых портретов',
        acts: actSet('Встать между портретами', 'Искать лаз за рамой', 'Атаковать стража', 'Вышибить двери трона', 'Снять замок с рамы', 'Вернуть портретам лица'),
        text: 'Каменный страж у дверей трона. С портретов на стенах стёрты лица, как и у лича.',
        secret: SECRET('Пройти лазом за портретом', -0.15),
        win: 'Двери трона распахнуты. За ними горят все свечи Брода, и трон ждёт хозяина.',
        found: 'Из лаза виден трон: лич смотрит в зеркало и не узнаёт отражение. Свечи горят вокруг.',
        loss: 'Голем отбросил вас от дверей. Лич за ними уже почти вспомнил.' },
    ],
    sortie: [0, 2],
    ending: {
      win: 'Лич рассыпается, свечи вспыхивают разом. Серый Брод вспоминает всё, кроме того, где оставил ключи.',
      winTrue: 'Вы возвращаете личу лицо из дневника. Он рассыпается с улыбкой, свечи Брода вспыхивают сами.',
      loss: 'Лич задувает последнюю свечу. Серый Брод забывает, что вы вообще приходили.',
    },
  },

  SWAMP: {
    title: 'Корона из трясины',
    hook: 'Рыбаки Гнилой Гати пропадают у воды и возвращаются с короной на голове. Огоньки ведут в болото.',
    boss: {
      name: 'Королева трясины', emoji: '👑', adds: 'Болотный упырь',
      motive: 'Утонувшая королева хочет вернуть трон: каждый заблудившийся на гати получает венец и служит ей.',
      omens: {
        SMASH: 'Вода у трона вздымается стеной. Королева поднимает руку, и трясина готова обрушиться на отряд.',
        BULWARK: 'Королева прячется за корнями, как за частоколом. Лишь в одном месте они расходятся.',
        CHANNEL: 'Королева пьёт из болота силу, венец светится. Пока она пьёт, стоит открытой: бейте!',
      },
    },
    beats: [
      { artTag: 'swamp', enemy: 'WISP', modifier: 'MOD_ACID_MIST', title: 'Огни над гатью',
        acts: actSet('Держаться кочек', 'Идти за огоньком', 'Гасить огни', 'Прорубить тропу', 'Вытащить сундук из тины', 'Успокоить огни'),
        text: 'Огоньки манят с гати в трясину. На ветках висят рыбацкие шапки, и ни одной головы под ними.',
        secret: SECRET('Идти за огоньками по кочкам'),
        win: 'Огоньки погасли. На кочке обронённый венец из тины, и он тёплый.',
        found: 'По кочкам вы дошли до тропы, которой пользуются сами огни. Она ведёт к венцам.',
        loss: 'Огоньки утащили вас в трясину и выплюнули назад. Рыбаки остались там.' },
      { artTag: 'bridge', enemy: 'RAT', modifier: 'MOD_OVERCHARGE', title: 'Мост из рёбер',
        acts: actSet('Держать мост щитами', 'Искать брод', 'Не платить, а бить', 'Сломать шлагбаум', 'Стащить кассу пошлины', 'Снять венцы с гоблинов'),
        text: 'Гоблины-налётчики сторожат мост из гнилых брёвен. Они в венцах и требуют пошлину.',
        secret: SECRET('Пробраться под мостом'),
        win: 'Венцы гоблинов сходятся в один узор. Это карта к острову, где сидит хозяйка.',
        found: 'Под мостом сундук с венцами. Каждый подписан именем рыбака. Королева ведёт счёт.',
        loss: 'Гоблины забрали пошлину и ваши запасы. Остров на карте уже не отыскать.' },
      { artTag: 'mine', enemy: 'GOLEM', modifier: 'MOD_IRON_WALL', title: 'Корни у острова',
        acts: actSet('Заслонить от ветвей', 'Выслушать шёпот', 'Рубить корни', 'Вырвать корень', 'Снять венец с ветвей', 'Вернуть имена'),
        text: 'Корневой голем стережёт остров. Из его ветвей свисают венцы, и он шепчет чьи-то имена.',
        secret: SECRET('Обойти корни по карнизу', -0.15),
        win: 'Голем рухнул. На острове трон, а на нём пустой венец, самый большой.',
        found: 'С карниза видно трон: королева считает венцы и ждёт последнего. Для вас оставлен венец.',
        loss: 'Корни отбросили вас от острова. Венец на троне стал на один больше.' },
    ],
    sortie: [0, 2],
    ending: {
      win: 'Королева тонет в собственной трясине, венцы спадают с рыбаков. На Гнилой Гати снова клюёт.',
      winTrue: 'Вы возвращаете рыбакам их имена с венцов. Королева тонет без подданных, а гать сохнет.',
      loss: 'Королева надевает на вас венцы. Гнилая Гать получила новых подданных.',
    },
  },

  MOUNTAIN: {
    title: 'Сердце горы',
    hook: 'Гора под Каменным Яром трескается, и по ночам из шахт доносится стук. Старатели не вернулись.',
    boss: {
      name: 'Каменный король', emoji: '⛰', adds: 'Каменный осколок',
      motive: 'Король держит гору, чтобы она не рухнула, и кормит её сердце людьми. Сердцу всё мало.',
      omens: {
        SMASH: 'Потолок зала осыпается, король поднимает кулак размером с повозку. Гора вот-вот обрушится.',
        BULWARK: 'Король нарастает камнем, как бронёй. Лишь в трещине на груди видна жилка света.',
        CHANNEL: 'Сердце горы бьётся громче, и трещины на короле зарастают. Прервите это, пока гора не окрепла!',
      },
    },
    beats: [
      { artTag: 'mine', enemy: 'GOLEM', modifier: 'MOD_ACID_MIST', title: 'Ядовитые копи',
        acts: actSet('Подпереть кровлю', 'Идти по карнизу', 'Бить сквозь капель', 'Обрушить свод', 'Открыть вентиль', 'Очистить воздух'),
        text: 'В заброшенных копях капает яд. Голем стучит киркой в стену, будто ищет что-то внутри.',
        secret: SECRET('Обойти капли по карнизу'),
        win: 'Голем выбил из стены ржавую табличку: «Держите гору. Кормите сердце».',
        found: 'За жилой нашёлся старый проход. На стене рисунки: люди идут в гору и не выходят.',
        loss: 'Голем завалил проход. Табличку на стене прочесть не удалось.' },
      { artTag: 'bridge', enemy: 'RAT', modifier: 'MOD_OVERCHARGE', title: 'Мост над провалом',
        acts: actSet('Придержать настил', 'Спросить старателей', 'Прорваться бегом', 'Выбить опору', 'Вскрыть ящик с кирками', 'Успокоить гору'),
        text: 'Над провалом скрипит мост. Гоблины-старатели в панике: говорят, гора проголодалась.',
        secret: SECRET('Спуститься по вороту'),
        win: 'Гоблины рассказали: король вынул сердце горы и держит у себя, а людей берёт для него.',
        found: 'Внизу штольня старателей. Они живы: король кормит гору рудой, но сердцу нужны люди.',
        loss: 'Гоблины бежали, и вы остались без проводника. В темноте стук стал громче.' },
      { artTag: 'gate', enemy: 'DRONE', modifier: 'MOD_NONE', title: 'Зал сердца',
        acts: actSet('Пригнуться к стене', 'Слушать стук сердца', 'Бить скелетов', 'Раскрыть каменную дверь', 'Подобрать ключ к жиле', 'Утихомирить гул'),
        text: 'Скелеты-старатели молча долбят стену. В зале гудит сердце горы, и пол дрожит в такт.',
        secret: SECRET('Зайти со штольни'),
        win: 'Скелеты упали. Сердце горы бьётся за порогом, а рядом на троне король.',
        found: 'Из штольни видно сердце горы: оно в трещинах. Король держит их камнем и своими руками.',
        loss: 'Скелеты оттеснили вас от зала. Сердце за стеной забилось быстрее.' },
    ],
    sortie: [0, 2],
    ending: {
      win: 'Король рассыпается, но гора стоит: сердце бьётся ровно. В Каменном Яре вернулись старатели.',
      winTrue: 'Вы нашли трещины в сердце и залатали их. Король уходит с миром, гора не рухнет и без людей.',
      loss: 'Гора вздыхает и обрушивает шахту. Старатели остались внутри, и вы тоже.',
    },
  },

  KNIGHT: {
    title: 'Клятва без хозяина',
    hook: 'У старой дороги ночами звенит железо. Путники говорят о рыцаре, что всё ждёт чьего-то приказа.',
    boss: {
      name: 'Чёрный рыцарь', emoji: '⚔️', adds: 'Тень стража',
      motive: 'Рыцарь семь веков ждёт приказа, которого не будет, и бьёт всякого, кто скажет, что клятва исполнена.',
      omens: {
        SMASH: 'Рыцарь поднимает меч двумя руками. Зал замирает, как перед приговором, и пол трескается.',
        BULWARK: 'Рыцарь опускает щит и встаёт стеной. Лобовой удар увязнет: ищите щель у наплечника.',
        CHANNEL: 'Рыцарь шепчет слова клятвы, ржавчина опадает с доспеха. Пока он клянётся, он открыт!',
      },
    },
    beats: [
      { artTag: 'armory', enemy: 'DRONE', modifier: 'MOD_OVERCHARGE', title: 'Караулка у дороги',
        acts: actSet('Пригнуться от стрел', 'Зайти с тыла', 'Штурмовать караулку', 'Вынести дверь караулки', 'Вскрыть оружейный ящик', 'Снять приказ целиться'),
        text: 'В караулке стоят скелеты-лучники, словно ждут смены. Они целятся в каждого, кто идёт мимо.',
        secret: SECRET('Зайти через окно'),
        win: 'У караула нашли приказ: «Стоять до моего возвращения». Печать королевская.',
        found: 'Из окна видно журнал караула: последняя запись «король не вернулся», а дальше пустота.',
        loss: 'Лучники прогнали вас с дороги. Приказ остался у них.' },
      { artTag: 'library', enemy: 'WISP', modifier: 'MOD_ACID_MIST', title: 'Часовня клятв',
        acts: actSet('Закрыть огни ладонями', 'Читать клятвы', 'Гасить злые огни', 'Выбить дверь алтаря', 'Открыть ларец клятв', 'Произнести клятву за них'),
        text: 'В часовне горят огоньки: каждый хранит чью-то клятву. Они злятся, когда рядом идут молча.',
        secret: SECRET('Сжечь свиток у алтаря'),
        win: 'Огоньки угасли, а на алтаре осталась клятва рыцаря и лист для приказа, пустой.',
        found: 'В тайнике хроника: король погиб в тот же день и не вернётся. Рыцарь об этом не знает.',
        loss: 'Огоньки прогнали вас из часовни. Клятва осталась лежать, нераспечатанной.' },
      { artTag: 'gate', enemy: 'GOLEM', modifier: 'MOD_IRON_WALL', title: 'Ворота цитадели',
        acts: actSet('Заслонить от привратника', 'Выведать пароль', 'Ломать привратника', 'Выбить ворота', 'Подобрать пароль к замку', 'Стереть руну молчания'),
        text: 'Каменный привратник не пускает без пароля. За воротами лязгает железо: рыцарь ходит кругами.',
        secret: SECRET('Пройти ходом для гонцов', -0.15),
        win: 'Привратник рассыпался. За воротами рыцарь стоит спиной и ждёт, как семь веков назад.',
        found: 'Гонцовый ход привёл прямо к рыцарю: он стоит у пустого трона и сжимает пустой свиток.',
        loss: 'Привратник сомкнул створки. Рыцарь за ними пошёл ещё одним кругом.' },
    ],
    sortie: [0, 2],
    ending: {
      win: 'Рыцарь падает, и железо наконец замолкает. На дороге снова тихо, а в караулке пусто.',
      winTrue: 'Вы читаете рыцарю хронику: король не вернётся. Он кладёт меч, и клятва наконец исполнена.',
      loss: 'Рыцарь принимает вас за смену караула. Новые стражи у дороги теперь вы.',
    },
  },
};

const ARC_IDS = Object.keys(ARCS);
const ARC_LIMITS = { title: 36, text: 140 };
/** Сколько тайных путей нужно открыть, чтобы увидеть финал «вся правда». */
const TRUTH_SECRETS = 2;

const beatId = (arcId, i) => `${arcId}.${i + 1}`;

/** Номер дня из строки 'YYYY-MM-DD': арки вылазки дня идут по кругу. */
function dayNumber(day) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 86400e3) : null;
}

/** Какая арка у рейда: по дню (вылазка дня идёт по кругу, одна на день у всех чатов) или по сиду. */
function pickArcId({ seed, daily, arc }) {
  if (arc && ARCS[arc]) return arc;
  const n = daily ? dayNumber(daily.day) : null;
  return ARC_IDS[(n ?? Math.abs(Number(seed) || 0)) % ARC_IDS.length];
}

/** Состояние арки для матча: id и id битов по комнатам. */
function startArc(opts, rooms) {
  const id = pickArcId(opts);
  const arc = ARCS[id];
  const idx = rooms >= arc.beats.length ? arc.beats.map((_, i) => i) : arc.sortie.slice(0, rooms);
  return { id, beats: idx.map((i) => beatId(id, i)) };
}

/** Бит по id вида 'CANDLES.2'. */
function beatById(id) {
  const [arcId, n] = String(id).split('.');
  const arc = ARCS[arcId];
  const beat = arc?.beats[Number(n) - 1];
  return beat ? { arcId, arc, beat, index: Number(n) - 1 } : null;
}

/** Сцена комнаты k из арки матча: тот же формат, что у записи SCENES. */
function arcScene(arcState, k) {
  const id = arcState?.beats[k - 1];
  const b = id && beatById(id);
  return b ? { id, artTag: b.beat.artTag, enemy: b.beat.enemy, modifier: b.beat.modifier, title: b.beat.title, text: b.beat.text, acts: b.beat.acts ?? null, choices: ['RUSH', 'SAFE'] } : null;
}

/** Тайный путь сцены: из арки или из общего пула SECRET_PATHS (передаётся снаружи). */
function arcSecret(sceneId) {
  return beatById(sceneId)?.beat.secret ?? null;
}

/** Подача намерения босса в этой арке (или null, тогда берётся общий текст из BOSS_INTENTS). */
function arcOmen(arcState, intent) {
  return ARCS[arcState?.id]?.boss.omens[intent] ?? null;
}

/** Сюжетная строка после раунда комнаты. */
function beatLine(sceneId, report) {
  const b = beatById(sceneId);
  if (!b) return null;
  if (report.outcome !== 'WIN') return b.beat.loss;
  return report.secret ? b.beat.found : b.beat.win;
}

/** Финал матча по арке и истории раундов. */
function endingFor(arcState, history, outcome) {
  const arc = ARCS[arcState?.id];
  if (!arc) return null;
  if (outcome !== 'VICTORY') return arc.ending.loss;
  const secrets = history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN' && r.secret).length;
  return secrets >= TRUTH_SECRETS && arc.ending.winTrue ? arc.ending.winTrue : arc.ending.win;
}

/** Итоговая история для хроники: заголовок, строки по комнатам, мотив, финал. */
function buildStory(arcState, history, outcome) {
  const arc = ARCS[arcState?.id];
  if (!arc) return null;
  const lines = history.filter((r) => r.phase === 'ROOM').map((r) => beatLine(r.scene_id, r)).filter(Boolean);
  return { arc_id: arcState.id, title: arc.title, hook: arc.hook, lines, motive: arc.boss.motive, ending: endingFor(arcState, history, outcome) };
}

/**
 * Контекст сюжета для AI GM: что за арка, где мы, что уже было. Без ников.
 * s — состояние матча; next — { phase, step, intent } следующего этапа.
 */
function storyContext(s, next) {
  const arc = ARCS[s.arc?.id];
  if (!arc) return null;
  const rooms = s.arc.beats.length;
  const so_far = s.history.filter((r) => r.phase === 'ROOM').map((r) => beatLine(r.scene_id, r)).filter(Boolean);
  const ctx = {
    arc_id: s.arc.id, title: arc.title, hook: arc.hook,
    boss: { name: arc.boss.name, motive: arc.boss.motive, adds: arc.boss.adds },
    so_far,
    secrets_found: s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN' && r.secret).length,
  };
  if (next?.phase === 'ROOM') {
    const b = beatById(s.arc.beats[next.step - 1])?.beat;
    if (b) {
      ctx.stage = next.step === 1 ? 'opening' : next.step >= rooms ? 'approach_boss' : 'rising';
      ctx.beat = { title: b.title, text: b.text, enemy: b.enemy, modifier: b.modifier, actions: Object.values(b.acts ?? {}) };
    }
  } else if (next?.phase === 'BOSS') {
    ctx.stage = 'boss';
    ctx.beat = { title: arc.boss.name, text: arcOmen(s.arc, next.intent) || '', enemy: null, modifier: 'MOD_NONE' };
  }
  return ctx;
}

// ---- src/combat.js
// Детерминированная симуляция автобоя. Чистая функция: на входе копии бойцов и ГСЧ,
// на выходе новые HP, структурированный лог и статистика по каждому герою.

const NM = { hp: 1, atk: 1, def: 1, taken: 1, crit: 0, heal: 1, shield: 0 };
const skillFx = (h) => (h.skill ? SKILLS[h.arch].find((x) => x.id === h.skill)?.fx ?? null : null);

/** Сводит список объектов effects (модификатор + вариант) в один набор множителей. */
function combineEffects(list) {
  const out = { dmg: {}, def: {}, heal: 1, hpOnStart: 0, enemyDmg: 1, enemyTaken: 1, enemyHp: 1, firstStrike: false };
  for (const e of list) {
    if (!e) continue;
    for (const [k, v] of Object.entries(e.dmg_mult || {})) out.dmg[k] = (out.dmg[k] ?? 1) * v;
    for (const [k, v] of Object.entries(e.def_mult || {})) out.def[k] = (out.def[k] ?? 1) * v;
    if (e.heal_mult) out.heal *= e.heal_mult;
    if (e.hp_pct_on_start) out.hpOnStart += e.hp_pct_on_start;
    if (e.boss_dmg_mult) out.enemyDmg *= e.boss_dmg_mult;
    if (e.boss_taken_mult) out.enemyTaken *= e.boss_taken_mult;
    if (e.enemy_hp_mult) out.enemyHp *= e.enemy_hp_mult;
    if (e.first_strike) out.firstStrike = true;
  }
  return out;
}
const archMult = (table, arch) => (table.ALL ?? 1) * (table[arch] ?? 1);

/**
 * @param {object} p
 * @param {Array<{id,arch,preset,hp,maxHp,skill?,target?}>} p.heroes  skill — id приёма, target — 'BOSS'|'ADDS'
 * @param {Array<{key,name,hp,maxHp,atk,def,isBoss?}>} p.enemies
 * @param {object[]} p.effects  список effects
 * @param {object} p.rng        из makeRng
 * @param {number} p.ticks
 * @param {string} [p.intent]   намерение босса (SMASH|BULWARK|CHANNEL)
 * @param {number} [p.partySize]
 */
function simulateFight({ heroes, enemies, effects, rng, ticks, intent = null, partySize = heroes.length }) {
  const fx = combineEffects(effects);
  const H = heroes.map((h) => ({ ...h, selfHealUsed: false, shield: 0, fx: skillFx(h), mods: h.mods ?? NM }));
  const E = enemies.map((e) => ({ ...e }));
  const log = [];
  const stats = Object.fromEntries(H.map((h) => [h.id, { dmg: 0, healed: 0, taken: 0, downed: false, countered: false, skill: h.skill ?? null, target: h.target ?? null, addsKilled: 0 }]));
  const has = (f) => H.some((h) => h.fx === f && h.hp > 0);
  const hurt = (target, dmg) => { // щит впитывает урон первым
    const absorbed = Math.min(target.shield || 0, dmg);
    target.shield = (target.shield || 0) - absorbed;
    const loss = Math.min(target.hp, dmg - absorbed);
    target.hp -= loss;
    return { loss, absorbed };
  };
  const counterPreset = intent ? BOSS_INTENTS[intent].counter : null;
  for (const h of H) if (counterPreset && h.preset === counterPreset && h.hp > 0) stats[h.id].countered = true;

  const alive = (arr) => arr.filter((x) => x.hp > 0);
  const boss = E.find((e) => e.isBoss) || null;
  const bossHpStart = boss ? boss.hp : 0;
  const fightWon = () => (boss ? boss.hp <= 0 : !alive(E).length);

  // Начало боя: потеря HP от модификатора (не убивает, минимум 1 HP)
  if (fx.hpOnStart < 0) {
    for (const h of alive(H)) {
      const loss = Math.round(h.maxHp * -fx.hpOnStart);
      h.hp = Math.max(1, h.hp - loss);
      stats[h.id].taken += loss;
    }
    log.push({ t: 0, kind: 'env', amount: Math.round(-fx.hpOnStart * 100) });
  }

  // Святой щит
  if (has('ward')) for (const h of alive(H)) h.shield = Math.round(h.maxHp * 0.2);
  for (const h of alive(H)) if (h.fx === 'fortress') h.shield += Math.round(h.maxHp * 0.35);
  for (const h of alive(H)) if (h.mods.shield > 0) h.shield += Math.round(h.maxHp * h.mods.shield);

  const heroAct = (h, t) => {
    const a = ARCHETYPES[h.arch];
    const p = PRESETS[h.preset];
    const countered = counterPreset === h.preset;
    // Оборона: однократное самолечение при HP < 40%
    if (h.preset === 'DEFEND' && !h.selfHealUsed && h.hp < h.maxHp * 0.4) {
      const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.2 * fx.heal));
      h.hp += amt; h.selfHealUsed = true; stats[h.id].healed += amt;
      log.push({ t, kind: 'heal', src: h.id, dst: h.id, amount: amt });
    }
    // Искра: лечит самого раненого союзника
    if (h.arch === 'SPARK') {
      const wounded = alive(H).filter((x) => x.hp < x.maxHp).sort((x, y) => x.hp / x.maxHp - y.hp / y.maxHp)[0];
      if (wounded) {
        const amt = Math.min(wounded.maxHp - wounded.hp, Math.round(a.atk * 0.6 * fx.heal * h.mods.heal * (h.preset === 'DEFEND' ? 1.3 : 1)));
        wounded.hp += amt; stats[h.id].healed += amt;
        log.push({ t, kind: 'heal', src: h.id, dst: wounded.id, amount: amt });
      }
    }
    let targets = alive(E);
    if (!targets.length) return;
    if (h.target === 'ADDS') targets = alive(E).filter((e) => e.isAdd).length ? alive(E).filter((e) => e.isAdd) : targets;
    else if (h.target === 'BOSS') targets = alive(E).filter((e) => e.isBoss).length ? alive(E).filter((e) => e.isBoss) : targets;
    const target = h.preset === 'FOCUS' ? [...targets].sort((x, y) => x.hp - y.hp)[0] : targets[0];
    const rush = h.fx === 'rush' && t <= 2;
    let base = a.atk * h.mods.atk * p.atk * archMult(fx.dmg, h.arch) * (countered ? COUNTER_BONUS.out : 1) * rng.spread();
    if (rush) base *= 1.7;
    if (has('rally')) base *= 1.15;
    if (h.fx === 'smite') base *= 1.8;
    if (h.fx === 'execute' && target.hp < target.maxHp * 0.4) base *= 2.2;
    if (target.isBoss && E.some((e) => e.isAdd && e.hp > 0)) base *= ADDS.shieldedBossTaken;
    let crit = false;
    const critChance = (h.arch === 'BLADE' ? 0.2 : 0) + h.mods.crit;
    if (critChance > 0 && rng.chance(critChance)) { base *= 1.8; crit = true; }
    const def = rush ? 0 : target.def + (target.isBoss && intent === 'BULWARK' ? 8 : 0);
    const dmg = Math.min(target.hp, Math.max(1, Math.round(base * fx.enemyTaken) - def));
    target.hp -= dmg; stats[h.id].dmg += dmg;
    log.push({ t, kind: crit ? 'crit' : 'hit', src: h.id, dst: target.key, amount: dmg });
    if (target.hp <= 0) { log.push({ t, kind: 'enemy_down', dst: target.key }); if (target.isAdd) stats[h.id].addsKilled++; }
  };

  const enemyAct = (e, t) => {
    const n = e.isBoss ? BOSS.attacksPerTick(partySize) : 1;
    for (let i = 0; i < n; i++) {
      const targets = alive(H);
      if (!targets.length) return;
      const taunter = targets.find((x) => x.fx === 'taunt');
      const guard = targets.find((x) => x.arch === 'GUARD');
      if (has('smoke') && rng.chance(1 / 3)) { log.push({ t, kind: 'miss', src: e.key }); continue; }
      const target = taunter ?? (guard && rng.chance(0.6) ? guard : rng.pick(targets));
      const p = PRESETS[target.preset];
      const countered = counterPreset === target.preset;
      let base = e.atk * fx.enemyDmg * rng.spread();
      if (e.isBoss && intent === 'SMASH') base *= 1.4;
      if (e.isBoss && e.enraged) base *= BOSS.enrageAtk;
      if (countered) base *= COUNTER_BONUS.in;
      if (target.fx === 'taunt') base *= 0.6;
      if (target.fx === 'rush') base *= 1.25;
      if (has('stun') && t <= 2) base *= 0.5;
      base *= target.mods.taken;
      const def = ARCHETYPES[target.arch].def * target.mods.def * p.def * archMult(fx.def, target.arch);
      const dmg = Math.max(1, Math.round(base) - Math.round(def));
      const { loss } = hurt(target, dmg);
      stats[target.id].taken += loss;
      log.push({ t, kind: 'hit', src: e.key, dst: target.id, amount: dmg });
      if (target.hp <= 0) { stats[target.id].downed = true; log.push({ t, kind: 'down', dst: target.id }); }
    }
  };

  for (let t = 1; t <= ticks; t++) {
    if (t === 2) {
      for (const caster of H.filter((x) => x.fx === 'grace' && x.hp > 0)) {
        for (const h of alive(H)) {
          const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.12 * fx.heal * caster.mods.heal));
          h.hp += amt; h.shield += Math.round(h.maxHp * 0.1);
          if (amt > 0) { stats[caster.id].healed += amt; log.push({ t, kind: 'heal', src: caster.id, dst: h.id, amount: amt }); }
        }
      }
    }
    if (t === 3) {
      for (const h of alive(H)) if (h.fx === 'fortress') {
        const amt = Math.min(h.maxHp - h.hp, Math.round(h.maxHp * 0.1 * fx.heal));
        h.hp += amt; stats[h.id].healed += amt;
        if (amt > 0) log.push({ t, kind: 'heal', src: h.id, dst: h.id, amount: amt });
      }
      const caster = H.find((h) => h.fx === 'hope' && h.hp > 0);
      if (caster) {
        for (const h of H) {
          const was = h.hp;
          if (h.hp <= 0) h.hp = Math.round(h.maxHp * 0.2);
          else h.hp = Math.min(h.maxHp, h.hp + Math.round(h.maxHp * 0.18 * fx.heal * caster.mods.heal));
          const amt = h.hp - was;
          if (amt > 0) { stats[caster.id].healed += amt; log.push({ t, kind: 'heal', src: caster.id, dst: h.id, amount: amt }); }
        }
      }
    }
    const order = t === 1 && fx.firstStrike ? ['E', 'H'] : ['H', 'E'];
    for (const side of order) {
      if (side === 'H') for (const h of H) { if (h.hp > 0) heroAct(h, t); }
      else for (const e of E) { if (e.hp > 0 && !(boss && boss.hp <= 0)) enemyAct(e, t); }
      if (boss && !boss.enraged && boss.hp > 0 && boss.hp <= boss.maxHp * BOSS.enrageAt) {
        boss.enraged = true; log.push({ t, kind: 'enrage', dst: boss.key });
      }
    }
    for (const h of alive(H)) {
      if (h.fx !== 'poison') continue;
      for (const e of alive(E)) {
        const dmg = Math.min(e.hp, Math.max(1, Math.round(e.maxHp * 0.03)));
        e.hp -= dmg; stats[h.id].dmg += dmg;
        log.push({ t, kind: 'hit', src: h.id, dst: e.key, amount: dmg });
        if (e.hp <= 0) { log.push({ t, kind: 'enemy_down', dst: e.key }); if (e.isAdd) stats[h.id].addsKilled++; }
      }
    }
    if (fightWon() || !alive(H).length) break;
  }

  // Перезагрузка: босс лечится, если отряд не сбил 15% его HP за раунд
  if (boss && boss.hp > 0 && intent === 'CHANNEL' && bossHpStart - boss.hp < boss.maxHp * 0.15) {
    const amt = Math.min(boss.maxHp - boss.hp, Math.round(boss.maxHp * 0.08));
    boss.hp += amt; log.push({ t: ticks, kind: 'boss_heal', dst: boss.key, amount: amt });
  }

  for (const h of H) { delete h.selfHealUsed; delete h.shield; delete h.fx; delete h.mods; }
  return { heroes: H, enemies: E, log, stats, won: fightWon(), wiped: alive(H).length === 0 };
}

// ---- src/protocol.js
// Единый протокол кнопок: одна строка ≤64 байт и для callback_data (rich/обычное сообщение),
// и для TelegramWidget.request(data) (HTML-виджет). Пользователя берём из `from`, его ставит Telegram.
//   t1|<short>|<phaseSeq>|<cmd><arg>     пример: t1|0k3a|7|VA

const PROTOCOL = 't1';
const MAX_BYTES = 64;

const ARCH_BY_CODE = Object.fromEntries(Object.entries(ARCHETYPES).map(([k, v]) => [v.code, k]));
const TARGET_BY_CODE = Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [v.code, k]));
const PRESET_BY_CODE = Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [v.code, k]));

/** Команды: action — тип для reduce, ui — действие интерфейса, которое бот обрабатывает сам. */
const COMMANDS = {
  J: { action: 'JOIN', arg: (c) => ({ arch: ARCH_BY_CODE[c] }) },
  L: { action: 'LEAVE' },
  S: { action: 'START' },
  X: { action: 'CANCEL' },
  P: { action: 'PRESET', arg: (c) => ({ preset: PRESET_BY_CODE[c] }) },
  V: { action: 'VOTE', arg: (c) => ({ choice: c === 'A' || c === 'B' ? c : undefined }) },
  O: { action: 'ROOM_ACT', arg: (c) => ({ act: c }) }, // действие в комнате: arg = id из ROOM_ACTIONS (движок проверяет)
  R: { action: 'READY' },
  N: { action: 'NEXT' }, // «▶ Дальше» в перерыве между раундами
  K: { action: 'SKILL', arg: (c) => ({ slot: '01234'.includes(c) && c.length === 1 ? c : undefined }) },
  U: { action: 'ITEM', arg: (c) => ({ slot: c === 'x' ? 'x' : /^[0-2]$/.test(c) ? Number(c) : undefined }) }, // расходник с пояса: 0..2, x = снять выбор
  G: { action: 'TARGET', arg: (c) => ({ target: TARGET_BY_CODE[c] }) },
  M: { ui: 'MENU' }, // открыть личное эфемерное меню (класс, пресет)
  I: { ui: 'LAST' }, // всплывашка с итогом последней фазы
  T: { ui: 'TOP' }, // эфемерно «Отряд и топ»
  C: { ui: 'CLOSE' }, // закрыть личное эфемерное меню
};

/** Длина строки в байтах UTF-8 без TextEncoder (его может не быть в рантайме). */
function utf8Bytes(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; } // суррогатная пара
    else n += 3;
  }
  return n;
}
const byteLen = utf8Bytes;

/** Собирает строку кнопки. cmd — буква из COMMANDS, arg — код (G/B/S, A/D/F, A/B) или ''. */
function encodeButton(state, cmd, arg = '') {
  if (!COMMANDS[cmd]) throw new Error(`unknown cmd ${cmd}`);
  const data = `${PROTOCOL}|${state.short}|${state.phaseSeq}|${cmd}${arg}`;
  if (byteLen(data) > MAX_BYTES) throw new Error('button data exceeds 64 bytes');
  return data;
}

/** Разбирает строку. Возвращает null для чужих/битых данных. */
function decodeButton(data) {
  if (typeof data !== 'string' || byteLen(data) > MAX_BYTES) return null;
  const parts = data.split('|');
  if (parts.length !== 4 || parts[0] !== PROTOCOL) return null;
  const [, short, seq, body] = parts;
  const phaseSeq = Number(seq);
  if (!/^[0-9a-z]{4}$/.test(short) || !Number.isInteger(phaseSeq) || !body) return null;
  const cmd = body[0];
  if (!COMMANDS[cmd]) return null;
  return { short, phaseSeq, cmd, arg: body.slice(1) };
}

/**
 * Превращает нажатие в действие движка.
 * @param {string} data  callback_data или data из виджета
 * @param {{id:number|string, first_name?:string, username?:string}} from  поле from из апдейта
 * @param {object} state текущий MatchState (для проверки short)
 * @returns {{action?:object, ui?:string, error?:string}}
 */
function buttonToAction(data, from, state) {
  const d = decodeButton(data);
  if (!d) return { error: 'BAD_ACTION' };
  if (state && d.short !== state.short) return { error: 'STALE' };
  const c = COMMANDS[d.cmd];
  if (c.ui) return { ui: c.ui, phaseSeq: d.phaseSeq };
  const extra = c.arg ? c.arg(d.arg) : {};
  if (Object.values(extra).some((v) => v === undefined)) return { error: 'BAD_ARG' };
  const name = from?.first_name || from?.username || null;
  return { action: { type: c.action, userId: String(from?.id), name, phaseSeq: d.phaseSeq, ...extra } };
}

// ---- src/engine.js
// State machine рейда. Публичные функции чистые: принимают state и время, возвращают новый state.
//   createMatch(opts)                 -> state
//   reduce(state, action, now)        -> { state, events, error }
//   checkDeadlines(state, now)        -> { state, events, changed }
// Время `now` всегда передаёт вызывающий (мс), движок не читает часы сам.

const PHASES = ['LOBBY', 'ROOM', 'BOSS', 'INTERMISSION', 'SUMMARY'];
const OUTCOMES = ['VICTORY', 'DEFEAT', 'CANCELLED'];

const ERRORS = {
  BAD_ACTION: 'Неизвестное действие',
  BAD_ARG: 'Некорректный выбор',
  STALE: 'Кнопка устарела, доска уже обновилась',
  FINISHED: 'Рейд уже закончился',
  WRONG_PHASE: 'Сейчас это сделать нельзя',
  NOT_IN_MATCH: 'Сначала вступи в отряд',
  FULL: 'Отряд уже собран',
  NOT_LEADER: 'Это может только лидер рейда',
  NOT_ENOUGH: 'Нужен хотя бы один игрок',
  BAD_GM: 'Ответ GM не прошёл проверку',
  DOWNED: 'Герой пал и пропускает этот раунд',
  NO_ITEM: 'Такого расходника нет на поясе или он уже потрачен в этом рейде',
  LOCKED: 'Этот приём откроется с более высоким уровнем героя',
  COOLDOWN: 'Приём ещё перезаряжается, он вернётся в следующем раунде',
};

const clone = (x) => JSON.parse(JSON.stringify(x));
const isTerminal = (s) => s.phase === 'SUMMARY';
const cleanName = (name, id) => {
  const n = String(name ?? '').replace(/[\u0000-\u001f]/g, '').trim();
  return (n || `Игрок ${String(id).slice(-4)}`).slice(0, LIMITS.nameMaxChars);
};
const phaseMs = (s, phase) => {
  const m = MODES[s.mode];
  return phase === 'LOBBY' ? m.lobbyMs : phase === 'ROOM' ? m.roomMs : m.bossMs;
};
const findPlayer = (s, id) => s.players.find((p) => p.id === String(id));

/** Короткий id матча для callback_data (4 символа base36). */
function shortId(seed) {
  return (seed % 1679616).toString(36).padStart(4, '0');
}

/**
 * Новый рейд в лобби.
 * @param {{matchId:string, chatId?:string|number, leaderId:string|number, mode?:'FAST'|'DAILY', seed?:string|number, now:number}} o
 */
function createMatch({ matchId, chatId = null, leaderId, mode = 'FAST', seed, now, daily = null, hpBonusPct = 0, arc = null }) {
  if (!MODES[mode]) throw new Error(`unknown mode ${mode}`);
  if (typeof now !== 'number') throw new Error('now (ms) is required');
  const seedNum = seedFrom(seed ?? matchId);
  return {
    schema: SCHEMA_VERSION,
    engine: ENGINE_VERSION,
    matchId: String(matchId),
    short: shortId(seedNum),
    chatId: chatId == null ? null : String(chatId),
    mode,
    rooms: MODES[mode].rooms ?? LIMITS.rooms,
    bossRounds: MODES[mode].bossRounds ?? LIMITS.bossRounds,
    bossHpMult: MODES[mode].bossHpMult ?? 1,
    hpBonusPct: Math.max(0, Math.min(0.2, Number(hpBonusPct) || 0)),
    daily: daily ? { day: String(daily.day), no: Number(daily.no) || 0 } : null,
    seed: seedNum,
    rng: seedNum,
    arc: startArc({ seed: seedNum, daily, arc }, MODES[mode].rooms ?? LIMITS.rooms),
    version: 0,
    phase: 'LOBBY',
    step: 0,
    phaseSeq: 1,
    phaseStartedAt: now,
    deadline: now + MODES[mode].lobbyMs,
    leaderId: String(leaderId),
    players: [],
    scene: null,
    boss: null,
    buffs: { bossDmg: 0, bossHpPct: 0 },
    usedScenes: [],
    next: null, // что откроется после перерыва: { phase: 'ROOM'|'BOSS', step, intent? }
    pendingGm: null, // сцена следующей фазы от GM, приготовленная в перерыве
    lastResult: null,
    history: [],
    outcome: null,
    summary: null,
  };
}

// ---------------------------------------------------------------- reduce

/**
 * Применяет действие игрока или системы.
 * Действия игроков: { type, userId, name?, phaseSeq?, ...args }
 *   JOIN {arch}, LEAVE, START, CANCEL, PRESET {preset}, VOTE {choice:'A'|'B'}, READY,
 *   SKILL {slot:'1'|'2'|'0'} и TARGET {target:'BOSS'|'ADDS'} (только бой с боссом)
 * Системные: { type:'GM_SCENE', phaseSeq, scene }
 * Перед действием движок сам закрывает просроченную фазу, поэтому поздний клик получит STALE.
 */
function reduce(state, action, now) {
  if (typeof now !== 'number') throw new Error('now (ms) is required');
  const dl = checkDeadlines(state, now);
  const s = dl.changed ? dl.state : clone(state);
  const events = [...dl.events];
  const fail = (code) => ({ state: dl.changed ? s : state, events, error: { code, message: ERRORS[code] } });

  if (!action || typeof action.type !== 'string') return fail('BAD_ACTION');
  if (isTerminal(s)) return fail('FINISHED');
  if (action.phaseSeq != null && Number(action.phaseSeq) !== s.phaseSeq) return fail('STALE');

  const uid = action.userId == null ? null : String(action.userId);
  const me = uid ? findPlayer(s, uid) : null;
  const ok = () => { s.version++; return { state: s, events, error: null }; };

  switch (action.type) {
    case 'JOIN': {
      if (!uid) return fail('BAD_ACTION');
      if (!ARCHETYPES[action.arch]) return fail('BAD_ARG');
      if (s.phase === 'BOSS' || (s.phase === 'INTERMISSION' && s.next?.phase === 'BOSS')) return fail('WRONG_PHASE');
      if (me) {
        if (s.phase !== 'LOBBY') return fail('WRONG_PHASE'); // класс меняем только в лобби
        Object.assign(me, newPlayer(uid, action.name ?? me.name, action.arch, s.hpBonusPct, action.hero));
        events.push({ type: 'PLAYER_CHANGED_CLASS', userId: uid, arch: action.arch });
        return ok();
      }
      if (s.players.length >= LIMITS.maxPlayers) return fail('FULL');
      s.players.push(newPlayer(uid, action.name, action.arch, s.hpBonusPct, action.hero));
      if (!findPlayer(s, s.leaderId)) s.leaderId = uid; // вылазку дня открывает бот без лидера: им становится первый вступивший
      events.push({ type: 'PLAYER_JOINED', userId: uid, arch: action.arch, phase: s.phase });
      return ok();
    }
    case 'LEAVE': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'LOBBY') return fail('WRONG_PHASE');
      s.players = s.players.filter((p) => p.id !== uid);
      if (s.leaderId === uid && s.players.length) s.leaderId = s.players[0].id;
      events.push({ type: 'PLAYER_LEFT', userId: uid });
      return ok();
    }
    case 'START': {
      if (s.phase !== 'LOBBY') return fail('WRONG_PHASE');
      if (uid !== s.leaderId) return fail('NOT_LEADER');
      if (s.players.length < LIMITS.minPlayers) return fail('NOT_ENOUGH');
      openRoom(s, 1, now, events);
      return ok();
    }
    case 'CANCEL': {
      if (uid !== s.leaderId) return fail('NOT_LEADER');
      finish(s, 'CANCELLED', now, events);
      return ok();
    }
    case 'PRESET': {
      if (!me) return fail('NOT_IN_MATCH');
      if (!PRESETS[action.preset]) return fail('BAD_ARG');
      me.preset = action.preset;
      events.push({ type: 'PRESET_SET', userId: uid, preset: action.preset, phase: s.phase });
      // в бою с боссом выбор несколько (стойка, приём, цель), поэтому раунд закрывает только «Готов» (READY)
      return ok();
    }
    case 'SKILL': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      const slot = String(action.slot);
      if (slot === SKILL_NONE) me.skill = null;
      else {
        const sk = SKILLS[me.arch].find((x) => x.slot === slot);
        if (!sk) return fail('BAD_ARG');
        if ((me.lvl ?? 1) < (SKILL_UNLOCK[sk.slot] ?? 1)) return fail('LOCKED');
        if (me.skillCd > 0) return fail('COOLDOWN');
        me.skill = sk.id; me.item = null; // приём и расходник делят ход
      }
      events.push({ type: 'SKILL_SET', userId: uid, skill: me.skill });
      return ok();
    }
    case 'ITEM': {
      if (!me) return fail('NOT_IN_MATCH');
      if (!['ROOM', 'BOSS', 'INTERMISSION'].includes(s.phase)) return fail('WRONG_PHASE');
      if (me.sitOut || me.hp <= 0) return fail('WRONG_PHASE');
      if (action.slot === 'x' || action.slot === -1) { me.item = null; return ok(); }
      const i = Number(action.slot);
      const id = me.belt?.[i];
      if (!Number.isInteger(i) || !id || me.beltUsed.includes(i)) return fail('NO_ITEM');
      const c = CONSUMABLES[id];
      if (s.phase === 'INTERMISSION') { // вне боя: банка лечит сразу, эликсир ждёт следующего боя
        me.beltUsed.push(i); me.used.push(id);
        if (c.heal) me.hp = Math.min(me.maxHp, me.hp + Math.round(me.maxHp * c.heal)); else me.boost = id;
      } else {
        me.item = i;
        if (s.phase === 'BOSS') me.skill = null; // в бою с боссом расходник занимает ход вместо приёма
      }
      events.push({ type: 'ITEM_SET', userId: uid, item: id, phase: s.phase });
      return ok();
    }
    case 'TARGET': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (!TARGETS[action.target]) return fail('BAD_ARG');
      me.target = action.target;
      events.push({ type: 'TARGET_SET', userId: uid, target: me.target });
      return ok();
    }
    case 'READY': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      me.acted = true;
      events.push({ type: 'READY', userId: uid });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'ROOM_ACT': {
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'ROOM') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      if (!sceneActions(s.scene?.acts, me.arch).some((a) => a.id === action.act)) return fail('BAD_ARG');
      me.roomAct = action.act; me.acted = true;
      events.push({ type: 'ROOM_ACTED', userId: uid }); // что выбрал, в событие не кладём: на доске это скрыто
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'VOTE': { // устаревшее: A = атаковать, B = прикрыть
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'ROOM') return fail('WRONG_PHASE');
      if (me.sitOut) return fail('DOWNED');
      if (action.choice !== 'A' && action.choice !== 'B') return fail('BAD_ARG');
      me.roomAct = action.choice === 'A' ? 'STRIKE' : 'COVER'; me.acted = true;
      events.push({ type: 'ROOM_ACTED', userId: uid });
      maybeCloseEarly(s, now, events);
      return ok();
    }
    case 'NEXT': { // «▶ Дальше» в перерыве: когда нажали все, следующая фаза открывается сразу
      if (!me) return fail('NOT_IN_MATCH');
      if (s.phase !== 'INTERMISSION') return fail('WRONG_PHASE');
      me.acted = true;
      events.push({ type: 'NEXT_PRESSED', userId: uid });
      if (s.players.every((p) => p.acted)) openNext(s, now, events);
      return ok();
    }
    case 'GM_SCENE': {
      if (s.phase === 'INTERMISSION') { // сцену следующей фазы GM готовит в перерыве, а подкол по итогу сразу виден на доске
        if (action.phaseSeq == null) return fail('STALE');
        const v = validateGmScene(action.scene, s.next?.phase ?? 'ROOM');
        if (!v.ok) { events.push({ type: 'GM_REJECTED', reason: v.reason }); return fail('BAD_GM'); }
        s.pendingGm = v.scene;
        if (v.scene.roast && s.lastResult) { s.lastResult.roast = v.scene.roast; s.lastResult.voice = v.scene.voice; }
        events.push({ type: 'GM_APPLIED', phase: 'INTERMISSION', step: s.step });
        return ok();
      }
      if (s.phase !== 'ROOM' && s.phase !== 'BOSS') return fail('WRONG_PHASE');
      if (action.phaseSeq == null) return fail('STALE');
      const v = validateGmScene(action.scene, s.phase);
      if (!v.ok) { events.push({ type: 'GM_REJECTED', reason: v.reason }); return fail('BAD_GM'); }
      applyGmScene(s, v.scene);
      events.push({ type: 'GM_APPLIED', phase: s.phase, step: s.step });
      return ok();
    }
    default:
      return fail('BAD_ACTION');
  }
}

// ---------------------------------------------------------------- дедлайны

/** Закрывает фазу, если её дедлайн прошёл. Вызывать на любом апдейте (ленивые дедлайны). */
function checkDeadlines(state, now) {
  if (isTerminal(state) || now < state.deadline) return { state, events: [], changed: false };
  const s = clone(state);
  const events = [{ type: 'DEADLINE', phase: s.phase, step: s.step }];
  if (s.phase === 'INTERMISSION') {
    openNext(s, now, events);
  } else if (s.phase === 'LOBBY') {
    if (s.players.length >= LIMITS.minPlayers) openRoom(s, 1, now, events);
    else finish(s, 'CANCELLED', now, events);
  } else {
    resolvePhase(s, now, events, true);
  }
  s.version++;
  return { state: s, events, changed: true };
}

/** Когда движку снова нужно «проснуться» (для глобальной ленивой проверки в БД). null если матч закончен. */
const nextDeadline = (state) => (isTerminal(state) ? null : state.deadline);

// ---------------------------------------------------------------- фазы

/** hero — профиль постоянного героя из хранилища бота (или ничего: тогда герой без развития). */
function newPlayer(id, name, arch, hpBonusPct = 0, hero = null) {
  const a = ARCHETYPES[arch];
  const prof = normalizeProfile(hero);
  const mods = hero ? heroMods(prof, arch) : { ...NEUTRAL_MODS };
  const hp = Math.round(a.hp * (1 + (hpBonusPct || 0)) * mods.hp);
  return {
    id, name: cleanName(name, id), arch, preset: DEFAULT_PRESET[arch],
    lvl: prof.level, mods, belt: prof.belt.slice(0, BELT_SLOTS), beltUsed: [], used: [], item: null, boost: null, hp, maxHp: hp, sitOut: false, acted: false, vote: null, roomAct: null, skill: null, skillCd: 0, target: 'BOSS',
    stats: { dmg: 0, bossDmg: 0, healed: 0, taken: 0, downs: 0 },
  };
}

function beginPhase(s, phase, step, now) {
  s.phase = phase; s.step = step; s.phaseSeq++;
  s.phaseStartedAt = now; s.deadline = now + phaseMs(s, phase);
  for (const p of s.players) { p.acted = !!p.sitOut; p.vote = null; p.roomAct = null; p.skill = null; p.item = null; p.target = 'BOSS'; }
}

function openRoom(s, k, now, events) {
  const rng = makeRng(s);
  const pool = SCENES.filter((x) => !s.usedScenes.includes(x.id));
  const sc = arcScene(s.arc, k) ?? rng.pick(pool.length ? pool : SCENES);
  s.usedScenes.push(sc.id);
  s.scene = {
    sceneId: sc.id, source: 'fallback', artTag: sc.artTag, enemy: sc.enemy,
    title: sc.title, text: sc.text, modifier: sc.modifier, acts: sc.acts ?? null, roast: s.scene?.roast ?? null,
    choices: sc.choices.map((id) => ({ id, label: CHOICES[id].label })),
  };
  beginPhase(s, 'ROOM', k, now);
  const prepared = takePendingGm(s);
  events.push({ type: 'PHASE_OPENED', phase: 'ROOM', step: k, phaseSeq: s.phaseSeq, needsGmScene: !prepared });
}

function openBoss(s, round, now, events, intent = null) {
  const rng = makeRng(s);
  const n = s.players.length;
  if (!s.boss) {
    const maxHp = Math.round(BOSS.hpByParty[Math.min(n, BOSS.hpByParty.length - 1)] * (1 + s.buffs.bossHpPct) * (s.bossHpMult ?? 1) * partyPower(s));
    const ab = ARCS[s.arc?.id]?.boss;
    s.boss = { name: ab?.name ?? BOSS.name, emoji: ab?.emoji ?? BOSS.emoji, addsName: ab?.adds ?? ADDS.name, hp: maxHp, maxHp, atk: BOSS.atkBase + BOSS.atkPerPlayer * n, def: BOSS.def, enraged: false, intent: null, adds: 0 };
  }
  const intents = Object.keys(BOSS_INTENTS).filter((i) => i !== s.boss.intent);
  s.boss.intent = intent && BOSS_INTENTS[intent] ? intent : rng.pick(intents);
  // HP слуг живёт в state между раундами: павшие не воскресают, раненые остаются ранеными
  if (!Array.isArray(s.boss.addsHp)) { s.boss.adds = ADDS.count(n); s.boss.addsHp = Array.from({ length: s.boss.adds }, () => ADDS.hp); }
  const it = BOSS_INTENTS[s.boss.intent];
  s.scene = {
    sceneId: `BOSS_${s.boss.intent}`, source: 'fallback', artTag: 'boss', enemy: null,
    title: s.boss.name, text: arcOmen(s.arc, s.boss.intent) ?? it.omen,
    modifier: 'MOD_NONE', roast: s.scene?.roast ?? null, choices: [],
  };
  beginPhase(s, 'BOSS', round, now);
  const prepared = takePendingGm(s);
  events.push({ type: 'PHASE_OPENED', phase: 'BOSS', step: round, phaseSeq: s.phaseSeq, intent: s.boss.intent, needsGmScene: !prepared });
}

/** Сцена, которую GM приготовил в перерыве. Без неё остаётся запасная сцена, а бот попросит GM как раньше. */
function takePendingGm(s) {
  const g = s.pendingGm;
  s.pendingGm = null;
  if (!g) return false;
  applyGmScene(s, { ...g, roast: null }); // подкол по итогу уже показан на доске в перерыве
  return true;
}

/** Перерыв между раундами: игроки видят итог, новая фаза откроется по таймеру или когда нажмут «Дальше» все. */
function enterIntermission(s, next, now, events) {
  if (next.phase === 'BOSS') { // намерение босса известно заранее: GM успеет написать под него сцену
    const rng = makeRng(s);
    next = { ...next, intent: rng.pick(Object.keys(BOSS_INTENTS).filter((i) => i !== s.boss?.intent)) };
  }
  s.pendingGm = null;
  s.phase = 'INTERMISSION'; s.next = next; s.phaseSeq++;
  s.phaseStartedAt = now; s.deadline = now + (MODES[s.mode].pauseMs ?? 10e3);
  for (const p of s.players) { p.acted = !!p.sitOut; p.vote = null; p.roomAct = null; p.skill = null; p.item = null; p.target = 'BOSS'; }
  events.push({ type: 'INTERMISSION', next, phaseSeq: s.phaseSeq });
}

function openNext(s, now, events) {
  const n = s.next;
  s.next = null;
  if (n?.phase === 'BOSS') openBoss(s, n.step, now, events, n.intent);
  else openRoom(s, n?.step ?? 1, now, events);
}

function maybeCloseEarly(s, now, events) {
  if (s.players.length && s.players.every((p) => p.acted)) {
    events.push({ type: 'EARLY_CLOSE', phase: s.phase, step: s.step });
    resolvePhase(s, now, events, false);
  }
}

function resolvePhase(s, now, events, byDeadline) {
  if (s.phase === 'ROOM') resolveRoom(s, now, events, byDeadline);
  else if (s.phase === 'BOSS') resolveBoss(s, now, events, byDeadline);
}

/** Бойцы для симуляции. Заодно применяет поставленные в очередь расходники: банка лечит, эликсир усиляет один бой. */
function heroesFromPlayers(s) {
  for (const p of s.players) {
    if (p.item == null || p.sitOut || p.hp <= 0) { p.item = null; continue; }
    const id = p.belt?.[p.item];
    if (id && !p.beltUsed.includes(p.item)) {
      p.beltUsed.push(p.item); p.used.push(id);
      const c = CONSUMABLES[id];
      if (c.heal) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * c.heal)); else p.boost = id;
    }
    p.item = null;
  }
  const out = s.players.filter((p) => p.hp > 0).map((p) => ({ id: p.id, arch: p.arch, preset: p.preset, hp: p.hp, maxHp: p.maxHp, skill: p.skill, target: p.target, mods: p.boost ? boostMods(p.mods, p.boost) : p.mods }));
  for (const p of s.players) p.boost = null; // эликсир действует один бой
  return out;
}

/** Враги крепнут вместе с отрядом: 1 для героев без развития (см. hero.js). */
const partyPower = (s) => powerMult(s.players.filter((p) => !p.sitOut).map((p) => p.mods ?? NEUTRAL_MODS));

function applyFight(s, result, isBoss) {
  const fighters = [];
  for (const p of s.players) {
    const h = result.heroes.find((x) => x.id === p.id);
    const st = result.stats[p.id] ?? { dmg: 0, healed: 0, taken: 0, downed: false, countered: false };
    const hpBefore = p.hp;
    if (h) p.hp = h.hp;
    p.stats.dmg += st.dmg; p.stats.healed += st.healed; p.stats.taken += st.taken;
    if (isBoss) p.stats.bossDmg += st.dmg;
    if (st.downed) p.stats.downs++;
    fighters.push({
      user_id: p.id, archetype: p.arch, preset: p.preset, hp_before: hpBefore, hp_after: p.hp, max_hp: p.maxHp,
      acted: !!p.acted, dmg_dealt: st.dmg, healed: st.healed, downed: st.downed || (hpBefore <= 0), countered: st.countered, sat_out: !h,
      skill: st.skill ?? null, target: isBoss ? (st.target ?? null) : null,
    });
  }
  return fighters;
}

/** Действия класса для игрока: id первого действия из реестра, доступного его классу. */
const roomActionsFor = (arch, scene = null) => sceneActions(scene?.acts, arch).map((a) => a.id);

const inRange = (n, w) => (w.min == null || n >= w.min) && (w.max == null || n <= w.max);

/**
 * Интерпретатор эффектов комнаты. Ничего не знает про конкретные действия: берёт записи из реестров.
 * picks: [{ userId, arch, act }]. Возвращает свёрнутые множители и вклад каждого игрока.
 */
function collectRoomEffects(picks, scene) {
  const counts = {};
  for (const p of picks) counts[p.act] = (counts[p.act] ?? 0) + 1;
  const offered = new Set(sceneActions(scene?.acts).map((a) => a.id));
  const holds = (when) => !when || ((offered.has(when.action) || (counts[when.action] ?? 0) > 0) && inRange(counts[when.action] ?? 0, when));
  const out = {
    enemyHp: 0, taken: 0, dmg: 0, def: {}, heal: 0, reward: 0, cancelModifier: false, firstStrike: false,
    secret: null, contrib: Object.fromEntries(picks.map((p) => [p.userId, []])), global: [],
  };
  const apply = (e, n, arch, who, label) => {
    if (!holds(e.when)) return false;
    const raw = e.value * (e.per === 'actor' ? n : 1);
    const v = e.cap != null ? Math.max(-e.cap, Math.min(e.cap, raw)) : raw;
    switch (e.op) {
      case 'enemy_hp_mult': out.enemyHp += v; break;
      case 'dmg_taken_mult': out.taken += v; break;
      case 'dmg_mult': out.dmg += v; break;
      case 'def_mult': if (e.scope === 'actor') out.def[arch] = (out.def[arch] ?? 0) + v; else out.def.ALL = (out.def.ALL ?? 0) + v; break;
      case 'heal_pct': out.heal += v; break;
      case 'reward_add': out.reward += v; break;
      case 'cancel_modifier': out.cancelModifier = true; break;
      case 'first_strike': out.firstStrike = true; break;
      default: return false;
    }
    if (who) for (const u of who) out.contrib[u].push({ op: e.op, value: v });
    else out.global.push({ op: e.op, value: v, label });
    return true;
  };
  for (const [act, def] of Object.entries(ROOM_ACTIONS)) {
    const actors = picks.filter((p) => p.act === act);
    if (!actors.length) continue;
    for (const e of def.effects) {
      if (e.scope === 'actor') for (const a of actors) apply({ ...e, per: undefined }, 1, a.arch, [a.userId]);
      else apply(e, actors.length, null, actors.map((a) => a.userId));
    }
  }
  for (const e of ROOM_GLOBAL_EFFECTS) apply(e, 0, null, null, e.label);
  const sp = arcSecret(scene.sceneId) ?? SECRET_PATHS[scene.sceneId];
  if (sp && holds(sp.when)) {
    let any = false;
    for (const e of sp.effects) any = apply(e, 0, null, null, sp.label) || any;
    out.secret = sp.label;
  }
  return out;
}

function resolveRoom(s, now, events, byDeadline) {
  const rng = makeRng(s);
  const k = s.step;
  const n = Math.max(1, s.players.filter((p) => !p.sitOut && p.hp > 0).length);
  const picks = s.players.filter((p) => !p.sitOut).map((p) => ({ userId: p.id, arch: p.arch, act: p.roomAct ?? DEFAULT_ROOM_ACTION, auto: !p.roomAct }));
  const fxr = collectRoomEffects(picks, s.scene);
  const mod = fxr.cancelModifier ? {} : MODIFIERS[s.scene.modifier].effects;
  const roomFx = {
    enemy_hp_mult: 1 + fxr.enemyHp, boss_dmg_mult: 1 + fxr.taken, first_strike: fxr.firstStrike,
    dmg_mult: { ALL: 1 + fxr.dmg },
    def_mult: Object.fromEntries(Object.entries(fxr.def).map(([a, v]) => [a, 1 + v])),
  };
  const tmpl = ENEMIES[s.scene.enemy] ?? ENEMIES.RAT;
  const scale = ROOM_SCALE ** (k - 1);
  const enemies = Array.from({ length: n }, (_, i) => {
    const hp = Math.max(1, Math.round(tmpl.hp * scale * roomFx.enemy_hp_mult * partyPower(s)));
    return { key: `E${i + 1}`, name: tmpl.name, hp, maxHp: hp, atk: Math.round(tmpl.atk * scale), def: tmpl.def, isBoss: false };
  });
  if (fxr.heal) for (const p of s.players) if (p.hp > 0) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * fxr.heal));
  const res = simulateFight({
    heroes: heroesFromPlayers(s), enemies, effects: [mod, { ...roomFx, enemy_hp_mult: undefined }],
    rng, ticks: LIMITS.ticksPerFight, partySize: n,
  });
  const fighters = applyFight(s, res, false);
  const acts = sceneActions(s.scene.acts);
  for (const f of fighters) {
    const pk = picks.find((x) => x.userId === f.user_id);
    f.act = pk?.act ?? null; f.act_auto = pk?.auto ?? false;
    f.act_label = pk ? (acts.find((a) => a.id === pk.act)?.label ?? ROOM_ACTIONS[pk.act]?.label ?? null) : null;
    f.contrib = fxr.contrib[f.user_id] ?? [];
  }
  const outcome = res.won ? 'WIN' : 'LOSS';
  const rewardRaw = ROOM_REWARD.base + fxr.reward;
  let reward = 0;
  if (res.won) { reward = round2(Math.max(0, Math.min(ROOM_REWARD.cap, rewardRaw))); s.buffs.bossDmg = round2(s.buffs.bossDmg + reward); }
  else s.buffs.bossHpPct = round2(s.buffs.bossHpPct + ROOM_RULES.lossBossHpPct);
  // для GM и хроники: «маршрут» комнаты одним id из старого набора вариантов
  const has = (a) => picks.some((x) => x.act === a);
  const choiceId = fxr.secret ? 'SNEAK' : has('PICK_LOCK') ? 'LOOT' : has('COVER') ? 'SAFE' : 'RUSH';
  // «маршрут» в хронике: тайный путь, иначе самое популярное действие комнаты под её названием
  const tally = {}; for (const x of picks) if (!x.auto) tally[x.act] = (tally[x.act] ?? 0) + 1;
  const topAct = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0];
  const routeLabel = fxr.secret ?? (topAct ? acts.find((a) => a.id === topAct)?.label : null) ?? null;

  const report = {
    phase: 'ROOM', step: k, outcome, choice_id: choiceId, route_label: routeLabel, secret: fxr.secret, actions: Object.fromEntries(picks.map((x) => [x.userId, x.act])),
    global_effects: fxr.global, no_actions: picks.every((x) => x.auto),
    by_deadline: byDeadline, modifier_id: s.scene.modifier, modifier_cancelled: fxr.cancelModifier, scene_id: s.scene.sceneId, boss: null,
    reward_boss_dmg: reward, wiped: res.wiped, fighters,
    enemies: res.enemies.map((e) => ({ key: e.key, name: e.name, hp: e.hp, max_hp: e.maxHp })),
  };
  // Отдых после комнаты
  const revived = settleDowned(s, ROOM_RULES.reviveHpPct);
  for (const p of s.players) if (p.hp > 0 && !revived.includes(p.id)) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.restHealPct));
  report.downed_next = s.players.filter((p) => p.sitOut).map((p) => p.id);
  report.revived = revived;
  record(s, report, res.log, events, 'ROOM_RESOLVED');
  if (s.players.every((p) => p.hp <= 0)) { finish(s, 'DEFEAT', now, events); return; }
  if (k < (s.rooms ?? LIMITS.rooms)) enterIntermission(s, { phase: 'ROOM', step: k + 1 }, now, events);
  else {
    for (const p of s.players) if (p.hp > 0) p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * ROOM_RULES.preBossHealPct));
    enterIntermission(s, { phase: 'BOSS', step: 1 }, now, events);
  }
}

function resolveBoss(s, now, events, byDeadline) {
  const rng = makeRng(s);
  const r = s.step;
  const b = s.boss;
  const hpBefore = b.hp;
  const intent = b.intent;
  const res = simulateFight({
    heroes: heroesFromPlayers(s),
    enemies: [
      { key: 'BOSS', name: b.name, hp: b.hp, maxHp: b.maxHp, atk: b.atk, def: b.def, isBoss: true, enraged: b.enraged },
      ...addsHpOf(b).flatMap((hp, i) => (hp > 0 ? [{ key: `ADD${i + 1}`, name: b.addsName ?? ADDS.name, hp, maxHp: ADDS.hp, atk: ADDS.atk, def: ADDS.def, isAdd: true }] : [])),
    ],
    effects: [MODIFIERS[s.scene.modifier].effects, { dmg_mult: { ALL: 1 + s.buffs.bossDmg } }],
    rng, ticks: LIMITS.ticksPerFight, intent, partySize: s.players.length,
  });
  const fighters = applyFight(s, res, true);
  // перезарядка приёмов: потратил в этом раунде — недоступен в следующем
  for (const p of s.players) {
    const used = p.skill && res.heroes.some((h) => h.id === p.id);
    p.skillCd = used ? SKILL_COOLDOWN_ROUNDS : Math.max(0, p.skillCd - 1);
  }
  b.addsHp = addsHpOf(b).map((hp, i) => Math.max(0, res.enemies.find((e) => e.key === `ADD${i + 1}`)?.hp ?? hp));
  b.hp = res.enemies[0].hp; b.enraged = res.enemies[0].enraged || false;
  const killed = b.hp <= 0;
  const report = {
    phase: 'BOSS', step: r, outcome: killed ? 'WIN' : 'LOSS', choice_id: null, by_deadline: byDeadline,
    modifier_id: s.scene.modifier, scene_id: s.scene.sceneId, wiped: res.wiped, fighters,
    boss: { intent, hp_before: hpBefore, hp_after: b.hp, max_hp: b.maxHp, enraged: b.enraged, adds: b.adds || 0, adds_killed: b.addsHp.filter((hp) => hp <= 0).length,
      adds_state: b.addsHp.map((hp) => ({ hp, max_hp: ADDS.hp })) },
  };
  const revived = killed ? [] : settleDowned(s, BOSS.reviveHpPct);
  report.downed_next = killed ? [] : s.players.filter((p) => p.sitOut).map((p) => p.id);
  report.revived = revived;
  record(s, report, res.log, events, 'BOSS_ROUND_RESOLVED');
  if (killed) finish(s, 'VICTORY', now, events);
  else if (s.players.every((p) => p.hp <= 0)) finish(s, 'DEFEAT', now, events);
  else if (r >= (s.bossRounds ?? LIMITS.bossRounds)) finish(s, 'DEFEAT', now, events);
  else enterIntermission(s, { phase: 'BOSS', step: r + 1 }, now, events);
}

/**
 * Павший в раунде пропускает следующий (sitOut, 0 HP) и возвращается после него с reviveHpPct.
 * Возвращает id воскресших. Если пали все, вызывающий завершает рейд поражением.
 */
function settleDowned(s, revivePct) {
  const revived = [];
  for (const p of s.players) {
    if (p.sitOut) { p.sitOut = false; p.hp = Math.max(1, Math.round(p.maxHp * revivePct)); revived.push(p.id); }
    else if (p.hp <= 0) { p.hp = 0; p.sitOut = true; }
  }
  return revived;
}

function record(s, report, log, events, type) {
  const roast = fallbackRoast(s, report);
  s.lastResult = { report, log: log.slice(-40), roast };
  if (s.scene) s.scene.roast = roast;
  s.history.push(report);
  events.push({ type, report });
}

function finish(s, outcome, now, events) {
  s.phase = 'SUMMARY'; s.step = 0; s.phaseSeq++; s.phaseStartedAt = now; s.deadline = now;
  s.outcome = outcome;
  for (const p of s.players) { p.acted = false; p.vote = null; }
  const roomsWonN = s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length;
  const bossRoundsN = s.history.filter((r) => r.phase === 'BOSS').length;
  const lootRng = makeRng(s);
  const table = s.players.map((p) => ({
    user_id: p.id, name: p.name, archetype: p.arch,
    dmg: p.stats.dmg, boss_dmg: p.stats.bossDmg, healed: p.stats.healed, taken: p.stats.taken, downs: p.stats.downs,
    lvl: p.lvl ?? 1,
    gold: goldForRaid({ outcome, roomsWon: roomsWonN, bossRounds: bossRoundsN }),
    loot: outcome === 'CANCELLED' ? [] : [
      ...Array.from({ length: roomsWonN }, () => (lootRng.chance(DROP_RULES.roomChance) ? rollItem(lootRng, 'room') : null)),
      ...(outcome === 'VICTORY' ? [rollItem(lootRng, 'boss')] : []),
    ].filter(Boolean),
    used: [...(p.used ?? [])],
    score: p.stats.bossDmg * 2 + (p.stats.dmg - p.stats.bossDmg) + p.stats.healed + Math.round(p.stats.taken / 2),
  })).sort((a, b) => b.score - a.score);
  const maxScore = Math.max(0, ...table.map((r) => r.score));
  const roomsWon = s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length;
  for (const r of table) r.xp = xpForRaid(r, { outcome, roomsWon, isMvp: r === table[0], maxScore });
  s.summary = {
    outcome, boss_hp_left: s.boss ? s.boss.hp : null, boss_max_hp: s.boss ? s.boss.maxHp : null,
    rooms_won: s.history.filter((r) => r.phase === 'ROOM' && r.outcome === 'WIN').length,
    boss_rounds: s.history.filter((r) => r.phase === 'BOSS').length,
    mvp: table[0]?.user_id ?? null, table,
    story: buildStory(s.arc, s.history, outcome),
  };
  events.push({ type: 'MATCH_ENDED', outcome, summary: s.summary });
}

const round2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------- AI GM

const GM_LIMITS = { title: 36, text: 140, roast: 120, label: 32 };

/** Проверка ответа GM. Возвращает {ok, scene|reason}. Тексты режутся, неизвестные id отклоняются. */
function validateGmScene(scene, phase) {
  if (!scene || typeof scene !== 'object') return { ok: false, reason: 'not_object' };
  const str = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : null);
  const out = {
    sceneId: typeof scene.scene_id === 'string' ? scene.scene_id.slice(0, 32) : null,
    title: str(scene.title, GM_LIMITS.title),
    text: str(scene.text, GM_LIMITS.text),
    roast: str(scene.roast, GM_LIMITS.roast),
    modifier: scene.modifier_id ?? null,
    choices: null,
    voice: scene.voice === 'llm' ? 'llm' : 'fallback', // от LLM или из запасного набора: нужно доске и логу
  };
  if (!out.title || !out.text) return { ok: false, reason: 'missing_text' };
  if (out.modifier != null && !MODIFIERS[out.modifier]) return { ok: false, reason: 'bad_modifier' };
  if (phase === 'ROOM' && scene.choices != null) {
    if (!Array.isArray(scene.choices) || scene.choices.length !== 2) return { ok: false, reason: 'bad_choices' };
    const ids = scene.choices.map((c) => c?.id);
    if (!ids.every((id) => CHOICES[id]) || ids[0] === ids[1]) return { ok: false, reason: 'bad_choice_id' };
    out.choices = scene.choices.map((c) => ({ id: c.id, label: str(c.label, GM_LIMITS.label) ?? CHOICES[c.id].label }));
  }
  return { ok: true, scene: out };
}

function applyGmScene(s, g) {
  const sc = s.scene;
  sc.source = 'gm';
  sc.voice = g.voice ?? 'fallback';
  sc.title = g.title; sc.text = g.text;
  if (g.sceneId) sc.gmSceneId = g.sceneId;
  if (g.roast) sc.roast = g.roast;
  const untouched = s.players.every((p) => p.sitOut || !p.acted);
  if (untouched) {
    if (g.modifier) sc.modifier = g.modifier;
    if (g.choices) sc.choices = g.choices;
  } else if (g.choices) {
    // Голоса уже есть: меняем только подписи совпадающих вариантов
    sc.choices = sc.choices.map((c, i) => (g.choices[i]?.id === c.id ? { ...c, label: g.choices[i].label } : c));
  }
}

// ---------------------------------------------------------------- roast-фоллбэк

function fallbackRoast(s, report) {
  const name = (id) => findPlayer(s, id)?.name ?? '???';
  const f = report.fighters.filter((x) => !x.sat_out);
  if (report.wiped) return ROASTS.wipe;
  if (report.no_actions) return ROASTS.noVotes;
  const reckless = f.find((x) => x.preset === 'AGGRO' && x.downed && x.hp_before < x.max_hp * 0.4);
  if (reckless) return ROASTS.aggroLowHp.replace('{name}', name(reckless.user_id)).replace('{hp}', String(Math.round((reckless.hp_before / reckless.max_hp) * 100)));
  if (report.boss && f.length && f.filter((x) => x.countered).length * 2 >= f.length) {
    return ROASTS.bossCounter.replace('{intent}', `«${BOSS_INTENTS[report.boss.intent].label}»`);
  }
  const topDmg = [...f].sort((a, b) => b.dmg_dealt - a.dmg_dealt)[0];
  const topHeal = [...f].sort((a, b) => b.healed - a.healed)[0];
  if (topHeal && topDmg && topHeal.healed > topDmg.dmg_dealt * 0.6) return ROASTS.topHeal.replace('{name}', name(topHeal.user_id)).replace('{heal}', String(topHeal.healed));
  if (topDmg && topDmg.dmg_dealt > 0) return ROASTS.topDamage.replace('{name}', name(topDmg.user_id)).replace('{dmg}', String(topDmg.dmg_dealt));
  return ROASTS.generic;
}

// ---- src/view.js
// Слой представления. Движок ничего не знает о Telegram: отсюда выходит BoardViewModel,
// а рендереры (rich-сообщение, HTML-виджет, простой текст) превращают его в конкретный формат.

const pct = (a, b) => (b > 0 ? Math.max(0, Math.min(100, Math.round((a / b) * 100))) : 0);

function badgeFor(s) {
  switch (s.phase) {
    case 'LOBBY': return 'Сбор отряда';
    case 'ROOM': return `Комната ${s.step}/${s.rooms ?? LIMITS.rooms}`;
    case 'INTERMISSION': return 'Перерыв';
    case 'BOSS': return `Босс · раунд ${s.step}/${s.bossRounds ?? LIMITS.bossRounds}`;
    default: return s.outcome === 'VICTORY' ? 'Победа' : s.outcome === 'DEFEAT' ? 'Поражение' : 'Рейд отменён';
  }
}

function partyRow(s, p) {
  const a = ARCHETYPES[p.arch];
  const pr = PRESETS[p.preset];
  return {
    id: p.id, name: p.name, arch: p.arch, archLabel: a.label, emoji: a.emoji,
    preset: p.preset, presetLabel: pr.label, presetEmoji: pr.emoji,
    hp: p.hp, maxHp: p.maxHp, pct: pct(p.hp, p.maxHp), downed: p.hp <= 0,
    acted: p.acted, sitOut: !!p.sitOut, isLeader: p.id === s.leaderId,
  };
}

function lastResultView(s) {
  const lr = s.lastResult;
  if (!lr) return null;
  const r = lr.report;
  const name = (id) => s.players.find((p) => p.id === id)?.name ?? '???';
  const lines = [];
  if (r.phase === 'ROOM') {
    if (r.no_actions) lines.push('Никто не сходил, отряд действовал по умолчанию');
    if (r.secret) lines.push(`🔭 Тайный путь: ${r.secret}`);
    if (r.modifier_cancelled) lines.push('✨ Модификатор комнаты погашен');
    for (const g of r.global_effects ?? []) if (g.label && g.op !== 'reward_add') lines.push(`⚠️ ${g.label}`);
    if (r.outcome === 'WIN') lines.push(r.reward_boss_dmg > 0 ? `Комната зачищена. Трофей: +${Math.round(r.reward_boss_dmg * 100)}% урона по боссу` : 'Комната зачищена');
    else lines.push('Отряд отступил. Босс стал крепче: +10% HP');
    // сюжетный бит: что случилось в комнате и, перед боссом, чего он хочет
    const beat = beatLine(r.scene_id, r);
    if (beat) lines.push(`📖 ${beat}`);
    const arc = ARCS[s.arc?.id];
    if (arc && r.step >= (s.rooms ?? LIMITS.rooms)) lines.push(`${arc.boss.emoji} ${arc.boss.name}: ${arc.boss.motive}`);
  } else {
    lines.push(`Босс: ${r.boss.hp_before} → ${r.boss.hp_after} HP${r.boss.enraged ? ' · в ярости' : ''}`);
    if (r.boss.adds) {
      const st = (r.boss.adds_state ?? []).map((a) => `${a.hp}/${a.max_hp} HP`).join(', ');
      lines.push(r.boss.adds_killed >= r.boss.adds
        ? `🦴 Слуги пали (${r.boss.adds_killed}/${r.boss.adds}), щит снят: босс получал полный урон`
        : `🦴 Слуг срублено ${r.boss.adds_killed}/${r.boss.adds}${st ? ` (осталось: ${st})` : ''}, босс остался под щитом: −15% урона`);
    }
  }
  for (const f of r.fighters) {
    if (f.sat_out) { lines.push(`${ARCHETYPES[f.archetype].emoji} ${name(f.user_id)}: без сознания${(r.revived ?? []).includes(f.user_id) ? ', встаёт к следующему раунду' : ''}`); continue; }
    const bits = [];
    if (f.act && ROOM_ACTIONS[f.act]) bits.push(`${ROOM_ACTIONS[f.act].emoji} ${f.act_label ?? ROOM_ACTIONS[f.act].label}${f.act_auto ? ' (по умолчанию)' : ''}`);
    bits.push(`${f.dmg_dealt} урона`);
    if (f.healed) bits.push(`${f.healed} лечения`);
    if (f.skill) { const sk = SKILLS[f.archetype].find((x) => x.id === f.skill); if (sk) bits.push(`${sk.emoji} ${sk.label}`); }
    if (f.countered) bits.push('контр!');
    if (f.downed) bits.push((r.downed_next ?? []).includes(f.user_id) ? 'пал и пропустит следующий раунд' : 'без сил');
    lines.push(`${ARCHETYPES[f.archetype].emoji} ${name(f.user_id)}: ${bits.join(', ')}`);
  }
  if (r.phase === 'BOSS' && s.phase === 'SUMMARY' && s.summary?.story?.ending) lines.push(`📖 ${s.summary.story.ending}`);
  const title = r.phase === 'ROOM'
    ? `Итог комнаты ${r.step}: ${r.outcome === 'WIN' ? 'победа' : 'провал'}`
    : `Итог раунда ${r.step}: ${r.outcome === 'WIN' ? 'босс повержен' : 'босс держится'}`;
  return { title, outcome: r.outcome, phase: r.phase, step: r.step, lines, roast: lr.roast };
}

/**
 * Общая доска рейда для всех. Не содержит ничего персонального.
 * @param {object} s MatchState
 */
function buildBoardViewModel(s) {
  const sc = s.scene;
  const showScene = (s.phase === 'ROOM' || s.phase === 'BOSS') && sc;
  const active = s.phase === 'ROOM' || s.phase === 'BOSS';
  const vm = {
    matchId: s.matchId, short: s.short, version: s.version, phaseSeq: s.phaseSeq,
    phase: s.phase, step: s.step, outcome: s.outcome, mode: s.mode, daily: s.daily ?? null,
    limits: { rooms: s.rooms ?? LIMITS.rooms, bossRounds: s.bossRounds ?? LIMITS.bossRounds },
    header: { title: s.phase === 'INTERMISSION' ? '📜 Итог раунда' : s.phase === 'SUMMARY' ? (s.daily ? `Вылазка дня №${s.daily.no}` : 'Хроника рейда') : showScene ? sc.title : (s.daily ? `Вылазка дня №${s.daily.no}` : 'ThreadRaid'), badge: badgeFor(s) },
    pause: s.phase === 'INTERMISSION' && s.next ? {
      next: s.next.phase === 'ROOM' ? `Комната ${s.next.step} из ${s.rooms ?? LIMITS.rooms}` : `Босс, раунд ${s.next.step} из ${s.bossRounds ?? LIMITS.bossRounds}`,
      pressed: s.players.filter((p) => !p.sitOut && p.acted).length, total: s.players.filter((p) => !p.sitOut).length,
    } : null,
    deadline: s.phase === 'SUMMARY' ? null : { at: s.deadline, soft: s.phase !== 'LOBBY' },
    progress: active || s.phase === 'INTERMISSION'
      ? { acted: s.players.filter((p) => !p.sitOut && p.acted).length, total: s.players.filter((p) => !p.sitOut).length, waitingFor: s.players.filter((p) => !p.sitOut && !p.acted).map((p) => p.name) }
      : null,
    scene: showScene
      ? { title: sc.title, text: sc.text, artTag: sc.artTag, source: sc.source, voice: sc.voice ?? null, modifier: { id: sc.modifier, icon: MODIFIERS[sc.modifier].icon, label: MODIFIERS[sc.modifier].label, desc: MODIFIERS[sc.modifier].desc }, enemy: s.phase === 'ROOM' && ENEMIES[sc.enemy] ? { emoji: ENEMIES[sc.enemy].emoji ?? '👺', name: ENEMIES[sc.enemy].name, count: s.players.length } : null }
      : null,
    boss: s.boss
      ? (() => {
        const it = s.boss.intent ? BOSS_INTENTS[s.boss.intent] : null;
        return {
          name: s.boss.name, emoji: s.boss.emoji ?? '💀', hp: s.boss.hp, maxHp: s.boss.maxHp, pct: pct(s.boss.hp, s.boss.maxHp), enraged: s.boss.enraged,
          intent: it && s.phase === 'BOSS' ? { id: s.boss.intent, label: it.label, omen: arcOmen(s.arc, s.boss.intent) ?? it.omen } : null,
          adds: s.phase === 'BOSS' && addsHpOf(s.boss).some((x) => x > 0) ? { count: addsHpOf(s.boss).filter((x) => x > 0).length, name: s.boss.addsName ?? ADDS.name, hp: ADDS.hp, maxHp: ADDS.hp, hps: addsHpOf(s.boss), shield: '−15%' } : null,
        };
      })()
      : null,
    party: s.players.map((p) => partyRow(s, p)),
    vote: s.phase === 'ROOM' ? { options: roomOptions(sc.acts), secret: !!(arcSecret(sc.sceneId) ?? SECRET_PATHS[sc.sceneId]) } : null,
    buffs: { bossDmgPct: Math.round(s.buffs.bossDmg * 100), bossHpPct: Math.round(s.buffs.bossHpPct * 100) },
    story: ARCS[s.arc?.id] ? { title: ARCS[s.arc.id].title, hook: ARCS[s.arc.id].hook } : null,
    last: lastResultView(s),
    roast: s.phase === 'INTERMISSION' ? (s.lastResult?.roast ?? null) : (sc?.roast ?? s.lastResult?.roast ?? null),
    voice: s.phase === 'INTERMISSION' ? (s.lastResult?.voice ?? null) : (sc?.voice ?? null),
    summary: s.summary,
    slots: { used: s.players.length, max: LIMITS.maxPlayers },
    buttons: boardButtons(s),
  };
  return vm;
}

/** Что можно делать в комнате: общие действия под названиями сцены, классовые одной строкой. */
function roomOptions(acts) {
  const all = sceneActions(acts);
  const common = all.filter((a) => !a.classes).map((a) => ({ key: a.emoji, id: a.id, label: a.label, hint: a.hint, votes: 0 }));
  const special = all.filter((a) => a.classes).map((a) => `${ARCHETYPES[a.classes[0]].label}: ${a.label.toLowerCase()}`);
  return special.length ? [...common, { key: '✨', id: 'CLASS', label: 'Приём класса', hint: special.join(', '), votes: 0 }] : common;
}

function boardButtons(s) {
  const b = (text, cmd, arg) => ({ text, data: encodeButton(s, cmd, arg) });
  switch (s.phase) {
    case 'LOBBY': {
      const rows = [Object.entries(ARCHETYPES).map(([, a]) => b(`${a.emoji} ${a.label}`, 'J', a.code))];
      rows.push([b('⚙️ Мой герой', 'M'), b('▶️ Старт', 'S')]);
      return rows;
    }
    case 'INTERMISSION':
      return [[b('✅ Принять', 'N')], [b('⚙️ Мой герой', 'M'), b('👥 Отряд', 'T')]];
    case 'ROOM':
      return [[b('⚔️ Действие', 'M'), b('👥 Отряд', 'T')], ...(s.lastResult ? [[b('📜 Итог', 'I')]] : [])];
    case 'BOSS':
      return [
        [b('⚔️ Действие', 'M')],
        [b('✅ Готов', 'R'), b('👥 Отряд', 'T')],
        ...(s.lastResult ? [[b('📜 Итог', 'I')]] : []),
      ];
    default:
      return [];
  }
}

/**
 * Личное меню игрока (эфемерное сообщение в rich-рендере или локальная вкладка в виджете).
 */
function buildPersonalViewModel(s, userId) {
  const me = s.players.find((p) => p.id === String(userId));
  const b = (text, cmd, arg) => ({ text, data: encodeButton(s, cmd, arg) });
  const canJoin = (s.phase === 'LOBBY' || s.phase === 'ROOM') && s.players.length < LIMITS.maxPlayers;
  if (!me) {
    return {
      joined: false,
      lines: canJoin
        ? ['Ты ещё не в отряде. Выбери класс:', ...Object.values(ARCHETYPES).map((x) => `${x.emoji} ${x.label}: ${x.desc}`)]
        : ['Отряд уже в бою, следи за доской.'],
      buttons: [...(canJoin ? [Object.values(ARCHETYPES).map((a) => b(`${a.emoji} ${a.label}`, 'J', a.code))] : []), [b('✖ Закрыть', 'C')]],
    };
  }
  const a = ARCHETYPES[me.arch];
  const cur = PRESETS[me.preset];
  const lines = [
    `${a.emoji} ${a.label} · ${me.hp}/${me.maxHp} HP`,
    `Роль: ${a.desc}. ${a.passive}.`,
    '',
    `Стойка сейчас: ${cur.emoji} ${cur.label}`,
    ...Object.values(PRESETS).map((p) => `${p.emoji} ${p.label}: ${p.desc} (${p.hint})`),
  ];
  const skills = SKILLS[me.arch].filter((x) => (me.lvl ?? 1) >= (SKILL_UNLOCK[x.slot] ?? 1));
  const lockedNext = SKILLS[me.arch].find((x) => (me.lvl ?? 1) < (SKILL_UNLOCK[x.slot] ?? 1));
  const curSkill = skills.find((x) => x.id === me.skill) ?? null;
  if (s.phase === 'ROOM') {
    lines.push('', 'Что делаешь в комнате? Исход складывается из выбора всех, кто сходил:');
    const mine = sceneActions(s.scene?.acts, me.arch);
    for (const a of mine) lines.push(`${a.emoji} ${a.label}: ${a.hint}`);
    const chosen = mine.find((a) => a.id === me.roomAct);
    const dflt = mine.find((a) => a.id === DEFAULT_ROOM_ACTION);
    lines.push(chosen ? `Ты выбрал: ${chosen.emoji} ${chosen.label} (можно поменять до закрытия)` : `Не выберешь, и отряд посчитает, что ты решил так: ${dflt ? dflt.label.toLowerCase() : 'атаковать'}.`);
  }
  if (s.phase === 'BOSS') {
    if (s.boss?.intent) lines.push('', `💀 ${BOSS_INTENTS[s.boss.intent].omen}`);
    lines.push('', `Приём: ${curSkill ? `${curSkill.emoji} ${curSkill.label}` : 'не выбран'}${me.skillCd > 0 ? ' (⏳ приёмы отдыхают в этом раунде)' : ''}`);
    for (const x of skills) lines.push(`${x.emoji} ${x.label}: ${x.desc}`);
    if (lockedNext) lines.push(`🔒 Ещё приём откроется на ${SKILL_UNLOCK[lockedNext.slot]} уровне героя.`);
    lines.push('После приёма он отдыхает раунд: решай, тратить сейчас или поберечь.');
    lines.push('', `Цель: ${TARGETS[me.target].emoji} ${TARGETS[me.target].label}`);
    for (const t of Object.values(TARGETS)) lines.push(`${t.emoji} ${t.label}: ${t.desc}`);
    if (s.boss && addsHpOf(s.boss).some((x) => x > 0)) lines.push(`Сейчас рядом с боссом: ${addsHpOf(s.boss).filter((x) => x > 0).length} × ${s.boss.addsName ?? ADDS.name}.`);
  }
  const buttons = [];
  if (s.phase !== 'SUMMARY') {
    buttons.push(Object.values(PRESETS).map((p) => b(`${p.code === cur.code ? '● ' : ''}${p.emoji} ${p.label}`, 'P', p.code)));
  }
  if (s.phase === 'ROOM') {
    buttons.push(sceneActions(s.scene?.acts, me.arch).map((a) => b(`${me.roomAct === a.id ? '● ' : ''}${a.emoji} ${a.label}`, 'O', a.id)));
  }
  if (s.phase === 'BOSS') {
    const sb = skills.map((x) => b(`${x.id === me.skill ? '● ' : ''}${me.skillCd > 0 ? '⏳ ' : ''}${x.emoji} ${x.label}`, 'K', x.slot));
    sb.push(b(`${!me.skill ? '● ' : ''}Без приёма`, 'K', '0'));
    for (let i = 0; i < sb.length; i += 3) buttons.push(sb.slice(i, i + 3));
    buttons.push(Object.values(TARGETS).map((t) => b(`${t.code === TARGETS[me.target].code ? '● ' : ''}${t.emoji} ${t.label}`, 'G', t.code)));
    buttons.push([b(me.acted ? '✅ Готов (жду остальных)' : '✅ Готов', 'R')]);
  }
  if (['ROOM', 'BOSS', 'INTERMISSION'].includes(s.phase) && !me.sitOut && me.hp > 0 && (me.belt ?? []).some((id, i) => id && !(me.beltUsed ?? []).includes(i))) {
    const row = me.belt.flatMap((id, i) => ((me.beltUsed ?? []).includes(i) ? [] : [b(`${me.item === i ? '● ' : ''}${CONSUMABLES[id].emoji} ${CONSUMABLES[id].name}`, 'U', String(i))]));
    buttons.push(row);
  }
  if (s.phase === 'LOBBY') {
    buttons.push(Object.values(ARCHETYPES).map((x) => b(`${x.code === a.code ? '● ' : ''}${x.emoji} ${x.label}`, 'J', x.code)));
    buttons.push([b('🚪 Выйти', 'L'), b('✖ Закрыть', 'C')]);
  } else {
    buttons.push([b('✖ Закрыть', 'C')]);
  }
  return { joined: true, me: partyRow(s, me), lines, buttons };
}

// ---------------------------------------------------------------- виджет

const PHASE_IDX = { LOBBY: 0, ROOM: 1, BOSS: 2, SUMMARY: 3, INTERMISSION: 4 };
const ARCH_IDX = Object.keys(ARCHETYPES);
const PRESET_IDX = Object.keys(PRESETS);
const INTENT_IDX = Object.keys(BOSS_INTENTS);
const MOD_IDX = Object.keys(MODIFIERS);
const ENEMY_IDX = Object.keys(ENEMIES);
const OUTCOME_IDX = { VICTORY: 1, DEFEAT: 2, CANCELLED: 3 };

/**
 * Компактное состояние для chatData HTML-виджета (≤1024 байт): только числа.
 * Тексты (сцена, roast) идут в подпись сообщения, имена — в publicData или подпись.
 * Индексы перечислений экспортированы как WIDGET_ENUMS, чтобы шаблон виджета их расшифровал.
 */
function toWidgetData(s) {
  const data = {
    k: s.short, v: s.version, s: s.phaseSeq, p: PHASE_IDX[s.phase], st: s.step,
    d: Math.floor(s.deadline / 1000),
    m: s.scene ? MOD_IDX.indexOf(s.scene.modifier) : 0,
    // герой: класс, стойка, HP, макс HP, ходил, номер приёма (0 нет), приём в откате, цель (индекс TARGETS)
    h: s.players.map((p) => [
      ARCH_IDX.indexOf(p.arch), PRESET_IDX.indexOf(p.preset), p.hp, p.maxHp, p.acted ? 1 : 0,
      Math.max(0, (SKILLS[p.arch] ?? []).findIndex((x) => x.id === p.skill) + 1), p.skillCd > 0 ? 1 : 0, Math.max(0, Object.keys(TARGETS).indexOf(p.target)),
    ]),
  };
  if (s.boss) data.b = [s.boss.hp, s.boss.maxHp, s.boss.intent ? INTENT_IDX.indexOf(s.boss.intent) : -1, s.boss.enraged ? 1 : 0];
  // HP живых и павших слуг босса (по слоту), пока идёт бой с боссом
  if (s.phase === 'BOSS' && s.boss?.adds) data.a = addsHpOf(s.boss);
  // враг комнаты: [индекс в WIDGET_ENUMS.enemies, число врагов]
  if ((s.phase === 'ROOM' || s.phase === 'INTERMISSION') && ENEMIES[s.scene?.enemy]) data.e = [ENEMY_IDX.indexOf(s.scene.enemy), s.players.length];
  if (s.phase === 'ROOM') data.c = ['A', 'B'].map((k) => s.players.filter((p) => p.vote === k).length);
  if (s.outcome) data.o = OUTCOME_IDX[s.outcome];
  const json = JSON.stringify(data);
  const bytes = utf8Bytes(json);
  if (bytes > 1024) throw new Error(`widget chatData too big: ${bytes} bytes`);
  return json;
}

const WIDGET_ENUMS = { phases: Object.keys(PHASE_IDX), archetypes: ARCH_IDX, presets: PRESET_IDX, intents: INTENT_IDX, modifiers: MOD_IDX, outcomes: [null, 'VICTORY', 'DEFEAT', 'CANCELLED'], enemies: ENEMY_IDX, targets: Object.keys(TARGETS) };

// ---- src/render-text.js
// Запасной рендерер: обычное сообщение с parse_mode HTML + inline-клавиатура.
// Работает на любом клиенте и любой версии Bot API. Rich-рендерер и виджет строятся
// из того же BoardViewModel, этот нужен как гарантированный фоллбэк и для отладки.

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Полоска из символов ▰▱. */
function bar(percent, width = 10) {
  const full = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return '▰'.repeat(full) + '▱'.repeat(width - full);
}

/** Время дедлайна текстом «до 16:30». tz — IANA-пояс чата (приоритетнее), иначе tzOffsetMin (по умолчанию МСК). */
function formatDeadline(at, tzOffsetMin = 180, tz = null) {
  let hh; let mm;
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
      hh = parts.find((x) => x.type === 'hour').value; mm = parts.find((x) => x.type === 'minute').value;
    } catch { tz = null; }
  }
  if (!tz) {
    const d = new Date(at + tzOffsetMin * 60e3);
    hh = String(d.getUTCHours()).padStart(2, '0');
    mm = String(d.getUTCMinutes()).padStart(2, '0');
  }
  return `до ${hh}:${mm}`;
}

/**
 * @param {object} vm BoardViewModel
 * @param {{tzOffsetMin?:number}} [opts]
 * @returns {{text:string, parse_mode:'HTML', reply_markup:{inline_keyboard:Array}}}
 */
function renderBoardHtml(vm, opts = {}) {
  const L = [];
  // Сначала итог прошлой фазы, потом сцена (атмосфера курсивом), системная строка в самом низу
  // итог раунда уходит отдельной карточкой (см. phaseBanner в bot.js); на доске остаётся кнопка «📜 Итог»
  if (vm.last && (vm.phase === 'SUMMARY' || vm.phase === 'INTERMISSION')) {
    const roast = vm.roast ? `\n🎙 ${vm.voice === 'llm' ? '<b>Мастер:</b> ' : ''}<i>${esc(vm.roast)}</i>` : '';
    const inBreak = vm.phase === 'INTERMISSION'; // заголовок итога в перерыве уже в шапке доски
    L.push(`<blockquote${inBreak ? '' : ' expandable'}>${inBreak ? '' : `<b>📜 ${esc(vm.last.title)}</b>\n`}${vm.last.lines.map(esc).join('\n')}${roast}</blockquote>`);
  }
  L.push(`<b>${esc(vm.phase === 'INTERMISSION' && vm.last ? `📜 ${vm.last.title}` : vm.header.title)}</b>`);
  if (vm.story && (vm.phase === 'LOBBY' || (vm.phase === 'ROOM' && vm.step === 1 && !vm.last))) L.push(`📖 <b>${esc(vm.story.title)}</b>: ${esc(vm.story.hook)}`);
  if (vm.scene && vm.phase !== 'SUMMARY') {
    L.push(`<i>${esc(vm.scene.text)}</i>`);
    if (vm.scene.modifier.id !== 'MOD_NONE') L.push(`${vm.scene.modifier.icon ?? '🌀'} <b>${esc(vm.scene.modifier.label)}</b>: ${esc(vm.scene.modifier.desc)}`);
  }
  if (vm.boss) {
    L.push('');
    L.push(`💀 <b>${esc(vm.boss.name)}</b> ${bar(vm.boss.pct)} ${vm.boss.hp}/${vm.boss.maxHp}${vm.boss.enraged ? ' 🔥' : ''}`);
    if (vm.boss.intent) L.push(`Готовит «${esc(vm.boss.intent.label)}»: <i>${esc(vm.boss.intent.omen)}</i>`);
    if (vm.boss.adds) L.push(`🦴 ${vm.boss.adds.count} × ${esc(vm.boss.adds.name)}, по ${vm.boss.adds.hp} HP: пока живы, босс прикрыт щитом (${vm.boss.adds.shield} урона)`);
  }
  L.push('');
  if (!vm.party.length) L.push('<i>Отряд пуст. Выбери класс, чтобы вступить.</i>');
  for (const p of vm.party) {
    const mark = vm.progress ? (p.sitOut ? '💤' : p.acted ? '✅' : '⌛') : '';
    L.push(`${p.emoji} ${esc(p.name)}${p.isLeader ? ' 👑' : ''} ${bar(p.pct, 8)} ${p.hp}/${p.maxHp} · ${p.presetEmoji} ${esc(p.presetLabel)} ${mark}`.trim());
  }
  if (vm.phase === 'LOBBY') L.push(`<i>Мест: ${vm.slots.used}/${vm.slots.max}. Лидер жмёт «Старт».</i>`);
  if (vm.vote) {
    L.push('');
    for (const o of vm.vote.options) L.push(`<b>${o.key}</b>: ${esc(o.label)} — <i>${esc(o.hint)}</i>`);
  }
  if (vm.buffs.bossDmgPct || vm.buffs.bossHpPct) {
    const b = [];
    if (vm.buffs.bossDmgPct) b.push(`урон по боссу +${vm.buffs.bossDmgPct}%`);
    if (vm.buffs.bossHpPct) b.push(`HP босса +${vm.buffs.bossHpPct}%`);
    L.push(`🎒 ${b.join(', ')}`);
  }
  if (vm.summary) {
    L.push('');
    const s = vm.summary;
    L.push(`<b>${s.outcome === 'VICTORY' ? '🏆 Босс повержен' : s.outcome === 'DEFEAT' ? '💀 Босс устоял' : 'Рейд отменён'}</b>`);
    if (s.boss_max_hp) L.push(`Комнат зачищено: ${s.rooms_won}/3 · раундов с боссом: ${s.boss_rounds}`);
    s.table.forEach((r, i) => {
      const p = vm.party.find((x) => x.id === r.user_id);
      L.push(`${i === 0 ? '⭐' : `${i + 1}.`} ${p ? p.emoji : ''} ${esc(r.name)}: ${r.boss_dmg} по боссу, ${r.dmg} всего, ${r.healed} лечения`);
    });
  }
  const sys = [esc(vm.header.badge)];
  if (vm.deadline) sys.push(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin, opts.tz)}${vm.deadline.soft ? ' или когда сходят все' : ''}`);
  L.push('', `<i>${sys.join(' · ')}</i>`);
  return {
    text: L.join('\n'),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: vm.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
  };
}

/** Короткая подпись для виджета: текстовый минимум для старых клиентов + тексты GM. */
function renderWidgetCaption(vm, opts = {}) {
  const parts = [`${vm.header.title} · ${vm.header.badge}`];
  if (vm.deadline) parts.push(`⏳ ${formatDeadline(vm.deadline.at, opts.tzOffsetMin, opts.tz)}`);
  if (vm.scene) parts.push(vm.scene.text);
  if (vm.roast) parts.push(`🎙 ${vm.roast}`);
  return parts.join('\n').slice(0, 1024);
}

/** Личное меню в виде HTML (эфемерное сообщение). */
function renderPersonalHtml(pvm) {
  return {
    text: pvm.lines.map(esc).join('\n'),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: pvm.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
  };
}

const content = Object.freeze({ ENGINE_VERSION, SCHEMA_VERSION, MODES, LIMITS, ARCHETYPES, PRESETS, DEFAULT_PRESET, MODIFIERS, CHOICES, ENEMIES, ROOM_SCALE, ROOM_RULES, SCENES, BOSS_INTENTS, COUNTER_BONUS, SKILL_COOLDOWN_ROUNDS, SKILL_UNLOCK, SKILLS, SKILL_NONE, TARGETS, ADDS, BOSS, ROASTS, ROOM_OPS, ROOM_ACTIONS, ROOM_GLOBAL_EFFECTS, DEFAULT_ROOM_ACTION, ROOM_REWARD, SECRET_PATHS });
g.ThreadRaid = Object.freeze({ createMatch, reduce, checkDeadlines, nextDeadline, validateGmScene, ERRORS, PHASES, OUTCOMES, buildBoardViewModel, buildPersonalViewModel, toWidgetData, WIDGET_ENUMS, encodeButton, decodeButton, buttonToAction, utf8Bytes, MAX_BYTES, renderBoardHtml, renderPersonalHtml, renderWidgetCaption, bar, formatDeadline, simulateFight, combineEffects, ARCS, ARC_IDS, storyContext, buildStory, beatLine, pickArcId, addItem, equipItem, unequipSlot, sellItem, buyGold, grantPremium, setBelt, spendGold, rollItem, goldForRaid, itemName, itemDesc, itemFx, itemById, gearFx, normalizeInventory, applyRaidResult, boostMods, newProfile, normalizeProfile, addXp, xpToNext, xpForRaid, learnPerk, canLearnPerk, respecProfile, heroMods, perkPointsFree, content });
})(typeof globalThis !== 'undefined' ? globalThis : this);
