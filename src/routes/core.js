
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { rows, first, query } from '../db.js';
import { issueSession, clearSession, verifyCredentials, requireAuth } from '../auth.js';
import { kick, queueStats } from '../services/queue.js';
import { emitJobProgress } from '../realtime.js';
import { getIndexCount, getChunkIndexCount } from '../ai/vector_store.js';

export const router = express.Router();

router.post('/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const user = await verifyCredentials(username, password);
    if (!user) {

      return res.status(401).json({ success: false, error: 'Credenziali non valide.' });
    }
    issueSession(res, req, user);
    res.json({ success: true, user: { username: user.username, full_name: user.full_name } });
  } catch (err) {
    console.error('[auth] login failed:', err);
    res.status(500).json({ success: false, error: 'Server non raggiungibile.' });
  }
});

router.post('/auth/logout', (req, res) => {
  clearSession(res, req);
  res.json({ success: true });
});

router.get('/auth/me', (req, res) => {
  if (!req.user) return res.json({ authenticated: false });
  res.json({
    authenticated: true,
    user: { username: req.user.username, full_name: req.user.full_name || req.user.username },
  });
});

router.use(requireAuth);

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    await fsp.mkdir(config.paths.uploads, { recursive: true });
    cb(null, config.paths.uploads);
  },
  filename: (_req, file, cb) => {

    const original = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = path.extname(original).toLowerCase();
    const base = path.basename(original, ext).replace(/[^\w\-. ]+/g, '_').slice(0, 90);
    cb(null, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${base}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.upload.maxFileSizeMb * 1024 * 1024,
    files: config.upload.maxFiles,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!config.upload.allowedExtensions.includes(ext)) {
      return cb(new Error(`Formato non supportato: ${ext || 'sconosciuto'}`));
    }
    cb(null, true);
  },
});

router.post('/upload_multiple', (req, res) => {
  upload.array('files', config.upload.maxFiles)(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: humanUploadError(err) });
    }
    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ success: false, error: 'Nessun file ricevuto.' });
    }

    try {
      const jobs = [];
      for (const file of files) {
        const displayName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const inserted = await rows(`
          INSERT INTO document_jobs (file_name, file_path, upload_date, status, progress, cancelled)
          OUTPUT INSERTED.id
          VALUES (@name, @path, GETDATE(), 'queued', 0, 0)
        `, { name: displayName.slice(0, 255), path: file.path });

        const jobId = inserted[0].id;
        jobs.push({ job_id: jobId, file_name: displayName });
        emitJobProgress({
          jobId, fileName: displayName, status: 'queued',
          phase: 'In coda', phaseKey: 'start', progress: 0,
        });
      }

      kick();
      res.json({ success: true, queued: jobs.length, jobs });
    } catch (error) {
      console.error('[upload] failed:', error);
      res.status(500).json({ success: false, error: 'Impossibile mettere in coda i file.' });
    }
  });
});

function humanUploadError(err) {
  if (err.code === 'LIMIT_FILE_SIZE') return `File troppo grande (massimo ${config.upload.maxFileSizeMb} MB).`;
  if (err.code === 'LIMIT_FILE_COUNT') return `Troppi file (massimo ${config.upload.maxFiles}).`;
  return err.message || 'Caricamento non riuscito.';
}

router.get('/jobs', async (req, res) => {
  try {
    const limit = clamp(Number(req.query.limit) || 40, 1, 200);

    const showAll = ['1', 'true', 'yes'].includes(String(req.query.all || '').toLowerCase());
    const where = showAll ? '' : `WHERE status NOT IN ('completed', 'cancelled')`;

    const jobs = await rows(`
      SELECT TOP (@limit) id, file_name, status, phase, phase_key, progress,
             error_message, upload_date, completed_at
      FROM document_jobs ${where} ORDER BY id DESC
    `, { limit });
    res.json({ success: true, jobs });
  } catch (err) {
    console.error('[jobs] list failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile leggere le lavorazioni.' });
  }
});

router.post('/jobs/:id/cancel', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const job = await first('SELECT id, file_name, status FROM document_jobs WHERE id = @id', { id });
    if (!job) return res.status(404).json({ success: false, error: 'Lavorazione non trovata.' });

    if (['completed', 'error', 'cancelled'].includes(job.status)) {
      return res.status(400).json({ success: false, error: 'La lavorazione è già terminata.' });
    }

    await query(`
      UPDATE document_jobs
      SET cancelled = 1,
          status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
          updated_at = GETDATE()
      WHERE id = @id
    `, { id });

    emitJobProgress({ jobId: id, fileName: job.file_name, status: 'cancelled', progress: 0 });
    res.json({ success: true });
  } catch (err) {
    console.error('[jobs] cancel failed:', err);
    res.status(500).json({ success: false, error: 'Annullamento non riuscito.' });
  }
});

router.post('/jobs/:id/retry', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const job = await first('SELECT id, file_name, file_path FROM document_jobs WHERE id = @id', { id });
    if (!job) return res.status(404).json({ success: false, error: 'Lavorazione non trovata.' });
    if (!job.file_path || !fs.existsSync(job.file_path)) {
      return res.status(400).json({ success: false, error: 'Il file originale non è più disponibile.' });
    }

    await query(`
      UPDATE document_jobs
      SET status = 'queued', cancelled = 0, progress = 0, phase = NULL, phase_key = NULL,
          error_message = NULL, started_at = NULL, completed_at = NULL, updated_at = GETDATE()
      WHERE id = @id
    `, { id });

    emitJobProgress({
      jobId: id, fileName: job.file_name, status: 'queued',
      phase: 'In coda', phaseKey: 'start', progress: 0,
    });
    kick();
    res.json({ success: true });
  } catch (err) {
    console.error('[jobs] retry failed:', err);
    res.status(500).json({ success: false, error: 'Nuovo tentativo non riuscito.' });
  }
});

router.get('/stats', async (_req, res) => {
  try {
    const [total, byType, last, queue] = await Promise.all([
      first('SELECT COUNT(*) AS n FROM documents'),
      rows(`
        SELECT ISNULL(tipo_documento, 'generico') AS tipo_documento, COUNT(*) AS count
        FROM documents GROUP BY tipo_documento ORDER BY COUNT(*) DESC
      `),
      first('SELECT MAX(data_creazione) AS last_upload FROM documents'),
      queueStats(),
    ]);

    res.json({
      success: true,
      total_documents: total?.n || 0,
      by_type: byType,
      last_upload: last?.last_upload || null,
      queue,
      index: { documents: getIndexCount(), chunks: getChunkIndexCount() },
    });
  } catch (err) {
    console.error('[stats] failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile calcolare le statistiche.' });
  }
});

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
