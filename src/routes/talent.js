
import express from 'express';
import { rows, first, query, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { aiEnabled } from '../ai/client.js';
import {
  listProfiles, rebuildPersonProfiles, safeJsonList,
} from '../services/profiles.js';
import {
  calculateProfileMatches, processPosition, processPendingPositions,
  recalculateAllPositions, extractRequiredYearsFromJob,
} from '../services/matching.js';
import { buildProfileInsights } from '../services/insights.js';
import { buildAnalytics } from '../services/analytics.js';

export const router = express.Router();
router.use(requireAuth);

const needsAi = (res) => {
  if (aiEnabled()) return false;
  res.status(503).json({ success: false, error: 'OPENAI_API_KEY non configurata sul server.' });
  return true;
};

router.get('/profiles', async (_req, res) => {
  try {
    const profiles = await listProfiles();
    res.json({ success: true, profiles, total: profiles.length });
  } catch (err) {
    console.error('[profiles] list failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile leggere i profili.' });
  }
});

router.post('/profiles/rebuild', async (_req, res) => {
  try {
    const result = await rebuildPersonProfiles();
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[profiles] rebuild failed:', err);
    res.status(500).json({ success: false, error: 'Ricostruzione dei profili non riuscita.' });
  }
});

router.post('/profiles/:id/insights', async (req, res) => {
  try {
    const profileId = Number(req.params.id);
    const positions = Array.isArray(req.body?.positions) ? req.body.positions : [];
    const lang = req.body?.lang === 'en' ? 'en' : 'it';

    const insights = await buildProfileInsights(profileId, positions, lang);
    if (!insights) return res.status(404).json({ success: false, error: 'Profilo non trovato.' });

    res.json({ success: true, insights });
  } catch (err) {
    console.error('[profiles] insights failed:', err);
    res.status(500).json({ success: false, error: err.message || 'Analisi non riuscita.' });
  }
});

router.post('/match', async (req, res) => {
  if (needsAi(res)) return;
  try {
    const jobDescription = String(req.body?.job_description || '').trim();
    if (!jobDescription) {
      return res.status(400).json({ success: false, error: 'Descrizione della posizione mancante.' });
    }

    const { results, requirements } = await calculateProfileMatches(jobDescription);
    res.json({ success: true, requirements, results });
  } catch (err) {
    console.error('[match] failed:', err);
    res.status(500).json({ success: false, error: err.message || 'Confronto non riuscito.' });
  }
});

router.get('/positions', async (_req, res) => {
  try {
    const jobs = await rows(`
      SELECT j.id, j.title, j.status, j.published_at, j.processed_at, j.error_message,
             (SELECT COUNT(*) FROM job_profile_matches m WHERE m.job_id = j.id) AS match_count,
             (SELECT MAX(m.score) FROM job_profile_matches m WHERE m.job_id = j.id) AS best_score
      FROM job_descriptions j
      ORDER BY j.published_at DESC, j.id DESC
    `);
    res.json({ success: true, jobs, total: jobs.length });
  } catch (err) {
    console.error('[positions] list failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile leggere le posizioni.' });
  }
});

router.post('/positions', async (req, res) => {
  try {
    const description = String(req.body?.description || '').trim();
    if (!description) {
      return res.status(400).json({ success: false, error: 'Descrizione della posizione mancante.' });
    }

    const title = String(req.body?.title || '').trim()
      || description.split('\n')[0].slice(0, 120)
      || 'Posizione senza titolo';

    const inserted = await rows(`
      INSERT INTO job_descriptions (title, description, status, years_experience, published_at)
      OUTPUT INSERTED.id
      VALUES (@title, @description, 'pending', @years, GETDATE())
    `, { title, description, years: extractRequiredYearsFromJob(description) });

    const jobId = inserted[0].id;
    res.json({ success: true, job_id: jobId });

    if (aiEnabled()) {
      processPosition(jobId).catch((err) =>
        console.error(`[positions] initial ranking for ${jobId} failed:`, err.message));
    }
  } catch (err) {
    console.error('[positions] publish failed:', err);
    res.status(500).json({ success: false, error: 'Pubblicazione non riuscita.' });
  }
});

router.get('/positions/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const job = await first(`
      SELECT id, title, description, status, error_message, published_at, processed_at,
             job_skills_json, must_have_skills_json, nice_to_have_skills_json,
             role_title, years_experience
      FROM job_descriptions WHERE id = @id
    `, { id });
    if (!job) return res.status(404).json({ success: false, error: 'Posizione non trovata.' });

    const matchRows = await rows(`
      SELECT m.profile_id, m.full_name, m.score, m.recommendation, m.recommendation_key,
             m.matching_skills, m.missing_skills, m.summary, m.summary_key_json, m.breakdown_json,
             p.needs_matching
      FROM job_profile_matches m
      LEFT JOIN person_profiles p ON p.id = m.profile_id
      WHERE m.job_id = @id
      ORDER BY m.score DESC
    `, { id });

    res.json({
      success: true,
      job: {
        id: job.id,
        title: job.title,
        description: job.description,
        status: job.status,
        error_message: job.error_message,
        published_at: job.published_at,
        processed_at: job.processed_at,
        role_title: job.role_title,
        years_experience: job.years_experience,
        skills: safeJsonList(job.job_skills_json),
        must_have_skills: safeJsonList(job.must_have_skills_json),
        nice_to_have_skills: safeJsonList(job.nice_to_have_skills_json),
        matches: matchRows.map((m) => ({
          profile_id: m.profile_id,
          full_name: m.full_name,
          score: m.score,
          recommendation: m.recommendation,
          recommendation_key: m.recommendation_key,
          matching_skills: safeJsonList(m.matching_skills),
          missing_skills: safeJsonList(m.missing_skills),
          summary: m.summary,
          summary_key: parseObject(m.summary_key_json),
          breakdown: parseObject(m.breakdown_json) || {},

          is_stale: Boolean(m.needs_matching),
        })),
      },
    });
  } catch (err) {
    console.error('[positions] detail failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile aprire la posizione.' });
  }
});

router.post('/positions/:id/process', async (req, res) => {
  if (needsAi(res)) return;
  try {
    const result = await processPosition(Number(req.params.id));
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[positions] processing failed:', err);
    res.status(500).json({ success: false, error: err.message || 'Elaborazione non riuscita.' });
  }
});

router.delete('/positions/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    await transaction(async (run) => {
      await run('DELETE FROM job_profile_matches WHERE job_id = @id', { id });
      await run('DELETE FROM job_descriptions WHERE id = @id', { id });
    });
    res.json({ success: true });
  } catch (err) {
    console.error('[positions] delete failed:', err);
    res.status(500).json({ success: false, error: 'Eliminazione non riuscita.' });
  }
});

router.post('/positions/process_pending', async (_req, res) => {
  if (needsAi(res)) return;
  res.json({ success: true, started: true });
  processPendingPositions().catch((err) =>
    console.error('[positions] pending run failed:', err.message));
});

router.post('/positions/recalculate_all', async (_req, res) => {
  if (needsAi(res)) return;
  res.json({ success: true, started: true });
  recalculateAllPositions().catch((err) =>
    console.error('[positions] full recalculation failed:', err.message));
});

router.get('/analytics', async (_req, res) => {
  try {
    const analytics = await buildAnalytics();
    res.json({ success: true, ...analytics });
  } catch (err) {
    console.error('[analytics] failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile calcolare le metriche.' });
  }
});

function parseObject(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
