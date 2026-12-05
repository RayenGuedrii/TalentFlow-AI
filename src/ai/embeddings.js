

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { embed } from './client.js';

const CACHE_FILE = path.join(config.paths.vectors, 'embedding-cache.json');
const memory = new Map();
let dirty = false;
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    fs.mkdirSync(config.paths.vectors, { recursive: true });
    if (fs.existsSync(CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      if (raw.model === config.openai.embeddingModel) {
        for (const [k, v] of Object.entries(raw.entries || {})) memory.set(k, v);
      }
    }
  } catch (err) {
    console.warn('[embeddings] cache unreadable, starting empty:', err.message);
  }
}

export function persist() {
  if (!dirty) return;
  try {
    fs.mkdirSync(config.paths.vectors, { recursive: true });
    fs.writeFileSync(
      CACHE_FILE,
      JSON.stringify({ model: config.openai.embeddingModel, entries: Object.fromEntries(memory) })
    );
    dirty = false;
  } catch (err) {
    console.warn('[embeddings] could not persist cache:', err.message);
  }
}

const keyOf = (text) =>
  crypto.createHash('sha1').update(`${config.openai.embeddingModel}::${text}`).digest('hex');

export async function embedMany(texts) {
  load();
  const cleaned = texts.map((t) => String(t || '').trim());
  const result = new Array(cleaned.length).fill(null);
  const pending = [];
  const pendingIndexes = [];

  cleaned.forEach((text, i) => {
    if (!text) { result[i] = null; return; }
    const key = keyOf(text);
    if (memory.has(key)) { result[i] = memory.get(key); return; }
    pending.push(text);
    pendingIndexes.push(i);
  });

  if (pending.length) {

    const unique = [...new Set(pending)];
    const vectors = await embed(unique);
    const byText = new Map();
    unique.forEach((text, i) => {
      const vector = vectors[i];
      byText.set(text, vector);
      memory.set(keyOf(text), vector);
    });
    dirty = true;
    pendingIndexes.forEach((idx, j) => { result[idx] = byText.get(pending[j]) || null; });
    persist();
  }

  return result;
}

export async function embedOne(text) {
  const [vector] = await embedMany([text]);
  return vector;
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom === 0) return 0;
  return Math.max(0, Math.min(dot / denom, 1));
}

export async function cosineScore(textA, textB) {
  if (!textA || !textB) return 0;
  const [a, b] = await embedMany([textA, textB]);
  return cosine(a, b);
}

export async function warm(texts) {
  const wanted = [...new Set(texts.map((t) => String(t || '').trim()).filter(Boolean))];
  if (wanted.length) await embedMany(wanted);
}
