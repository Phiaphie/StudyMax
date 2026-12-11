// Talks to the AI that writes summaries and quiz questions.
//
// Which AI is used is set in .env (AI_PROVIDER). Both supported providers have a
// free plan that needs no credit card. Without a card on file they can't charge
// you: when the free allowance runs out they just say "no" (HTTP 429) until it
// resets, and the bot tells people to try again later.
//
//   gemini  Google Gemini API (default). Key from https://aistudio.google.com/apikey
//   groq    Groq. Key from https://console.groq.com/keys
//   none    Study features turned off.

const PROVIDERS = {
  gemini: {
    model: 'gemini-3.5-flash-lite',
    // Gemini reads very long texts, so whole chapters fit.
    maxInputChars: 300_000,
    call: callGemini,
  },
  groq: {
    model: 'llama-3.3-70b-versatile',
    // Groq's free plan allows about 8,000 tokens a minute (roughly 24,000
    // characters, question and answer together), so we send less text.
    maxInputChars: 18_000,
    call: callOpenAICompatible('https://api.groq.com/openai/v1/chat/completions'),
  },
};

// Something went wrong that the person should hear about in plain words.
export class AIError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // 'quota' | 'unavailable' | 'bad-answer'
  }
}

export function loadAIConfig(env = process.env) {
  const provider = (env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  // No key yet means the study tools are simply off; everything else still works.
  if (provider === 'none' || !env.AI_API_KEY) return { provider: 'none' };
  const defaults = PROVIDERS[provider];
  if (!defaults) {
    throw new Error(`AI_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(', ')}, none. Got "${provider}".`);
  }
  const maxChars = Number(env.AI_MAX_INPUT_CHARS);
  return {
    provider,
    apiKey: env.AI_API_KEY,
    model: env.AI_MODEL || defaults.model,
    maxInputChars: Number.isFinite(maxChars) && maxChars > 0 ? maxChars : defaults.maxInputChars,
  };
}

// Returns { enabled, maxInputChars, ask(prompt, { json }) } where ask resolves to the AI's text.
export function createAI(config, { fetchFn = fetch } = {}) {
  if (!config || config.provider === 'none') {
    return { enabled: false, maxInputChars: 0, async ask() { throw new AIError('unavailable', 'Study features are turned off.'); } };
  }
  const { call } = PROVIDERS[config.provider];
  return {
    enabled: true,
    provider: config.provider,
    maxInputChars: config.maxInputChars,
    async ask(prompt, { json = false } = {}) {
      let res;
      try {
        res = await call({ ...config, prompt, json, fetchFn });
      } catch (err) {
        throw new AIError('unavailable', `Could not reach the AI: ${err.message}`);
      }
      if (res.status === 429) {
        throw new AIError('quota', 'The free AI allowance is used up for now.');
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        console.warn(`AI request failed (${res.status}): ${body.slice(0, 300)}`);
        throw new AIError('unavailable', `The AI service answered with an error (${res.status}).`);
      }
      const text = await res.extract();
      if (!text) throw new AIError('bad-answer', 'The AI gave an empty answer.');
      return text;
    },
  };
}

async function callGemini({ apiKey, model, prompt, json, fetchFn }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.4, ...(json ? { responseMimeType: 'application/json' } : {}) },
  };
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  return {
    ok: res.ok,
    status: res.status,
    text: () => res.text(),
    extract: async () => {
      const data = await res.json();
      return (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim();
    },
  };
}

function callOpenAICompatible(endpoint) {
  return async ({ apiKey, model, prompt, json, fetchFn }) => {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [{ role: 'user', content: prompt }],
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(90_000),
    });
    return {
      ok: res.ok,
      status: res.status,
      text: () => res.text(),
      extract: async () => {
        const data = await res.json();
        return (data.choices?.[0]?.message?.content ?? '').trim();
      },
    };
  };
}
