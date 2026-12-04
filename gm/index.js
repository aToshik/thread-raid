// Публичный вход модуля AI GM. Импорт: import * as GM from './gm/index.js';
export * from './catalog.js';
export * from './content.js';
export { SYSTEM_PROMPT, SCENE_SCHEMA, EPILOGUE_SYSTEM_PROMPT, EPILOGUE_SCHEMA } from './prompt.js';
export { clean, fit, isRussian, isOffensive, escapeHtml, utf8Bytes } from './validate.js';
export {
  deriveFacts, buildGMInput, pickFallbackScene, fallbackRoast, validateScene,
  getGMScene, toEngineAction, getGMAction, warmupGM, substituteNames,
  chronicleStats, renderChronicle, normalizeOutcome, getEpilogue, buildCallbackData, modifierLine, choiceButtonText,
} from './gm.js';
export { GM_DEFAULTS, PROVIDERS, resolveLLMConfig, callLLM, callClaude, parseJsonLoose, estimateCost } from './llm.js';
export { getBait, BAIT_SYSTEM_PROMPT, BAIT_SCHEMA } from './bait.js';
