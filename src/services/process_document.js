

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query, first, transaction } from '../db.js';
import { extractTextUniversal } from '../extract/text.js';
import { parseMrz, looksLikePassport } from '../extract/mrz.js';
import { parseDocumentWithGpt } from '../ai/prompts.js';
import { classifyDocumentFromFields, shouldApplyReclassification } from '../ai/reclassifier.js';
import {
  normalizeDocumentType,
  flattenDocumentFields,
  extractCanonicalFieldsOnly,
} from '../normalizer.js';
import {
  buildTextForAi, buildChunkContextPrefix, indexDocument,
  addDocumentPageChunks, addDocumentChunks,
} from '../ai/vector_store.js';
import { generateWord } from './word.js';
import { emitJobProgress, emitDocumentReady } from '../realtime.js';
import { markProfilesForRebuild } from './profiles.js';

const PHASES = {
  start: { key: 'start', it: 'Avvio', progress: 5 },
  ocr: { key: 'ocr', it: 'Estrazione OCR', progress: 20 },
  gpt: { key: 'gpt', it: 'Analisi AI', progress: 45 },
  normalize: { key: 'normalize', it: 'Normalizzazione dati', progress: 60 },
  save: { key: 'save', it: 'Salvataggio', progress: 72 },
  index: { key: 'index', it: 'Indicizzazione', progress: 88 },
  export: { key: 'export', it: 'Generazione Word', progress: 96 },
};

export async function updateJob(jobId, values) {
  const sets = [];
  const params = { id: jobId };
  for (const [column, value] of Object.entries(values)) {
    sets.push(`${column} = @${column}`);
    params[column] = value;
  }
  sets.push('updated_at = GETDATE()');
  await query(`UPDATE document_jobs SET ${sets.join(', ')} WHERE id = @id`, params);
}

async function setPhase(job, phaseName) {
  const phase = PHASES[phaseName];
  await updateJob(job.id, {
    status: 'processing',
    phase: phase.it,
    phase_key: phase.key,
    progress: phase.progress,
  });
  emitJobProgress({
    jobId: job.id,
    fileName: job.file_name,
    status: 'processing',
    phase: phase.it,
    phaseKey: phase.key,
    progress: phase.progress,
  });
}

export async function isJobCancelled(jobId) {
  const row = await first('SELECT cancelled, status FROM document_jobs WHERE id = @id', { id: jobId });
  return !row || row.cancelled === 1 || row.status === 'cancelled';
}

class Cancelled extends Error {}

export async function processDocumentJob(job) {
  const filePath = job.file_path;
  const checkpoint = async () => { if (await isJobCancelled(job.id)) throw new Cancelled(); };

  await updateJob(job.id, { started_at: new Date(), error_message: null });
  await setPhase(job, 'start');
  await checkpoint();

  await setPhase(job, 'ocr');
  const { text, pages } = await extractTextUniversal(filePath);
  if (!text || !text.trim()) {
    throw new Error('Nessun testo estratto dal documento. Se è una scansione, verifica che poppler-utils sia installato.');
  }
  await checkpoint();

  const contentHash = crypto.createHash('sha256').update(text).digest('hex');
  const duplicate = await first(
    `SELECT TOP 1 id, file_path FROM documents WHERE content_hash = @h ORDER BY id ASC`,
    { h: contentHash }
  );
  if (duplicate) {
    await updateJob(job.id, {
      status: 'completed', document_id: duplicate.id, progress: 100,
      phase: 'Duplicato', phase_key: 'save', completed_at: new Date(),
    });
    emitJobProgress({
      jobId: job.id, fileName: job.file_name, status: 'completed',
      phase: 'Duplicato', phaseKey: 'save', progress: 100,
    });
    emitDocumentReady({
      fileName: job.file_name,
      tipoDocumento: null,
      fieldCount: 0,
      duplicateOf: path.basename(duplicate.file_path || ''),
    });
    return duplicate.id;
  }

  await setPhase(job, 'gpt');
  const { tipoDocumento: rawType, fields: parsedFields } = await parseDocumentWithGpt(text);
  const firstPassType = normalizeDocumentType(rawType);
  await checkpoint();

  await setPhase(job, 'normalize');
  let fields = { ...(parsedFields || {}) };

  if (looksLikePassport(text)) {
    const mrz = parseMrz(text);
    if (Object.keys(mrz).length) {
      console.log('[process] MRZ merged:', Object.keys(mrz).join(', '));
      fields = { ...fields, ...mrz };
    }
  }

  const originalFullName = fields.nome_completo_originale || fields.nome_completo
    || fields.full_name || fields.cognome_nome || fields.nome || null;

  const flatFields = flattenDocumentFields(fields);

  let docType = firstPassType;
  if (config.reclassifyDocuments) {
    const verdict = await classifyDocumentFromFields(flatFields, firstPassType);
    if (shouldApplyReclassification(firstPassType, verdict, config.reclassifyMinConfidence)) {
      console.log(`[process] type corrected: ${firstPassType} -> ${verdict.tipo_documento_finale} `
        + `(confidence ${verdict.confidence}, ${verdict.reason})`);
      docType = verdict.tipo_documento_finale;
    }
  }

  const canonicalFields = extractCanonicalFieldsOnly(docType, flatFields);

  dropRedundantHours(canonicalFields);

  const finalFields = { ...flatFields };
  if (originalFullName && !('nome_completo_originale' in finalFields)) {
    finalFields.nome_completo_originale = String(originalFullName);
  }
  dropRedundantHours(finalFields);
  await checkpoint();

  await setPhase(job, 'save');
  const docId = await saveDocument({
    tipoDocumento: docType,
    filePath,
    fields: finalFields,
    canonicalFields,
    ocrText: text,
    ocrPages: pages,
    contentHash,
  });
  await checkpoint();

  await setPhase(job, 'index');
  const textForAi = buildTextForAi(docType, filePath, finalFields, canonicalFields, text);
  const prefix = buildChunkContextPrefix(docType, filePath, finalFields, canonicalFields);

  await indexDocument(docId, textForAi);
  if (pages.length) await addDocumentPageChunks(docId, pages, prefix);
  else await addDocumentChunks(docId, text, prefix);
  await checkpoint();

  await setPhase(job, 'export');
  let wordPath = null;
  try {
    wordPath = await generateWord(finalFields, filePath, { tipoDocumento: docType, ocrText: text });
    await query('UPDATE documents SET word_path = @w WHERE id = @id', { w: wordPath, id: docId });
  } catch (err) {

    console.error('[process] Word export failed:', err.message);
  }

  await updateJob(job.id, {
    status: 'completed', document_id: docId, progress: 100, completed_at: new Date(),
  });
  emitJobProgress({
    jobId: job.id, fileName: job.file_name, status: 'completed',
    phase: PHASES.export.it, phaseKey: 'export', progress: 100,
  });
  emitDocumentReady({
    fileName: job.file_name,
    tipoDocumento: docType,
    fieldCount: Object.keys(finalFields).length,
  });

  if (docType === 'curriculum') {
    markProfilesForRebuild().catch((err) => console.error('[process] profile flag failed:', err.message));
  }

  return docId;
}

function dropRedundantHours(target) {
  const a = target.ore_lavorate_totale;
  const b = target.ore_lavorate_lavoro_ordinario;
  if (a != null && b != null && String(a).trim() === String(b).trim()) {
    delete target.ore_lavorate_totale;
  }
}

export async function saveDocument({
  tipoDocumento, filePath, fields, canonicalFields = {}, ocrText = null, ocrPages = [], contentHash = null,
}) {
  return transaction(async (run) => {
    const inserted = await run(
      `INSERT INTO documents (tipo_documento, file_path, ocr_text, ocr_pages, campi_canonici_json, content_hash, data_creazione)
       OUTPUT INSERTED.id
       VALUES (@tipo, @path, @ocr, @pages, @canon, @hash, GETDATE())`,
      {
        tipo: tipoDocumento,
        path: filePath,
        ocr: ocrText,
        pages: JSON.stringify(ocrPages || []),
        canon: JSON.stringify(canonicalFields || {}),
        hash: contentHash,
      }
    );
    const documentId = inserted[0].id;

    for (const [campo, rawValue] of Object.entries(fields || {})) {
      let value = rawValue;
      if (value !== null && typeof value === 'object') value = JSON.stringify(value);
      value = String(value ?? '');
      if (value.length > 4000) value = value.slice(0, 4000);
      if (!value.trim()) continue;

      await run(
        `INSERT INTO document_fields (document_id, campo, valore) VALUES (@doc, @campo, @valore)`,
        { doc: documentId, campo: String(campo).slice(0, 200), valore: value }
      );
    }
    return documentId;
  });
}

export async function deleteUploadedFile(filePath) {
  if (!filePath) return;
  try { await fs.unlink(filePath); } catch {  }
}

export { Cancelled, PHASES };
