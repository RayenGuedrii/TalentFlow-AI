

import { rows, first, query, transaction } from '../db.js';
import { config } from '../config.js';
import { normalizeSkill, normalizeText } from '../normalizer.js';
import { cosine, embedMany, warm } from '../ai/embeddings.js';
import { extractJobSkillsWithGpt } from '../ai/prompts.js';
import { parseJson, safeJsonList, getProfileYears, isCvType } from './profiles.js';

const THRESHOLD = config.thresholds.skillMatch;

export function computeFinalMatchScore({
  semantic, skill, mustHave, seniority, seniorityNumeric, role, bonus,
}) {
  const final =
    semantic * 0.25 +
    skill * 0.25 +
    mustHave * 0.25 +
    seniority * 0.10 +
    seniorityNumeric * 0.05 +
    role * 0.07 +
    bonus * 0.03;
  return Math.round(final * 100);
}

export function extractRequiredYearsFromJob(job) {
  if (!job) return null;
  const matches = [...String(job).toLowerCase().matchAll(/(\d+)\s*(?:anni|anno|years|year)/g)];
  if (!matches.length) return null;
  return Math.max(...matches.map((m) => Number(m[1])));
}

export function computeSeniorityScore(requiredYears, profileYears) {
  if (!requiredYears) return 0.5;
  if (!profileYears) return 0.0;
  const diff = Math.abs(profileYears - requiredYears);
  if (diff <= 1) return 1.0;
  if (diff <= 3) return 0.75;
  if (diff <= 6) return 0.45;
  return 0.25;
}

export function computeBonusScore(profileJson) {
  let bonus = 0;
  if ((profileJson?.certifications || []).length) bonus += 0.4;
  if ((profileJson?.language_details || []).length) bonus += 0.3;
  if ((profileJson?.education_details || []).length) bonus += 0.3;
  return Math.max(0, Math.min(bonus, 1));
}

export const buildSkillsText = (skills) => (skills || []).filter(Boolean).map(String).join('. ');

export function buildExperienceText(profileJson, cvText = '') {
  const parts = [];
  if (profileJson?.role) parts.push(`Ruolo: ${profileJson.role}`);
  const years = profileJson?.years_experience ?? profileJson?.anni_esperienza;
  if (years) parts.push(`Anni di esperienza: ${years}`);

  for (const exp of profileJson?.experience_details || []) {
    if (!exp || typeof exp !== 'object') continue;
    parts.push([exp.role, exp.company, exp.description, exp.start_date, exp.end_date]
      .map((x) => String(x ?? '')).join(' ').trim());
  }
  if (!parts.length && cvText) parts.push(cvText);
  return parts.filter(Boolean).join('. ');
}

export function buildRoleText(profileJson, rowRole = null) {
  const parts = [];
  if (rowRole) parts.push(String(rowRole));
  if (profileJson?.role) parts.push(String(profileJson.role));
  for (const exp of profileJson?.experience_details || []) {
    if (exp && typeof exp === 'object' && exp.role) parts.push(String(exp.role));
  }
  return parts.join('. ');
}

export function buildBonusText(profileJson) {
  const parts = [];
  const certifications = profileJson?.certifications || [];
  if (certifications.length) parts.push(`Certificazioni: ${certifications.map(String).join(', ')}`);

  for (const edu of profileJson?.education_details || []) {
    if (edu && typeof edu === 'object') {
      parts.push(`Formazione: ${[edu.degree, edu.institution].map((x) => String(x ?? '')).join(' ')}`);
    }
  }
  for (const lang of profileJson?.language_details || []) {
    if (lang && typeof lang === 'object') {
      parts.push(`Lingua: ${[lang.language, lang.level].map((x) => String(x ?? '')).join(' ')}`);
    }
  }
  return parts.join('. ');
}

export function buildProfileMatchingText(profileJson, skills, cvText = '') {
  const parts = [];
  const roleText = buildRoleText(profileJson);
  if (roleText) parts.push(`Ruoli: ${roleText}`);
  const skillsText = buildSkillsText(skills);
  if (skillsText) parts.push(`Competenze: ${skillsText}`);
  const experienceText = buildExperienceText(profileJson, '');
  if (experienceText) parts.push(`Esperienze: ${experienceText}`);
  const bonusText = buildBonusText(profileJson);
  if (bonusText) parts.push(`Formazione certificazioni lingue: ${bonusText}`);
  if (!parts.length && cvText) parts.push(cvText);
  return parts.join('. ');
}

function skillMatchDetails(jobSkills, profileSkills, vectors) {
  const matched = [];
  const missing = [];
  const details = [];

  for (const js of jobSkills) {
    const jsVector = vectors.get(js);
    let bestSkill = null;
    let bestScore = 0;

    for (const ps of profileSkills) {
      const psVector = vectors.get(ps);
      const score = cosine(jsVector, psVector);
      if (score > bestScore) { bestScore = score; bestSkill = ps; }
    }

    if (bestScore >= THRESHOLD) {
      matched.push(js);
      details.push({ job_skill: js, profile_skill: bestSkill, score: Math.round(bestScore * 100) });
    } else {
      missing.push(js);
    }
  }
  return { matched, missing, details };
}

export async function calculateProfileMatches(jobDescription, jobIntelligence = null) {
  const job = String(jobDescription || '').toLowerCase().trim();
  if (!job) return { results: [], requirements: emptyRequirements() };

  const intelligence = jobIntelligence || await extractJobSkillsWithGpt(jobDescription);

  const jobSkills = dedupe((intelligence.skills || []).map(normalizeSkill).filter(Boolean));
  const mustHaveSkills = dedupe((intelligence.must_have_skills || []).map(normalizeSkill).filter(Boolean));
  const niceToHaveSkills = dedupe((intelligence.nice_to_have_skills || []).map(normalizeSkill).filter(Boolean));
  const requiredYears = extractRequiredYearsFromJob(jobDescription)
    ?? extractRequiredYearsFromJob((intelligence.seniority_requirements || []).join(' '));

  const requirements = {
    role_title: intelligence.role_title || null,
    skills: jobSkills,
    must_have_skills: mustHaveSkills,
    nice_to_have_skills: niceToHaveSkills,
    years_experience: requiredYears,
  };

  const profileRows = await rows(`
    SELECT id, full_name, role, profile_type, profile_origin,
           profile_json, source_documents_json
    FROM person_profiles ORDER BY id DESC
  `);
  if (!profileRows.length) return { results: [], requirements };

  const skillRows = await rows('SELECT profile_id, skill FROM person_profile_skills');
  const skillsByProfile = new Map();
  for (const row of skillRows) {
    if (!row.skill) continue;
    if (!skillsByProfile.has(row.profile_id)) skillsByProfile.set(row.profile_id, []);
    skillsByProfile.get(row.profile_id).push(row.skill);
  }

  const candidates = [];
  for (const row of profileRows) {
    const documents = safeJsonList(row.source_documents_json);
    const cvDoc = documents.find((d) => isCvType(d.tipo));
    if (!cvDoc) continue;
    candidates.push({ row, cvDocumentId: cvDoc.document_id });
  }
  if (!candidates.length) return { results: [], requirements };

  const cvTexts = await loadCvTexts(candidates.map((c) => c.cvDocumentId).filter(Boolean));

  const allSkillStrings = new Set([...jobSkills, ...mustHaveSkills, ...niceToHaveSkills]);
  const documentTexts = [job];

  const prepared = candidates.map(({ row, cvDocumentId }) => {
    const profileJson = parseJson(row.profile_json, {});
    const skills = (skillsByProfile.get(row.id) || []).map(normalizeSkill).filter(Boolean);
    let cvText = cvTexts.get(cvDocumentId) || '';
    if (!cvText.trim()) cvText = skills.join(' ');

    for (const s of skills) allSkillStrings.add(s);

    const texts = {
      profile: buildProfileMatchingText(profileJson, skills, cvText),
      experience: buildExperienceText(profileJson, cvText),
      role: buildRoleText(profileJson, row.role),
      bonus: buildBonusText(profileJson),
    };
    for (const value of Object.values(texts)) if (value) documentTexts.push(value);

    return { row, profileJson, skills, texts };
  });

  await warm([...allSkillStrings, ...documentTexts]);

  const skillList = [...allSkillStrings];
  const skillVectors = new Map();
  (await embedMany(skillList)).forEach((vector, i) => skillVectors.set(skillList[i], vector));

  const textList = dedupe(documentTexts.filter(Boolean));
  const textVectors = new Map();
  (await embedMany(textList)).forEach((vector, i) => textVectors.set(textList[i], vector));

  const jobVector = textVectors.get(job) || null;
  const scoreAgainstJob = (text) => (text && jobVector ? cosine(jobVector, textVectors.get(text)) : 0);

  const results = [];

  for (const { row, profileJson, skills, texts } of prepared) {
    const all = skillMatchDetails(jobSkills, skills, skillVectors);
    const must = skillMatchDetails(mustHaveSkills, skills, skillVectors);
    const nice = skillMatchDetails(niceToHaveSkills, skills, skillVectors);

    const semanticScore = scoreAgainstJob(texts.profile);

    let skillScore = 0;
    if (jobSkills.length) {
      const coverage = all.matched.length / jobSkills.length;
      const avgMatch = all.details.length
        ? all.details.reduce((sum, d) => sum + d.score, 0) / all.details.length / 100
        : 0;
      skillScore = coverage * 0.70 + avgMatch * 0.30;
    }

    const mustHaveScore = mustHaveSkills.length
      ? must.matched.length / mustHaveSkills.length
      : 0.5;

    const seniorityScore = scoreAgainstJob(texts.experience);
    const profileYears = getProfileYears(profileJson);
    const seniorityNumeric = computeSeniorityScore(requiredYears, profileYears);
    const roleScore = scoreAgainstJob(texts.role);
    const bonusScore = scoreAgainstJob(texts.bonus);

    let finalScore = computeFinalMatchScore({
      semantic: semanticScore,
      skill: skillScore,
      mustHave: mustHaveScore,
      seniority: seniorityScore,
      seniorityNumeric,
      role: roleScore,
      bonus: bonusScore,
    });

    if (mustHaveSkills.length && mustHaveScore < 0.5) finalScore = Math.min(finalScore, 45);

    const { summary, summaryKey } = buildSummary(all.matched, all.missing, must.missing, mustHaveSkills);
    const { recommendation, recommendationKey } = buildRecommendation(finalScore);

    results.push({
      profile_id: row.id,
      full_name: row.full_name,
      role: row.role,
      profile_type: row.profile_type,
      profile_origin: row.profile_origin,
      years_experience: profileYears,
      score: finalScore,

      matching_skills: all.matched,
      missing_skills: all.missing,
      skill_match_details: all.details,
      skill_coverage: jobSkills.length ? Math.round(all.matched.length / jobSkills.length * 100) : 0,

      must_have_skills: mustHaveSkills,
      must_have_matched: must.matched,
      must_have_missing: must.missing,
      nice_to_have_matched: nice.matched,

      breakdown: {
        semantic: Math.round(semanticScore * 100),
        skills: Math.round(skillScore * 100),
        must_have: Math.round(mustHaveScore * 100),
        seniority_text: Math.round(seniorityScore * 100),
        seniority_numeric: Math.round(seniorityNumeric * 100),
        role: Math.round(roleScore * 100),
        bonus: Math.round(bonusScore * 100),
      },

      recommendation,
      recommendation_key: recommendationKey,
      summary,
      summary_key: summaryKey,
      reason: buildReason({
        semanticScore, skillScore, mustHaveScore, seniorityScore, seniorityNumeric,
        roleScore, bonusScore, requiredYears, profileYears,
        matched: all.matched, missing: all.missing,
        mustMatched: must.matched, mustMissing: must.missing,
        coverage: jobSkills.length ? Math.round(all.matched.length / jobSkills.length * 100) : 0,
      }),
    });
  }

  results.sort((a, b) => b.score - a.score);
  return { results, requirements };
}

function buildSummary(matched, missing, mustMissing, mustHaveSkills) {

  if (mustHaveSkills.length && mustMissing.length) {
    return {
      summary: `Requisiti obbligatori mancanti: ${mustMissing.join(', ')}.`,
      summaryKey: { key: 'must_missing', missing: mustMissing },
    };
  }
  if (matched.length && !missing.length) {
    return {
      summary: 'Profilo altamente coerente con la posizione.',
      summaryKey: { key: 'aligned' },
    };
  }
  if (matched.length) {
    return {
      summary: `Profilo parzialmente coerente: presenti ${matched.join(', ')}, mancanti ${missing.join(', ')}.`,
      summaryKey: { key: 'partial', matched, missing },
    };
  }
  return {
    summary: 'Profilo non coerente con le skill richieste.',
    summaryKey: { key: 'unaligned' },
  };
}

function buildRecommendation(score) {
  if (score >= 55) return { recommendation: 'Strong match', recommendationKey: 'strong' };
  if (score >= 35) return { recommendation: 'Parziale', recommendationKey: 'partial' };
  return { recommendation: 'Non idoneo', recommendationKey: 'unsuitable' };
}

function buildReason(p) {
  const pct = (v) => Math.round(v * 100);
  const list = (arr) => (arr.length ? arr.join(', ') : 'nessuna');
  return [
    'Score finale calcolato su profilo strutturato, skill, seniority, ruolo e bonus.',
    `Semantica profilo: ${pct(p.semanticScore)}%,`,
    `Skill semantiche: ${pct(p.skillScore)}%,`,
    `Skill coverage: ${p.coverage}%,`,
    `Must-have coverage: ${pct(p.mustHaveScore)}%,`,
    `Must-have trovate: ${list(p.mustMatched)}.`,
    `Must-have mancanti: ${list(p.mustMissing)}.`,
    `Seniorità semantica: ${pct(p.seniorityScore)}%,`,
    `Seniorità numerica: ${pct(p.seniorityNumeric)}%,`,
    `Anni richiesti: ${p.requiredYears ?? 'N/D'},`,
    `Anni profilo: ${p.profileYears ?? 'N/D'},`,
    `Ruolo: ${pct(p.roleScore)}%,`,
    `Bonus: ${pct(p.bonusScore)}%.`,
    `Skill trovate: ${list(p.matched)}.`,
    `Skill mancanti: ${list(p.missing)}.`,
  ].join(' ');
}

async function loadCvTexts(documentIds) {
  const map = new Map();
  const ids = [...new Set(documentIds.filter(Boolean))];
  if (!ids.length) return map;

  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const params = {};
    const placeholders = slice.map((id, j) => { params[`id${j}`] = id; return `@id${j}`; });
    const found = await rows(
      `SELECT id, ocr_text FROM documents WHERE id IN (${placeholders.join(',')})`, params);
    for (const row of found) map.set(row.id, row.ocr_text || '');
  }
  return map;
}

const dedupe = (list) => [...new Set(list)];

const emptyRequirements = () => ({
  role_title: null, skills: [], must_have_skills: [], nice_to_have_skills: [], years_experience: null,
});

export async function getOrCreateJobIntelligence(jobId, description) {
  const row = await first(`
    SELECT job_skills_json, must_have_skills_json, nice_to_have_skills_json, role_title, years_experience
    FROM job_descriptions WHERE id = @id
  `, { id: jobId });

  if (row?.job_skills_json) {
    const skills = safeJsonList(row.job_skills_json);
    if (skills.length) {
      return {
        skills,
        must_have_skills: safeJsonList(row.must_have_skills_json),
        nice_to_have_skills: safeJsonList(row.nice_to_have_skills_json),
        seniority_requirements: [],
        role_keywords: [],
        role_title: row.role_title || null,
      };
    }
  }

  const intelligence = await extractJobSkillsWithGpt(description);
  await query(`
    UPDATE job_descriptions
    SET job_skills_json = @skills,
        must_have_skills_json = @must,
        nice_to_have_skills_json = @nice,
        role_title = COALESCE(role_title, @title),
        years_experience = COALESCE(years_experience, @years)
    WHERE id = @id
  `, {
    id: jobId,
    skills: JSON.stringify(intelligence.skills || []),
    must: JSON.stringify(intelligence.must_have_skills || []),
    nice: JSON.stringify(intelligence.nice_to_have_skills || []),
    title: intelligence.role_title || null,
    years: extractRequiredYearsFromJob(description),
  });
  return intelligence;
}

export async function processPosition(jobId) {
  const job = await first(
    'SELECT id, title, description FROM job_descriptions WHERE id = @id', { id: jobId });
  if (!job) throw new Error('Posizione non trovata.');

  try {
    const intelligence = await getOrCreateJobIntelligence(job.id, job.description);
    const { results, requirements } = await calculateProfileMatches(job.description, intelligence);

    await transaction(async (run) => {
      await run('DELETE FROM job_profile_matches WHERE job_id = @id', { id: job.id });

      for (const r of results) {
        await run(`
          INSERT INTO job_profile_matches (
            job_id, profile_id, full_name, profile_type, profile_origin, score,
            recommendation, recommendation_key, matching_skills, missing_skills,
            skill_match_details, breakdown_json, summary, summary_key_json, reason, computed_at)
          VALUES (
            @job_id, @profile_id, @full_name, @profile_type, @profile_origin, @score,
            @recommendation, @recommendation_key, @matching, @missing,
            @details, @breakdown, @summary, @summary_key, @reason, GETDATE())
        `, {
          job_id: job.id,
          profile_id: r.profile_id,
          full_name: r.full_name,
          profile_type: r.profile_type,
          profile_origin: r.profile_origin || 'UNKNOWN',
          score: r.score,
          recommendation: r.recommendation,
          recommendation_key: r.recommendation_key,
          matching: JSON.stringify(r.matching_skills),
          missing: JSON.stringify(r.missing_skills),
          details: JSON.stringify(r.skill_match_details),
          breakdown: JSON.stringify(r.breakdown),
          summary: r.summary,
          summary_key: JSON.stringify(r.summary_key),
          reason: r.reason,
        });
      }

      await run(`
        UPDATE job_descriptions
        SET status = 'completed', processed_at = GETDATE(), error_message = NULL,
            role_title = COALESCE(role_title, @title),
            years_experience = COALESCE(years_experience, @years)
        WHERE id = @id
      `, {
        id: job.id,
        title: requirements.role_title || null,
        years: requirements.years_experience || null,
      });
    });

    await query('UPDATE person_profiles SET needs_matching = 0');

    return { jobId: job.id, matches: results.length };
  } catch (err) {
    await query(`
      UPDATE job_descriptions SET status = 'error', error_message = @msg WHERE id = @id
    `, { id: job.id, msg: String(err?.message || err).slice(0, 3000) });
    throw err;
  }
}

export async function processPendingPositions() {
  const pending = await rows(`SELECT id FROM job_descriptions WHERE status IN ('pending','error')`);
  let done = 0;
  for (const job of pending) {
    try { await processPosition(job.id); done++; }
    catch (err) { console.error(`[matching] position ${job.id} failed:`, err.message); }
  }
  return { processed: done, total: pending.length };
}

export async function recalculateAllPositions() {
  const all = await rows('SELECT id FROM job_descriptions');
  let done = 0;
  for (const job of all) {
    try { await processPosition(job.id); done++; }
    catch (err) { console.error(`[matching] position ${job.id} failed:`, err.message); }
  }
  return { processed: done, total: all.length };
}
