// Мульти-провайдерный клиент LLM для AI GM. Без зависимостей: только fetch.
// Провайдер выбирается через .env / переменные окружения (см. gm/.env.example):
//   GM_PROVIDER = anthropic | gemini | groq | openrouter | mistral | cloudflare | ollama | openai
// Каждый вызов возвращает { ok, data, usage, ms } или { ok:false, error, ms }. Не бросает.

export const GM_DEFAULTS = Object.freeze({
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  timeoutMs: 3000,
  maxTokens: 600,
  effort: 'low',
  apiVersion: '2026-10-21',
  baseUrl: 'https://api.anthropic.com',
});

// kind: формат API. keyEnv: из какой переменной брать ключ, если GM_API_KEY не задан.
export const PROVIDERS = Object.freeze({
  anthropic: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5', keyEnv: 'ANTHROPIC_API_KEY' },
  gemini: { kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash-lite', keyEnv: 'GEMINI_API_KEY' },
  groq: { kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b', keyEnv: 'GROQ_API_KEY', reasoningEffort: 'low' },
  openrouter: { kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-oss-120b:free', keyEnv: 'OPENROUTER_API_KEY', requireParameters: true },
  mistral: { kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', keyEnv: 'MISTRAL_API_KEY' },
  cloudflare: { kind: 'openai', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1', model: '@cf/meta/llama-3.1-8b-instruct-fp8-fast', keyEnv: 'CLOUDFLARE_API_TOKEN' },
  ollama: { kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'qwen3:8b', keyEnv: null, keyless: true },
  openai: { kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini', keyEnv: 'OPENAI_API_KEY' },
});

const num = (v) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));

function envOf(opts) {
  if (opts && opts.env) return opts.env;
  return (typeof process !== 'undefined' && process && process.env) || {};
}

// Явные опции > переменные окружения > значения провайдера по умолчанию.
export function resolveLLMConfig(opts = {}) {
  const env = envOf(opts);
  const name = String(opts.provider || env.GM_PROVIDER || GM_DEFAULTS.provider).toLowerCase();
  const preset = PROVIDERS[name];
  if (!preset) return { error: `unknown_provider:${name}`, provider: name };
  const baseUrlRaw = opts.baseUrl || env.GM_BASE_URL || preset.baseUrl;
  const baseUrl = baseUrlRaw.replace(/\{(\w+)\}/g, (_, k) => env[k] || `{${k}}`).replace(/\/$/, '');
  const apiKey = opts.apiKey || env.GM_API_KEY || (preset.keyEnv ? env[preset.keyEnv] : undefined) || (preset.keyless ? 'none' : undefined);
  return {
    provider: name,
    kind: preset.kind,
    preset,
    model: opts.model || env.GM_MODEL || preset.model,
    baseUrl,
    apiKey,
    timeoutMs: opts.timeoutMs ?? num(env.GM_TIMEOUT_MS) ?? GM_DEFAULTS.timeoutMs,
    maxTokens: opts.maxTokens ?? num(env.GM_MAX_TOKENS) ?? GM_DEFAULTS.maxTokens,
    effort: opts.effort || env.GM_EFFORT || GM_DEFAULTS.effort,
    apiVersion: opts.apiVersion || GM_DEFAULTS.apiVersion,
  };
}

// Модели иногда оборачивают JSON в ```json ... ``` или добавляют слова вокруг.
export function parseJsonLoose(text) {
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch (_) { /* пробуем вырезать */ }
  const fenced = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(fenced); } catch (_) { /* дальше */ }
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('no_json');
}

// --- построение запроса и разбор ответа по форматам API ----------------------
function buildRequest(c, { system, schema, input }) {
  const user = JSON.stringify(input);
  if (c.kind === 'anthropic') {
    return {
      url: c.baseUrl + '/v1/messages',
      headers: { 'content-type': 'application/json', 'x-api-key': c.apiKey, 'anthropic-version': c.apiVersion },
      body: {
        model: c.model,
        max_tokens: c.maxTokens,
        // системный промпт постоянный: кешируем (если он короче минимума кеша модели, API просто не кеширует)
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        thinking: { type: 'disabled' }, // ради скорости; у Haiku 5.5 допустимо при effort ≤ high
        output_config: { effort: c.effort, format: { type: 'json_schema', schema } },
        messages: [{ role: 'user', content: user }],
      },
    };
  }
  if (c.kind === 'gemini') {
    const generationConfig = {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      maxOutputTokens: c.maxTokens,
    };
    // у 2.5 «думание» отключается бюджетом 0; у 3.x уровень по умолчанию уже низкий
    if (/gemini-2\.5/.test(c.model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    return {
      url: `${c.baseUrl}/v1beta/models/${encodeURIComponent(c.model)}:generateContent`,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': c.apiKey },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig,
      },
    };
  }
  // OpenAI-совместимый /chat/completions: Groq, OpenRouter, Mistral, Cloudflare, Ollama, OpenAI
  const body = {
    model: c.model,
    max_tokens: c.maxTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_schema', json_schema: { name: 'gm_output', strict: true, schema } },
  };
  if (c.preset.reasoningEffort) body.reasoning_effort = c.preset.reasoningEffort;
  if (c.preset.requireParameters) body.provider = { require_parameters: true };
  return {
    url: c.baseUrl + '/chat/completions',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${c.apiKey}` },
    body,
  };
}

function parseResponse(c, data) {
  if (c.kind === 'anthropic') {
    if (data.stop_reason === 'refusal') return { ok: false, error: 'refusal' };
    if (data.stop_reason === 'max_tokens') return { ok: false, error: 'max_tokens' };
    const block = (data.content || []).find((b) => b.type === 'text');
    if (!block) return { ok: false, error: 'no_text' };
    return { ok: true, data: parseJsonLoose(block.text), usage: data.usage };
  }
  if (c.kind === 'gemini') {
    if (data.promptFeedback && data.promptFeedback.blockReason) return { ok: false, error: 'refusal' };
    const cand = (data.candidates || [])[0];
    if (!cand) return { ok: false, error: 'no_text' };
    if (cand.finishReason === 'MAX_TOKENS') return { ok: false, error: 'max_tokens' };
    if (cand.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(cand.finishReason)) return { ok: false, error: 'refusal' };
    const text = ((cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    if (!text) return { ok: false, error: 'no_text' };
    const u = data.usageMetadata || {};
    return { ok: true, data: parseJsonLoose(text), usage: { input_tokens: u.promptTokenCount, output_tokens: u.candidatesTokenCount } };
  }
  const choice = (data.choices || [])[0];
  if (!choice || !choice.message) return { ok: false, error: 'no_text' };
  if (choice.finish_reason === 'length') return { ok: false, error: 'max_tokens' };
  if (choice.finish_reason === 'content_filter' || choice.message.refusal) return { ok: false, error: 'refusal' };
  if (!choice.message.content) return { ok: false, error: 'no_text' };
  const u = data.usage || {};
  return { ok: true, data: parseJsonLoose(choice.message.content), usage: { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens } };
}

// ---------------------------------------------------------------------------
// Единая точка вызова. opts: { fetch, provider, model, apiKey, baseUrl, timeoutMs, maxTokens, env, system, schema, input }
// ---------------------------------------------------------------------------
export async function callLLM(opts = {}) {
  const started = Date.now();
  const c = resolveLLMConfig(opts);
  if (c.error) return { ok: false, error: c.error, ms: 0 };
  const doFetch = opts.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { ok: false, error: 'no_fetch', ms: 0 };
  if (!c.apiKey) return { ok: false, error: 'no_api_key', ms: 0 };
  if (/\{\w+\}/.test(c.baseUrl)) return { ok: false, error: 'bad_base_url', ms: 0 };

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((resolve) => {
    if (typeof setTimeout === 'function') {
      timer = setTimeout(() => { if (controller) controller.abort(); resolve({ ok: false, error: 'timeout' }); }, c.timeoutMs);
    }
  });

  const request = (async () => {
    try {
      const req = buildRequest(c, opts);
      const res = await doFetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const raw = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
      if (!res.ok) return { ok: false, error: `http_${res.status}`, detail: raw.slice(0, 300) };
      return parseResponse(c, JSON.parse(raw));
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'exception', detail: String(e && e.message || e).slice(0, 200) };
    }
  })();

  const result = await Promise.race([request, timeout]);
  if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
  return { ...result, provider: c.provider, model: c.model, ms: Date.now() - started };
}

// Обратная совместимость: раньше был только Claude.
export const callClaude = (opts = {}) => callLLM({ provider: 'anthropic', ...opts });

// Оценка цены вызова в долларах: цены за 1M токенов [вход, выход].
export const PRICE_PER_MTOK = Object.freeze({
  'claude-haiku-5-5': [0.10, 0.50],
  'gemini-2.5-flash-lite': [0.10, 0.40],
  'gemini-3.1-flash-lite': [0.25, 1.50],
  'gemini-2.5-flash': [0.30, 2.50],
  'openai/gpt-oss-20b': [0.075, 0.30],
  'openai/gpt-oss-120b': [0.15, 0.60],
  'mistral-small-latest': [0.15, 0.60],
});
export function estimateCost(model, usage) {
  const p = PRICE_PER_MTOK[model];
  if (!p || !usage) return null;
  return ((usage.input_tokens || 0) * p[0] + (usage.output_tokens || 0) * p[1]) / 1e6;
}
