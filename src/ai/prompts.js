

import { chatJson, chatText } from './client.js';
import {
  normalizeText,
  normalizeSkill,
  normalizeDocumentType,
  getAllowedDocumentTypesForPrompt,
  DOCUMENT_TYPE_ALIASES,
  FIELD_ALIASES,
} from '../normalizer.js';
export const CV_STANDARD_SCHEMA = {
  full_name: '',
  email: '',
  phone: '',
  address: '',
  role: '',
  skills: [],
  experience_details: [{ role: '', company: '', start_date: '', end_date: '', description: '' }],
  education_details: [{ degree: '', institution: '', start_date: '', end_date: '' }],
  language_details: [{ language: '', level: '' }],
  certifications: [],
};

export function cleanOcrText(text, maxLen = 80000) {
  let t = String(text || '');
  t = t.replace(/\r/g, '\n');
  t = t.replace(/[ \t]+/g, ' ');
  t = t.replace(/\n{3,}/g, '\n\n');
  t = t.split('\n').map((line) => line.trim()).join('\n').trim();
  return t.length > maxLen ? t.slice(0, maxLen) : t;
}

export function normalizeCvSchema(profile) {
  if (!profile || typeof profile !== 'object') return {};
  const p = { ...profile };

  if (!p.experience_details && Array.isArray(p.experience)) p.experience_details = p.experience;
  if (!p.education_details && Array.isArray(p.education)) p.education_details = p.education;
  if (!p.language_details && Array.isArray(p.languages)) {
    p.language_details = p.languages.map((l) =>
      (l && typeof l === 'object' ? l : { language: String(l), level: '' }));
  }

  delete p.experience;
  delete p.education;
  delete p.languages;

  p.skills ??= [];
  p.experience_details ??= [];
  p.education_details ??= [];
  p.language_details ??= [];
  p.certifications ??= [];
  return p;
}

export async function parseDocumentWithGpt(text) {
  const cleaned = cleanOcrText(text || '');
  const allowedTypes = getAllowedDocumentTypesForPrompt();
  const cvSchemaJson = JSON.stringify(CV_STANDARD_SCHEMA, null, 2);

  const system = `
Sei un sistema professionale di document understanding.

Obiettivi:
1. Identificare il tipo reale del documento.
2. Estrarre il maggior numero possibile di dati realmente presenti nel documento.
3. Restituire una struttura JSON ricca, completa e fedele al contenuto.

Tipi documento ammessi:
${allowedTypes}

Regole:
- Non inventare dati.
- Estrai tutti i dati utili realmente presenti.
- Puoi usare strutture annidate se aiutano a rappresentare meglio il contenuto.
- Non limitarti ai soli campi principali.
- Se un dato non è presente, non inserirlo.
- Restituisci SEMPRE e SOLO JSON valido.

Formato obbligatorio:
{
  "tipo_documento": "uno dei tipi ammessi",
  "campi": {}
}

Regola speciale per curriculum:
Se il documento è un curriculum, usa obbligatoriamente questo schema standard per "campi":

${cvSchemaJson}

Per i curriculum:
- Compila i campi usando solo dati realmente presenti.
- Se un campo non è presente, usa stringa vuota, lista vuota o oggetto vuoto.
- Non cambiare i nomi dei campi dello schema.
- Non usare sinonimi come "esperienza_lavorativa" o "istruzione_e_formazione".
- Usa sempre ESATTAMENTE questi campi:

- experience_details
- education_details
- skills
- language_details
- certifications

Non usare mai:
- experience
- education
- languages

Per language_details:
usa SEMPRE questo formato:
[
  { "language": "Italian", "level": "Native" }
]

Regole critiche per curriculum:

- full_name deve essere SEMPRE il nome del candidato (persona fisica).
- NON usare nomi di aziende, studi o datori di lavoro.
- NON usare intestazioni come "Arch.", "Studio", "Srl", ecc come nome candidato.
- Se trovi più nomi:
  → scegli quello associato a email, telefono o dati personali.
- Se trovi una email:
  → il nome candidato deve essere coerente con quella email.
- ATTENZIONE:
- Devi rispettare ESATTAMENTE lo schema.
- Non cambiare i nomi dei campi.
- Non usare sinonimi.
- Se non trovi un dato → usa "" oppure [].
- NON restituire campi fuori schema.

Esempio:
email: mario.rossi@example.com
→ full_name deve essere "Mario Rossi" (non "Arch. Giulia Bianchi")
`.trim();

  try {
    const data = await chatJson({ system, user: `Testo OCR:\n${cleaned}` });
    const tipoDocumento = data.tipo_documento || 'generico';
    let fields = data.campi && typeof data.campi === 'object' && !Array.isArray(data.campi) ? data.campi : {};
    if (normalizeDocumentType(tipoDocumento) === 'curriculum') fields = normalizeCvSchema(fields);
    return { tipoDocumento, fields };
  } catch (err) {
    console.error('[gpt] unified parsing failed:', err.message);
    return { tipoDocumento: 'generico', fields: {} };
  }
}

const EMPTY_JOB_INTELLIGENCE = {
  skills: [],
  must_have_skills: [],
  nice_to_have_skills: [],
  seniority_requirements: [],
  role_keywords: [],
  role_title: null,
};

export async function extractJobSkillsWithGpt(jobDescription) {
  if (!jobDescription || !jobDescription.trim()) return { ...EMPTY_JOB_INTELLIGENCE };

  const system = 'Sei un assistente HR tecnico. Estrai requisiti di job matching in JSON valido, senza commenti.';
  const user = `
Analizza la seguente job description ed estrai informazioni strutturate.

Rispondi SOLO con JSON valido.

Formato:
{
  "skills": ["skill generale 1", "skill generale 2"],
  "must_have_skills": ["competenza obbligatoria 1", "competenza obbligatoria 2"],
  "nice_to_have_skills": ["competenza preferenziale 1", "competenza preferenziale 2"],
  "seniority_requirements": ["seniority o anni esperienza richiesti"],
  "role_keywords": ["ruolo target 1", "ruolo target 2"],
  "role_title": "titolo sintetico della posizione"
}

Regole:
- must_have_skills = solo competenze tecniche o professionali obbligatorie.
- NON inserire anni di esperienza, seniority, frasi descrittive o requisiti temporali dentro must_have_skills.
- Gli anni di esperienza devono andare solo in seniority_requirements.
- nice_to_have_skills = competenze preferenziali, opzionali o gradite.
- skills = unione generale delle competenze rilevanti.
- Non inventare competenze non presenti o non deducibili.

Job description:
${jobDescription}
`.trim();

  try {
    const data = await chatJson({ system, user });
    const cleanList = (key) => {
      const value = data[key];
      if (!Array.isArray(value)) return [];
      return value.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
    };

    const mustHave = cleanList('must_have_skills');
    const niceToHave = cleanList('nice_to_have_skills');
    let skills = cleanList('skills');
    if (!skills.length) skills = [...new Set([...mustHave, ...niceToHave])];

    return {
      skills,
      must_have_skills: mustHave,
      nice_to_have_skills: niceToHave,
      seniority_requirements: cleanList('seniority_requirements'),
      role_keywords: cleanList('role_keywords'),
      role_title: data.role_title ? String(data.role_title).trim() : null,
    };
  } catch (err) {
    console.error('[gpt] job intelligence failed:', err.message);
    return { ...EMPTY_JOB_INTELLIGENCE };
  }
}

const GENERIC_DOCUMENT_TYPES = new Set([
  'documento', 'documenti', 'doc', 'docs', 'file', 'files', 'atto', 'atti',
  'pratica', 'pratiche', 'modulo', 'moduli', 'generico', 'altro',
]);

const OPERATOR_ALIASES = {
  '=': '=', '==': '=', equals: '=', equal: '=', is: '=',
  '!=': '!=', '<>': '!=', not_equals: '!=', different: '!=',
  '>': '>', gt: '>', greater_than: '>',
  '<': '<', lt: '<', less_than: '<',
  '>=': '>=', gte: '>=', greater_or_equal: '>=',
  '<=': '<=', lte: '<=', less_or_equal: '<=',
  between: 'between', contains: 'contains', not_contains: 'not_contains',
  in: 'in', not_in: 'not_in',
};

function sanitizeOperator(value) {
  if (!value) return null;
  const raw = String(value).trim();
  return OPERATOR_ALIASES[raw] || OPERATOR_ALIASES[normalizeText(raw)] || null;
}

function sanitizeTipoDocumento(value) {
  if (!value) return null;
  const normalized = normalizeDocumentType(value);
  if (!normalized || GENERIC_DOCUMENT_TYPES.has(normalized) || normalized === 'generico') return null;
  return normalized;
}

function sanitizeCampoTarget(value) {

const stemWord = (word) => word.replace(/[aeiou]$/, '');
const stemPhrase = (value) =>
  normalizeText(value).split(' ').filter(Boolean).map(stemWord).join(' ');

function resolveTypeByStem(value) {
  const stem = stemPhrase(value);
  if (!stem || stem.length < 2) return null;

  for (const [canonical, aliasList] of Object.entries(DOCUMENT_TYPE_ALIASES)) {
    for (const alias of [canonical, ...(aliasList || [])]) {
      if (stemPhrase(alias) === stem) return canonical;
    }
  }
  return null;
}
  if (!value) return null;
  const v = normalizeText(value);
  if (!v) return null;
  for (const [canonical, list] of Object.entries(FIELD_ALIASES)) {
    for (const alias of [canonical, ...(list || [])]) {
      if (normalizeText(alias) === v) return canonical;
    }
  }
  return v.replace(/\s+/g, '_');
}

function normalizeKeywords(keywords, blocked) {
  const blockedSet = new Set(blocked.map(normalizeText).filter(Boolean));
  const seen = new Set();
  const out = [];
  for (const kw of keywords || []) {
    const raw = String(kw).trim();
    const norm = normalizeText(raw);
    if (!norm || norm.length < 2 || blockedSet.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(raw);
  }
  return out;
}

export function normalizeParsedQuery(data, queryText = '') {
  const result = {
    intent: data.intent || 'search_documents',
    tipo_documento: sanitizeTipoDocumento(data.tipo_documento),
    exclude_tipo_documento: (data.exclude_tipo_documento || [])
      .map(normalizeDocumentType)
      .filter((x) => x && x !== 'generico'),
    persona: data.persona || null,
    nome_file: data.nome_file || null,
    campo_target: sanitizeCampoTarget(data.campo_target),
    operatore: sanitizeOperator(data.operatore),
    valore_target: data.valore_target ?? null,
    tipo_valore: data.tipo_valore || null,
    data_da: data.data_da || null,
    data_a: data.data_a || null,
    campi_rilevanti: data.campi_rilevanti || [],
    keywords: [],
    exclude_keywords: [],
    confidence: Number(data.confidence || 0),
  };

  const blocked = [
    result.tipo_documento, result.persona, result.nome_file,
    result.campo_target, result.valore_target,
  ];

  const queryWords = normalizeText(queryText).split(' ').filter(Boolean);
  if (!result.tipo_documento && queryWords.length > 0 && queryWords.length <= 3) {
    const fromQuery = sanitizeTipoDocumento(queryText) || resolveTypeByStem(queryText);
    if (fromQuery) {
      result.tipo_documento = fromQuery;

      result.keywords = [];
    } else {
      for (const candidate of result.keywords) {
        const resolved = sanitizeTipoDocumento(candidate) || resolveTypeByStem(candidate);
        if (resolved) {
          result.tipo_documento = resolved;
          result.keywords = result.keywords.filter(
            (k) => (sanitizeTipoDocumento(k) || resolveTypeByStem(k)) !== resolved);
          break;
        }
      }
    }
  }

  if (!result.campo_target) {
    result.operatore = null;
    result.valore_target = null;
    result.tipo_valore = null;
  }

  if (result.operatore === 'between' && !result.data_da && !result.data_a) {
    result.operatore = null;
  }
  return result;
}

export async function parseSearchQueryWithGpt(queryText) {
  const system = `
Sei un assistente che interpreta query in linguaggio naturale per cercare documenti.

Devi capire:
- il tipo documento
- eventuale persona
- eventuale nome file
- eventuale campo target della ricerca
- eventuale operatore
- eventuale valore target
- eventuali filtri data
- parole chiave utili

Rispondi SOLO con JSON valido nel formato:

{
  "intent": "search_documents",
  "tipo_documento": null,
  "exclude_tipo_documento": [],
  "persona": null,
  "nome_file": null,
  "campo_target": null,
  "operatore": null,
  "valore_target": null,
  "tipo_valore": null,
  "data_da": null,
  "data_a": null,
  "campi_rilevanti": [],
  "keywords": [],
  "exclude_keywords": [],
  "confidence": 0.0
}

Regole di interpretazione:

1. "tipo_documento" va valorizzato solo se la query identifica chiaramente una classe documentale specifica.
   Esempi di classi specifiche: passaporto, contratto, cedolino, fattura, ricevuta di bonifico, biglietto.
   Se invece il riferimento è generico (es. documento, documenti, file, pratica, modulo), "tipo_documento" deve essere null.

2. "persona" va valorizzato solo se la query cerca chiaramente una persona fisica, intestatario, beneficiario o nominativo.

3. "nome_file" va valorizzato solo se la query cerca chiaramente un file specifico o una parte riconoscibile del nome file.

4. "campo_target" va valorizzato solo se la query esprime chiaramente un filtro strutturato su un campo business canonico.
   Esempi tipici: ral, netto, lordo, totale, beneficiario, partenza, partenza_data, arrivo_luogo, data_scadenza.

5. "operatore" deve essere uno tra >, <, >=, <=, =, between, contains, oppure null.

6. "valore_target" e "tipo_valore" vanno valorizzati solo se esiste davvero un filtro strutturato coerente con "campo_target".

7. "data_da" e "data_a" vanno valorizzati solo se la query contiene un range temporale chiaro oppure un anno che rappresenta un intervallo.

8. Se una parte della query rappresenta contenuto libero o tema del documento, e non è riconducibile a tipo documento, persona, nome file o campo business canonico, allora NON forzarla in "campo_target". Inseriscila invece in "keywords".

9. Una query può contenere contemporaneamente tipo documento, persona, nome file, filtro strutturato, contenuto libero e filtri temporali.

10. I campi devono essere coerenti tra loro:
   - se "campo_target" è null, allora "operatore", "valore_target" e "tipo_valore" devono essere null
   - se il vincolo principale è solo testuale o tematico, lascia "campo_target" a null
   - non usare "tipo_documento" per valori generici

11. "keywords" deve contenere solo il contenuto libero utile alla ricerca testuale o semantica del documento, evitando duplicati o valori già espressi in altri campi.

12. Se la query contiene esclusioni di tipo documento, valorizza "exclude_tipo_documento".
    Esempi:
    - "non cedolino" -> ["cedolino"]
    - "esclusi contratto e bonifico" -> ["contratto", "bonifico"]

13. Se la query contiene esclusioni testuali, valorizza "exclude_keywords".

Esempi:

Query: contratti con RAL superiore a 40000
{"intent":"search_documents","tipo_documento":"contratto","persona":null,"nome_file":null,"campo_target":"ral","operatore":">","valore_target":"40000","tipo_valore":"number","data_da":null,"data_a":null,"campi_rilevanti":["ral","retribuzione_annua_lorda"],"keywords":[],"confidence":0.96}

Query: passaporti in scadenza nel 2026
{"intent":"search_documents","tipo_documento":"passaporto","persona":null,"nome_file":null,"campo_target":"data_scadenza","operatore":"between","valore_target":null,"tipo_valore":"date","data_da":"2026-01-01","data_a":"2026-12-31","campi_rilevanti":["data_scadenza","expiry"],"keywords":[],"confidence":0.97}

Query: cedolini di Mario Rossi
{"intent":"search_documents","tipo_documento":"cedolino","persona":"Mario Rossi","nome_file":null,"campo_target":null,"operatore":null,"valore_target":null,"tipo_valore":null,"data_da":null,"data_a":null,"campi_rilevanti":[],"keywords":[],"confidence":0.95}
`.trim();

  try {
    const data = await chatJson({ system, user: `Query: ${queryText}` });
    return normalizeParsedQuery(data, queryText);
  } catch (err) {
    console.error('[gpt] query understanding failed:', err.message);

    return normalizeParsedQuery({
      keywords: String(queryText || '').split(/\s+/).filter((w) => w.length > 2),
      confidence: 0,
    }, queryText);
  }
}

export async function generateProfileSummaryWithGpt({
  fullName, currentRole, topSkills, years, bestMatchTitle, bestMatchScore, profileJson, lang = 'it',
}) {
  const system = lang === 'en'
    ? 'You are an HR analyst. Write a short, factual profile summary. No bullet points, no invented facts.'
    : 'Sei un analista HR. Scrivi una sintesi di profilo breve e fattuale. Niente elenchi puntati, nessun dato inventato.';

  const payload = {
    full_name: fullName,
    current_role: currentRole,
    top_skills: topSkills,
    years_experience: years,
    best_match_title: bestMatchTitle,
    best_match_score: bestMatchScore,
    experience_details: (profileJson?.experience_details || []).slice(0, 4),
    education_details: (profileJson?.education_details || []).slice(0, 2),
    language_details: profileJson?.language_details || [],
    certifications: profileJson?.certifications || [],
  };

  const user = (lang === 'en'
    ? 'Summarise this profile in 2-3 sentences, using only the data given.'
    : 'Riassumi questo profilo in 2-3 frasi, usando solo i dati forniti.')
    + `\n\n${JSON.stringify(payload, null, 2)}`;

  try {
    return await chatText({ system, user, temperature: 0.2, maxTokens: 260 });
  } catch (err) {
    console.error('[gpt] profile summary failed:', err.message);
    return '';
  }
}

export { normalizeSkill };
