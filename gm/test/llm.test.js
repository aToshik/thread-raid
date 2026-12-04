import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as GM from '../index.js';

const input = { next: { phase: 'ROOM' } };
const schema = GM.SCENE_SCHEMA;
const answer = { scene_title: 'Зал', modifier_id: 'MOD_NONE' };
const capture = (payload) => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return { ok: true, status: 200, text: async () => JSON.stringify(payload) }; };
  return { fetch, calls };
};

test('resolveLLMConfig: env выбирает провайдера, ключ берётся из его переменной', () => {
  const c = GM.resolveLLMConfig({ env: { GM_PROVIDER: 'groq', GROQ_API_KEY: 'g' } });
  assert.equal(c.provider, 'groq');
  assert.equal(c.apiKey, 'g');
  assert.equal(c.model, 'openai/gpt-oss-20b');
  assert.equal(GM.resolveLLMConfig({ env: { GM_PROVIDER: 'groq', GM_API_KEY: 'x', GM_MODEL: 'm', GM_TIMEOUT_MS: '5000' } }).model, 'm');
  assert.equal(GM.resolveLLMConfig({ env: { GM_PROVIDER: 'groq', GM_TIMEOUT_MS: '5000' } }).timeoutMs, 5000);
  assert.equal(GM.resolveLLMConfig({ env: {} }).provider, 'anthropic');
  assert.ok(GM.resolveLLMConfig({ env: { GM_PROVIDER: 'nope' } }).error);
  assert.equal(GM.resolveLLMConfig({ provider: 'ollama', env: {} }).apiKey, 'none');
});

test('Gemini: запрос и разбор ответа', async () => {
  const { fetch, calls } = capture({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
  const r = await GM.callLLM({ fetch, provider: 'gemini', apiKey: 'k', env: {}, system: 's', schema, input });
  assert.ok(r.ok);
  assert.deepEqual(r.data, answer);
  assert.match(calls[0].url, /v1beta\/models\/gemini-2\.5-flash-lite:generateContent$/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'k');
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.equal(calls[0].body.systemInstruction.parts[0].text, 's');
  assert.equal(r.usage.input_tokens, 10);
});

test('OpenAI-совместимые (Groq/Ollama): запрос и разбор, JSON в ```-обёртке', async () => {
  const { fetch, calls } = capture({ choices: [{ finish_reason: 'stop', message: { content: '```json\n' + JSON.stringify(answer) + '\n```' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
  const r = await GM.callLLM({ fetch, provider: 'groq', apiKey: 'k', env: {}, system: 's', schema, input });
  assert.ok(r.ok);
  assert.deepEqual(r.data, answer);
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer k');
  assert.equal(calls[0].body.response_format.type, 'json_schema');
  assert.equal(calls[0].body.reasoning_effort, 'low');
  const o = await GM.callLLM({ fetch, provider: 'ollama', env: {}, system: 's', schema, input });
  assert.ok(o.ok);
  assert.match(calls[1].url, /^http:\/\/localhost:11434\/v1\/chat\/completions$/);
});

test('Cloudflare: account id подставляется в URL, без него ошибка', async () => {
  const { fetch, calls } = capture({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] });
  const ok = await GM.callLLM({ fetch, provider: 'cloudflare', env: { CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'acc' }, system: 's', schema, input });
  assert.ok(ok.ok);
  assert.match(calls[0].url, /accounts\/acc\/ai\/v1\/chat\/completions$/);
  const bad = await GM.callLLM({ fetch, provider: 'cloudflare', env: { CLOUDFLARE_API_TOKEN: 't' }, system: 's', schema, input });
  assert.equal(bad.error, 'bad_base_url');
});

test('ошибки провайдера: нет ключа, обрезано по длине, отказ, 429', async () => {
  assert.equal((await GM.callLLM({ provider: 'gemini', env: {}, fetch: async () => {} , system: 's', schema, input })).error, 'no_api_key');
  const len = capture({ choices: [{ finish_reason: 'length', message: { content: '{' } }] });
  assert.equal((await GM.callLLM({ fetch: len.fetch, provider: 'groq', apiKey: 'k', env: {}, system: 's', schema, input })).error, 'max_tokens');
  const blocked = capture({ promptFeedback: { blockReason: 'SAFETY' } });
  assert.equal((await GM.callLLM({ fetch: blocked.fetch, provider: 'gemini', apiKey: 'k', env: {}, system: 's', schema, input })).error, 'refusal');
  const rate = async () => ({ ok: false, status: 429, text: async () => 'slow down' });
  assert.equal((await GM.callLLM({ fetch: rate, provider: 'groq', apiKey: 'k', env: {}, system: 's', schema, input })).error, 'http_429');
});

test('getGMAction через Gemini: провайдер попадает в meta, мусор чинится фоллбэком', async () => {
  const { fetch } = capture({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"scene_title":"x"}' }] } }] });
  const a = await GM.getGMAction(null, { next: { phase: 'ROOM', step: 1 }, party: [{ user_id: 'u1', archetype: 'BLADE', preset: 'AGGRO', hp: 100, max_hp: 100 }], match_id: 'm' }, { fetch, provider: 'gemini', apiKey: 'k', env: {} });
  assert.equal(a.meta.provider, 'gemini');
  assert.equal(a.type, 'GM_SCENE');
  assert.ok(a.scene.text.length > 0 && a.scene.choices.length === 2);
});

test('estimateCost считает Haiku 5.5', () => {
  assert.equal(GM.estimateCost('claude-haiku-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 0.6);
});
