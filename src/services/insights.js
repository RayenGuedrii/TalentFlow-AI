

import crypto from 'node:crypto';
import { rows, query } from '../db.js';
import { normalizeText } from '../normalizer.js';
import { generateProfileSummaryWithGpt } from '../ai/prompts.js';
import { aiEnabled } from '../ai/client.js';
import { loadProfileFull, safeJsonList } from './profiles.js';
import { calculateProfileMatches, buildRoleText } from './matching.js';

const hashInput = (data) =>
  crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

export async function buildProfileInsights(profileId, requestedPositions = [], lang = 'it') {
  const profile = await loadProfileFull(profileId);
  if (!profile) return null;

  const profileJson = profile.profile_json || {};
  const skills = profile.skills.length ? profile.skills : (profileJson.skills || []);
  const years = profile.years_experience;

  const opportunities = await buildOpportunities(profile, requestedPositions);
  const bestFit = opportunities.length
    ? { title: opportunities[0].title, score: opportunities[0].compatibility }
    : null;

  const summaryInput = {
    full_name: profile.full_name,
    current_role: profile.role || '',
    top_skills: skills.slice(0, 5),
    years,
    best_match_title: bestFit?.title || null,
    best_match_score: bestFit?.score || null,
    experience_details: (profileJson.experience_details || []).slice(0, 4),
    education_details: (profileJson.education_details || []).slice(0, 2),
    language_details: profileJson.language_details || [],
    certifications: profileJson.certifications || [],
    lang,
  };
  const summaryHash = hashInput(summaryInput);

  let summary = '';
  if (profile.ai_summary_text && profile.ai_summary_hash === summaryHash) {
    summary = profile.ai_summary_text;
  } else if (aiEnabled()) {
    summary = await generateProfileSummaryWithGpt({
      fullName: profile.full_name,
      currentRole: profile.role || '',
      topSkills: skills.slice(0, 5),
      years,
      bestMatchTitle: bestFit?.title || null,
      bestMatchScore: bestFit?.score || null,
      profileJson,
      lang,
    });
    if (summary) {
      await query(`
        UPDATE person_profiles
        SET ai_summary_text = @text, ai_summary_hash = @hash, ai_summary_updated_at = GETDATE()
        WHERE id = @id
      `, { text: summary, hash: summaryHash, id: profileId });
    }
  }

  return {
    profile_id: profile.id,
    full_name: profile.full_name,
    role: profile.role,
    years_experience: years,
    summary,
    headline_skills: skills.slice(0, 8),
    confidence: computeConfidence(profile, profileJson, skills),
    role_alignment: computeRoleAlignment(profile, profileJson, skills, bestFit),
    opportunities,
  };
}

function computeConfidence(profile, profileJson, skills) {
  const signals = [];
  let score = 0;

  if (profile.has_cv) { score += 30; signals.push('CV presente nell\'archivio.'); }
  else signals.push('Nessun CV: il profilo si basa solo sui dati anagrafici.');

  if (skills.length >= 8) { score += 25; signals.push(`${skills.length} competenze rilevate.`); }
  else if (skills.length >= 3) { score += 15; signals.push(`Solo ${skills.length} competenze rilevate.`); }
  else signals.push('Competenze quasi assenti nel documento.');

  const experiences = profileJson.experience_details || [];
  if (experiences.length >= 3) { score += 20; signals.push(`${experiences.length} esperienze documentate.`); }
  else if (experiences.length) { score += 10; signals.push(`${experiences.length} esperienza documentata.`); }
  else signals.push('Nessuna esperienza lavorativa estratta.');

  if ((profileJson.education_details || []).length) { score += 10; signals.push('Formazione presente.'); }
  if (profile.email) score += 8;
  if (profile.role) { score += 7; signals.push('Ruolo dichiarato disponibile.'); }

  score = Math.max(0, Math.min(100, score));
  const level = score >= 70 ? 'Alta' : score >= 40 ? 'Media' : 'Bassa';
  return { level, score, signals };
}

function computeRoleAlignment(profile, profileJson, skills, bestFit) {
  const currentRole = profile.role || profileJson.role || '';

  if (!currentRole || !skills.length) {
    return {
      status: 'unknown',
      note: 'Dati insufficienti per valutare la coerenza tra ruolo e competenze.',
      current_role: currentRole || null,
      score: null,
      best_fit: bestFit,
    };
  }

  const roleTokens = new Set(normalizeText(buildRoleText(profileJson, currentRole)).split(' ').filter(Boolean));
  const skillTokens = new Set();
  for (const skill of skills) for (const token of normalizeText(skill).split(' ')) skillTokens.add(token);

  const overlap = [...roleTokens].filter((t) => skillTokens.has(t)).length;
  const ratio = roleTokens.size ? overlap / roleTokens.size : 0;
  const score = Math.round(ratio * 100);

  if (ratio < 0.2) {
    return {
      status: 'divergent',
      note: 'Bassa coerenza tra ruolo dichiarato e competenze rilevate.',
      current_role: currentRole, score, best_fit: bestFit,
    };
  }
  if (ratio < 0.5) {
    return {
      status: 'partial',
      note: 'Parziale allineamento tra ruolo dichiarato e competenze rilevate.',
      current_role: currentRole, score, best_fit: bestFit,
    };
  }
  return {
    status: 'ok',
    note: 'Buon allineamento tra ruolo dichiarato e competenze rilevate.',
    current_role: currentRole, score, best_fit: bestFit,
  };
}

async function buildOpportunities(profile, requestedPositions) {
  const opportunities = [];
  const seen = new Set();

  for (const position of (requestedPositions || []).slice(0, 5)) {
    if (!position) continue;

    if (position.id) {
      const stored = await rows(`
        SELECT TOP 1 m.score, m.recommendation_key, m.matching_skills, m.missing_skills, j.title
        FROM job_profile_matches m
        INNER JOIN job_descriptions j ON j.id = m.job_id
        WHERE m.profile_id = @profile AND m.job_id = @job
      `, { profile: profile.id, job: position.id });

      if (stored.length) {
        const row = stored[0];
        opportunities.push({
          job_id: position.id,
          title: row.title || position.title,
          compatibility: row.score,
          recommendation_key: row.recommendation_key || keyFor(row.score),
          matching_skills: safeJsonList(row.matching_skills),
          skill_gap: safeJsonList(row.missing_skills),
        });
        seen.add(position.id);
        continue;
      }
    }

    if (!position.description) continue;

    const { results } = await calculateProfileMatches(position.description, {
      skills: position.skills || [],
      must_have_skills: position.must_have_skills || [],
      nice_to_have_skills: position.nice_to_have_skills || [],
      seniority_requirements: [],
      role_keywords: [],
      role_title: position.title || null,
    });

    const mine = results.find((r) => r.profile_id === profile.id);
    if (!mine) continue;

    opportunities.push({
      job_id: position.id ?? null,
      title: position.title || 'Posizione corrente',
      compatibility: mine.score,
      recommendation_key: mine.recommendation_key,
      matching_skills: mine.matching_skills,
      skill_gap: mine.missing_skills,
    });
  }

  if (!opportunities.length) {
    const stored = await rows(`
      SELECT TOP 5 m.job_id, m.score, m.recommendation_key, m.matching_skills, m.missing_skills, j.title
      FROM job_profile_matches m
      INNER JOIN job_descriptions j ON j.id = m.job_id
      WHERE m.profile_id = @profile AND j.status = 'completed'
      ORDER BY m.score DESC
    `, { profile: profile.id });

    for (const row of stored) {
      if (seen.has(row.job_id)) continue;
      opportunities.push({
        job_id: row.job_id,
        title: row.title,
        compatibility: row.score,
        recommendation_key: row.recommendation_key || keyFor(row.score),
        matching_skills: safeJsonList(row.matching_skills),
        skill_gap: safeJsonList(row.missing_skills),
      });
    }
  }

  opportunities.sort((a, b) => b.compatibility - a.compatibility);
  return opportunities;
}

const keyFor = (score) => (score >= 55 ? 'strong' : score >= 35 ? 'partial' : 'unsuitable');
