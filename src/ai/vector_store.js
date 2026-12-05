

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { embedMany, cosine } from './embeddings.js';
import { normalizeText } from '../normalizer.js';

const DOC_FILE = () => path.join(config.paths.vectors, 'documents.json');
const CHUNK_FILE = () => path.join(config.paths.vectors, 'chunks.json');

let docStore = null;
let chunkStore = null;

function readStore(file) {
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn(`[vectors] ${path.basename(file)} unreadable, starting empty:`, err.message);
  }
  return [];
}

function writeStore(file, data) {
  fs.mkdirSync(config.paths.vectors, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export function loadIndexes() {
  docStore = readStore(DOC_FILE());
  chunkStore = readStore(CHUNK_FILE());
  console.log(`[vectors] ${docStore.length} document vectors, ${chunkStore.length} chunk vectors`);
}

const docs = () => { if (!docStore) loadIndexes(); return docStore; };
const chunks = () => { if (!chunkStore) loadIndexes(); return chunkStore; };

export const saveIndex = () => writeStore(DOC_FILE(), docs());
export const saveChunkIndex = () => writeStore(CHUNK_FILE(), chunks());

export const getIndexCount = () => docs().length;
export const getChunkIndexCount = () => chunks().length;

const normalizeForIndex = (v) => String(v || '').replace(/\s+/g, ' ').trim();

export function buildTextForAi(docType, filePath, fields, canonicalFields = {}, ocrText = '') {
  const parts = [];
  parts.push(`Tipo documento: ${docType || 'generico'}`);
  parts.push(`Nome file: ${path.basename(filePath || '')}`);

  for (const [k, v] of Object.entries(canonicalFields || {})) {
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      parts.push(`${String(k).replace(/_/g, ' ')}: ${v}`);
    }
  }
  for (const [k, v] of Object.entries(fields || {})) {
    if (k in (canonicalFields || {})) continue;
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      parts.push(`${String(k).replace(/_/g, ' ')}: ${v}`);
    }
  }
  if (ocrText) parts.push(normalizeForIndex(ocrText).slice(0, 12000));

  return normalizeForIndex(parts.join('. '));
}

export function buildChunkContextPrefix(docType, filePath, fields, canonicalFields = {}) {
  const parts = [
    `Tipo documento: ${docType || 'generico'}`,
    `Nome file: ${path.basename(filePath || '')}`,
  ];
  const identity = ['nome', 'cognome', 'nome_completo', 'nome_passeggero', 'beneficiario',
    'ordinante', 'fornitore', 'full_name', 'datore_lavoro'];
  for (const key of identity) {
    const value = canonicalFields?.[key] ?? fields?.[key];
    if (value !== null && value !== undefined && String(value).trim() !== '') {
      parts.push(`${key.replace(/_/g, ' ')}: ${value}`);
    }
  }
  return normalizeForIndex(parts.join('. '));
}

export function splitTextIntoChunks(text, chunkSize = 220, overlap = 40) {
  const words = normalizeForIndex(text).split(' ').filter(Boolean);
  if (!words.length) return [];
  if (words.length <= chunkSize) return [words.join(' ')];

  const out = [];
  const step = Math.max(1, chunkSize - overlap);
  for (let i = 0; i < words.length; i += step) {
    const piece = words.slice(i, i + chunkSize).join(' ');
    if (piece.trim()) out.push(piece);
    if (i + chunkSize >= words.length) break;
  }
  return out;
}

export async function indexDocument(docId, text) {
  const clean = normalizeForIndex(text);
  if (!clean) return;
  const [vector] = await embedMany([clean]);
  if (!vector) return;

  const store = docs();
  const existing = store.findIndex((d) => d.doc_id === docId);
  const entry = { doc_id: docId, text: clean.slice(0, 4000), vector };
  if (existing >= 0) store[existing] = entry;
  else store.push(entry);
  saveIndex();
}

export async function addDocumentChunks(docId, text, contextPrefix = '') {
  return addChunks(docId, splitTextIntoChunks(text), contextPrefix);
}

export async function addDocumentPageChunks(docId, pageTexts, contextPrefix = '') {
  const pieces = [];
  (pageTexts || []).forEach((pageText, pageIndex) => {
    for (const piece of splitTextIntoChunks(pageText)) {
      pieces.push({ text: piece, page: pageIndex + 1 });
    }
  });
  return addChunks(docId, pieces, contextPrefix);
}

async function addChunks(docId, pieces, contextPrefix) {
  const normalized = (pieces || []).map((p) => (typeof p === 'string' ? { text: p, page: null } : p))
    .filter((p) => p.text && p.text.trim());
  if (!normalized.length) return;

  removeDocument(docId, { keepDocIndex: true });

  const texts = normalized.map((p) => (contextPrefix ? `${contextPrefix}. ${p.text}` : p.text));
  const vectors = await embedMany(texts);

  const store = chunks();
  normalized.forEach((piece, i) => {
    if (!vectors[i]) return;
    store.push({
      doc_id: docId,
      chunk_id: `${docId}:${i}`,
      page: piece.page,
      text: piece.text,
      vector: vectors[i],
    });
  });
  saveChunkIndex();
}

export function removeDocument(docId, { keepDocIndex = false } = {}) {
  const c = chunks();
  const beforeChunks = c.length;
  chunkStore = c.filter((x) => x.doc_id !== docId);
  if (chunkStore.length !== beforeChunks) saveChunkIndex();

  if (!keepDocIndex) {
    const d = docs();
    const beforeDocs = d.length;
    docStore = d.filter((x) => x.doc_id !== docId);
    if (docStore.length !== beforeDocs) saveIndex();
  }
}

export function resetIndexes() {
  docStore = [];
  chunkStore = [];
  saveIndex();
  saveChunkIndex();
}

export async function search(queryText, topK = 5) {
  const q = normalizeForIndex(queryText);
  if (!q) return [];
  const [vector] = await embedMany([q]);
  if (!vector) return [];

  return docs()
    .map((entry) => ({ doc_id: entry.doc_id, score: cosine(vector, entry.vector), text: entry.text }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export async function searchChunks(queryText, topK = 20) {
  const q = normalizeForIndex(queryText);
  if (!q) return [];
  const [vector] = await embedMany([q]);
  if (!vector) return [];

  const best = new Map();
  for (const entry of chunks()) {
    const score = cosine(vector, entry.vector);
    const current = best.get(entry.doc_id);
    if (!current || score > current.score) {
      best.set(entry.doc_id, { doc_id: entry.doc_id, score, text: entry.text, page: entry.page });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}

export function lexicalChunkMatches(terms) {
  const needles = (terms || []).map(normalizeText).filter((t) => t && t.length > 2);
  if (!needles.length) return new Map();

  const hits = new Map();
  for (const entry of chunks()) {
    const haystack = normalizeText(entry.text);
    let matched = 0;
    for (const needle of needles) if (haystack.includes(needle)) matched++;
    if (matched) {
      const coverage = matched / needles.length;
      const current = hits.get(entry.doc_id);
      if (!current || coverage > current.coverage) {
        hits.set(entry.doc_id, { coverage, text: entry.text });
      }
    }
  }
  return hits;
}

export const getChunkDocIds = () => new Set(chunks().map((c) => c.doc_id));
