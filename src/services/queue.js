

import { rows, first, query } from '../db.js';
import { processDocumentJob, updateJob, Cancelled } from './process_document.js';
import { emitJobProgress } from '../realtime.js';

let running = false;
let stopping = false;

export function isRunning() {
  return running;
}

export function kick() {
  if (running || stopping) return;
  running = true;
  drain()
    .catch((err) => console.error('[queue] worker crashed:', err))
    .finally(() => { running = false; });
}

async function drain() {
  for (;;) {
    if (stopping) return;

    const job = await claimNextJob();
    if (!job) return;

    console.log(`[queue] processing job ${job.id} — ${job.file_name}`);
    try {
      await processDocumentJob(job);
      console.log(`[queue] job ${job.id} completed`);
    } catch (err) {
      if (err instanceof Cancelled) {
        await updateJob(job.id, { status: 'cancelled', phase: null, phase_key: null, progress: 0 });
        emitJobProgress({
          jobId: job.id, fileName: job.file_name, status: 'cancelled', progress: 0,
        });
        console.log(`[queue] job ${job.id} cancelled`);
      } else {
        const message = String(err?.message || err).slice(0, 3000);
        console.error(`[queue] job ${job.id} failed:`, message);
        await updateJob(job.id, {
          status: 'error', error_message: message, completed_at: new Date(),
        });
        emitJobProgress({
          jobId: job.id, fileName: job.file_name, status: 'error',
          progress: 100, errorMessage: message,
        });
      }
    }
  }
}

async function claimNextJob() {
  const candidate = await first(`
    SELECT TOP 1 id, file_name, file_path
    FROM document_jobs
    WHERE status = 'queued' AND (cancelled IS NULL OR cancelled = 0)
    ORDER BY id ASC
  `);
  if (!candidate) return null;

  const result = await query(`
    UPDATE document_jobs
    SET status = 'processing', started_at = GETDATE(), updated_at = GETDATE()
    WHERE id = @id AND status = 'queued'
  `, { id: candidate.id });

  if (!result.rowsAffected?.[0]) return claimNextJob();
  return candidate;
}

export async function queueStats() {
  const list = await rows(`
    SELECT status, COUNT(*) AS n FROM document_jobs GROUP BY status
  `);
  const byStatus = Object.fromEntries(list.map((r) => [r.status, r.n]));
  return {
    queued: byStatus.queued || 0,
    running: byStatus.processing || 0,
    completed: byStatus.completed || 0,
    error: byStatus.error || 0,
    cancelled: byStatus.cancelled || 0,
  };
}

export function stop() {
  stopping = true;
}
