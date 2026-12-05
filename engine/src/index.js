// Публичный API движка ThreadRaid.
export { createMatch, reduce, checkDeadlines, nextDeadline, validateGmScene, ERRORS, PHASES, OUTCOMES } from './engine.js';
export { buildBoardViewModel, buildPersonalViewModel, toWidgetData, WIDGET_ENUMS } from './view.js';
export { encodeButton, decodeButton, buttonToAction, utf8Bytes, MAX_BYTES } from './protocol.js';
export { renderBoardHtml, renderPersonalHtml, renderWidgetCaption, bar, formatDeadline } from './render-text.js';
export { simulateFight, combineEffects } from './combat.js';
export * as content from './content.js';
export { ARCS, ARC_IDS, storyContext, buildStory, beatLine, pickArcId } from './arcs.js';
export { addItem, equipItem, unequipSlot, sellItem, buyGold, grantPremium, setBelt, spendGold, rollItem, goldForRaid, itemName, itemDesc, itemFx, itemById, gearFx, normalizeInventory } from './items.js';
export { applyRaidResult, boostMods } from './hero.js';
export { newProfile, normalizeProfile, addXp, xpToNext, xpForRaid, learnPerk, canLearnPerk, respecProfile, heroMods, perkPointsFree } from './hero.js';
