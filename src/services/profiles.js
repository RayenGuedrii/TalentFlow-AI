

import { rows, first, query, transaction } from '../db.js';
import { normalizeText, normalizeSkill, extractProfileFields } from '../normalizer.js';

const parseJson = (value, fallback) => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

export const safeJsonList = (value) => {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
};

function splitList(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.flatMap(splitList);
  }
  if (typeof value === 'object') return [];
  return String(value)
    .split(/[,;|\n•·]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function mergeUnique(existing, incoming) {
  const seen = new Set(existing.map(normalizeText));
  const out = [...existing];
  for (const value of incoming) {
    const key = normalizeText(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function uniqueItemsByKeys(items, keys) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const signature = keys.map((k) => normalizeText(item[k])).join('|');
    if (signature.replace(/\|/g, '') === '' || seen.has(signature)) continue;
    seen.add(signature);
    out.push(item);
  }
  return out;
}

const COMPANY_MARKERS = /\b(srl|s\.?r\.?l|spa|s\.?p\.?a|sas|snc|ltd|llc|gmbh|inc|studio|associati|group|company)\b/i;
const TITLE_MARKERS = /^(arch|ing|dott|dr|avv|prof|geom|rag)\b/i;

export function isValidPersonName(name) {
  const raw = String(name || '').trim();
  if (raw.length < 3 || raw.length > 120) return false;
  if (COMPANY_MARKERS.test(raw)) return false;

  const words = normalizeText(raw).split(' ').filter(Boolean)
    .filter((w) => !TITLE_MARKERS.test(w));
  if (words.length < 2 || words.length > 6) return false;
  return words.every((w) => /^[\p{L}'’-]+$/u.test(w));
}

export function extractYears(value) {
  if (value === null || value === undefined) return null;
  const direct = Number.parseFloat(String(value).replace(',', '.'));
  if (Number.isFinite(direct) && !/\d\s*(anni|anno|years?)/i.test(String(value))) return direct;
  const m = String(value).match(/(\d+(?:[.,]\d+)?)\s*\+?\s*(anni|anno|years?|yrs?)/i);
  return m ? Number.parseFloat(m[1].replace(',', '.')) : null;
}

export function getProfileYears(profileJson) {
  const declared = profileJson?.years_experience ?? profileJson?.anni_esperienza;
  if (declared !== null && declared !== undefined && declared !== '') {
    const n = Number.parseFloat(String(declared).replace(',', '.'));
    if (Number.isFinite(n)) return n;
  }

  const years = [];
  for (const exp of profileJson?.experience_details || []) {
    if (!exp || typeof exp !== 'object') continue;
    const text = [exp.start_date, exp.end_date, exp.description].map((x) => String(x ?? '')).join(' ');
    for (const match of text.matchAll(/\b(?:19|20)\d{2}\b/g)) years.push(Number(match[0]));
  }
  if (years.length >= 2) return Math.max(...years) - Math.min(...years);
  return null;
}

const isCvType = (tipo) => {
  const t = normalizeText(tipo);
  return ['cv', 'curriculum', 'resume'].some((x) => t.includes(x));
};

export async function rebuildPersonProfiles() {
  const cvDocuments = await rows(`
    SELECT id, tipo_documento, file_path, campi_canonici_json, data_creazione
    FROM documents
    WHERE tipo_documento = 'curriculum'
    ORDER BY id ASC
  `);

  if (!cvDocuments.length) {
    await clearDerivedProfiles();
    return { profiles: 0, documents: 0 };
  }

  const fieldRows = await rows(`
    SELECT document_id, campo, valore
    FROM document_fields
    WHERE document_id IN (SELECT id FROM documents WHERE tipo_documento = 'curriculum')
  `);

  const fieldsByDoc = new Map();
  for (const row of fieldRows) {
    if (!fieldsByDoc.has(row.document_id)) fieldsByDoc.set(row.document_id, {});
    fieldsByDoc.get(row.document_id)[row.campo] = row.valore;
  }

  const byPerson = new Map();

  for (const doc of cvDocuments) {
    const flat = fieldsByDoc.get(doc.id) || {};
    const identity = extractProfileFields(flat);

    const fullName = String(identity.full_name || '').trim();
    if (!isValidPersonName(fullName)) {
      console.warn(`[profiles] document ${doc.id} skipped: "${fullName}" does not look like a person`);
      continue;
    }

    const email = String(identity.email || '').trim().toLowerCase();

    const key = email || normalizeText(fullName);

    if (!byPerson.has(key)) {
      byPerson.set(key, {
        full_name: fullName,
        email: email || null,
        phone: identity.phone || null,
        address: identity.address || null,
        role: identity.role || null,
        skills: [],
        experiences: [],
        education: [],
        languages: [],
        certifications: [],
        documents: [],
      });
    }

    const person = byPerson.get(key);
    person.full_name ||= fullName;
    person.email ||= email || null;
    person.phone ||= identity.phone || null;
    person.address ||= identity.address || null;
    person.role ||= identity.role || null;

    person.skills = mergeUnique(person.skills, collectSkills(flat));
    person.experiences.push(...collectIndexed(flat, 'experience_details',
      ['role', 'company', 'start_date', 'end_date', 'description']));
    person.education.push(...collectIndexed(flat, 'education_details',
      ['degree', 'institution', 'start_date', 'end_date']));
    person.languages.push(...collectIndexed(flat, 'language_details', ['language', 'level']));
    person.certifications = mergeUnique(person.certifications, collectPrefixed(flat, 'certifications'));

    person.documents.push({
      document_id: doc.id,
      tipo: doc.tipo_documento,
      file_path: doc.file_path,
      data_creazione: doc.data_creazione,
    });
  }

  await clearDerivedProfiles();

  let written = 0;
  for (const person of byPerson.values()) {
    person.experiences = uniqueItemsByKeys(person.experiences, ['role', 'company', 'start_date', 'end_date']);
    person.education = uniqueItemsByKeys(person.education, ['degree', 'institution', 'end_date']);
    person.languages = uniqueItemsByKeys(person.languages, ['language', 'level']);

    const enrichment = await findSnapshotMatch(person.email, person.full_name);

    const profileJson = {
      full_name: person.full_name,
      email: person.email,
      phone: person.phone,
      address: person.address,
      role: enrichment?.role || person.role,
      skills: person.skills,
      experience_details: person.experiences,
      education_details: person.education,
      language_details: person.languages,
      certifications: person.certifications,
    };
    profileJson.years_experience = getProfileYears(profileJson);

    await transaction(async (run) => {
      const inserted = await run(`
        INSERT INTO person_profiles (
          full_name, email, phone, address, role, profile_type,
          employee_id, candidate_id, profile_match_status, profile_match_reason,
          profile_json, source_documents_json, last_updated, created_at,
          needs_matching, profile_origin)
        OUTPUT INSERTED.id
        VALUES (
          @full_name, @email, @phone, @address, @role, @profile_type,
          @employee_id, @candidate_id, @match_status, @match_reason,
          @profile_json, @source_documents, GETDATE(), GETDATE(),
          1, @profile_origin)`,
        {
          full_name: person.full_name,
          email: person.email,
          phone: person.phone,
          address: person.address,
          role: profileJson.role,
          profile_type: enrichment?.profileType || 'candidate',
          employee_id: enrichment?.employeeId || null,
          candidate_id: enrichment?.candidateId || null,
          match_status: null,
          match_reason: null,
          profile_json: JSON.stringify(profileJson),
          source_documents: JSON.stringify(person.documents),
          profile_origin: enrichment?.origin || 'CV_ONLY',
        }
      );
      const profileId = inserted[0].id;

      for (const skill of person.skills) {
        if (!skill) continue;
        await run('INSERT INTO person_profile_skills (profile_id, skill) VALUES (@p, @s)',
          { p: profileId, s: String(skill).slice(0, 500) });
      }
      let order = 0;
      for (const exp of person.experiences) {
        await run(`INSERT INTO person_profile_experiences
          (profile_id, role, company, start_date, end_date, description, sort_order)
          VALUES (@p, @r, @c, @s, @e, @d, @o)`, {
          p: profileId, r: str(exp.role, 500), c: str(exp.company, 500),
          s: str(exp.start_date, 100), e: str(exp.end_date, 100),
          d: str(exp.description, 4000), o: order++,
        });
      }
      order = 0;
      for (const edu of person.education) {
        await run(`INSERT INTO person_profile_education
          (profile_id, degree, institution, start_date, end_date, sort_order)
          VALUES (@p, @d, @i, @s, @e, @o)`, {
          p: profileId, d: str(edu.degree, 500), i: str(edu.institution, 500),
          s: str(edu.start_date, 100), e: str(edu.end_date, 100), o: order++,
        });
      }
      for (const lang of person.languages) {
        await run(`INSERT INTO person_profile_languages (profile_id, language, level)
          VALUES (@p, @l, @v)`, {
          p: profileId, l: str(lang.language, 200), v: str(lang.level, 200),
        });
      }
    });
    written++;
  }

  console.log(`[profiles] rebuilt ${written} profile(s) from ${cvDocuments.length} CV document(s)`);
  return { profiles: written, documents: cvDocuments.length };
}

const str = (value, max) => {
  const s = value === null || value === undefined ? null : String(value);
  return s && s.length > max ? s.slice(0, max) : s;
};

async function clearDerivedProfiles() {

  await query('DELETE FROM person_profile_skills');
  await query('DELETE FROM person_profile_experiences');
  await query('DELETE FROM person_profile_education');
  await query('DELETE FROM person_profile_languages');
  await query('DELETE FROM job_profile_matches');
  await query('DELETE FROM person_profiles');
}

function collectSkills(flat) {
  const out = [];
  for (const [key, value] of Object.entries(flat)) {
    if (/^(skills|competenze)(_\d+)?$/.test(key)) out.push(...splitList(value));
  }
  return out.map((s) => String(s).trim()).filter(Boolean);
}

function collectPrefixed(flat, prefix) {
  const out = [];
  for (const [key, value] of Object.entries(flat)) {
    if (key === prefix || key.startsWith(`${prefix}_`)) out.push(...splitList(value));
  }
  return out;
}

function collectIndexed(flat, prefix, keys) {
  const grouped = new Map();
  for (const [flatKey, value] of Object.entries(flat)) {
    const match = flatKey.match(new RegExp(`^${prefix}_(\\d+)_(.+)$`));
    if (!match) continue;
    const [, index, field] = match;
    if (!keys.includes(field)) continue;
    if (!grouped.has(index)) grouped.set(index, {});
    grouped.get(index)[field] = value;
  }
  return [...grouped.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, item]) => item);
}

async function findSnapshotMatch(email, fullName) {
  const normalizedName = normalizeText(fullName);

  const employee = await first(`
    SELECT TOP 1 employee_id, full_name, current_role, job_title
    FROM hr_employee_snapshot
    WHERE (@email IS NOT NULL AND LOWER(email_aziendale) = @email)
       OR LOWER(full_name) = @name
  `, { email: email || null, name: normalizedName });

  if (employee) {
    return {
      profileType: 'employee',
      employeeId: employee.employee_id,
      candidateId: null,
      role: employee.current_role || employee.job_title || null,
      origin: 'HR_ENRICHED',
    };
  }

  const candidate = await first(`
    SELECT TOP 1 candidate_id, current_role
    FROM candidate_snapshot
    WHERE (@email IS NOT NULL AND LOWER(email) = @email)
       OR LOWER(full_name) = @name
  `, { email: email || null, name: normalizedName });

  if (candidate) {
    return {
      profileType: 'candidate',
      employeeId: null,
      candidateId: candidate.candidate_id,
      role: candidate.current_role || null,
      origin: 'ATS_ENRICHED',
    };
  }
  return null;
}

export function computeCompleteness(profileJson, hasCv) {
  const weights = [
    [Boolean(profileJson.full_name), 15],
    [Boolean(profileJson.email), 10],
    [Boolean(profileJson.phone), 5],
    [Boolean(profileJson.role), 15],
    [(profileJson.skills || []).length > 0, 20],
    [(profileJson.experience_details || []).length > 0, 20],
    [(profileJson.education_details || []).length > 0, 10],
    [(profileJson.language_details || []).length > 0, 5],
  ];
  let score = weights.reduce((sum, [present, weight]) => sum + (present ? weight : 0), 0);
  if (!hasCv) score = Math.round(score * 0.5);
  return Math.max(0, Math.min(100, score));
}

export async function listProfiles() {
  const profiles = await rows(`
    SELECT id, full_name, email, role, profile_type, profile_origin,
           profile_json, source_documents_json, needs_matching, last_updated
    FROM person_profiles
    ORDER BY full_name ASC
  `);
  if (!profiles.length) return [];

  const skillRows = await rows('SELECT profile_id, skill FROM person_profile_skills');
  const skillsByProfile = new Map();
  for (const row of skillRows) {
    if (!row.skill) continue;
    if (!skillsByProfile.has(row.profile_id)) skillsByProfile.set(row.profile_id, []);
    skillsByProfile.get(row.profile_id).push(row.skill);
  }

  const bestRows = await rows(`
    SELECT m.profile_id, m.score, j.title
    FROM job_profile_matches m
    INNER JOIN job_descriptions j ON j.id = m.job_id
    WHERE j.status = 'completed'
      AND m.score = (
        SELECT MAX(m2.score) FROM job_profile_matches m2 WHERE m2.profile_id = m.profile_id
      )
  `);
  const bestByProfile = new Map();
  for (const row of bestRows) {
    if (!bestByProfile.has(row.profile_id)) bestByProfile.set(row.profile_id, row);
  }

  return profiles.map((row) => {
    const profileJson = parseJson(row.profile_json, {});
    const documents = safeJsonList(row.source_documents_json);
    const hasCv = documents.some((d) => isCvType(d.tipo));
    const skills = skillsByProfile.get(row.id) || profileJson.skills || [];
    const best = bestByProfile.get(row.id);
    const isStale = Boolean(row.needs_matching);

    return {
      id: row.id,
      full_name: row.full_name,
      email: row.email,
      role: row.role,
      profile_type: row.profile_type === 'employee' ? 'employee' : 'candidate',
      profile_origin: row.profile_origin,
      completeness: computeCompleteness(profileJson, hasCv),
      has_cv: hasCv,
      skills,
      skill_count: skills.length,
      years_experience: getProfileYears(profileJson),
      best_match: best ? { title: best.title, score: best.score, is_stale: isStale } : null,
    };
  });
}

export async function loadProfileFull(profileId) {
  const row = await first(`
    SELECT id, full_name, email, phone, address, role, profile_type, profile_origin,
           profile_json, source_documents_json, needs_matching,
           ai_summary_text, ai_summary_hash
    FROM person_profiles WHERE id = @id
  `, { id: profileId });
  if (!row) return null;

  const skillRows = await rows(
    'SELECT skill FROM person_profile_skills WHERE profile_id = @id', { id: profileId });

  const profileJson = parseJson(row.profile_json, {});
  const documents = safeJsonList(row.source_documents_json);

  return {
    ...row,
    profile_json: profileJson,
    documents,
    has_cv: documents.some((d) => isCvType(d.tipo)),
    skills: skillRows.map((s) => s.skill).filter(Boolean),
    years_experience: getProfileYears(profileJson),
  };
}

export async function markProfilesForRebuild() {
  await query('UPDATE person_profiles SET needs_matching = 1');
}

export async function clearMatchingFlag(profileId) {
  await query('UPDATE person_profiles SET needs_matching = 0 WHERE id = @id', { id: profileId });
}

export { parseJson, splitList, isCvType };
