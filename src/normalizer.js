
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const aliases = require('./data/aliases.json');
const searchFieldAliases = require('./data/field_aliases.json');

export const DOCUMENT_TYPE_ALIASES = aliases.DOCUMENT_TYPE_ALIASES;
export const DOCUMENT_FIELD_ALIASES = aliases.DOCUMENT_FIELD_ALIASES;
export const FIELD_ALIASES = searchFieldAliases;

export function normalizeText(value) {
  if (value === null || value === undefined) return '';
  let v = String(value).trim().toLowerCase();
  v = v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  v = v.replace(/[_\-/\\]/g, ' ');
  v = v.replace(/[^\p{L}\p{N}\s]/gu, ' ');
  v = v.replace(/\s+/g, ' ').trim();
  return v;
}

export const normalizeSkill = (value) => normalizeText(value);

export function skillMatch(jobSkill, profileSkill) {
  const js = normalizeSkill(jobSkill);
  const ps = normalizeSkill(profileSkill);
  if (!js || !ps) return false;
  const a = new Set(js.split(' '));
  return ps.split(' ').some((token) => a.has(token));
}

export function getAllowedDocumentTypes() {
  return [...Object.keys(DOCUMENT_FIELD_ALIASES), 'generico'];
}

export function getAllowedDocumentTypesForPrompt() {
  return getAllowedDocumentTypes().map((t) => `- ${t}`).join('\n');
}

export function normalizeDocumentType(tipoDocumento) {
  const tipo = normalizeText(tipoDocumento);
  if (!tipo) return 'generico';

  for (const [canonical, list] of Object.entries(DOCUMENT_TYPE_ALIASES)) {
    const normalized = list.map(normalizeText);
    if (tipo === canonical) return canonical;
    if (normalized.includes(tipo)) return canonical;
    if (tipo.includes(canonical)) return canonical;
    for (const alias of normalized) {
      if (alias && tipo.includes(alias)) return canonical;
    }
  }
  return getAllowedDocumentTypes().includes(tipo) ? tipo : 'generico';
}

export function documentTypeMatches(queryTipo, rowTipo) {
  const q = normalizeDocumentType(queryTipo);
  const r = normalizeDocumentType(rowTipo);
  if (!q || !r) return false;
  if (q === 'generico' || r === 'generico') return false;
  return q === r;
}

export function getDocumentSchema(documentType) {
  const t = normalizeDocumentType(documentType);
  const schema = DOCUMENT_FIELD_ALIASES[t] || {};
  return {
    documentType: t,
    canonicalFields: Object.keys(schema.canonical_fields || {}),
    requiredFields: schema.required_fields || [],
    fieldTypes: schema.field_types || {},
    queryRules: schema.query_rules || {},
  };
}

export const getCanonicalFields = (t) => getDocumentSchema(t).canonicalFields;
export const getDocumentFieldTypes = (t) => getDocumentSchema(t).fieldTypes;
export const getDocumentQueryRules = (t) => getDocumentSchema(t).queryRules;
export const getDefaultNumericField = (t) => getDocumentQueryRules(t).default_numeric_field || null;

export function getFieldTypeForDocument(documentType, fieldName) {
  if (!fieldName) return null;
  const normalized = normalizeQueryFieldName(documentType, fieldName);
  if (!normalized) return null;
  return getDocumentFieldTypes(documentType)[normalized] || null;
}

export function normalizeQueryFieldName(documentType, campoTarget) {
  if (!campoTarget) return null;
  const target = normalizeText(campoTarget);
  const schema = DOCUMENT_FIELD_ALIASES[normalizeDocumentType(documentType)] || {};
  const canonical = schema.canonical_fields || {};

  for (const [field, list] of Object.entries(canonical)) {
    if (normalizeText(field) === target) return field;
    if ((list || []).some((alias) => normalizeText(alias) === target)) return field;
  }

  for (const [field, list] of Object.entries(FIELD_ALIASES)) {
    if (normalizeText(field) === target) return field;
    if ((list || []).some((alias) => normalizeText(alias) === target)) return field;
  }
  return target.replace(/\s+/g, '_');
}

function tryParseJsonLike(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return value;
  try { return JSON.parse(t); } catch { return value; }
}

function flattenValue(prefix, value) {
  const out = {};
  const parsed = tryParseJsonLike(value);

  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [k, v] of Object.entries(parsed)) {
      const key = prefix ? `${prefix}_${normalizeKeySegment(k)}` : normalizeKeySegment(k);
      Object.assign(out, flattenValue(key, v));
    }
    return out;
  }

  if (Array.isArray(parsed)) {
    const scalarsOnly = parsed.every((x) => x === null || typeof x !== 'object');
    if (scalarsOnly) {
      const joined = parsed.filter((x) => x !== null && String(x).trim() !== '').join(', ');
      if (joined) out[prefix] = joined;
      return out;
    }
    parsed.forEach((item, i) => {
      Object.assign(out, flattenValue(`${prefix}_${i + 1}`, item));
    });
    return out;
  }

  if (parsed === null || parsed === undefined) return out;
  const str = String(parsed).trim();
  if (str === '') return out;
  out[prefix] = str;
  return out;
}

const normalizeKeySegment = (key) =>
  normalizeText(key).replace(/\s+/g, '_') || 'campo';

export function flattenDocumentFields(fields) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    Object.assign(out, flattenValue(normalizeKeySegment(key), value));
  }
  return out;
}

function buildNormalizedLookup(fields) {
  const lookup = {};
  for (const [k, v] of Object.entries(fields || {})) {
    lookup[normalizeText(k)] = v;
  }
  return lookup;
}

function findValueByAliases(lookup, aliasList) {
  for (const alias of aliasList || []) {
    const key = normalizeText(alias);
    if (key in lookup) {
      const value = lookup[key];
      if (value !== null && value !== undefined && String(value).trim() !== '') return value;
    }
  }

  for (const alias of aliasList || []) {
    const key = normalizeText(alias);
    if (!key) continue;
    const aliasWords = key.split(' ').filter(Boolean);
    if (!aliasWords.length) continue;

    for (const [lookupKey, value] of Object.entries(lookup)) {
      if (value === null || value === undefined || String(value).trim() === '') continue;
      const keyWords = lookupKey.split(' ').filter(Boolean);

      if (aliasWords.every((w) => keyWords.includes(w))) return value;
    }
  }
  return null;
}

export function extractCanonicalFieldsOnly(tipoDocumento, fields) {
  const t = normalizeDocumentType(tipoDocumento);
  const schema = DOCUMENT_FIELD_ALIASES[t] || {};
  const canonical = schema.canonical_fields || {};
  const lookup = buildNormalizedLookup(fields);
  const out = {};

  for (const [field, aliasList] of Object.entries(canonical)) {
    const value = findValueByAliases(lookup, [field, ...(aliasList || [])]);
    if (value !== null && value !== undefined && String(value).trim() !== '') {
      out[field] = String(value).trim();
    }
  }
  return out;
}

export function extractProfileFields(fields) {
  const f = fields || {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = f[k];
      if (v !== null && v !== undefined && String(v).trim() !== '') return v;
    }
    return null;
  };
  return {
    full_name: pick('full_name', 'nome_completo', 'nome_completo_originale', 'cognome_nome', 'nome'),
    email: pick('email', 'e_mail', 'indirizzo_email'),
    phone: pick('phone', 'telefono', 'cellulare'),
    address: pick('address', 'indirizzo', 'residenza'),
    role: pick('role', 'ruolo', 'posizione', 'current_role', 'job_title'),
  };
}

export function parseNumericValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;

  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/[^\d.,\-]/g, '');
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {

    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma > -1) {

    s = s.length - lastComma === 3 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot > -1) {
    if (s.length - lastDot !== 3 || s.split('.').length > 2) s = s.replace(/\./g, '');
  }

  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

const MONTHS = {
  gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6,
  luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

export function tryParseDateValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  const raw = String(value).trim();
  if (!raw) return null;

  let m = raw.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return safeDate(+m[1], +m[2], +m[3]);

  m = raw.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return safeDate(+m[3], +m[2], +m[1]);

  m = raw.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})\b/);
  if (m) return safeDate(2000 + +m[3], +m[2], +m[1]);

  m = normalizeText(raw).match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (m && MONTHS[m[2]]) return safeDate(+m[3], MONTHS[m[2]], +m[1]);

  m = normalizeText(raw).match(/([a-z]+)\s+(\d{4})/);
  if (m && MONTHS[m[1]]) return safeDate(+m[2], MONTHS[m[1]], 1);

  m = raw.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (m) {
    const yy = +m[1];
    return safeDate(yy < 50 ? 2000 + yy : 1900 + yy, +m[2], +m[3]);
  }

  m = raw.match(/^(19|20)\d{2}$/);
  if (m) return safeDate(+raw, 1, 1);

  return null;
}

function safeDate(y, mo, d) {
  if (!y || !mo || !d || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isLikelyYear(value) {
  const s = String(value || '').trim();
  return /^(19|20)\d{2}$/.test(s);
}
