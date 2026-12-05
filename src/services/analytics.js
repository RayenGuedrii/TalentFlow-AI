

import { rows, first } from '../db.js';
import { normalizeSkill } from '../normalizer.js';
import { safeJsonList } from './profiles.js';

const BANDS = [
  { band: '0-34', min: 0, max: 34 },
  { band: '35-54', min: 35, max: 54 },
  { band: '55-69', min: 55, max: 69 },
  { band: '70-84', min: 70, max: 84 },
  { band: '85-100', min: 85, max: 100 },
];

export async function buildAnalytics() {
  const [
    profileRows, skillRows, jobRows, matchRows, documentTypeRows, documentTotal,
  ] = await Promise.all([
    rows(`SELECT id, profile_type, source_documents_json, needs_matching FROM person_profiles`),
    rows(`SELECT profile_id, skill FROM person_profile_skills`),
    rows(`SELECT id, title, status, job_skills_json, must_have_skills_json FROM job_descriptions`),
    rows(`
      SELECT m.job_id, m.profile_id, m.full_name, m.score, m.missing_skills, j.title AS job_title
      FROM job_profile_matches m
      INNER JOIN job_descriptions j ON j.id = m.job_id
      WHERE j.status = 'completed'
    `),
    rows(`
      SELECT ISNULL(tipo_documento, 'generico') AS tipo, COUNT(*) AS count
      FROM documents GROUP BY tipo_documento ORDER BY COUNT(*) DESC
    `),
    first(`SELECT COUNT(*) AS n FROM documents`),
  ]);

  const withCv = profileRows.filter((p) => {
    const docs = safeJsonList(p.source_documents_json);
    return docs.some((d) => String(d.tipo || '').toLowerCase().includes('curriculum')
      || String(d.tipo || '').toLowerCase().includes('cv'));
  });

  const kpis = {
    profiles_total: profileRows.length,
    profiles_with_cv: withCv.length,
    candidates: profileRows.filter((p) => p.profile_type !== 'employee').length,
    employees: profileRows.filter((p) => p.profile_type === 'employee').length,
    published_jobs: jobRows.length,
    stale_matches: profileRows.filter((p) => Boolean(p.needs_matching)).length,
    documents_total: documentTotal?.n || 0,
  };

  const profileSkills = new Map();
  for (const row of skillRows) {
    if (!row.skill) continue;
    if (!profileSkills.has(row.profile_id)) profileSkills.set(row.profile_id, new Set());
    profileSkills.get(row.profile_id).add(normalizeSkill(row.skill));
  }

  const demand = new Map();
  for (const job of jobRows) {
    const wanted = new Set([
      ...safeJsonList(job.must_have_skills_json),
      ...safeJsonList(job.job_skills_json),
    ].map(String));
    for (const skill of wanted) {
      const key = normalizeSkill(skill);
      if (!key) continue;
      if (!demand.has(key)) demand.set(key, { label: skill, positions: 0 });
      demand.get(key).positions += 1;
    }
  }

  const skillGap = [...demand.entries()]
    .map(([key, info]) => {

      const supply = [...profileSkills.values()].filter((set) => set.has(key)).length;
      return {
        skill: info.label,
        demand: info.positions,
        supply,
        shortfall: Math.max(0, info.positions - supply),
      };
    })
    .sort((a, b) => b.shortfall - a.shortfall || b.demand - a.demand)
    .slice(0, 10);

  const scoreDistribution = BANDS.map(({ band, min, max }) => ({
    band,
    n: matchRows.filter((m) => m.score >= min && m.score <= max).length,
  }));

  const topMatches = [...matchRows]
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((m) => ({
      full_name: m.full_name,
      job_title: m.job_title,
      score: m.score,
      missing: safeJsonList(m.missing_skills).slice(0, 4),
    }));

  const alerts = [];

  if (kpis.stale_matches) {
    alerts.push({
      key: 'stale', count: kpis.stale_matches, tone: 'warn',
      detail: 'Ricalcola le posizioni per aggiornare i punteggi.',
    });
  }

  const withoutCv = kpis.profiles_total - kpis.profiles_with_cv;
  if (withoutCv > 0) {
    alerts.push({ key: 'no_cv', count: withoutCv, tone: 'warn', detail: null });
  }

  const pending = jobRows.filter((j) => j.status === 'pending').length;
  if (pending) alerts.push({ key: 'pending', count: pending, tone: 'warn', detail: null });

  const errored = jobRows.filter((j) => j.status === 'error').length;
  if (errored) alerts.push({ key: 'errored', count: errored, tone: 'error', detail: null });

  const completedJobs = jobRows.filter((j) => j.status === 'completed');
  const scoresByJob = new Map();
  for (const m of matchRows) {
    const best = scoresByJob.get(m.job_id) || 0;
    if (m.score > best) scoresByJob.set(m.job_id, m.score);
  }
  const noCandidate = completedJobs.filter((j) => (scoresByJob.get(j.id) || 0) < 40).length;
  if (noCandidate) {
    alerts.push({ key: 'no_candidate', count: noCandidate, tone: 'neutral', detail: null });
  }

  return {
    kpis,
    skill_gap: skillGap,
    score_distribution: scoreDistribution,
    total_matches: matchRows.length,
    documents_by_type: documentTypeRows.map((r) => ({ tipo: r.tipo, count: r.count })),
    top_matches: topMatches,
    alerts,
  };
}
