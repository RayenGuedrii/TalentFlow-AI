
import cookie from 'cookie';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

let io = null;

export function attachIo(instance) {
  io = instance;

  io.use((socket, next) => {
    try {
      const header = socket.handshake.headers?.cookie || '';
      const token = cookie.parse(header)[config.auth.cookieName];
      if (!token) return next(new Error('unauthorized'));
      jwt.verify(token, config.auth.secret);
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    if (process.env.LOG_LEVEL === 'debug') console.log('[socket] client connected', socket.id);
    socket.on('disconnect', () => {
      if (process.env.LOG_LEVEL === 'debug') console.log('[socket] client disconnected', socket.id);
    });
  });
}

function emit(event, payload) {
  if (!io) return;
  try { io.emit(event, payload); } catch (err) { console.warn('[socket] emit failed:', err.message); }
}

export function emitJobProgress({ jobId, fileName, status, phase, phaseKey, progress, errorMessage }) {
  emit('job_progress', {
    job_id: jobId,
    file_name: fileName,
    status,
    phase: phase ?? null,
    phase_key: phaseKey ?? null,
    progress: progress ?? 0,
    error_message: errorMessage ?? null,
  });
}

export function emitDocumentReady({ fileName, tipoDocumento, fieldCount, duplicateOf = null }) {
  emit('document_ready', {
    file_name: fileName,
    tipo_documento: tipoDocumento,
    field_count: fieldCount,
    duplicate_of: duplicateOf,
  });
}
