
import OpenAI from 'openai';
import { config } from '../config.js';

let client = null;

export function getClient() {
  if (!config.openai.apiKey) return null;
  if (!client) client = new OpenAI({ apiKey: config.openai.apiKey });
  return client;
}

export const aiEnabled = () => Boolean(config.openai.apiKey);

export async function chatJson({ system, user, temperature = 0, maxRetries = 2 }) {
  const openai = getClient();
  if (!openai) throw new Error('OPENAI_API_KEY non configurata.');

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await openai.chat.completions.create({
        model: config.openai.model,
        temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      });

      let content = (response.choices?.[0]?.message?.content || '').trim();
      if (content.startsWith('```')) {
        content = content.replace(/```json/g, '').replace(/```/g, '').trim();
      }
      const parsed = JSON.parse(content);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      lastError = describeModelError(err, config.openai.model);

      if (err?.status === 400 || err?.status === 401 || err?.status === 404) throw lastError;
      if (attempt < maxRetries) await sleep(500 * (attempt + 1));
    }
  }
  throw lastError;
}

function describeModelError(err, model) {
  const message = String(err?.message || err);
  if (/model/i.test(message) && (err?.status === 400 || err?.status === 404)) {
    return new Error(
      `Il modello "${model}" non è stato accettato da OpenAI (${message}). `
      + 'Controlla OPENAI_MODEL / EMBEDDING_MODEL nel file .env.'
    );
  }
  if (err?.status === 401) {
    return new Error('OPENAI_API_KEY non valida o revocata.');
  }
  return err;
}

export async function chatText({ system, user, temperature = 0.2, maxTokens = 400 }) {
  const openai = getClient();
  if (!openai) throw new Error('OPENAI_API_KEY non configurata.');

  const response = await openai.chat.completions.create({
    model: config.openai.model,
    temperature,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  });
  return (response.choices?.[0]?.message?.content || '').trim();
}

export async function embed(texts) {
  const openai = getClient();
  if (!openai) throw new Error('OPENAI_API_KEY non configurata.');

  const inputs = texts.map((t) => String(t || '').slice(0, 8000) || ' ');
  const out = [];
  const BATCH = 96;

  for (let i = 0; i < inputs.length; i += BATCH) {
    const slice = inputs.slice(i, i + BATCH);
    try {
      const response = await openai.embeddings.create({
        model: config.openai.embeddingModel,
        input: slice,
      });
      for (const item of response.data) out.push(item.embedding);
    } catch (err) {
      throw describeModelError(err, config.openai.embeddingModel);
    }
  }
  return out;
}

export async function verifyModels() {
  const openai = getClient();
  if (!openai) return { ok: false, reason: 'OPENAI_API_KEY non configurata' };

  try {
    await openai.chat.completions.create({
      model: config.openai.model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ok' }],
    });
  } catch (err) {
    return { ok: false, reason: describeModelError(err, config.openai.model).message };
  }

  try {
    await openai.embeddings.create({ model: config.openai.embeddingModel, input: 'ok' });
  } catch (err) {
    return { ok: false, reason: describeModelError(err, config.openai.embeddingModel).message };
  }

  return { ok: true };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
