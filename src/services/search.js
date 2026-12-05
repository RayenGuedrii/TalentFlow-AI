

import path from 'node:path';
import { rows, first } from '../db.js';
import { config } from '../config.js';
import {
  normalizeText, normalizeDocumentType, documentTypeMatches,
  normalizeQueryFieldName, getFieldTypeForDocument, getDefaultNumericField,
  parseNumericValue, tryParseDateValue, isLikelyYear,
} from '../normalizer.js';
import {
  tokenizeText, tokenFuzzyMatch, countSimilarTokenMatches, hasFuzzyPersonMatch,
} from '../fuzzy.js';
import { searchChunks, lexicalChunkMatches, search as vectorSearch } from '../ai/vector_store.js';
import { parseSearchQueryWithGpt } from '../ai/prompts.js';

export const WEIGHTS = {
  semantic_weight: 0.45,
  person_strong_bonus: 0.55,
  person_strong_coverage_weight: 0.25,
  person_medium_bonus: 0.30,
  person_medium_coverage_weight: 0.15,
  person_generic_bonus: 0.18,
  person_generic_coverage_weight: 0.10,
  person_chunk_bonus: 0.22,
  person_chunk_coverage_weight: 0.12,
  raw_ocr_bonus: 0.28,
  filename_token_bonus_per_match: 0.04,
  filename_token_bonus_cap: 0.08,
  full_person_phrase_strong_bonus: 0.20,
  full_person_phrase_medium_bonus: 0.10,
  full_person_phrase_generic_bonus: 0.06,
  full_person_phrase_filename_bonus: 0.03,
  penalty_no_person: -0.45,
  penalty_filename_only: -0.15,
  tipo_match_bonus: 0.22,
  tipo_wrong_penalty: -0.25,
  text_match_bonus: 0.12,
  query_token_coverage_cap: 0.12,
  explicit_filename_bonus: 0.10,
  penalty_low_signal_person_query: -0.20,
  penalty_no_real_signal: -0.30,
  structured_field_match_bonus: 0.40,
  structured_field_exact_bonus: 0.20,
  structured_field_partial_bonus: 0.12,
  structured_field_wrong_penalty: -0.18,
};

const STRONG_PERSON_FIELDS = ['nome_completo', 'nome_completo_originale', 'full_name',
  'nome_passeggero', 'beneficiario', 'ordinante', 'intestatario'];
const MEDIUM_PERSON_FIELDS = ['nome', 'cognome', 'cognome_nome', 'dipendente', 'lavoratore', 'cliente'];

const cache = new Map();

export const EXTRA_WEIGHTS = {
  field_keyword_bonus: 0.30,
  field_keyword_coverage_weight: 0.20,
};
const CACHE_TTL_MS = 5 * 60 * 1000;

async function parsedQueryCached(queryText) {
  const key = normalizeText(queryText);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const value = await parseSearchQueryWithGpt(queryText);
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

export async function searchDocuments(queryText, topK = 20) {
  const started = Date.now();
  const parsedQuery = await parsedQueryCached(queryText);

  const semanticHits = await searchChunks(queryText, Math.max(topK * 4, 60));
  const semanticByDoc = new Map(semanticHits.map((h) => [h.doc_id, h]));

  const docHits = await vectorSearch(queryText, Math.max(topK * 3, 40));
  for (const hit of docHits) {
    const existing = semanticByDoc.get(hit.doc_id);
    if (!existing || hit.score > existing.score) {
      semanticByDoc.set(hit.doc_id, { ...hit, text: existing?.text || hit.text });
    }
  }

  const lexicalTerms = [
    ...(parsedQuery.keywords || []),
    parsedQuery.persona,
    parsedQuery.nome_file,
    parsedQuery.valore_target,
  ].filter(Boolean);
  const lexicalByDoc = lexicalChunkMatches(lexicalTerms);

  const candidateIds = new Set([...semanticByDoc.keys(), ...lexicalByDoc.keys()]);
  const structuralIds = await candidatesFromStructure(parsedQuery);
  for (const id of structuralIds) candidateIds.add(id);

  let documents = candidateIds.size ? await loadDocuments([...candidateIds]) : [];
  let fieldsByDoc = candidateIds.size ? await loadFields([...candidateIds]) : new Map();

  if (parsedQuery.persona) {
    const recovered = await fuzzyPersonRecall(parsedQuery, candidateIds);
    if (recovered.length) {
      const extraFields = await loadFields(recovered);
      documents = documents.concat(await loadDocuments(recovered));
      fieldsByDoc = new Map([...fieldsByDoc, ...extraFields]);
      for (const id of recovered) candidateIds.add(id);
    }
  }

  if (!documents.length) {
    return { parsedQuery, results: [], took_ms: Date.now() - started };
  }

  const scored = [];
  for (const doc of documents) {
    const fields = fieldsByDoc.get(doc.id) || {};
    const canonical = safeParse(doc.campi_canonici_json, {});
    const semantic = semanticByDoc.get(doc.id);
    const lexical = lexicalByDoc.get(doc.id);

    const hard = passesHardFilters(parsedQuery, doc, fields, canonical);
    if (!hard.ok) continue;

    const scoring = computeDocumentScore({
      queryText, parsedQuery, doc, fields, canonical,
      semanticScore: semantic?.score || 0,
      chunkText: semantic?.text || lexical?.text || '',
      lexicalCoverage: lexical?.coverage || 0,
      structuredMatch: hard.structuredMatch,
    });

    if (scoring.score <= 0) continue;

    scored.push({
      document_id: doc.id,

      file_name: path.basename(doc.file_path || '').replace(/^\d{10,}_[0-9a-f]{6,}_/, ''),
      tipo_documento: doc.tipo_documento,
      data_creazione: doc.data_creazione,
      score: scoring.score,
      snippet: buildSnippet(
        (parsedQuery.keywords?.length || parsedQuery.persona)
          ? (semantic?.text || lexical?.text || doc.ocr_text)
          : (doc.ocr_text || semantic?.text || lexical?.text),
        parsedQuery),
      matched_person: scoring.matchedPerson,
      matched_field: hard.structuredMatch === true,
      explain: scoring.explain,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return { parsedQuery, results: scored.slice(0, topK), took_ms: Date.now() - started };
}

function computeDocumentScore({
  queryText, parsedQuery, doc, fields, canonical,
  semanticScore, chunkText, lexicalCoverage, structuredMatch,
}) {
  const explain = [];
  let score = 0;

  const add = (label, amount) => {
    if (!amount) return;
    score += amount;
    explain.push({ label, amount: Number(amount.toFixed(4)) });
  };

  add('semantic', semanticScore * WEIGHTS.semantic_weight);

  let matchedPerson = false;
  const persona = parsedQuery.persona;

  if (persona) {
    const tokens = tokenizeText(persona);
    const phrase = normalizeText(persona);

    const strongText = joinFields(canonical, fields, STRONG_PERSON_FIELDS);
    const mediumText = joinFields(canonical, fields, MEDIUM_PERSON_FIELDS);
    const genericText = normalizeText(Object.values(fields).join(' '));
    const chunkNorm = normalizeText(chunkText);
    const ocrNorm = normalizeText(doc.ocr_text || '');
    const fileNorm = normalizeText(path.basename(doc.file_path || ''));

    const coverage = (haystack, threshold = 0.84) =>
      (tokens.length ? countSimilarTokenMatches(tokens, haystack, threshold) / tokens.length : 0);

    const strongCoverage = coverage(strongText);
    const mediumCoverage = coverage(mediumText);
    const genericCoverage = coverage(genericText, 0.88);
    const chunkCoverage = coverage(chunkNorm, 0.88);
    const fileMatches = tokens.filter((t) => tokenFuzzyMatch(t, fileNorm)).length;

    if (strongCoverage > 0) {
      matchedPerson = true;
      add('person_strong', WEIGHTS.person_strong_bonus);
      add('person_strong_coverage', strongCoverage * WEIGHTS.person_strong_coverage_weight);
    } else if (mediumCoverage > 0) {
      matchedPerson = true;
      add('person_medium', WEIGHTS.person_medium_bonus);
      add('person_medium_coverage', mediumCoverage * WEIGHTS.person_medium_coverage_weight);
    } else if (genericCoverage > 0) {
      matchedPerson = true;
      add('person_generic', WEIGHTS.person_generic_bonus);
      add('person_generic_coverage', genericCoverage * WEIGHTS.person_generic_coverage_weight);
    } else if (chunkCoverage > 0) {
      matchedPerson = true;
      add('person_chunk', WEIGHTS.person_chunk_bonus);
      add('person_chunk_coverage', chunkCoverage * WEIGHTS.person_chunk_coverage_weight);
    }

    if (!matchedPerson && ocrNorm.includes(phrase)) {
      matchedPerson = true;
      add('raw_ocr', WEIGHTS.raw_ocr_bonus);
    }

    if (fileMatches) {
      add('filename_tokens', Math.min(
        WEIGHTS.filename_token_bonus_per_match * fileMatches,
        WEIGHTS.filename_token_bonus_cap
      ));
    }

    if (phrase && strongText.includes(phrase)) add('person_phrase', WEIGHTS.full_person_phrase_strong_bonus);
    else if (phrase && mediumText.includes(phrase)) add('person_phrase', WEIGHTS.full_person_phrase_medium_bonus);
    else if (phrase && genericText.includes(phrase)) add('person_phrase', WEIGHTS.full_person_phrase_generic_bonus);
    else if (phrase && fileNorm.includes(phrase)) add('person_phrase', WEIGHTS.full_person_phrase_filename_bonus);

    if (!matchedPerson && fileMatches) add('filename_only', WEIGHTS.penalty_filename_only);
    if (!matchedPerson && !fileMatches) add('no_person', WEIGHTS.penalty_no_person);
  }

  if (parsedQuery.tipo_documento) {
    if (documentTypeMatches(parsedQuery.tipo_documento, doc.tipo_documento)) {
      add('tipo_match', WEIGHTS.tipo_match_bonus);
    } else {
      add('tipo_wrong', WEIGHTS.tipo_wrong_penalty);
    }
  }

  if (parsedQuery.campo_target) {
    if (structuredMatch === true) {
      add('field_match', WEIGHTS.structured_field_match_bonus);
      add('field_exact', WEIGHTS.structured_field_exact_bonus);
    } else if (structuredMatch === 'partial') {
      add('field_partial', WEIGHTS.structured_field_partial_bonus);
    } else if (structuredMatch === false) {
      add('field_wrong', WEIGHTS.structured_field_wrong_penalty);
    }
  }

  if (lexicalCoverage > 0) {
    add('text_match', WEIGHTS.text_match_bonus);
    add('keyword_coverage', lexicalCoverage * WEIGHTS.query_token_coverage_cap);
  }

  let fieldCoverage = 0;
  const keywords = (parsedQuery.keywords || []).filter((k) => normalizeText(k).length > 2);
  if (keywords.length) {
    const fieldText = normalizeText(
      [...Object.values(canonical || {}), ...Object.values(fields || {})].join(' '));
    const hits = keywords.filter((k) => fieldText.includes(normalizeText(k))).length;
    fieldCoverage = hits / keywords.length;
    if (hits) {
      add('field_keyword', EXTRA_WEIGHTS.field_keyword_bonus);
      add('field_keyword_coverage', fieldCoverage * EXTRA_WEIGHTS.field_keyword_coverage_weight);
    }
  }

  if (parsedQuery.nome_file) {
    const fileNorm = normalizeText(path.basename(doc.file_path || ''));
    if (fileNorm.includes(normalizeText(parsedQuery.nome_file))) {
      add('filename_explicit', WEIGHTS.explicit_filename_bonus);
    }
  }

  const hasRealSignal = matchedPerson || structuredMatch === true || lexicalCoverage > 0
    || fieldCoverage > 0
    || (parsedQuery.tipo_documento && documentTypeMatches(parsedQuery.tipo_documento, doc.tipo_documento));
  if (!hasRealSignal && semanticScore < config.thresholds.chunkMinScore) {
    add('no_real_signal', WEIGHTS.penalty_no_real_signal);
  }

  explain.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

  return { score: Math.max(0, Math.min(score, 1.5)), matchedPerson, explain };
}

const joinFields = (canonical, fields, keys) =>
  normalizeText(keys.map((k) => canonical?.[k] ?? fields?.[k] ?? '').join(' '));

export { fuzzyPersonRecall };

function passesHardFilters(parsedQuery, doc, fields, canonical) {

  const rowType = normalizeDocumentType(doc.tipo_documento);
  for (const excluded of parsedQuery.exclude_tipo_documento || []) {
    if (rowType === excluded) return { ok: false };
  }

  for (const term of parsedQuery.exclude_keywords || []) {
    const needle = normalizeText(term);
    if (needle && normalizeText(doc.ocr_text || '').includes(needle)) return { ok: false };
  }

  let structuredMatch = null;

  if (parsedQuery.campo_target) {
    structuredMatch = evaluateFieldCondition(parsedQuery, doc, fields, canonical);

    if (structuredMatch === false) return { ok: false };
  }

  const dateOk = matchesDateRange(parsedQuery, doc, fields, canonical);
  if (dateOk === false) return { ok: false };

  return { ok: true, structuredMatch };
}

function evaluateFieldCondition(parsedQuery, doc, fields, canonical) {
  const fieldName = normalizeQueryFieldName(doc.tipo_documento, parsedQuery.campo_target)
    || getDefaultNumericField(doc.tipo_documento);
  if (!fieldName) return null;

  const raw = canonical?.[fieldName] ?? fields?.[fieldName] ?? findLoose(fields, fieldName);
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;

  const operator = parsedQuery.operatore || '=';
  const valueType = parsedQuery.tipo_valore
    || getFieldTypeForDocument(doc.tipo_documento, fieldName)
    || 'text';

  if (valueType === 'number') {
    const actual = parseNumericValue(raw);
    const expected = parseNumericValue(parsedQuery.valore_target);
    if (actual === null || expected === null) return null;
    return compareNumbers(actual, expected, operator);
  }

  if (valueType === 'date') {
    const actual = tryParseDateValue(raw);
    if (!actual) return null;
    if (operator === 'between') {
      const from = tryParseDateValue(parsedQuery.data_da);
      const to = tryParseDateValue(parsedQuery.data_a);
      if (from && actual < from) return false;
      if (to && actual > to) return false;
      return true;
    }
    const expected = tryParseDateValue(parsedQuery.valore_target || parsedQuery.data_da);
    if (!expected) return null;
    return compareNumbers(actual.getTime(), expected.getTime(), operator);
  }

  const actual = normalizeText(raw);
  const expected = normalizeText(parsedQuery.valore_target);
  if (!expected) return null;
  if (operator === '!=' || operator === 'not_contains') return !actual.includes(expected);
  if (actual === expected) return true;
  if (actual.includes(expected)) return 'partial';
  return false;
}

function compareNumbers(actual, expected, operator) {
  switch (operator) {
    case '>': return actual > expected;
    case '>=': return actual >= expected;
    case '<': return actual < expected;
    case '<=': return actual <= expected;
    case '!=': return actual !== expected;
    case '=':
    default: return actual === expected;
  }
}

function findLoose(fields, fieldName) {
  const needle = normalizeText(fieldName);
  for (const [key, value] of Object.entries(fields || {})) {
    if (normalizeText(key).includes(needle)) return value;
  }
  return null;
}

function matchesDateRange(parsedQuery, doc, fields, canonical) {
  const from = tryParseDateValue(parsedQuery.data_da);
  const to = tryParseDateValue(parsedQuery.data_a);
  if (!from && !to) return null;

  if (parsedQuery.campo_target) return null;

  const candidates = [];
  for (const [key, value] of Object.entries({ ...fields, ...canonical })) {
    if (!/data|date|scadenza|emissione|partenza|arrivo/.test(normalizeText(key))) continue;
    const parsed = tryParseDateValue(value);
    if (parsed) candidates.push(parsed);
  }
  if (!candidates.length && doc.data_creazione) {
    const filed = tryParseDateValue(doc.data_creazione) || new Date(doc.data_creazione);
    if (filed && !Number.isNaN(filed.getTime())) candidates.push(filed);
  }
  if (!candidates.length) return null;

  return candidates.some((d) => (!from || d >= from) && (!to || d <= to));
}

async function candidatesFromStructure(parsedQuery) {
  const ids = new Set();

  if (parsedQuery.tipo_documento) {
    const found = await rows(
      'SELECT TOP 400 id FROM documents WHERE tipo_documento = @tipo ORDER BY id DESC',
      { tipo: parsedQuery.tipo_documento });
    for (const row of found) ids.add(row.id);
  }

  if (parsedQuery.nome_file) {
    const found = await rows(
      'SELECT TOP 200 id FROM documents WHERE file_path LIKE @q ORDER BY id DESC',
      { q: `%${parsedQuery.nome_file}%` });
    for (const row of found) ids.add(row.id);
  }

  if (parsedQuery.persona) {

    const found = await rows(`
      SELECT DISTINCT TOP 300 document_id AS id
      FROM document_fields
      WHERE valore LIKE @q
    `, { q: `%${parsedQuery.persona}%` });
    for (const row of found) if (row.id) ids.add(row.id);
  }

  for (const keyword of (parsedQuery.keywords || []).slice(0, 6)) {
    const term = String(keyword).trim();
    if (term.length < 3) continue;
    const found = await rows(`
      SELECT DISTINCT TOP 200 document_id AS id
      FROM document_fields
      WHERE valore LIKE @q
    `, { q: `%${term}%` });
    for (const row of found) if (row.id) ids.add(row.id);
  }

  return ids;
}

async function fuzzyPersonRecall(parsedQuery, alreadyFound) {
  const tokens = tokenizeText(parsedQuery.persona);
  if (!tokens.length) return [];

  const params = {};
  let where = '';
  if (parsedQuery.tipo_documento) {
    where = 'WHERE d.tipo_documento = @tipo';
    params.tipo = parsedQuery.tipo_documento;
  }

  const candidates = await rows(`
    SELECT TOP 600 d.id, d.tipo_documento FROM documents d ${where} ORDER BY d.id DESC
  `, params);

  const unseen = candidates.map((c) => c.id).filter((id) => !alreadyFound.has(id));
  if (!unseen.length) return [];

  const fieldsByDoc = await loadFields(unseen);
  const recovered = [];

  for (const id of unseen) {
    const fields = fieldsByDoc.get(id);
    if (!fields) continue;
    const matched = hasFuzzyPersonMatch({
      strongText: joinFields(null, fields, STRONG_PERSON_FIELDS),
      mediumText: joinFields(null, fields, MEDIUM_PERSON_FIELDS),
      genericText: normalizeText(Object.values(fields).join(' ')),
    }, tokens);
    if (matched) recovered.push(id);
  }

  if (recovered.length) {
    console.log(`[search] fuzzy recall recovered ${recovered.length} document(s) for "${parsedQuery.persona}"`);
  }
  return recovered;
}

async function loadDocuments(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const params = {};
    const placeholders = slice.map((id, j) => { params[`id${j}`] = id; return `@id${j}`; });
    const found = await rows(`
      SELECT id, tipo_documento, file_path, ocr_text, campi_canonici_json, data_creazione
      FROM documents WHERE id IN (${placeholders.join(',')})
    `, params);
    out.push(...found);
  }
  return out;
}

async function loadFields(ids) {
  const map = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const params = {};
    const placeholders = slice.map((id, j) => { params[`id${j}`] = id; return `@id${j}`; });
    const found = await rows(`
      SELECT document_id, campo, valore FROM document_fields
      WHERE document_id IN (${placeholders.join(',')})
    `, params);
    for (const row of found) {
      if (!map.has(row.document_id)) map.set(row.document_id, {});
      map.get(row.document_id)[row.campo] = row.valore;
    }
  }
  return map;
}

function buildSnippet(text, parsedQuery) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return '';

  const terms = [parsedQuery.persona, ...(parsedQuery.keywords || []), parsedQuery.valore_target]
    .filter(Boolean).map(normalizeText).filter((t) => t.length > 2);

  const haystack = normalizeText(source);
  let at = -1;
  for (const term of terms) {
    const found = haystack.indexOf(term);
    if (found >= 0) { at = found; break; }
  }
  if (at < 0) return source.slice(0, 260);

  const start = Math.max(0, at - 90);
  const end = Math.min(source.length, at + 190);
  return `${start > 0 ? '…' : ''}${source.slice(start, end)}${end < source.length ? '…' : ''}`;
}

const safeParse = (value, fallback) => {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};

export { isLikelyYear };
