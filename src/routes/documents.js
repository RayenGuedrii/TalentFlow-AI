
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { config } from '../config.js';
import { rows, first, query, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { generateWord } from '../services/word.js';
import { normalizeText } from '../normalizer.js';
import { extractCanonicalFieldsOnly } from '../normalizer.js';
import { removeDocument } from '../ai/vector_store.js';
import { searchDocuments } from '../services/search.js';
import { kick } from '../services/queue.js';
import { emitJobProgress } from '../realtime.js';
import { markProfilesForRebuild } from '../services/profiles.js';

export const router = express.Router();
router.use(requireAuth);

const safeParse = (value, fallback) => {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};

router.get('/documents', async (req, res) => {
  try {
    const limit = clamp(Number(req.query.limit) || 25, 1, 200);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const tipo = (req.query.tipo || '').trim();
    const q = (req.query.q || '').trim();

    const where = [];
    const params = { limit, offset };
    if (tipo) { where.push('tipo_documento = @tipo'); params.tipo = tipo; }
    if (q) { where.push('file_path LIKE @q'); params.q = `%${q}%`; }
    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const totalRow = await first(`SELECT COUNT(*) AS n FROM documents ${whereClause}`, params);

    const page = await rows(`
      SELECT id, tipo_documento, file_path, campi_canonici_json, data_creazione
      FROM documents ${whereClause}
      ORDER BY id DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `, params);

    const fieldsByDoc = await loadFieldsFor(page.map((d) => d.id));

    res.json({
      success: true,
      total: totalRow?.n || 0,
      documents: page.map((doc) => {

        const resolved = resolveOriginal(doc.file_path);
        let sizeBytes = 0;
        if (resolved) {
          try { sizeBytes = fs.statSync(resolved).size; } catch { sizeBytes = 0; }
        }

        return {
          id: doc.id,
          file_name: path.basename(doc.file_path || ''),
          tipo_documento: doc.tipo_documento,
          data_creazione: doc.data_creazione,
          extension: path.extname(doc.file_path || '').replace('.', '').toUpperCase() || null,
          size_bytes: sizeBytes,
          has_file: Boolean(resolved),
          fields: fieldsByDoc.get(doc.id) || {},
          campi_canonici: safeParse(doc.campi_canonici_json, {}),
        };
      }),
    });
  } catch (err) {
    console.error('[documents] list failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile leggere i documenti.' });
  }
});

router.get('/documents/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const doc = await first(`
      SELECT id, tipo_documento, file_path, ocr_text, campi_canonici_json, word_path, data_creazione
      FROM documents WHERE id = @id
    `, { id });
    if (!doc) return res.status(404).json({ success: false, error: 'Documento non trovato.' });

    const fieldRows = await rows(
      'SELECT campo, valore FROM document_fields WHERE document_id = @id', { id });

    res.json({
      success: true,
      document: {
        id: doc.id,
        file_name: path.basename(doc.file_path || ''),
        tipo_documento: doc.tipo_documento,
        data_creazione: doc.data_creazione,

        ocr_text: (doc.ocr_text || '').slice(0, 20000),
        fields: Object.fromEntries(fieldRows.map((r) => [r.campo, r.valore])),
        campi_canonici: safeParse(doc.campi_canonici_json, {}),
      },
    });
  } catch (err) {
    console.error('[documents] detail failed:', err);
    res.status(500).json({ success: false, error: 'Impossibile aprire il documento.' });
  }
});

router.post('/documents/:id/fields', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const incoming = req.body?.fields;
    if (!incoming || typeof incoming !== 'object') {
      return res.status(400).json({ success: false, error: 'Nessun campo ricevuto.' });
    }

    const doc = await first('SELECT id, tipo_documento FROM documents WHERE id = @id', { id });
    if (!doc) return res.status(404).json({ success: false, error: 'Documento non trovato.' });

    const cleaned = {};
    for (const [rawKey, rawValue] of Object.entries(incoming)) {
      const key = normalizeText(rawKey).replace(/\s+/g, '_');
      if (!key) continue;
      const value = String(rawValue ?? '').trim();
      if (!value) continue;
      cleaned[key] = value.slice(0, 4000);
    }

    const canonical = extractCanonicalFieldsOnly(doc.tipo_documento, cleaned);

    await transaction(async (run) => {
      await run('DELETE FROM document_fields WHERE document_id = @id', { id });
      for (const [campo, valore] of Object.entries(cleaned)) {
        await run(
          'INSERT INTO document_fields (document_id, campo, valore) VALUES (@id, @c, @v)',
          { id, c: campo.slice(0, 200), v: valore });
      }
      await run('UPDATE documents SET campi_canonici_json = @c WHERE id = @id',
        { id, c: JSON.stringify(canonical) });
    });

    if (doc.tipo_documento === 'curriculum') await markProfilesForRebuild();

    res.json({ success: true, fields: cleaned, campi_canonici: canonical });
  } catch (err) {
    console.error('[documents] field update failed:', err);
    res.status(500).json({ success: false, error: 'Salvataggio non riuscito.' });
  }
});

router.post('/documents/:id/reprocess', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const doc = await first('SELECT id, file_path FROM documents WHERE id = @id', { id });
    if (!doc) return res.status(404).json({ success: false, error: 'Documento non trovato.' });
    if (!doc.file_path || !fs.existsSync(doc.file_path)) {
      return res.status(400).json({ success: false, error: 'Il file originale non è più disponibile.' });
    }

    await purgeDocument(id);

    const fileName = path.basename(doc.file_path);
    const inserted = await rows(`
      INSERT INTO document_jobs (file_name, file_path, upload_date, status, progress, cancelled)
      OUTPUT INSERTED.id
      VALUES (@name, @path, GETDATE(), 'queued', 0, 0)
    `, { name: fileName, path: doc.file_path });

    const jobId = inserted[0].id;
    emitJobProgress({
      jobId, fileName, status: 'queued', phase: 'In coda', phaseKey: 'start', progress: 0,
    });
    kick();

    res.json({ success: true, job_id: jobId });
  } catch (err) {
    console.error('[documents] reprocess failed:', err);
    res.status(500).json({ success: false, error: 'Rielaborazione non riuscita.' });
  }
});

router.delete('/documents/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const doc = await first('SELECT id, tipo_documento FROM documents WHERE id = @id', { id });
    if (!doc) return res.status(404).json({ success: false, error: 'Documento non trovato.' });

    await purgeDocument(id);
    if (doc.tipo_documento === 'curriculum') await markProfilesForRebuild();

    res.json({ success: true });
  } catch (err) {
    console.error('[documents] delete failed:', err);
    res.status(500).json({ success: false, error: 'Eliminazione non riuscita.' });
  }
});

async function purgeDocument(id) {
  await transaction(async (run) => {
    await run('DELETE FROM document_fields WHERE document_id = @id', { id });
    await run('UPDATE document_jobs SET document_id = NULL WHERE document_id = @id', { id });
    await run('DELETE FROM documents WHERE id = @id', { id });
  });
  removeDocument(id);
}

function resolveOriginal(storedPath) {
  if (!storedPath) return null;
  if (fs.existsSync(storedPath)) return storedPath;

  const name = path.basename(storedPath);
  const direct = path.join(config.paths.uploads, name);
  if (fs.existsSync(direct)) return direct;

  try {
    const found = fs.readdirSync(config.paths.uploads)
      .find((f) => f === name || f.endsWith(`_${name}`));
    if (found) return path.join(config.paths.uploads, found);
  } catch {  }

  return null;
}

router.get('/documents/:id/file', async (req, res) => {
  try {
    const doc = await first('SELECT file_path FROM documents WHERE id = @id', { id: Number(req.params.id) });
    const resolved = resolveOriginal(doc?.file_path);

    if (!resolved) {
      return res.status(404).json({
        success: false,
        error: 'File originale non disponibile: il documento è stato indicizzato da un\'altra installazione oppure il file è stato spostato. I dati estratti restano consultabili.',
      });
    }

    if (resolved !== doc.file_path) {
      await query('UPDATE documents SET file_path = @p WHERE id = @id',
        { p: resolved, id: Number(req.params.id) });
    }

    const ext = path.extname(resolved).toLowerCase();
    const inlineTypes = {
      '.pdf': 'application/pdf',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.tiff': 'image/tiff',
      '.tif': 'image/tiff',
    };

    if (inlineTypes[ext]) {
      res.setHeader('Content-Type', inlineTypes[ext]);

      res.setHeader('Content-Disposition', `inline; filename="${path.basename(resolved).replace(/"/g, '')}"`);
      return res.sendFile(path.resolve(resolved));
    }

    res.download(resolved, path.basename(resolved));
  } catch (err) {
    console.error('[documents] file download failed:', err);
    res.status(500).json({ success: false, error: 'Download non riuscito.' });
  }
});

router.get('/documents/:id/word', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const doc = await first(
      'SELECT id, word_path, file_path, tipo_documento, ocr_text FROM documents WHERE id = @id', { id });
    if (!doc) return res.status(404).json({ success: false, error: 'Documento non trovato.' });

    const base = path.basename(doc.file_path || `documento_${id}`, path.extname(doc.file_path || ''));

    if (doc.word_path && fs.existsSync(doc.word_path)) {
      return res.download(doc.word_path, `${base}.docx`);
    }

    const fieldRows = await rows(
      'SELECT campo, valore FROM document_fields WHERE document_id = @id', { id });
    if (!fieldRows.length && !doc.ocr_text) {
      return res.status(404).json({
        success: false,
        error: 'Nessun dato estratto per questo documento: impossibile generare il Word.',
      });
    }

    const fields = Object.fromEntries(fieldRows.map((r) => [r.campo, r.valore]));
    const generated = await generateWord(fields, doc.file_path || `${base}.pdf`, {
      tipoDocumento: doc.tipo_documento,
      ocrText: doc.ocr_text,
    });

    await query('UPDATE documents SET word_path = @w WHERE id = @id', { w: generated, id });
    console.log(`[documents] Word rigenerato per il documento ${id}`);
    res.download(generated, `${base}.docx`);
  } catch (err) {
    console.error('[documents] word download failed:', err);
    res.status(500).json({ success: false, error: 'Generazione del Word non riuscita.' });
  }
});

router.get('/export/documents.csv', async (_req, res) => {
  try {
    const list = await rows(`
      SELECT id, tipo_documento, file_path, campi_canonici_json, data_creazione
      FROM documents ORDER BY id DESC
    `);
    const header = ['id', 'file_name', 'tipo_documento', 'data_creazione', 'campi_canonici'];
    const body = list.map((d) => [
      d.id,
      path.basename(d.file_path || ''),
      d.tipo_documento || '',
      d.data_creazione ? new Date(d.data_creazione).toISOString() : '',
      JSON.stringify(safeParse(d.campi_canonici_json, {})),
    ]);
    sendCsv(res, 'documents.csv', header, body);
  } catch (err) {
    console.error('[export] documents failed:', err);
    res.status(500).json({ success: false, error: 'Esportazione non riuscita.' });
  }
});

router.get('/export/profiles.csv', async (_req, res) => {
  try {
    const list = await rows(`
      SELECT p.id, p.full_name, p.email, p.phone, p.role, p.profile_type, p.profile_origin,
             p.last_updated,
             (SELECT COUNT(*) FROM person_profile_skills s WHERE s.profile_id = p.id) AS skill_count
      FROM person_profiles p ORDER BY p.full_name ASC
    `);
    const skillRows = await rows('SELECT profile_id, skill FROM person_profile_skills');
    const byProfile = new Map();
    for (const row of skillRows) {
      if (!byProfile.has(row.profile_id)) byProfile.set(row.profile_id, []);
      byProfile.get(row.profile_id).push(row.skill);
    }

    const header = ['id', 'full_name', 'email', 'phone', 'role', 'profile_type',
      'profile_origin', 'skill_count', 'skills', 'last_updated'];
    const body = list.map((p) => [
      p.id, p.full_name || '', p.email || '', p.phone || '', p.role || '',
      p.profile_type || '', p.profile_origin || '', p.skill_count,
      (byProfile.get(p.id) || []).join('; '),
      p.last_updated ? new Date(p.last_updated).toISOString() : '',
    ]);
    sendCsv(res, 'profiles.csv', header, body);
  } catch (err) {
    console.error('[export] profiles failed:', err);
    res.status(500).json({ success: false, error: 'Esportazione non riuscita.' });
  }
});

function sendCsv(res, filename, header, body) {
  const escape = (value) => {
    const s = String(value ?? '');
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header, ...body].map((row) => row.map(escape).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  res.send(`\uFEFF${csv}`);
}

router.get('/search', async (req, res) => {
  try {
    const queryText = String(req.query.query || '').trim();
    if (!queryText) {
      return res.status(400).json({ success: false, error: 'Query vuota.' });
    }
    const topK = clamp(Number(req.query.top_k) || 20, 1, 100);
    const result = await searchDocuments(queryText, topK);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[search] failed:', err);
    res.status(500).json({ success: false, error: err.message || 'Ricerca non riuscita.' });
  }
});

async function loadFieldsFor(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const params = {};
  const placeholders = ids.map((id, i) => { params[`id${i}`] = id; return `@id${i}`; });
  const found = await rows(`
    SELECT document_id, campo, valore FROM document_fields
    WHERE document_id IN (${placeholders.join(',')})
  `, params);
  for (const row of found) {
    if (!map.has(row.document_id)) map.set(row.document_id, {});
    map.get(row.document_id)[row.campo] = row.valore;
  }
  return map;
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
